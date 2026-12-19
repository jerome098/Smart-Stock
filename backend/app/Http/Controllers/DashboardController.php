<?php

namespace App\Http\Controllers;

use App\Models\Product;
use App\Models\Sale;
use App\Models\StockAdjustment;
use App\Models\StockIn;
use App\Models\Supplier;
use App\Models\User;
use App\Services\ActivityLogger;
use App\Services\BrevoMailer;
use App\Services\DefectStockRouter;
use Illuminate\Http\JsonResponse;
use Illuminate\Http\Request;
use Illuminate\Support\Facades\Auth;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Schema;

class DashboardController extends Controller
{
    /**
     * Dashboard API: aggregate stats for the 4 stat cards.
     */
    public function stats(): JsonResponse
    {
        $user = Auth::user();
        if (! $user) {
            return response()->json(['message' => 'Unauthenticated'], 401);
        }

        // Total products (admin sees all non-defect catalogue items)
        $totalProducts = Product::where('is_defect', false)->count();

        // Total revenue from all sales
        $totalRevenue = (float) Sale::whereNull('refunded_at')->sum('total_amount');

        // Low stock count: active products above 0 and at or below reorder threshold
        $lowStockCount = Product::where('is_active', true)
            ->where('current_stock', '>', 0)
            ->whereColumn('current_stock', '<=', 'reorder_threshold')
            ->count();

        // Critical / out of stock count: active products with zero or less on hand
        $criticalStockCount = Product::where('is_active', true)
            ->where('current_stock', '<=', 0)
            ->count();
        $totalSales = Sale::whereNull('refunded_at')->count();

        // Active suppliers (for admin overview)
        $supplierCount = Supplier::active()->count();

        // Total units received across all stock-in records
        $stockReceivedUnits = (int) StockIn::sum('quantity_received');

        return response()->json([
            'total_products'     => $totalProducts,
            'total_revenue'      => $totalRevenue,
            'low_stock_count'    => $lowStockCount,
            'critical_stock_count' => $criticalStockCount,
            'total_sales'        => $totalSales,
            'supplier_count'     => $supplierCount,
            'stock_received_units' => $stockReceivedUnits,
        ]);
    }

    /**
     * Dashboard API: total revenue grouped by date for the line chart.
     * Returns last 30 days of daily revenue.
     */
    public function revenueChart(): JsonResponse
    {
        $user = Auth::user();
        if (! $user) {
            return response()->json(['message' => 'Unauthenticated'], 401);
        }

        $days = 30;

        // Build a date range for the labels
        $labels = [];
        $values = [];
        $revenueMap = [];

        // Get aggregated revenue per day
        $rows = Sale::select(
                DB::raw("DATE(created_at) as date"),
                DB::raw("SUM(total_amount) as total")
            )
            ->where('created_at', '>=', now()->subDays($days - 1)->startOfDay())
            ->whereNull('refunded_at')
            ->groupBy(DB::raw("DATE(created_at)"))
            ->orderBy('date')
            ->get()
            ->pluck('total', 'date');

        // Fill in every day in the range so chart is continuous
        for ($i = $days - 1; $i >= 0; $i--) {
            $dateKey = now()->subDays($i)->format('Y-m-d');
            $labels[] = now()->subDays($i)->format('M d');
            $values[] = (float) ($rows[$dateKey] ?? 0);
        }

        return response()->json([
            'labels' => $labels,
            'values' => $values,
        ]);
    }

    /**
     * Dashboard API: top selling products ranked by total quantity sold.
     */
    public function topProducts(): JsonResponse
    {
        $user = Auth::user();
        if (! $user) {
            return response()->json(['message' => 'Unauthenticated'], 401);
        }

        $products = DB::table('sale_items')
            ->join('sales', 'sale_items.sale_id', '=', 'sales.id')
            ->whereNull('sales.refunded_at')
            ->join('products', 'sale_items.product_id', '=', 'products.id')
            ->select(
                'products.id',
                'products.name',
                'products.sku',
                DB::raw('SUM(sale_items.quantity) as total_qty'),
                DB::raw('SUM(sale_items.line_total) as total_revenue')
            )
            ->groupBy('products.id', 'products.name', 'products.sku')
            ->orderByDesc('total_qty')
            ->limit(5)
            ->get();

        return response()->json($products);
    }

    /**
     * Dashboard API: recent stock-in transactions.
     */
    public function recentStockIns(): JsonResponse
    {
        $user = Auth::user();
        if (! $user) {
            return response()->json(['message' => 'Unauthenticated'], 401);
        }

        $stockIns = StockIn::with(['product', 'supplier', 'staff'])
            ->latest()
            ->limit(5)
            ->get()
            ->map(function ($si) {
                return [
                    'id'              => $si->id,
                    'product_name'    => $si->product?->name ?? '—',
                    'sku'             => $si->product?->sku ?? '—',
                    'supplier_name'   => $si->supplier?->name ?? '—',
                    'quantity'        => $si->quantity_received,
                    'unit'            => $si->unit_of_measure,
                    'staff_name'      => $si->staff?->name ?? '—',
                    'note'            => $si->note ?: null,
                    'date'            => $si->created_at->format('m/d/Y H:i'),
                ];
            });

        return response()->json($stockIns);
    }

