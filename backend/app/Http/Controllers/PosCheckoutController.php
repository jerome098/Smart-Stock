<?php

namespace App\Http\Controllers;

use App\Models\Product;
use App\Models\Sale;
use App\Models\SaleItem;
use App\Services\ActivityLogger;
use App\Services\BrevoMailer;
use App\Services\CapacityLimitService;
use App\Services\XenditGcashService;
use Illuminate\Http\JsonResponse;
use Illuminate\Http\Request;
use Illuminate\Support\Facades\Auth;
use Illuminate\Support\Facades\Cache;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Str;
use Illuminate\Validation\ValidationException;

class PosCheckoutController extends Controller
{
    /**
     * Resolve the authenticated user used for ownership checks.
     */
    protected function currentUser(): ?\App\Models\User
    {
        return Auth::user();
    }

    /**
     * Expand a stored unit-of-measure value into a complete English word.
     *
     * Inventory may store short forms ("pc", "kg"), but the POS must never show
     * abbreviations to the cashier. Unknown values pass through unchanged so a
     * shop-specific unit ("tray", "bundle") is never silently rewritten.
     */
    protected function unitWord(string $unit): string
    {
        $key = strtolower(trim($unit));

        $aliases = [
            'pc' => 'piece', 'pcs' => 'piece', 'pce' => 'piece',
            'piece' => 'piece', 'pieces' => 'piece',
            'kg' => 'kilogram', 'kgs' => 'kilogram', 'kilo' => 'kilogram',
            'kilos' => 'kilogram', 'kilogram' => 'kilogram', 'kilograms' => 'kilogram',
            'g' => 'gram', 'gr' => 'gram', 'gram' => 'gram', 'grams' => 'gram',
            'mg' => 'milligram', 'milligram' => 'milligram', 'milligrams' => 'milligram',
            'l' => 'liter', 'lt' => 'liter', 'ltr' => 'liter', 'liter' => 'liter',
            'liters' => 'liter', 'litre' => 'liter', 'litres' => 'liter',
            'ml' => 'milliliter', 'milliliter' => 'milliliter', 'milliliters' => 'milliliter',
            'm' => 'meter', 'mtr' => 'meter', 'meter' => 'meter', 'meters' => 'meter',
            'metre' => 'meter', 'metres' => 'meter',
            'cm' => 'centimeter', 'centimeter' => 'centimeter', 'centimeters' => 'centimeter',
            'mm' => 'millimeter', 'millimeter' => 'millimeter', 'millimeters' => 'millimeter',
            'ft' => 'foot', 'foot' => 'foot', 'feet' => 'foot',
            'in' => 'inch', 'inch' => 'inch', 'inches' => 'inch',
            'bx' => 'box', 'box' => 'box', 'boxes' => 'box',
            'sck' => 'sack', 'sack' => 'sack', 'sacks' => 'sack',
            'bag' => 'bag', 'bags' => 'bag', 'roll' => 'roll', 'rolls' => 'roll',
            'set' => 'set', 'sets' => 'set', 'pack' => 'pack', 'packs' => 'pack',
            'bundle' => 'bundle', 'bundles' => 'bundle', 'can' => 'can', 'cans' => 'can',
            'bottle' => 'bottle', 'bottles' => 'bottle', 'tube' => 'tube', 'tubes' => 'tube',
            'sheet' => 'sheet', 'sheets' => 'sheet', 'board' => 'board', 'boards' => 'board',
            'gallon' => 'gallon', 'gallons' => 'gallon', 'length' => 'length', 'lengths' => 'length',
        ];

        return $aliases[$key] ?? ($key !== '' ? $key : 'piece');
    }

