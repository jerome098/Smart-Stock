<?php

namespace App\Http\Controllers;

use App\Models\Category;
use App\Models\DefectivePurchaseOrder;
use App\Models\Product;
use App\Models\StockAdjustment;
use App\Models\StockIn;
use App\Models\Supplier;
use App\Services\ActivityLogger;
use App\Services\BrevoMailer;
use App\Services\CapacityLimitService;
use App\Services\DefectStockRouter;
use App\Services\HardwareValidator;
use App\Services\SkuGenerator;
use Illuminate\Http\JsonResponse;
use Illuminate\Http\Request;
use Illuminate\Support\Facades\Auth;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Schema;
use Illuminate\Validation\Rule;
use Illuminate\Validation\ValidationException;

class InventoryController extends Controller
{
    /**
     * Generate a unique SKU for a product created on the fly from the
     * Receive Stock modal: a short English-derived prefix plus a sequential
     * zero-padded number (e.g. "Trigon Paint 1L" -> "TRI-001"). The full name
     * stays editable on the Products page.
     *
     * The prefix comes from the ENGLISH form of the name, so a Filipino entry
     * still yields a readable code: "Pako" -> "NAI-001", not "PAK-...".
     */
    protected function generateSku(string $name): string
    {
        return SkuGenerator::next($name);
    }

    protected function resolveCategoryId(?string $categoryName): ?int
    {
        $name = trim((string) $categoryName);
        if ($name === '' || strcasecmp($name, 'Uncategorized') === 0) {
            return null;
        }

        return Category::whereRaw('LOWER(TRIM(name)) = LOWER(TRIM(?))', [$name])->value('id');
    }

    /**
     * Route defective/damaged units into the product's dedicated `-DEF` row so
     * they automatically appear under the Defect Items tab without inflating
     * active sellable stock.
     */
    protected function upsertDefectProduct(
        \App\Models\User $user,
        Product $product,
        int $defectQty,
        ?int $supplierId = null,
        ?string $unitOfMeasure = null,
        ?string $note = null
    ): Product {
        return DefectStockRouter::route($user, $product, $defectQty, $supplierId, $unitOfMeasure, $note);
    }