    /**
     * Public aggregate figures for the landing page hero counters.
     *
     * Returns counts only (no prices, stock levels or per-user data) so the
     * marketing page can show live numbers to signed-out visitors.
     */
    public function publicStats(): JsonResponse
    {
        $topProduct = DB::table('sale_items')
            ->join('sales', 'sale_items.sale_id', '=', 'sales.id')
            ->whereNull('sales.refunded_at')
            ->join('products', 'sale_items.product_id', '=', 'products.id')
            ->select('products.name', DB::raw('SUM(sale_items.quantity) as total_qty'))
            ->groupBy('products.id', 'products.name')
            ->orderByDesc('total_qty')
            ->first();

        return response()->json([
            'product_count'        => Product::count(),
            'supplier_count'       => Supplier::active()->count(),
            'sale_count'           => Sale::whereNull('refunded_at')->count(),
            'stock_received_units' => (int) StockIn::sum('quantity_received'),
            'top_product'          => $topProduct
                ? ['name' => $topProduct->name, 'total_qty' => (int) $topProduct->total_qty]
                : null,
        ]);
    }

    /**
     * SS-35: Automated restocking suggestions based on sales demand.
     *
     * BRD Must: "The system shall generate automated restocking
     * suggestions for Admins based on sales demand."
     *
     * BRD Reliability/Performance: forecasting now runs in the nightly
     * `forecast:orders` job (see App\Services\ForecastingService) which writes
     * pre-computed rows to `order_suggestions`. This endpoint simply reads
     * those rows, so loading the dashboard does not slow the application down.
     *
     * The response shape is preserved for the existing dashboard JavaScript.
     */
    public function restockSuggestions(Request $request): JsonResponse
    {
        $user = Auth::user();
        if (! $user) {
            return response()->json(['message' => 'Unauthenticated'], 401);
        }

        $status = (string) $request->query('status', \App\Models\OrderSuggestion::STATUS_ACTIVE);

        $query = \App\Models\OrderSuggestion::with(
            'product:id,name,sku,category,price,current_stock,reorder_threshold'
        )
            ->orderByRaw("CASE urgency WHEN 'critical' THEN 0 WHEN 'low' THEN 1 ELSE 2 END")
            ->orderByDesc('suggested_qty');

        if ($status !== 'all') {
            $query->where('status', $status);
        }

        // Units sold per product inside the BRD's fixed 30-day window, so the
        // overview table can keep showing the "sold in window" column.
        $windowDays = \App\Services\ForecastingService::WINDOW_DAYS;
        $soldMap = DB::table('sale_items')
            ->join('sales', 'sale_items.sale_id', '=', 'sales.id')
            ->where('sales.created_at', '>=', now()->subDays($windowDays - 1)->startOfDay())
            ->whereNull('sales.refunded_at')
            ->groupBy('sale_items.product_id')
            ->select('sale_items.product_id', DB::raw('SUM(sale_items.quantity) as total_qty'))
            ->pluck('total_qty', 'product_id');

        $suggestions = $query->get()->map(function ($s) use ($soldMap) {
            $avgDaily = (float) $s->avg_daily;

            return [
                'id'               => $s->id,
                'product_id'       => $s->product_id,
                'sku'              => $s->product?->sku ?? '—',
                'name'             => $s->product?->name ?? '—',
                'category'         => $s->product?->category ?? '—',
                'current_stock'    => $s->current_stock,
                'reorder_threshold'=> $s->product?->reorder_threshold ?? 0,
                'sold_in_window'   => (int) ($soldMap[$s->product_id] ?? 0),
                'window_days'      => $s->window_days,
                'avg_daily'        => round($avgDaily, 2),
                'reorder_point'    => (float) $s->reorder_point,
                'days_until_out'   => $avgDaily > 0 ? round($s->current_stock / $avgDaily, 1) : null,
                'suggested_qty'    => (int) ceil((float) $s->suggested_qty),
                'urgency'          => $s->urgency,
                'status'           => $s->status,
                'reason'           => $s->reason,
                'generated_at'     => optional($s->generated_at)->format('M d, Y g:i A'),
            ];
        })->values()->all();

        return response()->json([
            'window_days' => \App\Services\ForecastingService::WINDOW_DAYS,
            'cover_days'  => \App\Services\ForecastingService::COVER_DAYS,
            'safety_days' => \App\Services\ForecastingService::SAFETY_DAYS,
            'count'       => count($suggestions),
            'suggestions' => $suggestions,
        ]);
    }

    /**
     * Attach the shared Transactions search clause (receipt / cashier / product).
     *
     * Receipt numbers are displayed as "SS-000190" but stored as the sale's
     * numeric primary key, so the prefix and zero padding are stripped before
     * comparing against `id`. A plain `ctype_digit()` check (the previous
     * behaviour) never matched the value the Admin actually sees on screen.
     */
    private function applyTransactionSearch($query, string $search): void
    {
        if ($search === '') {
            return;
        }

        $like = '%' . mb_strtolower($search) . '%';

        $receiptId = null;
        if (preg_match('/^(?:SS-?)?0*(\d+)$/i', $search, $matches)) {
            $receiptId = (int) $matches[1];
        }

        $query->where(function ($q) use ($like, $receiptId) {
            if ($receiptId !== null) {
                $q->where('id', $receiptId);
            }

            // Cashier name — case-insensitive across PostgreSQL, MySQL, and SQLite.
            $q->orWhereHas('cashier', function ($uq) use ($like) {
                $uq->whereRaw('LOWER(name) LIKE ?', [$like]);
            });

            // Product name / SKU on any line item of the sale.
            $q->orWhereHas('items.product', function ($pq) use ($like) {
                $pq->whereRaw('LOWER(name) LIKE ?', [$like])
                    ->orWhereRaw('LOWER(sku) LIKE ?', [$like]);
            });
        });
    }