    /**
     * Cashier-safe product catalog for the POS screen.
     *
     * BRD (POS): "The system shall allow the user to search for an item by its
     * name or ID" and staff may browse available hardware items.
     *
     * BRD (Inventory) Security keeps the full Admin inventory endpoints closed to
     * Staff, so this endpoint exposes only the fields a cashier legitimately
     * needs — no supplier data, no audit timestamps. Deactivated products are
     * excluded so discontinued items cannot be rung up.
     */
    public function catalog(Request $request): JsonResponse
    {
        if (! Auth::check()) {
            return response()->json(['message' => 'Authentication required.'], 401);
        }

        $user = $this->currentUser();
        $devMode = $user && $user->isAdmin() && $request->boolean('dev_mode');
        $search = trim((string) $request->query('search', ''));

        $query = Product::query()
            ->where('is_listed', true)
            ->where('is_active', true)
            ->where('is_defect', false)
            ->where('price', $devMode ? '>=' : '>', 0)
            // reorder_threshold is included because the POS stock badge needs it to
            // show the same low/out-of-stock styling as the Admin inventory list.
            ->select([
                'id', 'name', 'sku', 'category', 'price', 'current_stock',
                'reorder_threshold', 'receiving_unit', 'pieces_per_receiving_unit',
                'is_active', 'is_defect', 'updated_at',
            ])
            ->addSelect([
                'last_supplier_active' => function ($sub) {
                    $sub->select('suppliers.is_active')
                        ->from('stock_ins')
                        ->leftJoin('suppliers', 'stock_ins.supplier_id', '=', 'suppliers.id')
                        ->whereColumn('stock_ins.product_id', 'products.id')
                        ->orderByDesc('stock_ins.created_at')
                        ->orderByDesc('stock_ins.id')
                        ->limit(1);
                },
                'last_sold_at' => function ($sub) {
                    $sub->select('sales.created_at')
                        ->from('sale_items')
                        ->join('sales', 'sale_items.sale_id', '=', 'sales.id')
                        ->whereColumn('sale_items.product_id', 'products.id')
                    ->whereNull('sales.refunded_at')
                        ->orderByDesc('sales.created_at')
                        ->orderByDesc('sale_items.id')
                        ->limit(1);
                },
            ])
            ->orderByDesc('updated_at');

        if ($search !== '') {
            // Case-insensitive search portable across PostgreSQL, MySQL, and SQLite.
            $like = '%' . mb_strtolower($search) . '%';

            $query->where(function ($q) use ($search, $like) {
                $q->whereRaw('LOWER(name) LIKE ?', [$like])
                    ->orWhereRaw('LOWER(sku) LIKE ?', [$like]);

                if (ctype_digit($search)) {
                    $q->orWhere('id', (int) $search);
                }
            });
        }

        // Float both newly added/updated products and recently sold products to
        // the start of the POS catalog by their latest activity timestamp.
        $ordered = $query->get()->sort(function (Product $a, Product $b) {
            $aSold = $a->last_sold_at ? strtotime((string) $a->last_sold_at) : 0;
            $bSold = $b->last_sold_at ? strtotime((string) $b->last_sold_at) : 0;
            $aUpd = $a->updated_at ? $a->updated_at->getTimestamp() : 0;
            $bUpd = $b->updated_at ? $b->updated_at->getTimestamp() : 0;

            $aLatest = max($aSold, $aUpd);
            $bLatest = max($bSold, $bUpd);
            if ($aLatest !== $bLatest) {
                return $bLatest <=> $aLatest;
            }
            return $b->id <=> $a->id;
        })->values();

        return response()->json($ordered->map(fn (Product $product) => $this->formatCatalogProduct($product)));
    }

    /**
     * Shape a product row for the POS: cashier-safe fields plus the unit of
     * measure actually being sold. Shared by the catalog endpoint and the
     * checkout response (so the UI can update stock without a reload).
     */
    private function formatCatalogProduct(Product $product): array
    {
        $piecesPerUnit = (int) ($product->pieces_per_receiving_unit ?: 1);
        $receivingUnit = trim((string) ($product->receiving_unit ?: '')) ?: 'piece';

        // What the cashier hands over is the base stock unit, because
        // current_stock and price are both kept per base unit. When the
        // receiving unit packs several pieces (1 box = 10), the base unit is
        // the piece; when it is already the base unit (1 kilo = 1), it is
        // sold as-is. This is the "unit of measure" shown on the POS.
        $sellUnit = $this->unitWord($piecesPerUnit > 1 ? 'piece' : $receivingUnit);

        return [
            'id' => $product->id,
            'name' => $product->name,
            'sku' => $product->sku,
            'category' => $product->category,
            'price' => $product->price,
            'current_stock' => $product->current_stock,
            'reorder_threshold' => $product->reorder_threshold,
            'is_active' => (bool) $product->is_active,
            'is_defect' => (bool) $product->is_defect,
            'last_supplier_active' => $product->last_supplier_active !== null ? (bool) $product->last_supplier_active : null,
            'updated_at' => $product->updated_at,
            'receiving_unit' => $this->unitWord($receivingUnit),
            'pieces_per_receiving_unit' => $piecesPerUnit,
            // Always a complete word ("piece", "kilogram") — never "pc"/"kg".
            'sell_unit' => $sellUnit,
        ];
    }