    /**
     * SS-88: Store a newly received stock-in transaction.
     * Validates input, checks ownership, performs atomic stock update,
     * sorts defective units into Defect Items, and logs the receiving audit trail.
     */
    public function storeStockIn(Request $request): JsonResponse
    {
        $user = $this->currentUser();
        if (! $user) {
            return response()->json(['message' => 'Authentication required.'], 401);
        }

        if (! $request->filled('product_id')) {
            if ($limitResp = CapacityLimitService::limitExceededResponse('products')) {
                return $limitResp;
            }
        }

        $validated = $request->validate([
            'product_id' => ['nullable', 'integer', 'min:1'],
            'new_product_name' => ['nullable', 'string', 'max:255', 'regex:/^[\p{L}\p{N} &\-\/\(\)\.,\'\+"#]+$/u'],
            'product_name' => ['nullable', 'string', 'max:255', 'regex:/^[\p{L}\p{N} &\-\/\(\)\.,\'\+"#]+$/u'],
            'custom_sku' => ['nullable', 'string', 'max:50', 'regex:/^[A-Za-z0-9\-_]+$/'],
            'custom_category' => ['nullable', 'string', 'max:100', 'regex:/^[\p{L}\p{N} &\-\/\(\)\.,\']+$/u'],
            'supplier_id' => ['nullable', 'integer', 'exists:suppliers,id'],
            'current_stock' => ['nullable', 'integer', 'min:0'],
            'reorder_threshold' => ['nullable', 'integer', 'min:0'],
            'quantity_received' => ['required', 'integer', 'min:1'],
            'defect_quantity' => ['nullable', 'integer', 'min:0'],
            'restock_if_exists' => ['nullable', 'boolean'],
            'unit_of_measure' => ['nullable', 'string', 'max:20', 'regex:/^[A-Za-z0-9 \-\/]+$/'],
            'po_number' => ['nullable', 'string', 'max:50', 'regex:/^[A-Za-z0-9\-\/]+$/'],
            'note' => ['nullable', 'string', 'max:255', 'regex:/^[\p{L}\p{N}\s&\-\/\(\)\.,\':;+"]+$/u'],
        ], [
            'new_product_name.regex' => 'Product name contains disallowed special characters.',
            'product_name.regex' => 'Product name contains disallowed special characters.',
            'custom_sku.regex' => 'SKU may only contain letters, numbers, hyphens, and underscores.',
            'custom_category.regex' => 'Category name contains disallowed special characters.',
            'unit_of_measure.regex' => 'Unit of measure contains disallowed special characters.',
            'po_number.regex' => 'PO number may only contain letters, numbers, hyphens, and slashes.',
            'note.regex' => 'Note contains disallowed special characters.',
        ]);
        $validated['supplier_id'] = $validated['supplier_id'] ?? null;
        $validated['po_number'] = trim((string) ($validated['po_number'] ?? '')) ?: null;
        $validated['note'] = $validated['note'] ?? null;

        $totalQuantity = (int) $validated['quantity_received'];
        $defectQuantity = (int) ($validated['defect_quantity'] ?? 0);
        if ($defectQuantity > $totalQuantity) {
            throw ValidationException::withMessages([
                'defect_quantity' => 'Defect quantity cannot exceed quantity received.',
            ]);
        }
        $goodQuantity = $totalQuantity - $defectQuantity;

        $newProductName = trim((string) ($validated['new_product_name'] ?? ''));
        $hasProductId = ! empty($validated['product_id']);
        if (! $hasProductId && $newProductName === '') {
            return response()->json([
                'message' => 'Select an existing product or specify a new product name.',
            ], 422);
        }

        // If the admin chose or typed an existing non-defect product in Receive New Stock,
        // automatically switch to restocking that existing catalogue entry.
        if (! $hasProductId && $request->boolean('restock_if_exists')) {
            $existingByName = Product::where('is_defect', false)
                ->whereRaw('LOWER(TRIM(name)) = ?', [strtolower($newProductName)])
                ->first();
            if ($existingByName) {
                $validated['product_id'] = $existingByName->id;
                $hasProductId = true;
                // Avoid flagging the product's own SKU as a duplicate when auto-matched.
                if (strcasecmp(trim((string) ($validated['custom_sku'] ?? '')), (string) $existingByName->sku) === 0) {
                    $validated['custom_sku'] = '';
                }
            }
        }

        // Block non-hardware items when creating a brand-new product on receive.
        if (! $hasProductId) {
            $hwCheck = HardwareValidator::analyze($newProductName);
            if (! $hwCheck['is_hardware']) {
                throw ValidationException::withMessages([
                    'new_product_name' => $hwCheck['rejection_reason']
                        ?? 'Only hardware equipment and construction supplies are allowed.',
                ]);
            }
        }

        // A hand-typed SKU must be free before we start the transaction;
        // otherwise the unique constraint would abort the whole receive.
        $customSku = trim((string) ($validated['custom_sku'] ?? ''));
        if ($customSku !== '') {
            $skuQuery = Product::where('sku', $customSku);
            if ($hasProductId) {
                // Editing an existing product: its own code is not a conflict.
                $skuQuery->where('id', '!=', $validated['product_id']);
            }
            if ($skuQuery->exists()) {
                return response()->json([
                    'message' => "SKU \"{$customSku}\" is already in use. Please choose another.",
                ], 422);
            }
        }

        $transactionProduct = null;
        $defectProduct = null;
        $defectAdjustment = null;
        $newProductCreated = false;
        $unitOfMeasure = 'piece';
        $piecesPerReceivingUnit = 0;
        $pieceDelta = 0;
        $defectPieceDelta = 0;
        $stockBefore = 0;
        $stockAfter = 0;
        $stockIn = null;
        $defectivePo = null;

        DB::transaction(function () use (
            $user,
            $validated,
            $newProductName,
            $hasProductId,
            $customSku,
            $goodQuantity,
            $defectQuantity,
            &$transactionProduct,
            &$defectProduct,
            &$defectAdjustment,
            &$newProductCreated,
            &$unitOfMeasure,
            &$piecesPerReceivingUnit,
            &$pieceDelta,
            &$defectPieceDelta,
            &$stockBefore,
            &$stockAfter,
            &$stockIn,
            &$defectivePo
        ) {
            if ($hasProductId) {
                $query = Product::where('id', $validated['product_id']);

                // SQLite does not support lockForUpdate; the transaction plus
                // incremental update still serializes stock mutations safely.
                if (DB::connection()->getDriverName() !== 'sqlite') {
                    $query = $query->lockForUpdate();
                }

                $product = $query->first();
                if (! $product) {
                    return;
                }

                // The Receive modal lets the admin correct the product name and
                // SKU while recording a delivery — apply those edits here so a
                // typed value is never silently discarded. Receiving does NOT
                // log a "Edited product" audit row: the delivery is logged once
                // as a stock-received entry (Stock Inventory feed).
                $typedName = trim((string) ($validated['product_name'] ?? ''));

                if ($typedName !== '' && $typedName !== $product->name) {
                    $product->name = $typedName;
                }
                // SKU is immutable once the product exists (panel recommendation).
                if (array_key_exists('current_stock', $validated) && $validated['current_stock'] !== null) {
                    $editedOnHand = (int) $validated['current_stock'];
                    if ($editedOnHand !== (int) $product->current_stock) {
                        $product->current_stock = $editedOnHand;
                    }
                }
                if (array_key_exists('reorder_threshold', $validated) && $validated['reorder_threshold'] !== null) {
                    $editedReorder = (int) $validated['reorder_threshold'];
                    if ($editedReorder !== (int) $product->reorder_threshold) {
                        $product->reorder_threshold = $editedReorder;
                    }
                }
                $editedCategory = trim((string) ($validated['custom_category'] ?? ''));
                if ($editedCategory !== '' && $editedCategory !== (string) $product->category) {
                    $product->category = $editedCategory;
                    $product->category_id = $this->resolveCategoryId($editedCategory);
                }
                $editedUnit = trim((string) ($validated['unit_of_measure'] ?? ''));
                if ($editedUnit !== '' && $editedUnit !== (string) $product->receiving_unit) {
                    $product->receiving_unit = $editedUnit;
                }
                if ($product->isDirty()) {
                    $product->save();
                }
            } else {
                $catName = trim((string) ($validated['custom_category'] ?? '')) ?: 'Uncategorized';
                $dupErrors = [];
                $dupName = Product::where('is_defect', false)
                    ->whereRaw('LOWER(TRIM(name)) = ?', [strtolower(trim($newProductName))])
                    ->exists();
                if ($dupName) {
                    $dupErrors['new_product_name'] = 'A product with this name already exists.';
                }
                $resolvedSku = $customSku !== '' ? strtoupper(trim($customSku)) : $this->generateSku($newProductName);
                if (Product::whereRaw('LOWER(TRIM(sku)) = ?', [strtolower($resolvedSku)])->exists()) {
                    $dupErrors['custom_sku'] = "SKU \"{$resolvedSku}\" is already in use.";
                }
                if (! empty($dupErrors)) {
                    throw ValidationException::withMessages($dupErrors);
                }

                $product = Product::create([
                    'name' => $newProductName,
                    'sku' => $resolvedSku,
                    'category' => $catName,
                    'category_id' => $this->resolveCategoryId($catName),
                    'price' => 0,
                    'current_stock' => 0,
                    'reorder_threshold' => (int) ($validated['reorder_threshold'] ?? 0),
                    'user_id' => $user->id,
                    'is_active' => true,
                    'is_listed' => true,
                    'receiving_unit' => trim((string) ($validated['unit_of_measure'] ?? '')) ?: 'piece',
                    'pieces_per_receiving_unit' => 1,
                ]);
                $newProductCreated = true;
            }

            $transactionProduct = $product;

            $productUnit = trim((string) ($product->receiving_unit ?: '')) ?: 'piece';
            $requestedUnit = trim((string) ($validated['unit_of_measure'] ?? ''));
            $unitOfMeasure = $requestedUnit !== '' ? $requestedUnit : $productUnit;

            $piecesPerReceivingUnit = max(1, (int) ($product->pieces_per_receiving_unit ?: 1));
            $pieceDelta = $goodQuantity * $piecesPerReceivingUnit;
            $defectPieceDelta = $defectQuantity * $piecesPerReceivingUnit;
            $stockBefore = (int) $product->current_stock;
            $stockAfter = $stockBefore + $pieceDelta;

            if ($pieceDelta > 0) {
                $updatedRows = Product::where('id', $product->id)
                    ->increment('current_stock', $pieceDelta);

                if ($updatedRows !== 1) {
                    throw new \RuntimeException('Unable to update product stock.');
                }
            }

            $mainNote = $validated['note'];
            if ($defectQuantity > 0) {
                $suffix = "Sorted {$defectQuantity} defect item(s) to Defect Items";
                $mainNote = $mainNote ? "{$mainNote} — {$suffix}" : $suffix;
            }

            $stockIn = StockIn::create([
                'product_id' => $product->id,
                'user_id' => $user->id,
                'supplier_id' => $validated['supplier_id'],
                'po_number' => $validated['po_number'],
                'quantity_received' => $goodQuantity,
                'unit_of_measure' => $unitOfMeasure,
                'unit_conversion' => $piecesPerReceivingUnit,
                'piece_delta' => $pieceDelta,
                'stock_before' => $stockBefore,
                'stock_after' => $stockAfter,
                'note' => $mainNote,
            ]);

            if ($defectPieceDelta > 0) {
                $defectNote = $validated['note']
                    ? "Defect sorted on receive: {$validated['note']}"
                    : "Defect items sorted on receive from {$product->sku}";

                $defectProduct = $this->upsertDefectProduct(
                    $user,
                    $product,
                    $defectPieceDelta,
                    $validated['supplier_id'],
                    $unitOfMeasure,
                    $defectNote
                );

                $defectAdjustment = StockAdjustment::create([
                    'product_id' => $product->id,
                    'user_id' => $user->id,
                    'reason' => 'damaged',
                    'reason_note' => $defectNote,
                    'delta' => -$defectPieceDelta,
                    'stock_before' => $stockAfter + $defectPieceDelta,
                    'stock_after' => $stockAfter,
                ]);

                if (Schema::hasTable('defective_purchase_orders')) {
                    $poNumber = $this->generateUniqueDefectivePoNumber($validated['po_number']);
                    $defectivePo = DefectivePurchaseOrder::create([
                        'po_number' => $poNumber,
                        'product_id' => $product->id,
                        'defect_product_id' => $defectProduct?->id,
                        'supplier_id' => $validated['supplier_id'],
                        'stock_in_id' => $stockIn->id,
                        'user_id' => $user->id,
                        'defect_quantity' => $defectPieceDelta,
                        'unit_of_measure' => $unitOfMeasure,
                        'status' => 'pending_return',
                        'note' => $defectNote,
                    ]);
                }
            }
        });

        if (! $transactionProduct) {
            return response()->json(['message' => 'Product not found or access denied.'], 404);
        }

        ActivityLogger::safe(function () use ($user, $stockIn, $defectAdjustment, $transactionProduct, $newProductCreated, $goodQuantity) {
            if ($newProductCreated) {
                ActivityLogger::productCreated($user, $transactionProduct);
            }
            if ($stockIn && ($goodQuantity > 0 || ! $defectAdjustment)) {
                ActivityLogger::stockReceived($user, $stockIn, $transactionProduct);
            }
            if ($defectAdjustment) {
                ActivityLogger::stockAdjusted($user, $defectAdjustment, $transactionProduct);
            }
        });

        $updatedProduct = Product::where('id', $transactionProduct->id)->first();

        $baseMessage = $newProductCreated
            ? 'New product created and stock received successfully'
            : 'Stock received successfully';
        if ($defectQuantity > 0) {
            $baseMessage = $goodQuantity > 0
                ? "{$baseMessage} ({$goodQuantity} good active, {$defectQuantity} sorted to Defect Items)"
                : "Defect batch recorded ({$defectQuantity} sorted to Defect Items)";
        }

        return response()->json([
            'message' => $baseMessage,
            'stock_in' => [
                'product_id' => $transactionProduct->id,
                'product_name' => $transactionProduct->name,
                'quantity_received' => $totalQuantity,
                'good_quantity' => $goodQuantity,
                'defect_quantity' => $defectQuantity,
                'unit_of_measure' => $unitOfMeasure,
                'unit_conversion' => $piecesPerReceivingUnit,
                'piece_delta' => $pieceDelta,
                'defect_piece_delta' => $defectPieceDelta,
                'stock_before' => $stockBefore,
                'stock_after' => $stockAfter,
                'supplier_id' => $validated['supplier_id'],
                'po_number' => $validated['po_number'],
                'reference_id' => $stockIn->reference_id,
                'note' => $validated['note'],
            ],
            'product' => $updatedProduct,
            'defect_product' => $defectProduct,
            'defective_po' => $defectivePo,
        ], 201);
    }