    /**
     * Apply the optional column sort chosen from the table headers.
     *
     * Accepts: receipt | channel | cashier | items | total | date (asc|desc).
     * Anything else falls back to the default newest-first order.
     */
    private function applyTransactionSort($query, ?string $sortBy, string $sortDir): void
    {
        $columns = ['receipt', 'channel', 'cashier', 'items', 'total', 'date'];

        if (! $sortBy || ! in_array($sortBy, $columns, true)) {
            $query->orderByDesc('created_at');

            return;
        }

        switch ($sortBy) {
            case 'receipt':
                $query->orderBy('id', $sortDir);
                break;
            case 'channel':
                $query->orderBy('channel', $sortDir);
                break;
            case 'cashier':
                $query->orderBy(
                    \App\Models\User::select('name')->whereColumn('users.id', 'sales.user_id'),
                    $sortDir
                );
                break;
            case 'items':
                // items_count is a SUM of line-item quantities, not a column.
                $query->withSum('items', 'quantity')->orderBy('items_sum_quantity', $sortDir);
                break;
            case 'total':
                $query->orderBy('total_amount', $sortDir);
                break;
            case 'date':
                $query->orderBy('created_at', $sortDir);
                break;
        }

        // Stable tiebreaker so equal values don't shuffle between pages.
        $query->orderByDesc('id');
    }

    /**
     * SS-24: Paginated transaction history with staff name (Admin only).
     * BRD Must: "Admins to view the transaction history and the staff
     * member who processed them."
     *
     * Supports: ?page= &per_page= &search= &cashier_id= &date_from= &date_to=
     *           &sort_by= &sort_dir=
     * Returns each sale with receipt no, date, cashier, items, totals.
     */
    public function transactionHistory(Request $request, bool $cashierOnly = false): JsonResponse
    {
        $user = Auth::user();
        if (! $user) {
            return response()->json(['message' => 'Unauthenticated'], 401);
        }

        $validated = $request->validate([
            'page'       => 'sometimes|integer|min:1',
            'per_page'   => 'sometimes|integer|min:1|max:100',
            'all'        => 'sometimes|boolean',
            'search'     => 'sometimes|nullable|string|max:100',
            'cashier_id' => 'sometimes|nullable|integer',
            'channel'    => 'sometimes|nullable|in:admin,cashier',
            'status'     => 'sometimes|nullable|in:completed,refunded,all',
            'date_from'  => 'sometimes|nullable|date',
            'date_to'    => 'sometimes|nullable|date',
            'sort_by'    => 'sometimes|nullable|string|in:receipt,channel,cashier,items,total,date',
            'sort_dir'   => 'sometimes|nullable|in:asc,desc',
        ]);

        $fetchAll = filter_var($validated['all'] ?? false, FILTER_VALIDATE_BOOLEAN);
        $perPage = (int) ($validated['per_page'] ?? 15);
        $search = trim((string) ($validated['search'] ?? ''));
        $cashierId = $cashierOnly ? $user->id : ($validated['cashier_id'] ?? null);
        $channel = $cashierOnly ? 'cashier' : ($validated['channel'] ?? null);
        $status = $validated['status'] ?? 'all';
        $dateFrom = $validated['date_from'] ?? null;
        $dateTo = $validated['date_to'] ?? null;
        $sortBy = $validated['sort_by'] ?? null;
        $sortDir = ($validated['sort_dir'] ?? 'asc') === 'desc' ? 'desc' : 'asc';

        $query = Sale::with(['cashier:id,name,email', 'items.product:id,name,sku']);

        if ($status === 'completed') {
            $query->whereNull('refunded_at');
        } elseif ($status === 'refunded') {
            $query->whereNotNull('refunded_at');
        }

        if ($cashierId) {
            $query->where('user_id', (int) $cashierId);
        }

        // Admin POS vs Cashier POS transactions.
        if ($channel === 'admin' || $channel === 'cashier') {
            $query->where('channel', $channel);
        }

        if ($dateFrom) {
            $query->whereDate('created_at', '>=', $dateFrom);
        }

        if ($dateTo) {
            $query->whereDate('created_at', '<=', $dateTo);
        }

        $this->applyTransactionSearch($query, $search);
        $this->applyTransactionSort($query, $sortBy, $sortDir);

        $paginator = $fetchAll ? null : $query->paginate($perPage);
        $collection = $fetchAll ? $query->get() : $paginator->getCollection();

        $data = $collection->map(function ($sale) {
            $items = $sale->items->map(function ($it) {
                return [
                    'product_name' => $it->product?->name ?? '—',
                    'sku'          => $it->product?->sku ?? '—',
                    'quantity'     => (int) $it->quantity,
                    'unit_price'   => (float) $it->unit_price,
                    'line_total'   => (float) $it->line_total,
                ];
            })->values();

            $expiresAt = $sale->created_at?->copy()->addHours(72);
            $isRefundable = $sale->refunded_at === null
                && $expiresAt !== null
                && now()->lessThanOrEqualTo($expiresAt);

            return [
                'receipt_no'        => 'SS-' . str_pad((string) $sale->id, 6, '0', STR_PAD_LEFT),
                'sale_id'           => $sale->id,
                'date'              => $sale->created_at->format('M d, Y g:i A'),
                'date_relative'     => $sale->created_at->diffForHumans(),
                'date_raw'          => $sale->created_at->toDateTimeString(),
                'cashier_id'        => $sale->user_id,
                'cashier_name'      => $sale->cashier?->name ?? '—',
                'cashier_email'     => $sale->cashier?->email ?? '—',
                'cashier_role'      => $sale->cashier?->role ?? '—',
                'channel'           => $sale->channel ?? 'cashier',
                'items_count'       => $items->sum('quantity'),
                'lines_count'       => $items->count(),
                'items'             => $items,
                'total_amount'      => (float) $sale->total_amount,
                'payment_amount'    => (float) $sale->payment_amount,
                'change_amount'     => (float) $sale->change_amount,
                'payment_method'    => $sale->payment_method ?? 'cash',
                'is_refunded'       => $sale->refunded_at !== null,
                'is_refundable'     => $isRefundable,
                'refund_expires_at' => $expiresAt?->timezone('UTC')->toIso8601String(),
                'refunded_at'       => $sale->refunded_at?->format('M d, Y g:i A'),
                'refund_method'     => $sale->refund_method ?? ($sale->refunded_at !== null ? ($sale->payment_method ?? 'cash') : null),
                'refund_reason'     => $sale->refund_reason,
            ];
        })->values();

        // Cashier filter options: Admin sees everyone who completed a sale;
        // Cashier scope only returns the signed-in cashier (never leaks Admin).
        $cashiers = $cashierOnly
            ? [['id' => $user->id, 'name' => $user->name, 'email' => $user->email, 'role' => $user->role]]
            : \App\Models\User::whereIn('id', Sale::query()->select('user_id')->distinct())
                ->orderBy('name')
                ->get(['id', 'name', 'email', 'role']);

        return response()->json([
            'data'         => $data,
            'current_page' => $paginator ? $paginator->currentPage() : 1,
            'last_page'    => $paginator ? $paginator->lastPage() : 1,
            'per_page'     => $paginator ? $paginator->perPage() : $data->count(),
            'total'        => $paginator ? $paginator->total() : $data->count(),
            'cashiers'     => $cashiers,
        ]);
    }