    /**
     * Process POS checkout - atomic transaction for sale and inventory deduction.
     */
    public function checkout(Request $request): JsonResponse
    {
        $user = $this->currentUser();
        if (! $user) {
            return response()->json(['message' => 'Authentication required.'], 401);
        }

        if ($limitResp = CapacityLimitService::limitExceededResponse('transactions')) {
            return $limitResp;
        }

        try {
            $validated = $request->validate([
                'cart_items' => 'required|array|min:1',
                'cart_items.*.product_id' => 'required|integer|exists:products,id',
                'cart_items.*.quantity' => 'required|integer|min:1',
                'payment_amount' => 'required|numeric|min:0',
            ]);
        } catch (ValidationException $exception) {
            return response()->json([
                'message' => 'Validation failed.',
                'errors' => $exception->errors(),
            ], 422);
        }

        $devMode = $user->isAdmin() && $request->boolean('dev_mode');
        $normalizedForDedup = $this->normalizeCartItems($validated['cart_items']);
        $dedupKey = 'pos_checkout_dedup:' . $user->id . ':' . md5(json_encode([
            $normalizedForDedup,
            round((float) $validated['payment_amount'], 2),
        ]));
        if (! Cache::add($dedupKey, true, now()->addSeconds(5))) {
            return response()->json([
                'message' => 'Duplicate checkout detected. Please wait a moment before submitting the same sale again.',
            ], 409);
        }

        return DB::transaction(function () use ($user, $validated, $devMode) {
            $cartItems = $this->normalizeCartItems($validated['cart_items']);
            $paymentAmount = (float) $validated['payment_amount'];

            $subtotal = 0.0;
            $saleItemsData = [];

            foreach ($cartItems as $cartItem) {
                $product = Product::findOrFail($cartItem['product_id']);

                // BRD (Inventory): discontinued items are deactivated, so they must
                // not be sellable even if a stale cart still references them.
                $invalidPrice = $devMode ? (float) $product->price < 0 : (float) $product->price <= 0;
                if (! $product->is_active || ! $product->is_listed || $product->is_defect || $invalidPrice) {
                    return response()->json([
                        'message' => 'This item is no longer available.',
                        'product_id' => $product->id,
                        'product_name' => $product->name,
                    ], 409);
                }

                if ($product->current_stock < $cartItem['quantity']) {
                    return response()->json([
                        'message' => 'Insufficient stock.',
                        'product_id' => $product->id,
                        'product_name' => $product->name,
                        'available_stock' => $product->current_stock,
                        'requested_quantity' => $cartItem['quantity'],
                    ], 409);
                }

                $unitPrice = (float) $product->price;
                $lineTotal = round($unitPrice * $cartItem['quantity'], 2);
                $subtotal = round($subtotal + $lineTotal, 2);

                $saleItemsData[] = [
                    'product_id' => $product->id,
                    'name' => $product->name,
                    'unit' => $product->sell_unit ?? 'pc',
                    'quantity' => $cartItem['quantity'],
                    'unit_price' => $unitPrice,
                    'line_total' => $lineTotal,
                ];
            }

            // No tax applied: the store sells at listed price (VAT-inclusive).
            $totalAmount = $subtotal;

            if ($paymentAmount < $totalAmount) {
                return response()->json([
                    'message' => 'Payment amount is insufficient.',
                    'total_amount' => $totalAmount,
                    'payment_amount' => $paymentAmount,
                ], 402);
            }

            $changeAmount = round($paymentAmount - $totalAmount, 2);

            $sale = Sale::create([
                'user_id' => $user->id,
                'total_amount' => $totalAmount,
                'payment_amount' => $paymentAmount,
                'change_amount' => $changeAmount,
                // Admin POS vs cashier POS: the same checkout endpoint serves
                // both terminals, so the channel is stamped from the signed-in
                // user's role and stays fixed for the life of the record.
                'channel' => $user->isAdmin() ? 'admin' : 'cashier',
                'payment_method' => 'cash',
            ]);

            foreach ($saleItemsData as $itemData) {
                SaleItem::create([
                    'sale_id' => $sale->id,
                    'product_id' => $itemData['product_id'],
                    'quantity' => $itemData['quantity'],
                    'unit_price' => $itemData['unit_price'],
                    'line_total' => $itemData['line_total'],
                ]);

                $stockUpdated = Product::whereKey($itemData['product_id'])
                    ->where('current_stock', '>=', $itemData['quantity'])
                    ->decrement('current_stock', $itemData['quantity']);

                if ($stockUpdated < 1) {
                    throw new \RuntimeException('Stock changed while processing checkout.');
                }
            }

            // Sales remain the source of truth on the Transactions page, but a
            // sale_completed row is also written to the audit stream so the POS
            // Checkout page's Recent Activity List has a feed. The Products feed
            // excludes sale_completed, so inventory activity stays unaffected.
            ActivityLogger::safe(fn () => ActivityLogger::saleCompleted($user, $sale, $saleItemsData));

            $this->notifyLowStockProducts(array_column($saleItemsData, 'product_id'));

            $receiptNo = 'SS-' . str_pad((string) $sale->id, 6, '0', STR_PAD_LEFT);
            try {
                BrevoMailer::sendSaleInvoice(
                    $user,
                    $receiptNo,
                    'cash',
                    (float) $totalAmount,
                    (float) $paymentAmount,
                    (float) $changeAmount,
                    $saleItemsData
                );
            } catch (\Throwable) {
                // Best-effort sales invoice email to the transaction actor.
            }

            return response()->json([
                'message' => 'Checkout completed successfully.',
                'sale_id' => $sale->id,
                'receipt_no' => $receiptNo,
                'channel' => $sale->channel,
                'payment_method' => $sale->payment_method ?? 'cash',
                'payment_reference' => $sale->payment_reference,
                'subtotal_amount' => $subtotal,
                'total_amount' => $totalAmount,
                'payment_amount' => $paymentAmount,
                'change_amount' => $changeAmount,
                'change' => $changeAmount,
                // Post-sale stock snapshot in the same shape as the catalog, so
                // the POS can refresh its product table the instant the sale
                // completes instead of waiting for a page reload.
                'products' => Product::query()
                    ->whereIn('id', array_column($saleItemsData, 'product_id'))
                    ->get()
                    ->map(fn (Product $product) => $this->formatCatalogProduct($product))
                    ->all(),
            ], 200);
        });
    }