    /**
     * Resolve the authenticated user used for ownership checks.
     */
    protected function currentUser(): ?\App\Models\User
    {
        return Auth::user();
    }

    /**
     * Store a newly created product.
     */
    public function store(Request $request): JsonResponse
    {
        $user = $this->currentUser();
        if (! $user) {
            return response()->json(['message' => 'Authentication required.'], 401);
        }

        if ($limitResp = CapacityLimitService::limitExceededResponse('products')) {
            return $limitResp;
        }

        $validated = $request->validate([
            'name' => ['required', 'string', 'max:255', 'regex:/^[\p{L}\p{N} &\-\/\(\)\.,\'\+"#]+$/u'],
            'sku' => ['nullable', 'string', 'max:50', 'regex:/^[A-Za-z0-9\-_]+$/', Rule::unique('products', 'sku')],
            'category' => ['nullable', 'string', 'max:100', 'regex:/^[\p{L}\p{N} &\-\/\(\)\.,\']+$/u'],
            'price' => 'required|numeric|min:0',
            'current_stock' => 'required|integer|min:0',
            'reorder_threshold' => 'required|integer|min:0',
            'receiving_unit' => ['nullable', 'string', 'max:20', 'regex:/^[A-Za-z0-9 \-\/]+$/'],
        ], [
            'name.regex' => 'Product name contains disallowed special characters.',
            'sku.regex' => 'SKU may only contain letters, numbers, hyphens, and underscores.',
            'category.regex' => 'Category name contains disallowed special characters.',
            'receiving_unit.regex' => 'Receiving unit contains disallowed special characters.',
        ]);

        // A blank SKU gets a document-style code (e.g. "EXA-001") so items never
        // land in the catalogue without a proper item number.
        $validated['sku'] = trim((string) ($validated['sku'] ?? '')) !== ''
            ? strtoupper(trim($validated['sku']))
            : $this->generateSku($validated['name']);

        $dupErrors = [];
        if (Product::where('is_defect', false)->whereRaw('LOWER(TRIM(name)) = ?', [strtolower(trim($validated['name']))])->exists()) {
            $dupErrors['name'] = 'A product with this name already exists.';
        }
        if (Product::whereRaw('LOWER(TRIM(sku)) = ?', [strtolower(trim($validated['sku']))])->exists()) {
            $dupErrors['sku'] = 'A product with this SKU already exists.';
        }
        if (! empty($dupErrors)) {
            throw ValidationException::withMessages($dupErrors);
        }

        // user_id is kept purely as a "created by" audit trail; the catalogue
        // itself is shared store-wide across every account.
        $validated['user_id'] = $user->id;
        $product = Product::create($validated);

        ActivityLogger::safe(fn () => ActivityLogger::productCreated($user, $product));

        return response()->json(['message' => 'Product added successfully', 'product' => $product], 201);
    }

    /**
     * Update an existing product.
     */
    public function update(Request $request, Product $product): JsonResponse
    {
        if (! $this->currentUser()) {
            return response()->json(['message' => 'Authentication required.'], 401);
        }

        $validated = $request->validate([
            'name' => ['sometimes', 'string', 'max:255', 'regex:/^[\p{L}\p{N} &\-\/\(\)\.,\'\+"#]+$/u'],
            'category' => ['sometimes', 'nullable', 'string', 'max:100', 'regex:/^[\p{L}\p{N} &\-\/\(\)\.,\']+$/u'],
            'price' => 'sometimes|numeric|min:0',
            'current_stock' => 'sometimes|integer|min:0',
            'reorder_threshold' => 'sometimes|integer|min:0',
            'receiving_unit' => ['sometimes', 'nullable', 'string', 'max:20', 'regex:/^[A-Za-z0-9 \-\/]+$/'],
        ], [
            'name.regex' => 'Product name contains disallowed special characters.',
            'category.regex' => 'Category name contains disallowed special characters.',
            'receiving_unit.regex' => 'Receiving unit contains disallowed special characters.',
        ]);

        $product->update($validated);

        return response()->json(['message' => 'Product updated successfully', 'product' => $product->fresh()]);
    }