    /**
     * Cashier-scoped transaction history: only the authenticated cashier's
     * own Cashier POS sales (never Admin sales or other users' sales).
     */
    public function cashierTransactionHistory(Request $request): JsonResponse
    {
        return $this->transactionHistory($request, true);
    }

    /**
     * Cashier-scoped CSV export: only the authenticated cashier's own sales.
     */
    public function cashierExportTransactions(Request $request): \Symfony\Component\HttpFoundation\StreamedResponse
    {
        return $this->exportTransactions($request, true);
    }

    /**
     * SS-25 / SS-34: Downloadable transaction summary (Admin only).
     * BRD Should: "The summary shall be downloadable."
     *
     * Route: GET /api/dashboard/transactions/export?search=&cashier_id=&date_from=&date_to=
     * Returns a CSV file (Excel-compatible) with one row per line item,
     * repeating the receipt header (receipt no, date, cashier, totals).
     * Respects the same filters as transactionHistory() so the Admin can
     * export exactly what is shown on the Transactions page.
     */
    public function exportTransactions(Request $request, bool $cashierOnly = false): \Symfony\Component\HttpFoundation\StreamedResponse
    {
        $user = Auth::user();
        if (! $user) {
            abort(401, 'Unauthenticated');
        }

        $validated = $request->validate([
            'search'     => 'sometimes|nullable|string|max:100',
            'cashier_id' => 'sometimes|nullable|integer',
            'channel'    => 'sometimes|nullable|in:admin,cashier',
            'date_from'  => 'sometimes|nullable|date',
            'date_to'    => 'sometimes|nullable|date',
            'sort_by'    => 'sometimes|nullable|string|in:receipt,channel,cashier,items,total,date',
            'sort_dir'   => 'sometimes|nullable|in:asc,desc',
        ]);

        $search = trim((string) ($validated['search'] ?? ''));
        $cashierId = $cashierOnly ? $user->id : ($validated['cashier_id'] ?? null);
        $channel = $cashierOnly ? 'cashier' : ($validated['channel'] ?? null);
        $dateFrom = $validated['date_from'] ?? null;
        $dateTo = $validated['date_to'] ?? null;
        $sortBy = $validated['sort_by'] ?? null;
        $sortDir = ($validated['sort_dir'] ?? 'asc') === 'desc' ? 'desc' : 'asc';

        $query = Sale::with(['cashier:id,name,email', 'items.product:id,name,sku']);

        if ($cashierId) {
            $query->where('user_id', (int) $cashierId);
        }

        if ($channel === 'admin' || $channel === 'cashier') {
            $query->where('channel', $channel);
        }

        if ($dateFrom) {
            $query->whereDate('created_at', '>=', $dateFrom);
        }

        if ($dateTo) {
            $query->whereDate('created_at', '<=', $dateTo);
        }

        $this->applyTransactionSearch($query, $search);

        // Safety cap so one export cannot exhaust memory.
        $this->applyTransactionSort($query, $sortBy, $sortDir);

        $sales = $query->limit(5000)->get();

        $cashierNameForFile = $cashierId ? User::find($cashierId)?->name : null;

        $parts = ['smart-stock-transactions'];
        if ($channel === 'admin') {
            $parts[] = 'admin-pos';
        } elseif ($channel === 'cashier') {
            $parts[] = 'cashier-pos';
        }
        if ($cashierNameForFile) {
            $slug = trim((string) preg_replace('/[^a-z0-9]+/', '-', strtolower($cashierNameForFile)), '-');
            if ($slug !== '') {
                $parts[] = $slug;
            }
        }
        if ($dateFrom && $dateTo) {
            $parts[] = $dateFrom === $dateTo ? $dateFrom : ($dateFrom . '-to-' . $dateTo);
        } elseif ($dateFrom) {
            $parts[] = 'from-' . $dateFrom;
        } elseif ($dateTo) {
            $parts[] = 'until-' . $dateTo;
        } else {
            $parts[] = now()->format('Y-m-d_His');
        }

        $filename = implode('-', $parts) . '.xls';

        // Audit the export (Transactions page feed): who downloaded the sales
        // report, with which filters and how many rows. Best-effort — a logging
        // failure must never break the download.
        ActivityLogger::safe(fn () => ActivityLogger::transactionsExported($user, $filename, $sales->count(), [
            'search'    => $search !== '' ? $search : null,
            'cashier'   => $cashierNameForFile,
            'channel'   => $channel,
            'date_from' => $dateFrom,
            'date_to'   => $dateTo,
        ]));

        $headers = [
            'Content-Type'        => 'application/vnd.ms-excel; charset=UTF-8',
            'Content-Disposition' => 'attachment; filename="' . $filename . '"',
        ];

        $callback = function () use ($sales, $search, $channel, $dateFrom, $dateTo) {
            $detailHeaders = [
                'Receipt No', 'Date', 'Channel', 'Cashier Name',
                'Product', 'SKU', 'Unit', 'Qty', 'Unit Price', 'Amount',
                'Total Amount Due',
            ];
            $numericCols = [7, 8, 9, 10];
            $intCols = [7];

            $detailRows = [];
            foreach ($sales as $sale) {
                $receiptNo = 'SS-' . str_pad((string) $sale->id, 6, '0', STR_PAD_LEFT);
                $date = $sale->created_at->format('Y-m-d H:i:s');
                $channelLabel = ($sale->channel ?? 'cashier') === 'admin' ? 'Admin POS' : 'Cashier POS';
                $cashierName = $sale->cashier?->name ?? '—';

                if ($sale->items->isEmpty()) {
                    $detailRows[] = [
                        $receiptNo, $date, $channelLabel, $cashierName,
                        '—', '—', '—', 0, 0.0, 0.0,
                        (float) $sale->total_amount,
                    ];
                    continue;
                }

                foreach ($sale->items as $it) {
                    $detailRows[] = [
                        $receiptNo,
                        $date,
                        $channelLabel,
                        $cashierName,
                        $it->product?->name ?? '—',
                        $it->product?->sku ?? '—',
                        $it->product?->receiving_unit ?? '—',
                        (int) $it->quantity,
                        (float) $it->unit_price,
                        (float) $it->line_total,
                        (float) $sale->total_amount,
                    ];
                }
            }

            $colWidths = [];
            foreach ($detailHeaders as $idx => $header) {
                $maxLen = strlen($header);
                foreach ($detailRows as $row) {
                    $val = $row[$idx] ?? '';
                    $len = is_float($val) ? strlen(number_format($val, 2)) : strlen((string) $val);
                    if ($len > $maxLen) {
                        $maxLen = $len;
                    }
                }
                $colWidths[$idx] = min(260, max(75, (int) round($maxLen * 7.5 + 22)));
            }
            $colWidths[0] = max($colWidths[0], 115);
            $colWidths[1] = max($colWidths[1], 135);

            $esc = static fn ($v): string => htmlspecialchars((string) $v, ENT_XML1 | ENT_QUOTES, 'UTF-8');
            $filterText = 'search=' . ($search !== '' ? $search : '—')
                . ' | channel=' . ($channel ?: 'all')
                . ' | from=' . ($dateFrom ?: '—')
                . ' | to=' . ($dateTo ?: '—');

            echo '<?xml version="1.0" encoding="UTF-8"?>' . "\n";
            echo '<?mso-application progid="Excel.Sheet"?>' . "\n";
            echo '<Workbook xmlns="urn:schemas-microsoft-com:office:spreadsheet"'
                . ' xmlns:ss="urn:schemas-microsoft-com:office:spreadsheet">' . "\n";
            echo '<Styles>'
                . '<Style ss:ID="Title"><Font ss:Bold="1" ss:Size="12"/></Style>'
                . '<Style ss:ID="Label"><Font ss:Bold="1"/></Style>'
                . '<Style ss:ID="Header"><Font ss:Bold="1"/><Interior ss:Color="#EEF2F7" ss:Pattern="Solid"/><Borders><Border ss:Position="Bottom" ss:LineStyle="Continuous" ss:Weight="1"/></Borders></Style>'
                . '<Style ss:ID="Currency"><NumberFormat ss:Format="#,##0.00"/></Style>'
                . '<Style ss:ID="Int"><NumberFormat ss:Format="#,##0"/></Style>'
                . '<Style ss:ID="TotalLabel"><Font ss:Bold="1"/><Interior ss:Color="#EEF2F7" ss:Pattern="Solid"/><Borders><Border ss:Position="Top" ss:LineStyle="Continuous" ss:Weight="1"/></Borders></Style>'
                . '<Style ss:ID="TotalInt"><Font ss:Bold="1"/><Interior ss:Color="#EEF2F7" ss:Pattern="Solid"/><NumberFormat ss:Format="#,##0"/><Borders><Border ss:Position="Top" ss:LineStyle="Continuous" ss:Weight="1"/></Borders></Style>'
                . '<Style ss:ID="TotalCurrency"><Font ss:Bold="1"/><Interior ss:Color="#EEF2F7" ss:Pattern="Solid"/><NumberFormat ss:Format="#,##0.00"/><Borders><Border ss:Position="Top" ss:LineStyle="Continuous" ss:Weight="1"/></Borders></Style>'
                . '</Styles>' . "\n";
            echo '<Worksheet ss:Name="Transactions"><Table>' . "\n";

            foreach ($colWidths as $w) {
                echo '<Column ss:AutoFitWidth="0" ss:Width="' . $w . '"/>' . "\n";
            }

            echo '<Row><Cell ss:StyleID="Title"><Data ss:Type="String">Smart Stock - Transaction Report</Data></Cell></Row>' . "\n";
            echo '<Row><Cell ss:StyleID="Label"><Data ss:Type="String">Exported at</Data></Cell><Cell><Data ss:Type="String">' . $esc(now()->format('M d, Y g:i A')) . '</Data></Cell></Row>' . "\n";
            echo '<Row><Cell ss:StyleID="Label"><Data ss:Type="String">Filters</Data></Cell><Cell><Data ss:Type="String">' . $esc($filterText) . '</Data></Cell></Row>' . "\n";
            echo '<Row><Cell ss:StyleID="Label"><Data ss:Type="String">Total transactions</Data></Cell><Cell ss:StyleID="Int"><Data ss:Type="Number">' . $sales->count() . '</Data></Cell></Row>' . "\n";
            echo '<Row><Cell ss:StyleID="Label"><Data ss:Type="String">Grand total</Data></Cell><Cell ss:StyleID="Currency"><Data ss:Type="Number">' . number_format((float) $sales->sum('total_amount'), 2, '.', '') . '</Data></Cell></Row>' . "\n";
            echo '<Row/>' . "\n";

            echo '<Row>';
            foreach ($detailHeaders as $header) {
                echo '<Cell ss:StyleID="Header"><Data ss:Type="String">' . $esc($header) . '</Data></Cell>';
            }
            echo '</Row>' . "\n";

            foreach ($detailRows as $row) {
                echo '<Row>';
                foreach ($row as $idx => $val) {
                    if (in_array($idx, $numericCols, true)) {
                        $style = in_array($idx, $intCols, true) ? 'Int' : 'Currency';
                        $num = in_array($idx, $intCols, true) ? (int) $val : number_format((float) $val, 2, '.', '');
                        echo '<Cell ss:StyleID="' . $style . '"><Data ss:Type="Number">' . $num . '</Data></Cell>';
                    } else {
                        echo '<Cell><Data ss:Type="String">' . $esc($val) . '</Data></Cell>';
                    }
                }
                echo '</Row>' . "\n";
            }

            // Bottom TOTAL summary row (sums per-line Qty/Amount and unique-receipt Total Amount Due).
            $totalQty = array_sum(array_map(static fn ($r) => (int) $r[7], $detailRows));
            $totalAmount = array_sum(array_map(static fn ($r) => (float) $r[9], $detailRows));
            $totalDue = (float) $sales->sum('total_amount');

            echo '<Row>';
            echo '<Cell ss:StyleID="TotalLabel"><Data ss:Type="String">TOTAL</Data></Cell>';
            for ($c = 1; $c <= 6; $c++) {
                echo '<Cell ss:StyleID="TotalLabel"><Data ss:Type="String"></Data></Cell>';
            }
            echo '<Cell ss:StyleID="TotalInt"><Data ss:Type="Number">' . $totalQty . '</Data></Cell>';
            echo '<Cell ss:StyleID="TotalLabel"><Data ss:Type="String"></Data></Cell>';
            echo '<Cell ss:StyleID="TotalCurrency"><Data ss:Type="Number">' . number_format($totalAmount, 2, '.', '') . '</Data></Cell>';
            echo '<Cell ss:StyleID="TotalCurrency"><Data ss:Type="Number">' . number_format($totalDue, 2, '.', '') . '</Data></Cell>';
            echo '</Row>' . "\n";

            echo '</Table></Worksheet></Workbook>';
        };

        return response()->streamDownload($callback, $filename, $headers);
    }

