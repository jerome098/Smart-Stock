<?php

namespace App\Http\Controllers;

use App\Models\Category;
use App\Models\Product;
use App\Models\Supplier;
use App\Services\HardwareValidator;
use App\Services\SkuGenerator;
use Illuminate\Http\JsonResponse;
use Illuminate\Http\Request;
use Illuminate\Support\Facades\Cache;
use Illuminate\Support\Facades\Http;
use Illuminate\Support\Facades\Log;

/**
 * AI-assisted product form suggestions.
 *
 * Uses Ollama's OpenAI-compatible API.
 * Two modes:
 * 1) Name-based (default): suggest Item Code (SKU) and Category for the Add Product form.
 *    Price, reorder threshold, unit of measure and starting stock remain manual.
 * 2) Name + Unit-based: when `unit` (or `receiving_unit`) is provided together with `name`,
 *    suggest a realistic retail PRICE per that unit for the Philippine hardware market.
 */
class ProductSuggestionController extends Controller
{
    public function suggest(Request $request): JsonResponse
    {
        $user = $request->user();
        if (! $user) {
            return response()->json(['message' => 'Authentication required.'], 401);
        }

        $validated = $request->validate([
            'name'            => ['required', 'string', 'max:255', 'regex:/^[\pL\pN\s\.\-\(\)\/,&#+x"\'°]+$/u'],
            'spec'            => ['nullable', 'string', 'max:40', 'regex:/^[\pL\pN\s\.\-\(\)\/#x"\'°]+$/u'],
            'sku'             => ['nullable', 'string', 'max:50', 'regex:/^[A-Za-z0-9\-_]+$/'],
            'category'        => ['nullable', 'string', 'max:100', 'regex:/^[\pL\pN\s\.\-\(\)&,\/]+$/u'],
            'unit'            => ['nullable', 'string', 'max:30', 'regex:/^[\pL\pN\s\.\-\(\)%]+$/u'],
            'receiving_unit'  => ['nullable', 'string', 'max:30', 'regex:/^[\pL\pN\s\.\-\(\)%]+$/u'],
        ]);

        $unit = $validated['unit'] ?? ($validated['receiving_unit'] ?? null);

        // Services chain: Gemini (primary) -> Ollama (fallback).
        $services = [
            [
                'key'      => config('services.gemini.key'),
                'base_url' => config('services.gemini.base_url'),
                'models'   => config('services.gemini.models', []),
                'label'    => 'Gemini',
            ],
            [
                'key'      => config('services.ollama.key'),
                'base_url' => config('services.ollama.base_url'),
                'models'   => config('services.ollama.models', []),
                'label'    => 'Ollama',
            ],
        ];

        // Mode 1: Receive Stock / Product Form auto-fill + hardware check (when unit is not passed).
        if (empty($unit)) {
            $storeCategories = Category::query()->orderBy('name')->pluck('name')->all();
            $local = HardwareValidator::analyze(
                $validated['name'],
                $validated['spec'] ?? null,
                $storeCategories
            );

            if ($local['explicit_non_hardware']) {
                return response()->json([
                    'suggestion' => [
                        'is_hardware'       => false,
                        'rejection_reason'  => $local['rejection_reason'],
                        'sku'               => '',
                        'category'          => '',
                        'receiving_unit'    => '',
                        'spec_value'        => '',
                        'reorder_threshold' => null,
                    ],
                    'model_used' => 'hardware-guard',
                    'provider'   => 'local',
                ]);
            }

            $receivePrompt = $this->buildReceivePrompt(
                $validated['name'],
                $validated['spec'] ?? null,
                $storeCategories
            );

            foreach ($services as $svc) {
                $apiKey = $svc['key'];
                $base   = rtrim((string) $svc['base_url'], '/');
                $models = $svc['models'];
                $label  = $svc['label'];

                if (empty($apiKey) || empty($models)) {
                    continue;
                }

                foreach ($models as $model) {
                    $ai = $this->tryReceiveModel($base, $model, $apiKey, $receivePrompt);
                    if ($ai === null) {
                        continue;
                    }

                    $isHardware = $local['confident_hardware'] ? true : (bool) $ai['is_hardware'];
                    if (! $isHardware) {
                        return response()->json([
                            'suggestion' => [
                                'is_hardware'       => false,
                                'rejection_reason'  => 'Invalid product name.',
                                'sku'               => '',
                                'category'          => '',
                                'receiving_unit'    => '',
                                'spec_value'        => '',
                                'reorder_threshold' => null,
                            ],
                            'model_used' => $model,
                            'provider'   => $label,
                        ]);
                    }

                    $resolvedUnit = $ai['receiving_unit'] !== ''
                        ? HardwareValidator::normalizeUnit($ai['receiving_unit'])
                        : $local['receiving_unit'];

                    $resolvedSpec = trim((string) ($validated['spec'] ?? '')) !== ''
                        ? $local['spec_value']
                        : ($ai['spec_value'] !== '' ? $ai['spec_value'] : $local['spec_value']);

                    $resolvedCategory = HardwareValidator::matchStoreCategory(
                        $ai['category'] !== '' ? $ai['category'] : $local['category'],
                        $validated['name'],
                        $storeCategories
                    );

                    $resolvedReorder = $ai['reorder_threshold'] > 0
                        ? $ai['reorder_threshold']
                        : $local['reorder_threshold'];

                    $specForSku = trim((string) ($validated['spec'] ?? '')) !== ''
                        ? (string) $validated['spec']
                        : HardwareValidator::formatSpecWithUnit($resolvedSpec, $resolvedUnit);

                    $sku = $this->uniqueSku($validated['name'], $specForSku);

                    return response()->json([
                        'suggestion' => [
                            'is_hardware'       => true,
                            'rejection_reason'  => null,
                            'sku'               => $sku,
                            'category'          => $resolvedCategory,
                            'receiving_unit'    => $resolvedUnit,
                            'spec_value'        => $resolvedSpec,
                            'reorder_threshold' => $resolvedReorder,
                        ],
                        'model_used' => $model,
                        'provider'   => $label,
                    ]);
                }
            }

            // Deterministic local fallback when AI keys are absent or unreachable.
            if (! $local['is_hardware']) {
                return response()->json([
                    'suggestion' => [
                        'is_hardware'       => false,
                        'rejection_reason'  => $local['rejection_reason'],
                        'sku'               => '',
                        'category'          => '',
                        'receiving_unit'    => '',
                        'spec_value'        => '',
                        'reorder_threshold' => null,
                    ],
                    'model_used' => 'local-hardware-validator',
                    'provider'   => 'local',
                ]);
            }

            $fallbackSpecForSku = trim((string) ($validated['spec'] ?? '')) !== ''
                ? (string) $validated['spec']
                : HardwareValidator::formatSpecWithUnit($local['spec_value'], $local['receiving_unit']);

            return response()->json([
                'suggestion' => [
                    'is_hardware'       => true,
                    'rejection_reason'  => null,
                    'sku'               => $this->uniqueSku($validated['name'], $fallbackSpecForSku),
                    'category'          => $local['category'],
                    'receiving_unit'    => $local['receiving_unit'],
                    'spec_value'        => $local['spec_value'],
                    'reorder_threshold' => $local['reorder_threshold'],
                ],
                'model_used' => 'local-hardware-validator',
                'provider'   => 'local',
            ]);
        }

        // Mode 2: Retail price suggestion for (name + unit).
        $prompt = $this->buildPricePrompt(['name' => $validated['name'], 'unit' => $unit]);

        $anyConfigured = false;
        foreach ($services as $svc) {
            $apiKey = $svc['key'];
            $base   = rtrim((string) $svc['base_url'], '/');
            $models = $svc['models'];
            $label  = $svc['label'];

            if (empty($apiKey) || empty($models)) {
                continue;
            }
            $anyConfigured = true;

            foreach ($models as $model) {
                $suggestion = $this->tryPriceModel($base, $model, $apiKey, $prompt);
                if ($suggestion !== null) {
                    return response()->json([
                        'suggestion' => $suggestion,
                        'model_used' => $model,
                        'provider'   => $label,
                    ]);
                }
            }
        }

        if (! $anyConfigured) {
            return response()->json([
                'suggestion' => ['price' => null],
                'model_used' => null,
                'provider'   => 'unavailable',
                'message'    => 'AI suggestions are not configured. Add GEMINI_API_KEY (or OLLAMA_API_KEY) to the backend .env.',
            ], 200);
        }

        return response()->json([
            'suggestion' => ['price' => null],
            'model_used' => null,
            'provider'   => 'unavailable',
            'message'    => 'All AI models failed. Check GEMINI_API_KEY / OLLAMA_API_KEY and model config, then try again.',
        ], 200);
    }