    /**
     * SS-84/SS-85: Update a product by ID using a SQL UPDATE query.
     *
     * Accepts the product ID and the fields to update, validates the input,
     * and executes a database update for the selected product.
     */
    public function updateProduct(Request $request): JsonResponse
    {
        $user = $this->currentUser();
        if (! $user) {
            return response()->json(['message' => 'Authentication required.'], 401);
        }

        $publishing = $request->boolean('is_listed');

        $validated = $request->validate([
            'id' => ['required', 'integer'],
            'name' => ['required', 'string', 'max:255', 'regex:/^[\p{L}\p{N} &\-\/\(\)\.,\'\+"#]+$/u'],
            'category' => $publishing ? ['required', 'string', 'max:100', 'regex:/^[\p{L}\p{N} &\-\/\(\)\.,\']+$/u'] : ['nullable', 'string', 'max:100', 'regex:/^[\p{L}\p{N} &\-\/\(\)\.,\']+$/u'],
            'price' => $publishing ? 'required|numeric|gt:0' : 'required|numeric|min:0',
            'current_stock' => 'required|integer|min:0',
            'reorder_threshold' => 'required|integer|min:0',
            'receiving_unit' => $publishing ? ['required', 'string', 'max:20', 'regex:/^[A-Za-z0-9 \-\/]+$/'] : ['nullable', 'string', 'max:20', 'regex:/^[A-Za-z0-9 \-\/]+$/'],
            'supplier_id' => ['nullable', 'integer', 'exists:suppliers,id'],
            'is_listed' => ['sometimes', 'boolean'],
        ], [
            'name.regex' => 'Product name contains disallowed special characters.',
            'category.regex' => 'Category name contains disallowed special characters.',
            'receiving_unit.regex' => 'Receiving unit contains disallowed special characters.',
        ]);

        $product = Product::find($validated['id']);

        if (! $product) {
            return response()->json(['message' => 'Product not found.'], 404);
        }

        $dupErrors = [];
        if (! $product->is_defect && Product::where('id', '!=', $product->id)->where('is_defect', false)->whereRaw('LOWER(TRIM(name)) = ?', [strtolower(trim($validated['name']))])->exists()) {
            $dupErrors['name'] = 'A product with this name already exists.';
        }
        if (! empty($dupErrors)) {
            throw ValidationException::withMessages($dupErrors);
        }

        $wasUnlisted = ! $product->is_listed;

        // SS-85: Execute SQL UPDATE query for the selected product ID.
        $updateData = collect($validated)
            ->except(['id', 'supplier_id'])
            ->filter(fn ($value) => $value !== null)
            ->toArray();

        if (array_key_exists('category', $validated)) {
            $updateData['category_id'] = $this->resolveCategoryId($validated['category']);
        }

        // Snapshot the editable fields BEFORE the update so the activity feed
        // can describe exactly what changed (e.g. a rename or price change).
        $before = $product->only([
            'name', 'sku', 'category', 'price', 'receiving_unit', 'reorder_threshold',
        ]);

        $updatedRows = Product::where('id', $product->id)->update($updateData);

        if ($request->has('supplier_id')) {
            $supplierId = $validated['supplier_id'] ?? null;
            $latestStockIn = StockIn::where('product_id', $product->id)
                ->orderByDesc('created_at')
                ->orderByDesc('id')
                ->first();

            if ($latestStockIn) {
                $latestStockIn->update(['supplier_id' => $supplierId]);
            } elseif ($supplierId !== null) {
                StockIn::create([
                    'product_id' => $product->id,
                    'user_id' => $user->id,
                    'supplier_id' => $supplierId,
                    'quantity_received' => 0,
                    'unit_of_measure' => $validated['receiving_unit'] ?? $product->receiving_unit ?? 'piece',
                    'unit_conversion' => 1,
                    'piece_delta' => 0,
                    'stock_before' => (int) ($validated['current_stock'] ?? $product->current_stock),
                    'stock_after' => (int) ($validated['current_stock'] ?? $product->current_stock),
                    'note' => 'Supplier assigned',
                ]);
            }
        }

        $fresh = $product->fresh();
        if ($wasUnlisted && $fresh->is_listed) {
            ActivityLogger::safe(fn () => ActivityLogger::productCreated($user, $fresh));
        } else {
            ActivityLogger::safe(fn () => ActivityLogger::productUpdated($user, $fresh, $before));
        }

        return response()->json([
            'message' => ($wasUnlisted && $fresh->is_listed)
                ? 'Product added to Product List.'
                : 'Product updated successfully',
            'product' => $fresh,
            'updated_rows' => $updatedRows,
        ]);
    }

    /**
     * Defect Items: number of damaged stock adjustments recorded.
     *
     * A "defect item" is any stock_adjustments row logged with reason
     * 'damaged' (see adjustStock). Surfaced as a summary stat on the
     * Products page alongside the stock counts.
     */
    public function defectCount(): JsonResponse
    {
        $user = $this->currentUser();
        if (! $user) {
            return response()->json(['message' => 'Authentication required.'], 401);
        }

        $count = StockAdjustment::where('reason', 'damaged')->count();

        return response()->json(['defect_count' => $count]);
    }

