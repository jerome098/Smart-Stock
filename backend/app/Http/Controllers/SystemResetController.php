<?php

namespace App\Http\Controllers;

use App\Services\ActivityLogger;
use App\Services\CapacityLimitService;
use App\Services\ForecastingService;
use App\Services\SkuGenerator;
use Illuminate\Http\JsonResponse;
use Illuminate\Http\Request;
use Illuminate\Support\Facades\Auth;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Hash;
use Illuminate\Support\Facades\Schema;
use Illuminate\Validation\Rule;

class SystemResetController extends Controller
{
    /**
     * Verify the signed-in admin's password before proceeding to Step 2 of
     * Restore Backup or Import Seed Dataset in Settings.
     */
    public function verifyPassword(Request $request): JsonResponse
    {
        $user = Auth::user();
        if (! $user) {
            return response()->json(['message' => 'Unauthenticated'], 401);
        }

        $validated = $request->validate([
            'password' => ['required', 'string'],
        ]);

        if (! Hash::check($validated['password'], $user->password)) {
            return response()->json([
                'message' => 'The password you entered is incorrect.',
                'errors' => [
                    'password' => ['The password you entered is incorrect.'],
                ],
            ], 422);
        }

        return response()->json(['message' => 'Password verified.']);
    }

    /**
     * Restore the system from an uploaded backup file (the JSON downloaded from
     * the Backups page). Admin password confirmed. The signed-in admin account
     * is always preserved; all other restorable data is replaced by the backup.
     */
    public function restoreBackup(Request $request): JsonResponse
    {
        $user = Auth::user();
        if (! $user) {
            return response()->json(['message' => 'Unauthenticated'], 401);
        }

        $validated = $request->validate([
            'password' => ['required', 'string'],
            'backup' => ['required', 'file', 'max:51200'],
        ]);

        if (! Hash::check($validated['password'], $user->password)) {
            return response()->json([
                'message' => 'The password you entered is incorrect.',
                'errors' => ['password' => ['The password you entered is incorrect.']],
            ], 422);
        }

        $backupFile = $request->file('backup');
        if (strtolower((string) $backupFile->getClientOriginalExtension()) !== 'json') {
            return response()->json([
                'message' => 'Backup file must be a .json file.',
                'errors' => ['backup' => ['Backup file must be a .json file.']],
            ], 422);
        }

        $dump = json_decode((string) file_get_contents($backupFile->getRealPath()), true);
        if (json_last_error() !== JSON_ERROR_NONE || ! is_array($dump) || ! isset($dump['tables'])
            || ! is_array($dump['tables']) || ! array_key_exists('products', $dump['tables'])) {
            return response()->json([
                'message' => 'This is not a valid Smart-Stock backup file.',
                'errors' => ['backup' => ['This is not a valid Smart-Stock backup file.']],
            ], 422);
        }

        $deleteOrder = [
            'sale_items', 'sales', 'stock_ins', 'stock_adjustments',
            'order_suggestions', 'alerts', 'products', 'suppliers',
        ];
        $insertOrder = [
            'suppliers', 'products', 'sales', 'sale_items',
            'stock_ins', 'stock_adjustments', 'alerts',
        ];

        $restored = [];

        try {
            DB::transaction(function () use ($dump, $user, $deleteOrder, $insertOrder, &$restored) {
                foreach ($deleteOrder as $table) {
                    if (Schema::hasTable($table)) {
                        DB::table($table)->delete();
                    }
                }
                DB::table('users')
                    ->where('id', '!=', $user->id)
                    ->where('is_default', false)
                    ->delete();

                $preservedUsers = DB::table('users')->get(['id', 'username', 'email']);
                $preservedIds = $preservedUsers->pluck('id')->map(fn ($v) => (int) $v)->all();
                $preservedUsernames = $preservedUsers->pluck('username')->map(fn ($v) => strtolower((string) $v))->all();
                $preservedEmails = $preservedUsers->pluck('email')->map(fn ($v) => strtolower((string) $v))->all();

                $tables = $dump['tables'];
                $categoryIds = Schema::hasTable('categories')
                    ? DB::table('categories')->pluck('id')->all()
                    : [];

                // Users first (except the signed-in admin, default accounts, and any clashing identity).
                $userRows = array_values(array_filter(
                    $tables['users'] ?? [],
                    fn ($row) => is_array($row)
                        && ! in_array((int) ($row['id'] ?? 0), $preservedIds, true)
                        && ! in_array(strtolower((string) ($row['username'] ?? '')), $preservedUsernames, true)
                        && ! in_array(strtolower((string) ($row['email'] ?? '')), $preservedEmails, true)
                ));
                $restored['users'] = $this->insertRows('users', $userRows);

                foreach ($insertOrder as $table) {
                    if (! Schema::hasTable($table)) {
                        continue;
                    }
                    $rows = $tables[$table] ?? [];
                    if ($table === 'products') {
                        foreach ($rows as &$row) {
                            if (isset($row['category_id']) && ! in_array($row['category_id'], $categoryIds)) {
                                $row['category_id'] = null;
                            }
                        }
                        unset($row);
                    }
                    $restored[$table] = $this->insertRows($table, $rows);
                }

                if (DB::connection()->getDriverName() === 'pgsql') {
                    foreach (array_merge(['users'], $insertOrder) as $table) {
                        if (Schema::hasTable($table) && Schema::hasColumn($table, 'id')) {
                            DB::statement(
                                "SELECT setval(pg_get_serial_sequence('{$table}', 'id'), "
                                . "COALESCE((SELECT MAX(id) FROM {$table}), 1), "
                                . "(SELECT MAX(id) FROM {$table}) IS NOT NULL)"
                            );
                        }
                    }
                }
            });
        } catch (\Throwable $e) {
            report($e);

            return response()->json([
                'message' => 'The backup could not be restored. No changes were made.',
                'errors' => ['backup' => ['The backup could not be restored. No changes were made.']],
            ], 422);
        }

        return response()->json([
            'message' => 'Backup restored successfully. Your admin account was kept intact.',
            'restored' => $restored,
        ]);
    }