    private function uniqueSku(string $name, ?string $spec = null): string
    {
        $base = SkuGenerator::next($name, $spec);
        $candidate = $base;
        $suffix = 2;

        try {
            while (Product::whereRaw('LOWER(TRIM(sku)) = ?', [strtolower($candidate)])->exists()) {
                $candidate = "{$base}-{$suffix}";
                $suffix++;
            }
        } catch (\Throwable) {
            return $base;
        }

        return $candidate;
    }

    /**
     * @param  list<string>  $storeCategories
     */
    private function buildReceivePrompt(string $name, ?string $spec, array $storeCategories): string
    {
        $cleanName = trim($name);
        $specLine = trim((string) $spec) !== '' ? "\nProduct size/spec provided: \"{$spec}\"" : '';
        $allowedUnits = implode(', ', HardwareValidator::ALLOWED_UNITS);
        $categoriesLine = $storeCategories !== []
            ? 'Choose "category" from this exact store category list: ' . implode(' | ', $storeCategories)
            : 'Choose a concise English hardware category (e.g. "Hand Tools", "Power Tools", "Fasteners", "Plumbing", "Electrical", "Paints & Coatings", "Building Materials").';

        return <<<PROMPT
You are validating and auto-filling fields for a Philippine hardware & construction store stock-receiving form.

Product name typed by admin: "{$cleanName}"{$specLine}

Determine:
1. "is_hardware": boolean — true ONLY if this is a legitimate hardware tool, power tool, construction material, electrical supply, plumbing fitting, fastener, paint/coating/solvent, adhesive/tape/abrasive, lock/door hardware, measuring tool, or workshop/safety equipment (English or Filipino/Tagalog). Return false for food, beverages, clothing, cosmetics, smartphones, toys, pets, groceries, or gibberish.
2. "rejection_reason": string — empty string "" when is_hardware is true; otherwise "Invalid product name.".
3. "category": string — {$categoriesLine}
4. "receiving_unit": string — pick ONE best unit from: {$allowedUnits}.
5. "spec_value": string — numeric or fractional size only (digits, space, slash, e.g. "18", "2", "1/2", "1 1/2", "40", "4"), matching receiving_unit. Use "1" for single-piece items or "" if none applies.
6. "reorder_threshold": integer — realistic low-stock reorder point (between 3 and 25).

Return ONLY a valid JSON object with those exact 6 keys. No markdown, no extra keys.
PROMPT;
    }