    /**
     * Get products with low stock.
     */
    public function getAlerts(): JsonResponse
    {
        $user = $this->currentUser();
        if (! $user) {
            return response()->json([], 401);
        }

        $lowStockProducts = Product::where('is_active', true)
            ->whereColumn('current_stock', '<=', 'reorder_threshold')
            ->addSelect([
                'last_received_at' => function ($query) {
                    $query->select('stock_ins.created_at')
                        ->from('stock_ins')
                        ->whereColumn('stock_ins.product_id', 'products.id')
                        ->orderByDesc('stock_ins.created_at')
                        ->limit(1);
                },
                'last_adjusted_at' => function ($query) {
                    $query->select('stock_adjustments.created_at')
                        ->from('stock_adjustments')
                        ->whereColumn('stock_adjustments.product_id', 'products.id')
                        ->orderByDesc('stock_adjustments.created_at')
                        ->limit(1);
                }
            ])
            ->get();

        return response()->json($lowStockProducts);
    }
/**
 * Get all products for the Admin inventory master list.
 *
 * BRD (Inventory Management): the Admin must be able to see — and bring back —
 * discontinued items, so deactivated products are included here and flagged via
 * the `is_active` flag. Staff never reach this endpoint; the POS uses
 * /api/pos/products, which filters them out.
 */
public function getProducts(Request $request): JsonResponse
{
    $user = $this->currentUser();
    if (! $user) {
        return response()->json([], 401);
    }

    // ?include_inactive=0 lets a caller narrow the list back to active items.
    $products = Product::query()
        ->when(! $request->boolean('include_inactive', true),
            fn ($q) => $q->where('is_active', true))
        ->addSelect([
            'last_supplier_id' => function ($query) {
                $query->select('stock_ins.supplier_id')
                    ->from('stock_ins')
                    ->whereColumn('stock_ins.product_id', 'products.id')
                    ->orderByDesc('stock_ins.created_at')
                    ->orderByDesc('stock_ins.id')
                    ->limit(1);
            },
            'last_supplier_name' => function ($query) {
                $query->select('suppliers.name')
                    ->from('stock_ins')
                    ->leftJoin('suppliers', 'stock_ins.supplier_id', '=', 'suppliers.id')
                    ->whereColumn('stock_ins.product_id', 'products.id')
                    ->orderByDesc('stock_ins.created_at')
                    ->orderByDesc('stock_ins.id')
                    ->limit(1);
            },
            'last_supplier_active' => function ($query) {
                $query->select('suppliers.is_active')
                    ->from('stock_ins')
                    ->leftJoin('suppliers', 'stock_ins.supplier_id', '=', 'suppliers.id')
                    ->whereColumn('stock_ins.product_id', 'products.id')
                    ->orderByDesc('stock_ins.created_at')
                    ->orderByDesc('stock_ins.id')
                    ->limit(1);
            },
            'last_received_at' => function ($query) {
                $query->select('stock_ins.created_at')
                    ->from('stock_ins')
                    ->whereColumn('stock_ins.product_id', 'products.id')
                    ->orderByDesc('stock_ins.created_at')
                    ->orderByDesc('stock_ins.id')
                    ->limit(1);
            },
            'last_received_qty' => function ($query) {
                $query->select('stock_ins.quantity_received')
                    ->from('stock_ins')
                    ->whereColumn('stock_ins.product_id', 'products.id')
                    ->orderByDesc('stock_ins.created_at')
                    ->orderByDesc('stock_ins.id')
                    ->limit(1);
            },
            'last_received_by' => function ($query) {
                $query->select('users.name')
                    ->from('stock_ins')
                    ->leftJoin('users', 'stock_ins.user_id', '=', 'users.id')
                    ->whereColumn('stock_ins.product_id', 'products.id')
                    ->orderByDesc('stock_ins.created_at')
                    ->orderByDesc('stock_ins.id')
                    ->limit(1);
            },
            'last_stock_in_note' => function ($query) {
                $query->select('stock_ins.note')
                    ->from('stock_ins')
                    ->whereColumn('stock_ins.product_id', 'products.id')
                    ->orderByDesc('stock_ins.created_at')
                    ->orderByDesc('stock_ins.id')
                    ->limit(1);
            },
            'last_po_number' => function ($query) {
                $query->select('stock_ins.po_number')
                    ->from('stock_ins')
                    ->whereColumn('stock_ins.product_id', 'products.id')
                    ->whereNotNull('stock_ins.po_number')
                    ->where('stock_ins.po_number', '!=', '')
                    ->orderByDesc('stock_ins.created_at')
                    ->orderByDesc('stock_ins.id')
                    ->limit(1);
            },
            'last_stock_in_reference_id' => function ($query) {
                if (! Schema::hasColumn('stock_ins', 'reference_id')) {
                    $query->selectRaw('NULL');
                    return;
                }
                $query->select('stock_ins.reference_id')
                    ->from('stock_ins')
                    ->whereColumn('stock_ins.product_id', 'products.id')
                    ->orderByDesc('stock_ins.created_at')
                    ->orderByDesc('stock_ins.id')
                    ->limit(1);
            },
            'last_adjustment_note' => function ($query) {
                $query->select('stock_adjustments.reason_note')
                    ->from('stock_adjustments')
                    ->whereColumn('stock_adjustments.product_id', 'products.id')
                    ->orderByDesc('stock_adjustments.created_at')
                    ->orderByDesc('stock_adjustments.id')
                    ->limit(1);
            },
            'last_adjustment_reason' => function ($query) {
                $query->select('stock_adjustments.reason')
                    ->from('stock_adjustments')
                    ->whereColumn('stock_adjustments.product_id', 'products.id')
                    ->orderByDesc('stock_adjustments.created_at')
                    ->orderByDesc('stock_adjustments.id')
                    ->limit(1);
            },
            'last_adjusted_at' => function ($query) {
                $query->select('stock_adjustments.created_at')
                    ->from('stock_adjustments')
                    ->whereColumn('stock_adjustments.product_id', 'products.id')
                    ->orderByDesc('stock_adjustments.created_at')
                    ->orderByDesc('stock_adjustments.id')
                    ->limit(1);
            },
        ])
        // Most recently added-or-updated products float to the top of the
        // Products and Stock-In tables. updated_at is bumped by every flow:
        // add, edit, price change, stock adjustment and stock-in receive.
        ->latest('updated_at')->get();

    $reasonLabels = [
        'damaged' => 'Damaged',
        'lost' => 'Lost / shrinkage',
        'internal_transfer' => 'Internal transfer',
        'correction' => 'Stock count correction',
    ];

    // The last_received_at subselect returns a naive "YYYY-MM-DD HH:MM:SS"
    // string straight from Postgres. Without a timezone marker the browser's
    // Date() parses it as LOCAL time, shifting every "Latest Received" label
    // by the UTC offset (e.g. +8 hrs in Manila). Normalize to ISO-8601 UTC.
    $products->each(function ($product) use ($reasonLabels) {
        $receivedCarbon = ! empty($product->last_received_at)
            ? \Carbon\Carbon::parse($product->last_received_at)
            : null;
        $adjustedCarbon = ! empty($product->last_adjusted_at)
            ? \Carbon\Carbon::parse($product->last_adjusted_at)
            : null;

        $stockInNote = trim((string) ($product->last_stock_in_note ?? ''));
        $adjustNote = trim((string) ($product->last_adjustment_note ?? ''));
        $adjustReason = $reasonLabels[$product->last_adjustment_reason ?? ''] ?? trim((string) ($product->last_adjustment_reason ?? ''));

        // Unified latest note: Receive Stock note initially, superseded by
        // Adjust Stock note whenever a stock adjustment is newer.
        if ($adjustedCarbon && (! $receivedCarbon || $adjustedCarbon->greaterThanOrEqualTo($receivedCarbon))) {
            $product->latest_note = $adjustNote !== ''
                ? $adjustNote
                : ($adjustReason !== '' ? $adjustReason : ($stockInNote !== '' ? $stockInNote : null));
        } else {
            $product->latest_note = $stockInNote !== ''
                ? $stockInNote
                : ($adjustNote !== '' ? $adjustNote : null);
        }

        if ($receivedCarbon) {
            $product->last_received_at = $receivedCarbon->timezone('UTC')->toISOString();
        }
        $product->last_supplier_active = $product->last_supplier_active !== null
            ? (bool) $product->last_supplier_active
            : null;
    });

    return response()->json($products);
}

    /**
     * Deactivate a product instead of deleting it.
     *
     * BRD (Inventory Management): "Editing existing product details or
     * deactivating discontinued items."
     *
     * Hard deletion would orphan historical sale_items / stock_ins /
     * stock_adjustments rows, so `is_active` is toggled instead. The item
     * disappears from the inventory master list and the POS catalog but its
     * audit trail survives.
     */
    public function destroy(Request $request, Product $product): JsonResponse
    {
        if (! $user = $this->currentUser()) {
            return response()->json(['message' => 'Authentication required.'], 401);
        }

        // ?discontinue_queue=1 removes a blocked/deactivated item from the Product Queue List
        // while keeping it listed in Stock Inventory with its status.
        if ($request->boolean('discontinue_queue')) {
            $product->update([
                'is_active' => false,
                'is_queue_dismissed' => true,
            ]);

            return response()->json([
                'message' => 'Product marked as discontinued and removed from queue.',
                'product' => $product->fresh(),
            ]);
        }

        // ?reactivate=1 brings a discontinued item back into the catalogue.
        if ($request->boolean('reactivate')) {
            $wasDefect = (bool) $product->is_defect;
            $updates = [
                'is_active' => true,
                'is_queue_dismissed' => false,
                'is_defect' => false,
            ];
            if ($wasDefect) {
                $updates['is_listed'] = true;
            }
            $product->update($updates);

            ActivityLogger::safe(fn () => ActivityLogger::productReactivated($user, $product));

            return response()->json([
                'message' => 'Product reactivated successfully',
                'product' => $product->fresh(),
            ]);
        }

        if (! $product->is_active) {
            return response()->json([
                'message' => 'Product is already deactivated.',
                'product' => $product,
            ]);
        }

        $product->update(['is_active' => false]);

        ActivityLogger::safe(fn () => ActivityLogger::productDeactivated($user, $product));

        return response()->json([
            'message' => 'Product deactivated successfully.',
            'product' => $product->fresh(),
        ]);
    }