    /**
     * Import the bundled hardware store dataset (269 products, 13 categories,
     * 323 sales transactions / 681 line items) after verifying the admin's password.
     * Protected default admin and cashier accounts always stay intact.
     */
    public function importDataset(Request $request): JsonResponse
    {
        $user = Auth::user();
        if (! $user) {
            return response()->json(['message' => 'Unauthenticated'], 401);
        }

        $validated = $request->validate([
            'password' => ['required', 'string'],
            'sources' => ['sometimes', 'array', 'min:1'],
            'sources.*' => ['string', Rule::in(['catalog', 'transactions'])],
        ]);

        if (! Hash::check($validated['password'], $user->password)) {
            return response()->json([
                'message' => 'The password you entered is incorrect.',
                'errors' => ['password' => ['The password you entered is incorrect.']],
            ], 422);
        }

        $sources = array_values(array_unique($validated['sources'] ?? ['catalog', 'transactions']));
        $importCatalog = in_array('catalog', $sources, true);
        $importTransactions = in_array('transactions', $sources, true);

        $path = database_path('data/store_dataset.json');
        if (! is_file($path)) {
            return response()->json([
                'message' => 'The store dataset file is not available on the server.',
            ], 404);
        }

        $dataset = json_decode((string) file_get_contents($path), true);
        if (! is_array($dataset) || empty($dataset['products'])) {
            return response()->json([
                'message' => 'The store dataset file is invalid.',
            ], 422);
        }

        $now = now();
        $cashierUserId = DB::table('users')
            ->where('role', 'cashier')
            ->where('is_active', true)
            ->orderByDesc('is_default')
            ->value('id') ?? $user->id;

        $counts = [
            'categories' => 0,
            'suppliers' => 0,
            'products' => 0,
            'transactions' => 0,
            'line_items' => 0,
        ];

        $existingProductIdsByIndex = [];
        if (! $importCatalog && $importTransactions) {
            $hasDatasetCodeCol = Schema::hasColumn('products', 'dataset_code');
            $byCode = [];
            $byName = [];
            $existingProducts = DB::table('products')
                ->select($hasDatasetCodeCol ? ['id', 'name', 'dataset_code'] : ['id', 'name'])
                ->get();

            foreach ($existingProducts as $ep) {
                if ($hasDatasetCodeCol && ! empty($ep->dataset_code)) {
                    $byCode[strtolower(trim((string) $ep->dataset_code))] = (int) $ep->id;
                }
                $byName[strtolower(trim((string) $ep->name))] = (int) $ep->id;
            }

            foreach ($dataset['products'] as $idx => $p) {
                $codeKey = strtolower(trim((string) ($p['sku'] ?? '')));
                $nameKey = strtolower(trim((string) ($p['name'] ?? '')));
                if ($codeKey !== '' && isset($byCode[$codeKey])) {
                    $existingProductIdsByIndex[$idx] = $byCode[$codeKey];
                } elseif ($nameKey !== '' && isset($byName[$nameKey])) {
                    $existingProductIdsByIndex[$idx] = $byName[$nameKey];
                }
            }

            if (empty($existingProductIdsByIndex)) {
                return response()->json([
                    'message' => 'Please import Latest_Included_Not_Moving_Priced.xlsx first (or select both files) so transactions can link to products.',
                ], 422);
            }
        }

        try {
            DB::transaction(function () use ($dataset, $user, $cashierUserId, $now, $importCatalog, $importTransactions, $existingProductIdsByIndex, &$counts) {
                $tablesToClear = $importCatalog
                    ? [
                        'sale_items',
                        'sales',
                        'stock_ins',
                        'stock_adjustments',
                        'order_suggestions',
                        'alerts',
                        'products',
                        'categories',
                        'suppliers',
                    ]
                    : [
                        'sale_items',
                        'sales',
                        'order_suggestions',
                    ];

                // Clear selected operational/catalog records cleanly while preserving users/backups.
                foreach ($tablesToClear as $table) {
                    if (Schema::hasTable($table)) {
                        DB::table($table)->delete();
                    }
                }

                $productIdsByIndex = $existingProductIdsByIndex;

                if ($importCatalog) {
                    // 1. Insert default hardware supplier
                    $supData = $dataset['supplier'] ?? [
                        'name' => 'SPRJ Hardware & Paint Supply',
                        'contact_person' => 'Store Supply Desk',
                        'phone' => '0917-555-0199',
                        'email' => 'supply@sprjhardware.ph',
                    ];
                    $supplierId = DB::table('suppliers')->insertGetId([
                        'name' => $supData['name'],
                        'contact_person' => $supData['contact_person'] ?? null,
                        'phone' => $supData['phone'] ?? null,
                        'email' => $supData['email'] ?? null,
                        'is_active' => true,
                        'created_at' => $now,
                        'updated_at' => $now,
                    ]);
                    $counts['suppliers'] = 1;

                    // 2. Insert categories
                    $categoryIds = [];
                    foreach ($dataset['categories'] ?? [] as $catName) {
                        $cleanCat = trim((string) $catName);
                        if ($cleanCat === '') {
                            continue;
                        }
                        $categoryIds[$cleanCat] = DB::table('categories')->insertGetId([
                            'name' => $cleanCat,
                            'description' => "Hardware store {$cleanCat} items.",
                            'created_at' => $now,
                            'updated_at' => $now,
                        ]);
                        $counts['categories']++;
                    }

                    // 3. Insert products + initial stock-in rows
                    $productIdsByIndex = [];
                    $stockInRows = [];
                    $hasIsListed = Schema::hasColumn('products', 'is_listed');
                    $hasIsDefect = Schema::hasColumn('products', 'is_defect');
                    $hasCategoryId = Schema::hasColumn('products', 'category_id');
                    $hasDatasetCode = Schema::hasColumn('products', 'dataset_code');
                    $usedSkus = [];

                    foreach ($dataset['products'] as $idx => $p) {
                        $catName = (string) ($p['category'] ?? 'Hardware Supplies');
                        $prodName = (string) $p['name'];
                        $sourceCode = trim((string) ($p['sku'] ?? ''));

                        $baseSku = SkuGenerator::next($prodName);
                        $generatedSku = substr($baseSku, 0, 50);
                        $suffixNum = 2;
                        while (isset($usedSkus[strtolower($generatedSku)])) {
                            $suffixStr = '-' . $suffixNum++;
                            $generatedSku = substr($baseSku, 0, 50 - strlen($suffixStr)) . $suffixStr;
                        }
                        $usedSkus[strtolower($generatedSku)] = true;

                        $row = [
                            'name' => $prodName,
                            'sku' => $generatedSku,
                            'category' => $catName,
                            'price' => (float) ($p['price'] ?? 0),
                            'current_stock' => (int) ($p['current_stock'] ?? 0),
                            'reorder_threshold' => (int) ($p['reorder_threshold'] ?? 5),
                            'receiving_unit' => (string) ($p['receiving_unit'] ?? 'piece'),
                            'is_active' => true,
                            'user_id' => $user->id,
                            'created_at' => $now->copy()->subDays(35),
                            'updated_at' => $now,
                        ];
                        if ($hasDatasetCode && $sourceCode !== '') {
                            $row['dataset_code'] = substr($sourceCode, 0, 50);
                        }
                        if ($hasIsListed) {
                            $row['is_listed'] = true;
                        }
                        if ($hasIsDefect) {
                            $row['is_defect'] = false;
                        }
                        if ($hasCategoryId) {
                            $row['category_id'] = $categoryIds[$catName] ?? null;
                        }

                        $prodId = DB::table('products')->insertGetId($row);
                        $productIdsByIndex[$idx] = $prodId;
                        $counts['products']++;

                        if ((int) ($p['current_stock'] ?? 0) > 0) {
                            $receivedAt = $now->copy()->subDays(34);
                            $stockInRows[] = [
                                'product_id' => $prodId,
                                'supplier_id' => $supplierId,
                                'user_id' => $user->id,
                                'quantity_received' => (int) $p['current_stock'],
                                'unit_of_measure' => (string) ($p['receiving_unit'] ?? 'piece'),
                                'note' => 'Initial hardware store inventory import',
                                'created_at' => $receivedAt,
                                'updated_at' => $receivedAt,
                            ];
                        }
                    }

                    foreach (array_chunk($stockInRows, 100) as $chunk) {
                        DB::table('stock_ins')->insert($chunk);
                    }
                }

                if ($importTransactions) {
                    // 4. Insert sales transactions + sale items (shifted to end today)
                    $hasPaymentMethod = Schema::hasColumn('sales', 'payment_method');
                    $hasChannel = Schema::hasColumn('sales', 'channel');
                    $saleItemRows = [];

                    foreach ($dataset['transactions'] ?? [] as $tIdx => $txn) {
                        $dayOffset = (int) ($txn['day_offset'] ?? 0);
                        $hour = 9 + ($tIdx % 9);
                        $minute = ($tIdx * 7) % 60;
                        $ts = $now->copy()->addDays($dayOffset)->setTime($hour, $minute, 0);
                        if ($ts->greaterThan($now)) {
                            $ts = $now->copy()->subMinutes(($tIdx % 55) + 1);
                        }

                        $total = (float) ($txn['total_amount'] ?? 0);
                        $saleRow = [
                            'user_id' => $cashierUserId,
                            'total_amount' => $total,
                            'payment_amount' => $total,
                            'change_amount' => 0,
                            'created_at' => $ts,
                            'updated_at' => $ts,
                        ];
                        if ($hasChannel) {
                            $saleRow['channel'] = 'cashier';
                        }
                        if ($hasPaymentMethod) {
                            $saleRow['payment_method'] = 'cash';
                        }

                        $saleId = DB::table('sales')->insertGetId($saleRow);
                        $counts['transactions']++;

                        foreach ($txn['items'] ?? [] as $it) {
                            $pIdx = (int) ($it['product_index'] ?? -1);
                            if (! isset($productIdsByIndex[$pIdx])) {
                                continue;
                            }
                            $saleItemRows[] = [
                                'sale_id' => $saleId,
                                'product_id' => $productIdsByIndex[$pIdx],
                                'quantity' => max(1, (int) ($it['quantity'] ?? 1)),
                                'unit_price' => (float) ($it['unit_price'] ?? 0),
                                'line_total' => (float) ($it['subtotal'] ?? 0),
                                'created_at' => $ts,
                                'updated_at' => $ts,
                            ];
                            $counts['line_items']++;
                        }
                    }

                    foreach (array_chunk($saleItemRows, 200) as $chunk) {
                        DB::table('sale_items')->insert($chunk);
                    }
                }
            });
        } catch (\Throwable $e) {
            report($e);

            return response()->json([
                'message' => 'Could not import the store dataset. No changes were made.',
            ], 422);
        }

        $suggestionsGenerated = 0;
        try {
            $forecastStats = app(ForecastingService::class)->generate();
            $suggestionsGenerated = (int) (($forecastStats['created'] ?? 0) + ($forecastStats['updated'] ?? 0));
        } catch (\Throwable $e) {
            report($e);
        }

        $counts['order_suggestions'] = $suggestionsGenerated;

        return response()->json([
            'message' => "Dataset imported successfully ({$counts['products']} products, {$counts['transactions']} transactions, and {$suggestionsGenerated} order suggestions).",
            'imported' => $counts,
        ], 201);
    }