    /**
     * Refund a completed sale (cash or GCash): mark it refunded and return every
     * item to stock, so it reappears in Stock Inventory, Products and POS Checkout.
     * Stats/forecasts ignore refunded sales.
     */
    public function refundTransaction(Request $request, int $sale): JsonResponse
    {
        $user = Auth::user();
        if (! $user) {
            return response()->json(['message' => 'Unauthenticated'], 401);
        }

        $validated = $request->validate([
            'refund_method' => ['required', 'string', 'in:cash,gcash'],
            'refund_reason' => ['required', 'string', 'max:255'],
        ], [
            'refund_method.required' => 'Please select a refund mode of payment.',
            'refund_reason.required' => 'Please provide a reason for this refund.',
        ]);

        $refundMethod = $validated['refund_method'];
        $refundReason = trim($validated['refund_reason']);
        if ($refundReason === '') {
            return response()->json([
                'message' => 'Please provide a reason for this refund.',
                'errors' => ['refund_reason' => ['Please provide a reason for this refund.']],
            ], 422);
        }

        return DB::transaction(function () use ($user, $sale, $refundMethod, $refundReason) {
            $record = Sale::with('items.product')->lockForUpdate()->find($sale);
            if (! $record) {
                return response()->json(['message' => 'Transaction not found.'], 404);
            }
            if ($record->refunded_at !== null) {
                return response()->json(['message' => 'This transaction was already refunded.'], 409);
            }

            // Strict 72-hour (3-day) refund policy from exact purchase timestamp.
            $refundCutoff = $record->created_at?->copy()->addHours(72);
            if ($refundCutoff !== null && now()->greaterThan($refundCutoff)) {
                return response()->json([
                    'message' => 'Refund period has expired. Refunds are only valid within 3 days (72 hours) of purchase.',
                ], 422);
            }

            $routeToDefect = strcasecmp($refundReason, 'Defective / damaged item') === 0;
            $receiptNo = 'SS-' . str_pad((string) $record->id, 6, '0', STR_PAD_LEFT);
            $lines = [];

            foreach ($record->items as $item) {
                $qty = (int) $item->quantity;
                $sourceProduct = $item->product ?? Product::find($item->product_id);

                if ($routeToDefect && $sourceProduct) {
                    $defectNote = "Refunded defective item ({$receiptNo})";
                    DefectStockRouter::route(
                        $user,
                        $sourceProduct,
                        $qty,
                        null,
                        $sourceProduct->receiving_unit ?: 'piece',
                        $defectNote
                    );

                    $currentOnHand = (int) $sourceProduct->current_stock;
                    StockAdjustment::create([
                        'product_id' => $sourceProduct->id,
                        'user_id' => $user->id,
                        'reason' => 'damaged',
                        'reason_note' => $defectNote,
                        'delta' => -$qty,
                        'stock_before' => $currentOnHand + $qty,
                        'stock_after' => $currentOnHand,
                    ]);
                } else {
                    Product::whereKey($item->product_id)->increment('current_stock', $qty);
                }

                $lines[] = [
                    'name' => $sourceProduct?->name ?? 'Item',
                    'quantity' => $qty,
                    'unit_price' => (float) $item->unit_price,
                    'line_total' => (float) $item->line_total,
                ];
            }

            $fill = [
                'refunded_at' => now(),
                'refunded_by' => $user->id,
            ];
            if (Schema::hasColumn('sales', 'refund_method')) {
                $fill['refund_method'] = $refundMethod;
            }
            if (Schema::hasColumn('sales', 'refund_reason')) {
                $fill['refund_reason'] = $refundReason;
            }
            $record->forceFill($fill)->save();
            $record->setAttribute('refund_method', $refundMethod);
            $record->setAttribute('refund_reason', $refundReason);

            ActivityLogger::safe(fn () => ActivityLogger::saleRefunded($user, $record, $lines, $routeToDefect));

            $mailResult = ['sent_count' => 0, 'notice' => null];
            try {
                $cashier = $record->user_id ? User::find($record->user_id) : null;
                $mailResult = BrevoMailer::sendTransactionRefund(
                    $receiptNo,
                    $refundMethod,
                    (float) $record->total_amount,
                    (string) $user->name,
                    (string) ($cashier?->name ?? 'Cashier'),
                    $cashier?->email,
                    $refundReason,
                    $lines
                );
            } catch (\Throwable) {
                // Best-effort notification: never roll back a completed refund.
            }

            $methodLabel = $refundMethod === 'gcash' ? 'GCash' : 'Cash';
            $stockActionMsg = $routeToDefect
                ? 'Defective items were moved to Defect Items.'
                : 'Items were returned to stock.';

            return response()->json([
                'message' => "Transaction refunded via {$methodLabel}. {$stockActionMsg}",
                'sale_id' => $record->id,
                'payment_method' => $record->payment_method ?? 'cash',
                'refund_method' => $refundMethod,
                'refund_reason' => $refundReason,
                'routed_to_defect' => $routeToDefect,
                'returned_lines' => count($lines),
                'returned_units' => array_sum(array_column($lines, 'quantity')),
                'email_notified' => ((int) ($mailResult['sent_count'] ?? 0)) > 0,
                'email_notice' => $mailResult['notice'] ?? null,
            ]);
        });
    }