    /**
     * SS-38 / SS-97: Manual stock adjustment.
     *
     * Accepts a product ID, a reason (damaged/lost/internal_transfer/correction),
     * an optional note, and a non-zero delta. Updates the product's current_stock
     * and records an audit-trail entry (SS-24) in the `stock_adjustments` table
     * with the timestamp and the responsible admin.
     */
    public function adjustStock(Request $request): JsonResponse
    {
        $user = $this->currentUser();
        if (! $user) {
            return response()->json(['message' => 'Authentication required.'], 401);
        }

        $validated = $request->validate([
            'product_id' => ['required', 'integer'],
            'reason' => ['required', 'string', 'in:damaged,lost,internal_transfer,correction'],
            'reason_note' => [
                'nullable',
                'required_if:reason,correction,internal_transfer',
                'string',
                'max:255',
                'regex:/^[\p{L}\p{N}\s&\-\/\(\)\.,\':;+"]+$/u',
            ],
            'delta' => ['required', 'integer', 'min:1'],
        ], [
            'delta.min' => 'Quantity must be at least 1.',
            'reason_note.required_if' => 'Please enter a note explaining this stock correction or internal transfer.',
            'reason_note.regex' => 'Note contains disallowed special characters.',
        ]);

        $product = Product::find($validated['product_id']);

        if (! $product) {
            return response()->json(['message' => 'Product not found.'], 404);
        }

        // Backend applies the negative sign so the UI only accepts positive quantities.
        $delta = -abs((int) $validated['delta']);
        $stockBefore = (int) $product->current_stock;
        $stockAfter = $stockBefore + $delta;
        $adjustment = null;

        if ($stockAfter < 0) {
            throw ValidationException::withMessages([
                'delta' => 'Insufficient stock. Current stock is ' . $stockBefore . '.',
            ]);
        }

        $defectProduct = null;

        DB::transaction(function () use ($product, $user, $validated, $delta, $stockBefore, $stockAfter, &$adjustment, &$defectProduct) {
            Product::where('id', $product->id)->update([
                'current_stock' => $stockAfter,
            ]);

            $adjustment = StockAdjustment::create([
                'product_id' => $product->id,
                'user_id' => $user->id,
                'reason' => $validated['reason'],
                'reason_note' => $validated['reason_note'] ?? null,
                'delta' => $delta,
                'stock_before' => $stockBefore,
                'stock_after' => $stockAfter,
            ]);

            // Deducted damaged items stay visible in Stock Inventory as a deactivated "Defect items" row.
            if ($validated['reason'] === 'damaged' && $delta < 0) {
                $defectProduct = $this->upsertDefectProduct(
                    $user,
                    $product,
                    abs($delta),
                    null,
                    $product->receiving_unit ?: 'piece',
                    $validated['reason_note'] ?? null
                );
            }
        });

        ActivityLogger::safe(fn () => ActivityLogger::stockAdjusted($user, $adjustment, $product));

        $freshProduct = $product->fresh();
        if (
            $delta < 0
            && $freshProduct
            && $freshProduct->is_active
            && ! $freshProduct->is_defect
            && (int) $freshProduct->current_stock <= (int) $freshProduct->reorder_threshold
        ) {
            try {
                BrevoMailer::sendLowStockAlert([[
                    'id' => (int) $freshProduct->id,
                    'name' => (string) $freshProduct->name,
                    'sku' => (string) ($freshProduct->sku ?? '—'),
                    'current_stock' => (int) $freshProduct->current_stock,
                    'reorder_threshold' => (int) $freshProduct->reorder_threshold,
                    'severity' => (int) $freshProduct->current_stock <= 0 ? 'critical' : 'low',
                ]], false);
            } catch (\Throwable) {
                // Best-effort low-stock email alert.
            }
        }

        return response()->json([
            'message' => 'Stock adjusted successfully',
            'product' => $freshProduct,
            'defect_product' => $defectProduct,
            'adjustment' => [
                'reason' => $validated['reason'],
                'delta' => $delta,
                'stock_before' => $stockBefore,
                'stock_after' => $stockAfter,
            ],
        ]);
    }