    /**
     * Initiate a Xendit GCash (Test Mode / Sandbox) checkout session for the current cart.
     *
     * Validates stock & availability first, creates a GCash-only Xendit invoice,
     * and caches the validated cart snapshot until the customer completes payment.
     */
    public function initiateGcash(Request $request): JsonResponse
    {
        $user = $this->currentUser();
        if (! $user) {
            return response()->json(['message' => 'Authentication required.'], 401);
        }

        if (! XenditGcashService::isConfigured()) {
            return response()->json([
                'message' => 'GCash sandbox is not configured yet. Please set XENDIT_SECRET_KEY.',
            ], 503);
        }

        try {
            $validated = $request->validate([
                'cart_items' => 'required|array|min:1',
                'cart_items.*.product_id' => 'required|integer|exists:products,id',
                'cart_items.*.quantity' => 'required|integer|min:1',
            ]);
        } catch (ValidationException $exception) {
            return response()->json([
                'message' => 'Validation failed.',
                'errors' => $exception->errors(),
            ], 422);
        }

        $devMode = $user->isAdmin() && $request->boolean('dev_mode');
        $cartItems = $this->normalizeCartItems($validated['cart_items']);
        $subtotal = 0.0;
        $invoiceItems = [];

        foreach ($cartItems as $cartItem) {
            $product = Product::findOrFail($cartItem['product_id']);

            $invalidPrice = $devMode ? (float) $product->price < 0 : (float) $product->price <= 0;
            if (! $product->is_active || ! $product->is_listed || $product->is_defect || $invalidPrice) {
                return response()->json([
                    'message' => 'This item is no longer available.',
                    'product_id' => $product->id,
                    'product_name' => $product->name,
                ], 409);
            }

            if ($product->current_stock < $cartItem['quantity']) {
                return response()->json([
                    'message' => 'Insufficient stock.',
                    'product_id' => $product->id,
                    'product_name' => $product->name,
                    'available_stock' => $product->current_stock,
                    'requested_quantity' => $cartItem['quantity'],
                ], 409);
            }

            $unitPrice = (float) $product->price;
            $lineTotal = round($unitPrice * $cartItem['quantity'], 2);
            $subtotal = round($subtotal + $lineTotal, 2);

            $invoiceItems[] = [
                'name' => $product->name,
                'quantity' => $cartItem['quantity'],
                'price' => $unitPrice,
            ];
        }

        if ($subtotal <= 0 && ! $devMode) {
            return response()->json([
                'message' => 'GCash requires a total greater than ₱0.00.',
            ], 422);
        }

        $externalId = 'SS-GC-' . now()->format('YmdHis') . '-' . Str::upper(Str::random(4));
        $itemCount = array_sum(array_column($cartItems, 'quantity'));
        $description = "Smart-Stock POS ({$itemCount} " . ($itemCount === 1 ? 'item' : 'items') . ')';

        // Xendit requires a positive invoice amount (>= ₱1.00). In Dev Mode with a
        // ₱0.00 cart, create a nominal ₱1.00 sandbox invoice so the QR flow still
        // works end-to-end while Smart-Stock records the true ₱0.00 sale total.
        $xenditAmount = $subtotal > 0 ? $subtotal : 1.00;
        $xenditItems = $subtotal > 0
            ? $invoiceItems
            : [['name' => $description . ' (Dev Mode ₱0.00)', 'quantity' => 1, 'price' => 1.00]];

        try {
            $invoice = XenditGcashService::createInvoice(
                $externalId,
                $xenditAmount,
                $xenditItems,
                $description
            );
        } catch (\Throwable $e) {
            return response()->json([
                'message' => $e->getMessage() ?: 'Unable to start GCash payment session.',
            ], 502);
        }

        $invoiceId = $invoice['id'];
        Cache::put($this->gcashCacheKey($invoiceId), [
            'invoice_id' => $invoiceId,
            'external_id' => $invoice['external_id'],
            'user_id' => $user->id,
            'channel' => $user->isAdmin() ? 'admin' : 'cashier',
            'cart_items' => $cartItems,
            'total_amount' => $subtotal,
            'dev_mode' => $devMode,
            'completed_payload' => null,
        ], now()->addMinutes(20));

        return response()->json([
            'invoice_id' => $invoiceId,
            'external_id' => $invoice['external_id'],
            'invoice_url' => $invoice['invoice_url'],
            'status' => $invoice['status'],
            'expiry_date' => $invoice['expiry_date'],
            'total_amount' => $subtotal,
            'sandbox' => XenditGcashService::isSandbox(),
        ]);
    }