    private function tryReceiveModel(string $base, string $model, string $apiKey, string $prompt): ?array
    {
        $body = [
            'model' => $model,
            'messages' => [
                [
                    'role' => 'system',
                    'content' => 'You are a strict JSON API for a hardware store inventory system. Output valid JSON only.',
                ],
                [
                    'role' => 'user',
                    'content' => $prompt,
                ],
            ],
            'temperature' => 0.2,
            'max_tokens' => 260,
            'response_format' => ['type' => 'json_object'],
            'stream' => false,
        ];

        try {
            $response = Http::timeout(8)
                ->withHeaders([
                    'Content-Type' => 'application/json',
                    'Authorization' => 'Bearer ' . $apiKey,
                ])
                ->post("{$base}/chat/completions", $body);
        } catch (\Throwable $e) {
            Log::warning("Receive AI suggestion failed ({$model}): " . $e->getMessage());
            return null;
        }

        if ($response->failed()) {
            Log::warning("Receive AI model {$model} returned {$response->status()}");
            return null;
        }

        $text = (string) (data_get($response->json(), 'choices.0.message.content') ?? '');
        $text = trim($text);
        if ($text === '') {
            return null;
        }
        if (str_starts_with($text, '```')) {
            $text = preg_replace('/^```[a-zA-Z]*\s*|\s*```$/', '', $text) ?? $text;
        }

        $decoded = json_decode($text, true);
        if (! is_array($decoded) || ! array_key_exists('is_hardware', $decoded)) {
            return null;
        }

        $rawSpec = trim((string) ($decoded['spec_value'] ?? ''));
        $cleanSpec = trim((string) preg_replace('/\s+/', ' ', (string) preg_replace('/[^0-9\/ ]/', '', $rawSpec)));
        $reorder = (int) ($decoded['reorder_threshold'] ?? 0);
        if ($reorder > 200) {
            $reorder = 200;
        }

        return [
            'is_hardware'       => (bool) $decoded['is_hardware'],
            'rejection_reason'  => trim((string) ($decoded['rejection_reason'] ?? '')),
            'category'          => trim((string) ($decoded['category'] ?? '')),
            'receiving_unit'    => trim((string) ($decoded['receiving_unit'] ?? '')),
            'spec_value'        => $cleanSpec,
            'reorder_threshold' => max(0, $reorder),
        ];
    }

    private function tryModel(string $base, string $model, string $apiKey, string $prompt): ?array
    {
        $body = [
            'model' => $model,
            'messages' => [
                [
                    'role' => 'system',
                    'content' => 'You are a JSON API that only returns valid JSON. Do not include explanations, markdown, or extra text.',
                ],
                [
                    'role' => 'user',
                    'content' => $prompt,
                ],
            ],
            'temperature' => 0.4,
            'max_tokens' => 600,
            'response_format' => ['type' => 'json_object'],
            'stream' => false,
        ];

        $response = $this->postChat($base, $apiKey, $body);
        if ($response === null) {
            return null;
        }

        if ($response->failed()) {
            Log::warning("Model {$model} returned {$response->status()}: " . $response->body());
            return null;
        }

        $text = data_get($response->json(), 'choices.0.message.content');
        if (! is_string($text) || trim($text) === '') {
            Log::warning("Model {$model} returned an empty response.");
            return null;
        }

        $suggestion = $this->parseJson($text);
        if ($suggestion === null) {
            Log::warning("Model {$model} response could not be parsed: {$text}");
            return null;
        }

        return $suggestion;
    }