    /**
     * Seed 7 sample hardware products for quick pagination / table testing.
     */
    public function seed(Request $request): JsonResponse
    {
        $user = $this->currentUser();
        if (! $user) {
            return response()->json(['message' => 'Authentication required.'], 401);
        }

        $queued = $request->boolean('queued');

        $samples = [
            ['name' => 'Claw Hammer 16oz', 'category' => 'Hand Tools', 'category_desc' => 'Manual carpentry and workshop hand tools.', 'price' => 245, 'current_stock' => 24, 'reorder_threshold' => 10, 'receiving_unit' => 'piece', 'note' => 'Received — DR #1041'],
            ['name' => 'Portland Cement 40kg', 'category' => 'Building Materials', 'category_desc' => 'Cement, lumber, aggregates, and structural supplies.', 'price' => 260, 'current_stock' => 45, 'reorder_threshold' => 15, 'receiving_unit' => 'sack', 'note' => 'Supplier delivery — verified'],
            ['name' => 'Latex Paint White 4L', 'category' => 'Paints & Coatings', 'category_desc' => 'Interior and exterior paints, primers, rollers, and brushes.', 'price' => 680, 'current_stock' => 4, 'reorder_threshold' => 8, 'receiving_unit' => 'gallon', 'note' => 'Received — batch checked'],
            ['name' => 'PVC Pipe 1/2in 3m', 'category' => 'Plumbing', 'category_desc' => 'PVC pipes, fittings, valves, and sealants.', 'price' => 95, 'current_stock' => 0, 'reorder_threshold' => 12, 'receiving_unit' => 'piece', 'note' => 'Initial stock entry — awaiting restock'],
            ['name' => 'THHN Wire 12 AWG', 'category' => 'Electrical', 'category_desc' => 'Wires, conduits, switches, breakers, and lighting.', 'price' => 38, 'current_stock' => 80, 'reorder_threshold' => 25, 'receiving_unit' => 'meter', 'note' => 'Supplier delivery — DR #1045'],
            ['name' => 'Common Wire Nails 2in', 'category' => 'Fasteners', 'category_desc' => 'Nails, screws, bolts, anchors, and washers.', 'price' => 85, 'current_stock' => 0, 'reorder_threshold' => 10, 'receiving_unit' => 'kilogram', 'note' => 'Initial stock entry — awaiting restock'],
            ['name' => 'Cordless Drill 18V', 'category' => 'Power Tools', 'category_desc' => 'Cordless drills, grinders, saws, and electric equipment.', 'price' => 1850, 'current_stock' => 3, 'reorder_threshold' => 5, 'receiving_unit' => 'piece', 'note' => 'Received — warranty sealed'],
            ['name' => 'Angle Grinder 4in', 'category' => 'Power Tools', 'category_desc' => 'Cordless drills, grinders, saws, and electric equipment.', 'price' => 1450, 'current_stock' => 2, 'reorder_threshold' => 0, 'receiving_unit' => 'piece', 'note' => 'Damaged casing reported during inspection', 'is_defect' => true, 'is_active' => false],
            ['name' => 'Steel Measuring Tape 5m', 'category' => 'Hand Tools', 'category_desc' => 'Manual carpentry and workshop hand tools.', 'price' => 185, 'current_stock' => 12, 'reorder_threshold' => 6, 'receiving_unit' => 'piece', 'note' => 'Deactivated from active catalog', 'is_active' => false],
            ['name' => 'Marine Plywood 1/2in', 'category' => 'Building Materials', 'category_desc' => 'Cement, lumber, aggregates, and structural supplies.', 'price' => 920, 'current_stock' => 18, 'reorder_threshold' => 8, 'receiving_unit' => 'piece', 'note' => 'Supplier deactivated — awaiting new vendor', 'is_active' => false, 'inactive_supplier' => true],
        ];

        $createdSuppliers = 0;
        $suppliers = Supplier::active()->orderBy('id')->get();
        if ($suppliers->isEmpty()) {
            $defaultSuppliers = [
                ['name' => 'Metro Hardware Trading', 'contact_person' => 'Ramon Reyes', 'phone' => '0917-555-0101', 'email' => 'sales@metrohardware.ph'],
                ['name' => 'BuildRight Supply Corp.', 'contact_person' => 'Elena Cruz', 'phone' => '0918-555-0102', 'email' => 'orders@buildright.ph'],
                ['name' => 'PrimeCoat & Electrical Co.', 'contact_person' => 'Marco Santos', 'phone' => '0919-555-0103', 'email' => 'dispatch@primecoat.ph'],
                ['name' => 'FlowLine Plumbing Depot', 'contact_person' => 'Liza Mendoza', 'phone' => '0920-555-0104', 'email' => 'supply@flowline.ph'],
                ['name' => 'VoltEdge Electrical Supplies', 'contact_person' => 'Carlos Villanueva', 'phone' => '0921-555-0105', 'email' => 'sales@voltedge.ph'],
                ['name' => 'SteelGrip Fasteners Inc.', 'contact_person' => 'Grace Bautista', 'phone' => '0922-555-0106', 'email' => 'orders@steelgrip.ph'],
                ['name' => 'Apex Power Tools Distribution', 'contact_person' => 'Dennis Aquino', 'phone' => '0923-555-0107', 'email' => 'support@apexpowertools.ph'],
            ];
            foreach ($defaultSuppliers as $row) {
                $existing = Supplier::where('name', $row['name'])->first();
                if ($existing) {
                    if (! $existing->is_active) {
                        $existing->update([
                            'contact_person' => $row['contact_person'],
                            'phone' => $row['phone'],
                            'email' => $row['email'],
                            'is_active' => true,
                        ]);
                        $createdSuppliers++;
                    }
                } else {
                    Supplier::create([
                        'name' => $row['name'],
                        'contact_person' => $row['contact_person'],
                        'phone' => $row['phone'],
                        'email' => $row['email'],
                        'is_active' => true,
                    ]);
                    $createdSuppliers++;
                }
            }
            $suppliers = Supplier::active()->orderBy('id')->get();
        }

        $rawIndices = $request->input('indices');
        if (is_array($rawIndices)) {
            $selectedIndices = array_values(array_unique(array_filter(
                array_map('intval', $rawIndices),
                fn (int $idx) => $idx >= 0 && $idx < count($samples),
            )));
            if (empty($selectedIndices)) {
                return response()->json(['message' => 'Please select at least one product to add.'], 422);
            }
        } else {
            $selectedIndices = range(0, count($samples) - 1);
        }

        $created = 0;
        $createdCategories = 0;

        foreach ($selectedIndices as $index) {
            $sample = $samples[$index];
            $baseName = $sample['name'];
            $name = $baseName;
            $suffix = 2;

            while (Product::where('name', $name)->exists()) {
                $name = "{$baseName} ({$suffix})";
                $suffix++;
            }

            $categoryId = $this->resolveCategoryId($sample['category']);
            if ($categoryId === null) {
                $cat = Category::create([
                    'name' => $sample['category'],
                    'description' => $sample['category_desc'],
                ]);
                $categoryId = $cat->id;
                $createdCategories++;
            }

            $isDefect = (bool) ($sample['is_defect'] ?? false);
            $isActive = array_key_exists('is_active', $sample) ? (bool) $sample['is_active'] : true;
            $needsInactiveSupplier = (bool) ($sample['inactive_supplier'] ?? false);

            $sku = $this->generateSku($name);
            if ($isDefect) {
                $baseDefSku = $sku . '-DEF';
                $sku = $baseDefSku;
                $defSuffix = 2;
                while (Product::where('sku', $sku)->exists()) {
                    $sku = "{$baseDefSku}-{$defSuffix}";
                    $defSuffix++;
                }
            }

            $product = Product::create([
                'name' => $name,
                'sku' => $sku,
                'category' => $sample['category'],
                'category_id' => $categoryId,
                'price' => $sample['price'],
                'current_stock' => $sample['current_stock'],
                'reorder_threshold' => $sample['reorder_threshold'],
                'receiving_unit' => $sample['receiving_unit'],
                'is_active' => $isActive,
                'is_listed' => true,
                'is_queue_dismissed' => $isDefect,
                'is_defect' => $isDefect,
            ]);

            if ($needsInactiveSupplier) {
                $inactiveSupplier = Supplier::where('is_active', false)->orderBy('id')->first();
                if (! $inactiveSupplier) {
                    $inactiveSupplier = Supplier::create([
                        'name' => 'Legacy Timber & Hardware Corp.',
                        'contact_person' => 'Victor Soriano',
                        'phone' => '0924-555-0199',
                        'email' => 'archive@legacytimber.ph',
                        'is_active' => false,
                    ]);
                }
                $supplier = $inactiveSupplier;
            } else {
                $supplier = $suppliers->isNotEmpty()
                    ? $suppliers[$index % $suppliers->count()]
                    : null;
            }

            if ($supplier) {
                $receivedQty = $isDefect ? 0 : $sample['current_stock'];
                StockIn::create([
                    'product_id' => $product->id,
                    'user_id' => $user->id,
                    'supplier_id' => $supplier->id,
                    'quantity_received' => $receivedQty,
                    'unit_of_measure' => $sample['receiving_unit'],
                    'unit_conversion' => 1,
                    'piece_delta' => $receivedQty,
                    'stock_before' => 0,
                    'stock_after' => $sample['current_stock'],
                    'note' => $sample['note'] ?? 'Received',
                ]);
            }

            $created++;
        }

        $label = $created === 1 ? 'product' : 'products';

        return response()->json([
            'message' => "{$created} sample {$label} added.",
            'created' => $created,
            'created_categories' => $createdCategories,
            'created_suppliers' => $createdSuppliers,
        ], 201);
    }