    /**
     * Dashboard API: recent sales activity (sale items with product details).
     */
    public function recentSales(): JsonResponse
    {
        $user = Auth::user();
        if (! $user) {
            return response()->json(['message' => 'Unauthenticated'], 401);
        }

        $sales = DB::table('sale_items')
            ->join('products', 'sale_items.product_id', '=', 'products.id')
            ->join('sales', 'sale_items.sale_id', '=', 'sales.id')
            ->whereNull('sales.refunded_at')
            ->select(
                'sale_items.id',
                'sales.id as sale_id',
                'sales.channel',
                'products.name as product_name',
                'products.sku',
                'sale_items.quantity',
                'sale_items.unit_price',
                'sale_items.line_total',
                'sales.created_at'
            )
            ->orderByDesc('sales.created_at')
            ->limit(5)
            ->get()
            ->map(function ($item) {
                return [
                    'id'           => $item->id,
                    'receipt_no'   => 'SS-' . str_pad((string) $item->sale_id, 6, '0', STR_PAD_LEFT),
                    'channel'      => $item->channel ?? 'cashier',
                    'product_name' => $item->product_name ?? '—',
                    'sku'          => $item->sku ?? '—',
                    'quantity'     => $item->quantity,
                    'unit_price'   => $item->unit_price,
                    'line_total'   => $item->line_total,
                    'date'         => \Carbon\Carbon::parse($item->created_at)->format('m/d/Y H:i'),
                ];
            });

        return response()->json($sales);
    }