    private function tryPriceModel(string $base, string $model, string $apiKey, string $prompt): ?array
    {
        $body = [
            'model' => $model,
            'messages' => [
                [
                    'role' => 'system',
                    'content' => 'You are a JSON API that only returns valid JSON with integer prices in pesos. Do not include explanations, markdown, or extra text.',
                ],
                [
                    'role' => 'user',
                    'content' => $prompt,
                ],
            ],
            'temperature' => 0.2,
            'max_tokens' => 200,
            'response_format' => ['type' => 'json_object'],
            'stream' => false,
        ];

        $response = $this->postChat($base, $apiKey, $body);
        if ($response === null) {
            return null;
        }

        if ($response->failed()) {
            Log::warning("Model {$model} returned {$response->status()}: " . $response->body());
            return null;
        }

        $text = data_get($response->json(), 'choices.0.message.content');
        if (! is_string($text) || trim($text) === '') {
            Log::warning("Model {$model} returned an empty response.");
            return null;
        }

        $cleaned = trim($text);
        if (str_starts_with($cleaned, '```')) {
            $cleaned = preg_replace('/^```[a-zA-Z]*\s*|\s*```$/', '', $cleaned) ?? $cleaned;
        }
        $decoded = json_decode($cleaned, true);
        if (! is_array($decoded) || ! is_numeric($decoded['price'] ?? null)) {
            Log::warning("Ollama model {$model} price response could not be parsed: {$text}");
            return null;
        }

        $price = (int) round((float) $decoded['price']);
        if ($price < 2) {
            $price = 2;
        }

        return [
            'price' => $price,
        ];
    }

    private function postChat(string $base, string $apiKey, array $body): ?\Illuminate\Http\Client\Response
    {
        try {
            return Http::timeout(30)
                ->withHeaders([
                    'Content-Type' => 'application/json',
                    'Authorization' => 'Bearer ' . $apiKey,
                ])
                ->post("{$base}/chat/completions", $body);
        } catch (\Throwable $e) {
            Log::warning("AI request failed: " . $e->getMessage());
            return null;
        }
    }

    private function buildPrompt(array $input): string
    {
        $name = trim($input['name']);
        $known = [];
        if (! empty($input['sku'])) {
            $known[] = "SKU already typed: {$input['sku']}";
        }
        if (! empty($input['category'])) {
            $known[] = "Category already typed: {$input['category']}";
        }
        $knownText = $known ? ' Respect what is already given: ' . implode('; ', $known) . '.' : '';

        return <<<PROMPT
You are helping a small hardware store fill ONLY specific fields for a new product in the Add Product form.

Product name entered by the admin: "{$name}".{$knownText}

For this request, ONLY suggest values for: SKU/Item Code and Category.
Do NOT suggest price, reorder threshold, unit of measure, starting stock, or quantity.

Return ONLY a JSON object with exactly these keys:

- "name": a clean, properly capitalised product display name (fix casing/spelling, keep it recognisable). Write the display name in ENGLISH — translate Tagalog/Filipino or other non-English input to English (e.g. "pako" -> "Nails", "turnilyo" -> "Screws", "kawad" -> "Wire"). Keep the item recognisable.
- "sku": a short, readable stock-keeping code in ENGLISH, uppercase. Use English name-derived segments. Do NOT include unit of measure or quantity (never "1KG", "5PCS"). Prefer full English words over unclear abbreviations. This will be overridden locally by a deterministic generator, but still suggest a sensible English form.
- "category": a concise ENGLISH hardware category, e.g. "Power Tools", "Fasteners", "Plumbing", "Electrical", "Hand Tools", "Paint & Sundries".
- "description": a one-sentence ENGLISH description of the product (max 120 characters).

Do NOT return price, reorder_threshold, current_stock, receiving_unit/unit of measure.

Use plain text only. Do NOT use emojis, emoticons, or special decorative symbols anywhere in any field. Return professional, factual values suitable for an inventory system.

Do not include any text outside the JSON object.
PROMPT;
    }

    private function buildPricePrompt(array $input): string
    {
        $name = trim($input['name']);
        $unit = strtolower(trim($input['unit']));

        $minNote = ($unit === 'piece' || $unit === 'pc' || $unit === 'pcs')
            ? 'For "piece/pc/pcs" the MINIMUM realistic retail price is 2.00 pesos. Never suggest below 2.'
            : 'Suggest a realistic whole-peso price for this unit.';

        return <<<PROMPT
You are helping a small hardware store set a realistic retail price in the Add Product form.

Product name: "{$name}"
Unit of measure: "{$unit}"

Suggest a realistic retail price PER "{$unit}" for this item in the PHILIPPINE hardware market (PHP).
Consider common retail sizes/packaging for this unit (e.g. "nail" sold per piece vs per kilogram; "wire" per meter/roll; etc.).

RULES:
- Return price as a WHOLE NUMBER in pesos ONLY. NO decimals, NO cents, NO .00, NO .50.
- {$minNote}
- Use common hardware retail prices. Avoid extreme outliers.

Return ONLY a JSON object with exactly this key:
- "price": an integer (whole number) in PHP, e.g. 2, 3, 5, 25, 150.

Do not include any other keys, explanations, or text outside the JSON object.
PROMPT;
    }