    /**
     * Poll Xendit for GCash invoice payment status; atomically finalize the sale once PAID.
     */
    public function gcashStatus(Request $request, string $invoiceId): JsonResponse
    {
        $user = $this->currentUser();
        if (! $user) {
            return response()->json(['message' => 'Authentication required.'], 401);
        }

        $cacheKey = $this->gcashCacheKey($invoiceId);
        $pending = Cache::get($cacheKey);

        if (! is_array($pending)) {
            return response()->json([
                'message' => 'GCash payment session not found or has expired.',
                'status' => 'EXPIRED',
                'completed' => false,
            ], 404);
        }

        if ((int) $pending['user_id'] !== (int) $user->id && ! $user->isAdmin()) {
            return response()->json(['message' => 'Forbidden.'], 403);
        }

        if (is_array($pending['completed_payload'] ?? null)) {
            return response()->json(array_merge([
                'status' => 'PAID',
                'completed' => true,
            ], $pending['completed_payload']));
        }

        try {
            $invoice = XenditGcashService::getInvoice($invoiceId);
        } catch (\Throwable $e) {
            return response()->json([
                'message' => $e->getMessage() ?: 'Unable to check GCash status.',
                'status' => 'PENDING',
                'completed' => false,
            ], 502);
        }

        $status = $invoice['status'];

        if (! in_array($status, ['PAID', 'SETTLED'], true)) {
            return response()->json([
                'status' => $status,
                'completed' => false,
                'invoice_id' => $invoiceId,
                'external_id' => $pending['external_id'],
            ]);
        }

        // Idempotency guard: if a sale already exists for this Xendit invoice, return it.
        $existingSale = Sale::where('payment_reference', $invoiceId)->first();
        if ($existingSale) {
            $payload = [
                'message' => 'GCash payment completed successfully.',
                'sale_id' => $existingSale->id,
                'receipt_no' => 'SS-' . str_pad((string) $existingSale->id, 6, '0', STR_PAD_LEFT),
                'channel' => $existingSale->channel,
                'payment_method' => 'gcash',
                'payment_reference' => $invoiceId,
                'subtotal_amount' => (float) $existingSale->total_amount,
                'total_amount' => (float) $existingSale->total_amount,
                'payment_amount' => (float) $existingSale->payment_amount,
                'change_amount' => 0.0,
                'change' => 0.0,
                'products' => [],
            ];
            $pending['completed_payload'] = $payload;
            Cache::put($cacheKey, $pending, now()->addMinutes(20));

            return response()->json(array_merge(['status' => 'PAID', 'completed' => true], $payload));
        }

        return DB::transaction(function () use ($user, $pending, $invoiceId, $cacheKey) {
            $subtotal = 0.0;
            $saleItemsData = [];

            $pendingDevMode = (bool) ($pending['dev_mode'] ?? false);

            foreach ($pending['cart_items'] as $cartItem) {
                $product = Product::findOrFail($cartItem['product_id']);

                $invalidPrice = $pendingDevMode ? (float) $product->price < 0 : (float) $product->price <= 0;
                if (! $product->is_active || ! $product->is_listed || $product->is_defect || $invalidPrice) {
                    return response()->json([
                        'message' => 'An item in this cart is no longer available.',
                        'status' => 'FAILED',
                        'completed' => false,
                    ], 409);
                }

                if ($product->current_stock < $cartItem['quantity']) {
                    return response()->json([
                        'message' => 'Insufficient stock to complete this GCash sale.',
                        'status' => 'FAILED',
                        'completed' => false,
                    ], 409);
                }

                $unitPrice = (float) $product->price;
                $lineTotal = round($unitPrice * $cartItem['quantity'], 2);
                $subtotal = round($subtotal + $lineTotal, 2);

                $saleItemsData[] = [
                    'product_id' => $product->id,
                    'name' => $product->name,
                    'unit' => $product->sell_unit ?? 'pc',
                    'quantity' => $cartItem['quantity'],
                    'unit_price' => $unitPrice,
                    'line_total' => $lineTotal,
                ];
            }

            $sale = Sale::create([
                'user_id' => $user->id,
                'total_amount' => $subtotal,
                'payment_amount' => $subtotal,
                'change_amount' => 0.0,
                'channel' => $pending['channel'],
                'payment_method' => 'gcash',
                'payment_reference' => $invoiceId,
            ]);

            foreach ($saleItemsData as $itemData) {
                SaleItem::create([
                    'sale_id' => $sale->id,
                    'product_id' => $itemData['product_id'],
                    'quantity' => $itemData['quantity'],
                    'unit_price' => $itemData['unit_price'],
                    'line_total' => $itemData['line_total'],
                ]);

                $stockUpdated = Product::whereKey($itemData['product_id'])
                    ->where('current_stock', '>=', $itemData['quantity'])
                    ->decrement('current_stock', $itemData['quantity']);

                if ($stockUpdated < 1) {
                    throw new \RuntimeException('Stock changed while completing GCash checkout.');
                }
            }

            ActivityLogger::safe(fn () => ActivityLogger::saleCompleted($user, $sale, $saleItemsData));

            $this->notifyLowStockProducts(array_column($saleItemsData, 'product_id'));

            $receiptNo = 'SS-' . str_pad((string) $sale->id, 6, '0', STR_PAD_LEFT);
            try {
                BrevoMailer::sendSaleInvoice(
                    $user,
                    $receiptNo,
                    'gcash',
                    (float) $subtotal,
                    (float) $subtotal,
                    0.0,
                    $saleItemsData
                );
            } catch (\Throwable) {
                // Best-effort sales invoice email to the transaction actor.
            }

            $payload = [
                'message' => 'GCash payment completed successfully.',
                'sale_id' => $sale->id,
                'receipt_no' => $receiptNo,
                'channel' => $sale->channel,
                'payment_method' => 'gcash',
                'payment_reference' => $invoiceId,
                'subtotal_amount' => $subtotal,
                'total_amount' => $subtotal,
                'payment_amount' => $subtotal,
                'change_amount' => 0.0,
                'change' => 0.0,
                'products' => Product::query()
                    ->whereIn('id', array_column($saleItemsData, 'product_id'))
                    ->get()
                    ->map(fn (Product $product) => $this->formatCatalogProduct($product))
                    ->all(),
            ];

            $pending['completed_payload'] = $payload;
            Cache::put($cacheKey, $pending, now()->addMinutes(20));

            return response()->json(array_merge([
                'status' => 'PAID',
                'completed' => true,
            ], $payload));
        });
    }