    /**
     * Seed selected sample transactions (defaults to all 7 when no indices are provided).
     */
    public function seedTransactions(Request $request): JsonResponse
    {
        $user = Auth::user();
        if (! $user) {
            return response()->json(['message' => 'Unauthenticated'], 401);
        }

        $sampleTotals = [150.00, 245.00, 380.00, 120.00, 540.00, 290.00, 460.00];
        $rawIndices = $request->input('indices');
        if (is_array($rawIndices)) {
            $selectedIndices = array_values(array_unique(array_filter(
                array_map('intval', $rawIndices),
                fn (int $idx) => $idx >= 0 && $idx < count($sampleTotals),
            )));
            if (empty($selectedIndices)) {
                return response()->json(['message' => 'Please select at least one transaction to add.'], 422);
            }
        } else {
            $selectedIndices = range(0, count($sampleTotals) - 1);
        }

        $products = Product::orderBy('id')->limit(7)->get();
        $cashier = \App\Models\User::where('role', 'cashier')->first();
        $created = 0;

        // Stagger sample timestamps across recent (< 72h, refundable) and
        // older (3+ days, past the 72-hour refund policy) windows.
        $sampleAgeMinutes = [
            17,            // #1: ~17 mins ago (refundable)
            120,           // #2: ~2 hrs ago (refundable)
            24 * 60,       // #3: 1 day ago (refundable)
            48 * 60,       // #4: 2 days ago (refundable)
            75 * 60,       // #5: 3 days ago (past 72h refund window)
            96 * 60,       // #6: 4 days ago (past 72h refund window)
            120 * 60,      // #7: 5 days ago (past 72h refund window)
        ];

        DB::transaction(function () use ($products, $sampleTotals, $sampleAgeMinutes, $selectedIndices, $user, $cashier, &$created) {
            foreach ($selectedIndices as $i) {
                $product = $products->isNotEmpty() ? $products[$i % $products->count()] : null;
                $qty = ($i % 3) + 1;
                $unitPrice = $product ? (float) ($product->price ?: 100) : $sampleTotals[$i];
                $lineTotal = $product ? round($unitPrice * $qty, 2) : $sampleTotals[$i];
                $payment = ceil($lineTotal / 50) * 50;
                $change = round($payment - $lineTotal, 2);
                $useCashier = $cashier && ($i % 2 === 1);
                $ts = now()->subMinutes($sampleAgeMinutes[$i] ?? ((7 - $i) * 17));

                $sale = Sale::create([
                    'user_id' => $useCashier ? $cashier->id : $user->id,
                    'total_amount' => $lineTotal,
                    'payment_amount' => $payment,
                    'change_amount' => $change,
                    'channel' => $useCashier ? 'cashier' : 'admin',
                    'created_at' => $ts,
                    'updated_at' => $ts,
                ]);

                if ($product) {
                    \App\Models\SaleItem::create([
                        'sale_id' => $sale->id,
                        'product_id' => $product->id,
                        'quantity' => $qty,
                        'unit_price' => $unitPrice,
                        'line_total' => $lineTotal,
                    ]);
                }

                $created++;
            }
        });

        $label = $created === 1 ? 'transaction' : 'transactions';

        return response()->json([
            'message' => "{$created} sample {$label} added.",
            'created' => $created,
        ], 201);
    }

    /**
     * Delete all transaction records (sales and their line items).
     */
    public function destroyAllTransactions(): JsonResponse
    {
        $user = Auth::user();
        if (! $user) {
            return response()->json(['message' => 'Unauthenticated'], 401);
        }

        $count = Sale::count();
        if ($count === 0) {
            return response()->json(['message' => 'No transactions to delete.']);
        }

        DB::transaction(function () {
            \App\Models\SaleItem::query()->delete();
            Sale::query()->delete();
        });

        return response()->json([
            'message' => "All transactions deleted ({$count}).",
        ]);
    }
}