    private function parseJson(string $text): ?array
    {
        $text = trim($text);

        // Models occasionally wrap JSON in ```json fences despite the schema.
        if (str_starts_with($text, '```')) {
            $text = preg_replace('/^```[a-zA-Z]*\s*|\s*```$/', '', $text) ?? $text;
        }

        $decoded = json_decode($text, true);
        if (! is_array($decoded)) {
            return null;
        }

        // Normalise: only Item Code (SKU) and Category are AI-suggested for the
        // product-name-driven suggestion. Price/reorder_threshold are manual now.
        return [
            'name'        => (string) ($decoded['name'] ?? ''),
            'sku'         => strtoupper((string) ($decoded['sku'] ?? '')),
            'category'    => (string) ($decoded['category'] ?? ''),
            'description' => (string) ($decoded['description'] ?? ''),
        ];
    }

    /**
     * Generate one fresh, random Philippine hardware store placeholder sample
     * for Receive New Stock (`type=product`), Add Category (`type=category`),
     * or Add Supplier (`type=supplier`) using Gemini (primary) -> Ollama
     * (fallback), with an instant curated fallback if no AI responds in time.
     */
    public function placeholderSample(Request $request): JsonResponse
    {
        $user = $request->user();
        if (! $user) {
            return response()->json(['message' => 'Authentication required.'], 401);
        }

        $type = strtolower(trim((string) $request->query('type', 'product')));
        if (! in_array($type, ['product', 'category', 'supplier'], true)) {
            $type = 'product';
        }
        $exclude = strtolower(trim((string) $request->query('exclude', '')));
        $stripPrefix = static fn (string $val): string => strtolower(trim((string) preg_replace(
            '/\s+/',
            ' ',
            (string) preg_replace('/[^a-z0-9\s]/i', ' ', (string) preg_replace('/^e\.g\.\s*/i', '', $val))
        )));

        $existingNames = match ($type) {
            'category' => Category::query()->pluck('name')->all(),
            'supplier' => Supplier::query()->pluck('name')->all(),
            default => Product::query()->where('is_defect', false)->pluck('name')->all(),
        };

        $blockedLower = array_values(array_unique(array_filter(array_merge(
            array_map(static fn ($n) => $stripPrefix((string) $n), $existingNames),
            $exclude !== '' ? [$stripPrefix($exclude)] : []
        ))));

        $isDuplicate = static function (string $candidate) use ($blockedLower, $stripPrefix): bool {
            $clean = $stripPrefix($candidate);
            if ($clean === '') {
                return true;
            }
            foreach ($blockedLower as $existing) {
                if (
                    $clean === $existing
                    || (strlen($existing) >= 3 && str_contains($clean, $existing))
                    || (strlen($clean) >= 3 && str_contains($existing, $clean))
                ) {
                    return true;
                }
            }
            return false;
        };

        $avoidList = array_slice($blockedLower, 0, 25);
        $avoidLine = ! empty($avoidList)
            ? 'Do NOT use any of these already-existing names: ' . implode(', ', $avoidList) . '.'
            : '';

        if ($type === 'category') {
            $prompt = <<<PROMPT
Invent ONE realistic Philippine hardware store product category placeholder. {$avoidLine}

Return ONLY a JSON object with these exact string keys:
- "name": category name prefixed with "e.g. " (e.g. "e.g. Fasteners")
- "description": short list of items in this category prefixed with "e.g. " (e.g. "e.g. Nails, screws, bolts, anchors, and washers")

No explanations or extra keys.
PROMPT;
        } elseif ($type === 'supplier') {
            $prompt = <<<PROMPT
Invent ONE realistic Philippine hardware supplier placeholder. {$avoidLine}

Return ONLY a JSON object with these exact string keys:
- "name": hardware distributor/supplier name prefixed with "e.g. " (e.g. "e.g. Metro Steel & Hardware Supply")
- "email": realistic business email prefixed with "e.g. " (e.g. "e.g. sales@metrosteel.ph")
- "contact_person": realistic Filipino contact person name prefixed with "e.g. " (e.g. "e.g. Juan Dela Cruz")
- "phone": Philippine mobile number prefixed with "e.g. " (e.g. "e.g. 0917-123-4567")

No explanations or extra keys.
PROMPT;
        } else {
            $topics = [
                'hand tools', 'power tools', 'fasteners and nails', 'plumbing fittings',
                'electrical wires and switches', 'paints and brushes', 'building materials',
                'door hardware and locks', 'adhesives and tapes', 'abrasives and sandpaper',
            ];
            $topic = $topics[array_rand($topics)];

            $prompt = <<<PROMPT
Invent ONE realistic Philippine hardware store product example for a stock-receiving form placeholder.
Focus on category: {$topic}. {$avoidLine}

Return ONLY a JSON object with these exact string keys:
- "name": short product name without size, prefixed with "e.g. " (e.g. "e.g. Claw Hammer")
- "size": whole number size only, prefixed with "e.g. " (e.g. "e.g. 16")
- "quantity": realistic delivery quantity, prefixed with "e.g. " (e.g. "e.g. 24")
- "reorder": roughly half of quantity, prefixed with "e.g. " (e.g. "e.g. 10")
- "sku": matching 2-word code + size/unit, prefixed with "e.g. " (e.g. "e.g. CLA-HAM-16oz")
- "note": short receiving remark, prefixed with "e.g. " (e.g. "e.g. Received — DR #1042")

No explanations or extra keys.
PROMPT;
        }

        $services = [
            [
                'key'      => config('services.gemini.key'),
                'base_url' => config('services.gemini.base_url'),
                'models'   => config('services.gemini.models', []),
                'label'    => 'Gemini',
            ],
            [
                'key'      => config('services.ollama.key'),
                'base_url' => config('services.ollama.base_url'),
                'models'   => config('services.ollama.models', []),
                'label'    => 'Ollama',
            ],
        ];

        foreach ($services as $svc) {
            if (empty($svc['key']) || empty($svc['models'])) {
                continue;
            }
            $base = rtrim((string) $svc['base_url'], '/');
            $model = $svc['models'][0];

            try {
                $response = Http::withToken((string) $svc['key'])
                    ->acceptJson()
                    ->asJson()
                    ->timeout(6)
                    ->post("{$base}/chat/completions", [
                        'model' => $model,
                        'temperature' => 1.0,
                        'response_format' => ['type' => 'json_object'],
                        'messages' => [
                            ['role' => 'user', 'content' => $prompt],
                        ],
                    ]);

                if ($response->successful()) {
                    $content = (string) ($response->json('choices.0.message.content') ?? '');
                    $clean = preg_replace('/^```[a-zA-Z]*\s*|\s*```$/', '', trim($content)) ?? $content;
                    $decoded = json_decode($clean, true);
                    if (is_array($decoded) && ! empty($decoded['name']) && ! $isDuplicate((string) $decoded['name'])) {
                        if ($type === 'category' && ! empty($decoded['description'])) {
                            return response()->json([
                                'sample' => [
                                    'name'        => (string) $decoded['name'],
                                    'description' => (string) $decoded['description'],
                                ],
                                'provider' => $svc['label'],
                            ]);
                        }
                        if ($type === 'supplier' && ! empty($decoded['email'])) {
                            return response()->json([
                                'sample' => [
                                    'name'           => (string) $decoded['name'],
                                    'email'          => (string) $decoded['email'],
                                    'contact_person' => (string) ($decoded['contact_person'] ?? 'e.g. Juan Dela Cruz'),
                                    'phone'          => (string) ($decoded['phone'] ?? 'e.g. 0917-123-4567'),
                                ],
                                'provider' => $svc['label'],
                            ]);
                        }
                        if ($type === 'product' && ! empty($decoded['sku'])) {
                            return response()->json([
                                'sample' => [
                                    'name'     => (string) $decoded['name'],
                                    'size'     => (string) ($decoded['size'] ?? 'e.g. 2'),
                                    'quantity' => (string) ($decoded['quantity'] ?? 'e.g. 20'),
                                    'reorder'  => (string) ($decoded['reorder'] ?? 'e.g. 10'),
                                    'sku'      => (string) $decoded['sku'],
                                    'note'     => (string) ($decoded['note'] ?? 'e.g. Delivery receipt #1042'),
                                ],
                                'provider' => $svc['label'],
                            ]);
                        }
                    }
                }
            } catch (\Throwable $e) {
                Log::debug('Placeholder AI sample fallback: ' . $e->getMessage());
            }
        }

        if ($type === 'category') {
            $fallbacks = [
                ['name' => 'e.g. Fasteners', 'description' => 'e.g. Nails, screws, bolts, anchors, and washers'],
                ['name' => 'e.g. Hand Tools', 'description' => 'e.g. Hammers, screwdrivers, pliers, and measuring tapes'],
                ['name' => 'e.g. Power Tools', 'description' => 'e.g. Cordless drills, angle grinders, and circular saws'],
                ['name' => 'e.g. Plumbing', 'description' => 'e.g. PVC pipes, elbows, valves, and thread sealants'],
                ['name' => 'e.g. Electrical', 'description' => 'e.g. THHN wires, breakers, switches, and outlets'],
                ['name' => 'e.g. Paints & Coatings', 'description' => 'e.g. Latex paints, primers, rollers, and paint brushes'],
                ['name' => 'e.g. Building Materials', 'description' => 'e.g. Cement, plywood, lumber, and steel bars'],
            ];
        } elseif ($type === 'supplier') {
            $fallbacks = [
                ['name' => 'e.g. Metro Steel & Hardware Supply', 'email' => 'e.g. sales@metrosteel.ph', 'contact_person' => 'e.g. Juan Dela Cruz', 'phone' => 'e.g. 0917-123-4567'],
                ['name' => 'e.g. Pacific Paint & Coatings Co.', 'email' => 'e.g. orders@pacificpaint.ph', 'contact_person' => 'e.g. Maria Santos', 'phone' => 'e.g. 0918-445-8821'],
                ['name' => 'e.g. Luzon Electrical Distributors', 'email' => 'e.g. inquiry@luzonelectric.ph', 'contact_person' => 'e.g. Carlo Mendoza', 'phone' => 'e.g. 0919-772-3104'],
                ['name' => 'e.g. Prime Plumbing & Pipe Corp.', 'email' => 'e.g. supply@primepipe.ph', 'contact_person' => 'e.g. Ana Reyes', 'phone' => 'e.g. 0927-609-5518'],
                ['name' => 'e.g. Apex Power Tools Trading', 'email' => 'e.g. trade@apextools.ph', 'contact_person' => 'e.g. Mark Villanueva', 'phone' => 'e.g. 0915-883-2490'],
            ];
        } else {
            $fallbacks = [
                ['name' => 'e.g. Paint Brush', 'size' => 'e.g. 2', 'quantity' => 'e.g. 20', 'reorder' => 'e.g. 10', 'sku' => 'e.g. PAI-BRU-2in', 'note' => 'e.g. Received — DR #1041'],
                ['name' => 'e.g. Claw Hammer', 'size' => 'e.g. 16', 'quantity' => 'e.g. 24', 'reorder' => 'e.g. 12', 'sku' => 'e.g. CLA-HAM-16oz', 'note' => 'e.g. Supplier delivery — verified'],
                ['name' => 'e.g. PVC Pipe', 'size' => 'e.g. 3', 'quantity' => 'e.g. 30', 'reorder' => 'e.g. 15', 'sku' => 'e.g. PVC-PIP-3m', 'note' => 'e.g. Batch checked — DR #1088'],
                ['name' => 'e.g. Common Wire Nails', 'size' => 'e.g. 2', 'quantity' => 'e.g. 50', 'reorder' => 'e.g. 25', 'sku' => 'e.g. COM-WIR-2in', 'note' => 'e.g. Restock delivery'],
                ['name' => 'e.g. Latex Paint White', 'size' => 'e.g. 4', 'quantity' => 'e.g. 12', 'reorder' => 'e.g. 6', 'sku' => 'e.g. LAT-PAI-4L', 'note' => 'e.g. Sealed cans — DR #1102'],
                ['name' => 'e.g. THHN Wire', 'size' => 'e.g. 12', 'quantity' => 'e.g. 100', 'reorder' => 'e.g. 40', 'sku' => 'e.g. THH-WIR-12AWG', 'note' => 'e.g. Electrical supplier drop-off'],
                ['name' => 'e.g. Cordless Drill', 'size' => 'e.g. 18', 'quantity' => 'e.g. 8', 'reorder' => 'e.g. 4', 'sku' => 'e.g. COR-DRI-18V', 'note' => 'e.g. Warranty sealed'],
                ['name' => 'e.g. Portland Cement', 'size' => 'e.g. 40', 'quantity' => 'e.g. 45', 'reorder' => 'e.g. 20', 'sku' => 'e.g. POR-CEM-40kg', 'note' => 'e.g. Warehouse delivery'],
            ];
        }

        $candidates = array_values(array_filter(
            $fallbacks,
            fn (array $item) => ! $isDuplicate($item['name'])
        ));
        $pick = ($candidates ?: $fallbacks)[array_rand($candidates ?: $fallbacks)];

        return response()->json([
            'sample' => $pick,
            'provider' => 'local',
        ]);
    }