    private function insertRows(string $table, array $rows): int
    {
        $columns = Schema::getColumnListing($table);
        $count = 0;

        foreach (array_chunk($rows, 200) as $chunk) {
            foreach ($chunk as $row) {
                if (! is_array($row)) {
                    continue;
                }
                $clean = [];
                foreach ($row as $key => $value) {
                    if (in_array($key, $columns, true)) {
                        $clean[$key] = is_array($value) ? json_encode($value) : $value;
                    }
                }
                if ($clean !== []) {
                    DB::table($table)->insert($clean);
                    $count++;
                }
            }
        }

        return $count;
    }

    /**
     * Return live 500-record capacity status across all managed modules.
     */
    public function capacityStatus(): JsonResponse
    {
        return response()->json([
            'limit' => CapacityLimitService::MAX_LIMIT,
            'notice_at' => CapacityLimitService::NOTICE_AT,
            'warning_at' => CapacityLimitService::WARNING_AT,
            'modules' => CapacityLimitService::allStatuses(),
        ]);
    }

    /**
     * Permanently delete (NO soft delete) oldest N records or selected IDs
     * for a module after Step 1 backup confirmation.
     */
    public function capacityPrune(Request $request): JsonResponse
    {
        $user = Auth::user();
        if (! $user) {
            return response()->json(['message' => 'Authentication required.'], 401);
        }

        $validated = $request->validate([
            'module' => ['required', 'string', 'in:' . implode(',', array_keys(CapacityLimitService::MODULES))],
            'delete_all' => ['nullable', 'boolean'],
            'oldest_count' => ['nullable', 'integer', 'min:1', 'max:10000'],
            'ids' => ['nullable', 'array', 'min:1', 'max:10000'],
            'ids.*' => ['integer', 'min:1'],
        ]);

        if (empty($validated['delete_all']) && empty($validated['oldest_count']) && empty($validated['ids'])) {
            return response()->json([
                'message' => 'Please specify delete_all, oldest_count, or ids to delete.',
            ], 422);
        }

        $module = (string) $validated['module'];
        $oldestCount = ! empty($validated['delete_all'])
            ? max(CapacityLimitService::MAX_LIMIT, CapacityLimitService::countFor($module))
            : (isset($validated['oldest_count']) ? (int) $validated['oldest_count'] : null);
        $result = CapacityLimitService::prune(
            $module,
            $oldestCount,
            $validated['ids'] ?? null,
            (int) $user->id
        );

        $deleted = (int) $result['deleted'];
        $skipped = (int) $result['skipped'];
        $status = $result['status'];
        $label = $status['label'];

        if ($deleted > 0) {
            ActivityLogger::safe(fn () => ActivityLogger::capacityPruned($user, $label, $deleted, (int) $status['current']));
        }

        $msg = $deleted > 0
            ? "Permanently deleted {$deleted} {$label} record(s)."
            : "No eligible {$label} records could be deleted.";
        if ($skipped > 0) {
            $msg .= " ({$skipped} protected or linked account(s) skipped.)";
        }

        return response()->json([
            'message' => $msg,
            'deleted' => $deleted,
            'skipped' => $skipped,
            'status' => $status,
        ]);
    }