    private function gcashCacheKey(string $invoiceId): string
    {
        return 'pos_gcash_session:' . $invoiceId;
    }

    /**
     * Combine duplicate product selections so each product is checked and deducted once.
     */
    private function normalizeCartItems(array $cartItems): array
    {
        $normalized = [];

        foreach ($cartItems as $cartItem) {
            $productId = (int) $cartItem['product_id'];
            $quantity = (int) $cartItem['quantity'];

            if (! isset($normalized[$productId])) {
                $normalized[$productId] = [
                    'product_id' => $productId,
                    'quantity' => 0,
                ];
            }

            $normalized[$productId]['quantity'] += $quantity;
        }

        return array_values($normalized);
    }

    /**
     * Tier 1 (#1): Notify valid Store Admins via Brevo when checked-out items
     * cross into low-stock or out-of-stock status (6h per-product cooldown).
     *
     * @param  array<int, int>  $productIds
     */
    private function notifyLowStockProducts(array $productIds): void
    {
        $ids = array_values(array_unique(array_map('intval', $productIds)));
        if (empty($ids)) {
            return;
        }

        try {
            $lowItems = Product::query()
                ->whereIn('id', $ids)
                ->where('is_active', true)
                ->where('is_defect', false)
                ->whereColumn('current_stock', '<=', 'reorder_threshold')
                ->get(['id', 'name', 'sku', 'current_stock', 'reorder_threshold'])
                ->map(fn (Product $p): array => [
                    'id' => (int) $p->id,
                    'name' => (string) $p->name,
                    'sku' => (string) ($p->sku ?? '—'),
                    'current_stock' => (int) $p->current_stock,
                    'reorder_threshold' => (int) $p->reorder_threshold,
                    'severity' => (int) $p->current_stock <= 0 ? 'critical' : 'low',
                ])
                ->all();

            if (! empty($lowItems)) {
                BrevoMailer::sendLowStockAlert($lowItems, false);
            }
        } catch (\Throwable) {
            // Best-effort inventory alert: never block checkout.
        }
    }
}