    /**
     * Delete all products, gracefully preserving any linked to sales or stock history.
     */
    public function destroyAll(): JsonResponse
    {
        $user = $this->currentUser();
        if (! $user) {
            return response()->json(['message' => 'Authentication required.'], 401);
        }

        $products = Product::all();

        if ($products->isEmpty()) {
            return response()->json(['message' => 'No products to delete.', 'deleted' => 0, 'deleted_listed' => 0]);
        }

        $deleted = 0;
        $deletedListed = 0;
        $skipped = 0;

        foreach ($products as $product) {
            $wasListed = (bool) $product->is_listed || (bool) $product->is_defect;
            try {
                $product->delete();
                $deleted++;
                if ($wasListed) {
                    $deletedListed++;
                }
            } catch (\Illuminate\Database\QueryException) {
                $skipped++;
            }
        }

        if ($deleted === 0 && $skipped > 0) {
            return response()->json([
                'message' => "Could not delete {$skipped} product(s) because they have linked transaction or stock history.",
            ], 422);
        }

        $msg = $skipped > 0
            ? "Deleted {$deleted} product(s) ({$skipped} kept due to linked transaction or stock history)."
            : "All products deleted ({$deleted}).";

        return response()->json([
            'message' => $msg,
            'deleted' => $deleted,
            'deleted_listed' => $deletedListed,
        ]);
    }

    /**
     * List Defective Purchase Orders generated during restocking (Admin only).
     */
    public function defectivePos(Request $request): JsonResponse
    {
        if (! Schema::hasTable('defective_purchase_orders')) {
            return response()->json(['defective_pos' => []]);
        }

        $status = trim((string) $request->query('status', ''));

        $query = DefectivePurchaseOrder::with([
            'product:id,name,sku,current_stock',
            'defectProduct:id,name,sku,current_stock',
            'supplier:id,name',
            'creator:id,name',
            'resolver:id,name',
        ])->latest('id');

        if ($status !== '' && in_array($status, ['pending_return', 'returned_to_supplier', 'replaced', 'written_off'], true)) {
            $query->where('status', $status);
        }

        $rows = $query->get()->map(fn (DefectivePurchaseOrder $po) => [
            'id' => $po->id,
            'po_number' => $po->po_number,
            'product_id' => $po->product_id,
            'product_name' => $po->product?->name ?? 'Deleted Product',
            'product_sku' => $po->product?->sku ?? '—',
            'defect_product_id' => $po->defect_product_id,
            'defect_sku' => $po->defectProduct?->sku ?? null,
            'supplier_id' => $po->supplier_id,
            'supplier_name' => $po->supplier?->name ?? 'No Supplier',
            'defect_quantity' => $po->defect_quantity,
            'unit_of_measure' => $po->unit_of_measure,
            'status' => $po->status,
            'note' => $po->note,
            'resolution_note' => $po->resolution_note,
            'created_by' => $po->creator?->name ?? 'System',
            'resolved_by' => $po->resolver?->name ?? null,
            'created_at' => optional($po->created_at)->format('M d, Y g:i A'),
            'resolved_at' => optional($po->resolved_at)->format('M d, Y g:i A'),
        ]);

        return response()->json([
            'defective_pos' => $rows,
        ]);
    }

    /**
     * Resolve a pending Defective Purchase Order (return to supplier, replaced, or written off).
     */
    public function resolveDefectivePo(Request $request, int $id): JsonResponse
    {
        $user = $this->currentUser();
        if (! $user) {
            return response()->json(['message' => 'Authentication required.'], 401);
        }

        $po = DefectivePurchaseOrder::find($id);
        if (! $po) {
            return response()->json(['message' => 'Defective PO not found.'], 404);
        }

        if ($po->status !== 'pending_return') {
            return response()->json(['message' => 'This defective PO has already been resolved.'], 422);
        }

        $data = $request->validate([
            'status' => ['required', 'string', Rule::in(['returned_to_supplier', 'replaced', 'written_off'])],
            'resolution_note' => [
                'required',
                'string',
                'max:255',
                'regex:/^[\p{L}\p{N}\s&\-\/\(\)\.,\':;+"]+$/u',
            ],
        ], [
            'resolution_note.required' => 'Please enter a resolution note before resolving this defective PO.',
            'resolution_note.regex' => 'Resolution note contains disallowed special characters.',
        ]);

        $resolutionNote = trim((string) ($data['resolution_note'] ?? ''));
        if ($resolutionNote === '') {
            throw ValidationException::withMessages([
                'resolution_note' => 'Please enter a resolution note before resolving this defective PO.',
            ]);
        }

        DB::transaction(function () use ($po, $user, $data, $resolutionNote) {
            // Deduct resolved units from the -DEF product row
            if ($po->defect_product_id) {
                $defectProduct = Product::find($po->defect_product_id);
                if ($defectProduct) {
                    $newDefectStock = max(0, (int) $defectProduct->current_stock - (int) $po->defect_quantity);
                    $defectProduct->update(['current_stock' => $newDefectStock]);
                }
            }

            // If replaced by supplier, add the replacement units back to active sellable stock
            if ($data['status'] === 'replaced' && $po->product_id) {
                $mainProduct = Product::find($po->product_id);
                if ($mainProduct) {
                    $before = (int) $mainProduct->current_stock;
                    $after = $before + (int) $po->defect_quantity;
                    $mainProduct->update(['current_stock' => $after]);

                    StockIn::create([
                        'product_id' => $mainProduct->id,
                        'user_id' => $user->id,
                        'supplier_id' => $po->supplier_id,
                        'po_number' => $po->po_number,
                        'quantity_received' => $po->defect_quantity,
                        'unit_of_measure' => 'piece',
                        'unit_conversion' => 1,
                        'piece_delta' => $po->defect_quantity,
                        'stock_before' => $before,
                        'stock_after' => $after,
                        'note' => "Replacement from {$po->po_number}" . ($resolutionNote ? ": {$resolutionNote}" : ''),
                    ]);
                }
            }

            $po->update([
                'status' => $data['status'],
                'resolution_note' => $resolutionNote,
                'resolved_at' => now(),
                'resolved_by' => $user->id,
            ]);
        });

        $label = match ($data['status']) {
            'replaced' => 'marked as Replaced (stock restored)',
            'returned_to_supplier' => 'marked as Returned to Supplier',
            default => 'marked as Written Off',
        };

        return response()->json([
            'message' => "{$po->po_number} {$label}.",
            'defective_po' => $po->fresh(),
        ]);
    }

    private function generateUniqueDefectivePoNumber(?string $basePo): string
    {
        $prefix = $basePo ? strtoupper(preg_replace('/\s+/', '-', $basePo)) . '-DEF' : ('DPO-' . now()->format('Ymd'));
        $candidate = $basePo ? $prefix : ($prefix . '-0001');
        $seq = 1;

        while (DefectivePurchaseOrder::where('po_number', $candidate)->exists()) {
            $seq++;
            $candidate = $basePo
                ? "{$prefix}-{$seq}"
                : sprintf('%s-%04d', $prefix, $seq);
        }

        return substr($candidate, 0, 64);
    }
}