    /**
     * Explicit allow-list of operational data areas eligible for SS-292/SS-299
     * selective data clearing. Essential accounts, roles, system configuration,
     * and audit history (`activity_logs`) are never in this allow-list.
     */
    private const SELECTIVE_CLEAR_AREAS = [
        'sales' => [
            'label' => 'Sales & Transactions',
            'description' => 'POS sales receipts and line items.',
            'tables' => ['sale_items', 'sales'],
        ],
        'stock_ins' => [
            'label' => 'Stock-In & Defective POs',
            'description' => 'Receiving logs and defective purchase order records.',
            'tables' => ['defective_purchase_orders', 'stock_ins'],
        ],
        'stock_adjustments' => [
            'label' => 'Stock Adjustments',
            'description' => 'Manual stock adjustment history.',
            'tables' => ['stock_adjustments'],
        ],
        'order_suggestions' => [
            'label' => 'Order Suggestions',
            'description' => 'AI/forecasted restock order suggestions.',
            'tables' => ['order_suggestions'],
        ],
        'alerts' => [
            'label' => 'Low-Stock Alerts',
            'description' => 'Inventory threshold alert notifications.',
            'tables' => ['alerts'],
        ],
        'products' => [
            'label' => 'Products & Inventory',
            'description' => 'Product catalog and stock records.',
            'tables' => ['products'],
        ],
        'categories' => [
            'label' => 'Hardware Categories',
            'description' => 'Managed hardware categories.',
            'tables' => ['categories'],
        ],
    ];