    /**
     * AI-powered hardware product name autocomplete suggestions (independent of
     * existing store inventory). Cached for 24 hours per normalized query so
     * repeated lookups never consume extra API quota.
     */
    public function suggestNames(Request $request): JsonResponse
    {
        $user = $request->user();
        if (! $user) {
            return response()->json(['message' => 'Authentication required.'], 401);
        }

        $validated = $request->validate([
            'query' => ['required', 'string', 'min:2', 'max:40', 'regex:/^[\pL\pN\s\.\-\(\)\/,&#+x"\'°]+$/u'],
        ]);

        $rawQuery = trim($validated['query']);
        $normQuery = strtolower(preg_replace('/\s+/', ' ', $rawQuery));

        // Reject obvious non-hardware gibberish before spending any AI call.
        $letters = preg_replace('/[^a-z]/', '', $normQuery);
        if (strlen($letters) < 2) {
            return response()->json(['items' => [], 'cached' => false]);
        }

        $cacheKey = 'inventory:suggest-names:v1:' . md5($normQuery);
        $cached = Cache::get($cacheKey);
        if (is_array($cached) && ! empty($cached)) {
            return response()->json(['items' => $cached, 'cached' => true]);
        }

        $allowedUnits = [
            'piece', 'inch', 'millimeter', 'centimeter', 'meter', 'foot',
            'kilogram', 'gram', 'ounce', 'liter', 'milliliter', 'gallon',
            'volt', 'watt', 'gauge', 'box', 'sack', 'bag', 'pack', 'set',
            'roll', 'bundle', 'can', 'bottle', 'tube', 'sheet',
        ];
        $storeCategories = Category::query()->orderBy('name')->pluck('name')->all();
        $catHint = ! empty($storeCategories)
            ? 'Prefer one of these store categories when applicable: ' . implode(', ', $storeCategories) . '.'
            : 'Use a standard hardware store category (e.g. Fasteners, Paints & Coatings, Hand Tools, Power Tools, Plumbing, Electrical, Building Materials).';

        $prompt = "The user is typing \"{$rawQuery}\" into a Philippine hardware store's Receive New Stock product name field.\n"
            . "Return 5 real-world, distinct hardware/construction product names that match or complete \"{$rawQuery}\".\n"
            . "Rules:\n"
            . "- Product name MUST be a clean base product name ONLY (max 40 chars). NEVER include sizes, numbers with units, or packaging dimensions (e.g. say \"Common Wire Nail\", NOT \"Common Wire Nail 2in\"; say \"Latex Paint White\", NOT \"Latex Paint White 4L\").\n"
            . "- Only return real hardware, construction, electrical, plumbing, paint, tool, or fastener products. If \"{$rawQuery}\" is clearly unrelated to hardware (e.g. food, clothes, gadgets), return an empty items array.\n"
            . "- {$catHint}\n"
            . "- unit must be one of: " . implode(', ', $allowedUnits) . ".\n"
            . "Respond strictly as JSON: {\"items\": [{\"name\": \"...\", \"category\": \"...\", \"unit\": \"...\", \"reorder\": 10}]}";

        $apiKey = (string) config('services.gemini.key', '');
        $base = rtrim((string) config('services.gemini.base_url', ''), '/');
        $models = config('services.gemini.models', []);
        if (is_string($models)) {
            $models = array_values(array_filter(array_map('trim', explode(',', $models))));
        }

        $items = [];
        if ($apiKey !== '' && $base !== '' && ! empty($models)) {
            foreach ($models as $model) {
                try {
                    $response = Http::withToken($apiKey)
                        ->timeout(8)
                        ->acceptJson()
                        ->post("{$base}/chat/completions", [
                            'model' => $model,
                            'temperature' => 0.2,
                            'max_tokens' => 350,
                            'response_format' => ['type' => 'json_object'],
                            'messages' => [
                                ['role' => 'system', 'content' => 'You are a Philippine hardware store catalog assistant. Return strict JSON only.'],
                                ['role' => 'user', 'content' => $prompt],
                            ],
                        ]);

                    if (! $response->successful()) {
                        continue;
                    }

                    $content = (string) data_get($response->json(), 'choices.0.message.content', '');
                    $content = trim(preg_replace('/^```(?:json)?\s*|\s*```$/m', '', $content));
                    $decoded = json_decode($content, true);
                    $rawItems = is_array($decoded['items'] ?? null) ? $decoded['items'] : [];

                    $seen = [];
                    foreach ($rawItems as $entry) {
                        if (! is_array($entry)) {
                            continue;
                        }
                        $name = trim((string) ($entry['name'] ?? ''));
                        // Strip any accidental trailing size+unit token (e.g. "2in", "4L", "40kg").
                        $name = trim((string) preg_replace('/\s+(?:\d+\s+)?\d+(?:\s*\/\s*\d+|\.\d+)?\s*(?:in|mm|cm|m|ft|kg|g|oz|ml|l|gal|v|w|awg|pc|pcs|bx|sck|bag|pk|set|rl|bdl|can|btl|tb|sht)\b\.?$/i', '', $name));
                        if ($name === '' || mb_strlen($name) > 40) {
                            continue;
                        }
                        $key = strtolower($name);
                        if (isset($seen[$key])) {
                            continue;
                        }
                        $seen[$key] = true;

                        $unit = strtolower(trim((string) ($entry['unit'] ?? 'piece')));
                        if (! in_array($unit, $allowedUnits, true)) {
                            $unit = 'piece';
                        }
                        $category = trim((string) ($entry['category'] ?? 'Hardware'));
                        $reorder = max(1, min(200, (int) ($entry['reorder'] ?? 10)));

                        $items[] = [
                            'baseName' => $name,
                            'category' => $category !== '' ? $category : 'Hardware',
                            'unit' => $unit,
                            'reorder' => $reorder,
                        ];
                        if (count($items) >= 5) {
                            break;
                        }
                    }

                    break;
                } catch (\Throwable $e) {
                    Log::debug("AI name suggest fallback ({$model}): " . $e->getMessage());
                }
            }
        }

        if (! empty($items)) {
            Cache::put($cacheKey, $items, now()->addHours(24));
        }

        return response()->json([
            'items' => $items,
            'cached' => false,
        ]);
    }
}