    /**
     * Return the explicit allow-list of operational data areas for selective clearing.
     */
    public function selectiveClearAreas(): JsonResponse
    {
        $user = Auth::user();
        if (! $user || ! $user->isAdmin()) {
            return response()->json(['message' => 'Admin access required.'], 403);
        }

        $areas = [];
        foreach (self::SELECTIVE_CLEAR_AREAS as $key => $meta) {
            $areas[] = [
                'key' => $key,
                'label' => $meta['label'],
                'description' => $meta['description'],
            ];
        }

        return response()->json(['areas' => $areas]);
    }

    /**
     * Preview selected operational data areas, estimated record counts, and
     * dependency warnings before execution.
     */
    public function previewSelectiveClear(Request $request): JsonResponse
    {
        $user = Auth::user();
        if (! $user || ! $user->isAdmin()) {
            return response()->json(['message' => 'Admin access required.'], 403);
        }

        $validated = $this->validateSelectiveAreas($request);
        $selected = array_values(array_unique($validated['areas']));
        $analysis = $this->analyzeSelectiveClear($selected, (int) $user->id);

        return response()->json($analysis);
    }

    /**
     * Execute Admin-only selective data clearing with multi-step safeguards,
     * server-side dependency validation, transaction/rollback, and audit logging.
     */
    public function executeSelectiveClear(Request $request): JsonResponse
    {
        $user = Auth::user();
        if (! $user || ! $user->isAdmin()) {
            return response()->json(['message' => 'Admin access required.'], 403);
        }

        $validated = $request->validate([
            'areas' => ['required', 'array', 'min:1'],
            'areas.*' => ['required', 'string', Rule::in(array_keys(self::SELECTIVE_CLEAR_AREAS))],
            'review_acknowledged' => ['required', 'accepted'],
            'final_confirmed' => ['required', 'accepted'],
            'password' => ['required', 'string'],
        ], [
            'areas.required' => 'Select at least one operational data area to clear.',
            'areas.min' => 'Select at least one operational data area to clear.',
            'areas.*.in' => 'One or more selected data areas are not supported.',
            'review_acknowledged.accepted' => 'You must acknowledge the review and dependency warnings before proceeding.',
            'final_confirmed.accepted' => 'Final confirmation is required to clear the selected data.',
        ]);

        $selected = array_values(array_unique($validated['areas']));

        if (! Hash::check($validated['password'], $user->password)) {
            ActivityLogger::safe(fn () => ActivityLogger::selectiveDataCleared(
                $user,
                $selected,
                [],
                'failed',
                'Invalid Admin password'
            ));

            return response()->json([
                'message' => 'The password you entered is incorrect.',
                'errors' => ['password' => ['The password you entered is incorrect.']],
            ], 422);
        }

        $analysis = $this->analyzeSelectiveClear($selected, (int) $user->id);
        if (! $analysis['can_proceed']) {
            $reason = $analysis['dependency_warnings'][0] ?? 'Unsafe data dependency detected.';
            ActivityLogger::safe(fn () => ActivityLogger::selectiveDataCleared(
                $user,
                $selected,
                [],
                'failed',
                $reason
            ));

            return response()->json([
                'message' => $reason,
                'dependency_warnings' => $analysis['dependency_warnings'],
            ], 422);
        }

        $affectedCounts = [];

        try {
            DB::transaction(function () use ($selected, $user, &$affectedCounts) {
                $orderedKeys = [
                    'sales',
                    'stock_ins',
                    'stock_adjustments',
                    'order_suggestions',
                    'alerts',
                    'products',
                    'categories',
                ];

                foreach ($orderedKeys as $key) {
                    if (! in_array($key, $selected, true)) {
                        continue;
                    }

                    $count = 0;
                    foreach (self::SELECTIVE_CLEAR_AREAS[$key]['tables'] as $table) {
                        if (Schema::hasTable($table)) {
                            $count += DB::table($table)->delete();
                        }
                    }
                    $affectedCounts[$key] = $count;
                }
            });
        } catch (\Throwable $e) {
            report($e);
            ActivityLogger::safe(fn () => ActivityLogger::selectiveDataCleared(
                $user,
                $selected,
                [],
                'failed',
                'Database transaction rolled back'
            ));

            return response()->json([
                'message' => 'Selective data clearing failed and was rolled back. No data was modified.',
            ], 500);
        }

        ActivityLogger::safe(fn () => ActivityLogger::selectiveDataCleared(
            $user,
            $selected,
            $affectedCounts,
            'success'
        ));

        return response()->json([
            'message' => 'Selected operational data cleared successfully.',
            'areas' => $selected,
            'affected_counts' => $affectedCounts,
            'total_affected' => array_sum($affectedCounts),
        ]);
    }

    private function validateSelectiveAreas(Request $request): array
    {
        return $request->validate([
            'areas' => ['required', 'array', 'min:1'],
            'areas.*' => ['required', 'string', Rule::in(array_keys(self::SELECTIVE_CLEAR_AREAS))],
        ], [
            'areas.required' => 'Select at least one operational data area.',
            'areas.min' => 'Select at least one operational data area.',
            'areas.*.in' => 'One or more selected data areas are not supported.',
        ]);
    }

    private function analyzeSelectiveClear(array $selected, int $currentUserId): array
    {
        $areaRows = [];
        $totalCount = 0;

        foreach ($selected as $key) {
            $meta = self::SELECTIVE_CLEAR_AREAS[$key];
            $count = 0;

            foreach ($meta['tables'] as $table) {
                if (Schema::hasTable($table)) {
                    $count += (int) DB::table($table)->count();
                }
            }

            $totalCount += $count;
            $areaRows[] = [
                'key' => $key,
                'label' => $meta['label'],
                'description' => $meta['description'],
                'estimated_count' => $count,
            ];
        }

        $warnings = [];
        $has = fn (string $k) => in_array($k, $selected, true);

        if ($has('products')) {
            if (! $has('sales') && Schema::hasTable('sale_items') && DB::table('sale_items')->exists()) {
                $warnings[] = 'Products cannot be cleared while Sales & Transactions still reference them. Also select "Sales & Transactions".';
            }
            if (! $has('stock_ins') && Schema::hasTable('stock_ins') && DB::table('stock_ins')->exists()) {
                $warnings[] = 'Products cannot be cleared while Stock-In records still reference them. Also select "Stock-In & Defective POs".';
            }
            if (! $has('stock_adjustments') && Schema::hasTable('stock_adjustments') && DB::table('stock_adjustments')->exists()) {
                $warnings[] = 'Products cannot be cleared while Stock Adjustments still reference them. Also select "Stock Adjustments".';
            }
            if (! $has('order_suggestions') && Schema::hasTable('order_suggestions') && DB::table('order_suggestions')->exists()) {
                $warnings[] = 'Products cannot be cleared while Order Suggestions still reference them. Also select "Order Suggestions".';
            }
            if (! $has('alerts') && Schema::hasTable('alerts') && DB::table('alerts')->exists()) {
                $warnings[] = 'Products cannot be cleared while Low-Stock Alerts still reference them. Also select "Low-Stock Alerts".';
            }
        }

        if ($has('categories') && ! $has('products') && Schema::hasTable('products') && DB::table('products')->exists()) {
            $warnings[] = 'Hardware Categories cannot be cleared while Products still exist. Also select "Products & Inventory".';
        }

        return [
            'areas' => $areaRows,
            'total_estimated_count' => $totalCount,
            'dependency_warnings' => $warnings,
            'can_proceed' => count($warnings) === 0,
        ];
    }

}
