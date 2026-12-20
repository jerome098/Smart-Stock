<?php

namespace App\Http\Controllers;

use App\Models\ActivityLog;
use App\Services\ActivityLogger;
use App\Services\AuditRetentionService;
use Illuminate\Http\JsonResponse;
use Illuminate\Http\Request;
use Illuminate\Support\Facades\Auth;
use Symfony\Component\HttpFoundation\StreamedResponse;

class ActivityLogController extends Controller
{
    /**
     * Canonical Admin module -> action map shared by Audit Logs table & CSV export.
     */
    private const ADMIN_MODULE_MAP = [
        'auth'              => ['auth_login', 'auth_login_failed', 'auth_logout', 'user_logged_in', 'user_logged_out', 'password_reset_requested', 'password_reset_completed', 'password_reset_failed', 'user_password_reset'],
        'auth_login'        => ['auth_login', 'user_logged_in'],
        'auth_login_failed' => ['auth_login_failed'],
        'auth_logout'       => ['auth_logout', 'user_logged_out'],
        'reset'             => ['password_reset_requested', 'password_reset_completed', 'password_reset_failed', 'user_password_reset'],
        'dashboard'         => [
            'stock_received', 'stock_adjusted',
            'product_created', 'product_updated', 'product_deactivated', 'product_reactivated',
            'sale_completed', 'sale_refunded', 'transactions_exported',
            'category_created', 'category_updated', 'category_deleted',
            'supplier_created', 'supplier_updated', 'supplier_removed',
            'suggestion_ordered', 'suggestion_dismissed', 'suggestion_forecast_run', 'suggestion_exported',
            'user_created', 'user_updated', 'user_deactivated', 'user_reactivated', 'account_updated', 'account_default_cashier_updated',
            'backup_created', 'backup_deleted', 'backup_downloaded', 'system_backup_restored', 'system_dataset_imported', 'system_data_cleared', 'audit_exported',
        ],
        'stock'       => ['stock_received', 'stock_adjusted'],
        'product'     => ['product_created', 'product_updated', 'product_deactivated', 'product_reactivated'],
        'transaction' => ['sale_completed', 'sale_refunded', 'transactions_exported'],
        'category'    => ['category_created', 'category_updated', 'category_deleted'],
        'supplier'    => ['supplier_created', 'supplier_updated', 'supplier_removed'],
        'suggestion'  => ['suggestion_ordered', 'suggestion_dismissed', 'suggestion_forecast_run', 'suggestion_exported'],
        'user'        => ['user_created', 'user_updated', 'user_deactivated', 'user_reactivated', 'account_updated', 'account_default_cashier_updated'],
        'backup'      => ['backup_created', 'backup_deleted', 'backup_downloaded', 'system_backup_restored', 'system_dataset_imported', 'system_data_cleared', 'audit_exported'],
    ];

    /**
     * Canonical Cashier module -> action map (own activity only).
     */
    private const CASHIER_MODULE_MAP = [
        'auth'              => ['auth_login', 'auth_login_failed', 'auth_logout', 'user_logged_in', 'user_logged_out', 'password_reset_requested', 'password_reset_completed', 'password_reset_failed', 'user_password_reset'],
        'auth_login'        => ['auth_login', 'user_logged_in'],
        'auth_login_failed' => ['auth_login_failed'],
        'auth_logout'       => ['auth_logout', 'user_logged_out'],
        'reset'             => ['password_reset_requested', 'password_reset_completed', 'password_reset_failed', 'user_password_reset'],
        'dashboard'         => ['sale_completed', 'sale_refunded', 'transactions_exported', 'user_updated', 'account_updated', 'audit_exported'],
        'transaction'       => ['sale_completed', 'sale_refunded', 'transactions_exported'],
        'user'              => ['user_updated', 'account_updated', 'audit_exported'],
    ];
    /**
     * Recent Activity feed for the Products page.
     *
     * Returns the most recent admin actions (product add/edit/deactivate/reactivate,
     * stock adjust) newest-first, each with the acting user's name so the UI can
     * render "who did what, when" as a vertical row list.
     *
     * Each page owns its own feed: Products shows product actions only, Stock
     * Inventory passes ?actions=stock_received, and sales live on Transactions.
     * Stock-received and sale rows written by older builds are filtered out of
     * this default feed so they stay hidden.
     *
     * Admin-only: it exposes staff activity and inventory movements, matching
     * the BRD rule that staff must never read admin dashboard data.
     */
    public function recent(Request $request): JsonResponse
    {
        if (! Auth::check()) {
            return response()->json(['message' => 'Authentication required.'], 401);
        }

        $limit = (int) $request->query('limit', 8);
        $limit = max(1, min($limit, 50));

        // Optional comma-separated action filter, e.g. ?actions=stock_received,stock_adjusted
        $actions = array_filter(array_map('trim', explode(',', $request->query('actions', ''))));

        // Keep Recent Activity scoped to the signed-in user with a 1-day (24h)
        // expiration across all pages; Audit Logs keeps the full history.
        $cutoff = now()->subDay();

        $query = ActivityLog::with('user:id,name,role')
            ->where('user_id', Auth::id())
            ->where('created_at', '>=', $cutoff)
            ->latest();
        if (!empty($actions)) {
            $query->whereIn('action', $actions);
        } else {
            // Default feed (Products "Recent Activity"): product-page actions only.
            // Stock receipts belong to Stock Inventory; sales belong to Transactions;
            // suppliers have their own feed on the Suppliers page.
            $query->whereNotIn('action', [
                'sale_completed',
                'sale_refunded',
                'transactions_exported',
                'stock_received',
                'stock_adjusted',
                'product_deactivated',
                'product_reactivated',
                'suggestion_ordered',
                'suggestion_dismissed',
                'supplier_created',
                'supplier_updated',
                'supplier_removed',
                'category_created',
                'category_updated',
                'category_deleted',
                'user_created',
                'user_updated',
                'user_deactivated',
                'user_reactivated',
                'user_password_reset',
                'password_reset_requested',
                'password_reset_completed',
                'password_reset_failed',
                'auth_login',
                'auth_login_failed',
                'auth_logout',
                'user_logged_in',
                'user_logged_out',
                'suggestion_forecast_run',
                'suggestion_exported',
                'account_updated',
                'account_default_cashier_updated',
                'backup_created',
                'backup_deleted',
                'backup_downloaded',
                'system_backup_restored',
                'system_dataset_imported',
                'system_data_cleared',
                'audit_exported',
            ]);
        }

        $rows = $query->limit($limit)->get()
            ->map(fn (ActivityLog $log) => [
                'id' => $log->id,
                'action' => $log->action,
                'description' => $this->replaceArrows($log->description),
                'subject_type' => $log->subject_type,
                'subject_id' => $log->subject_id,
                'subject_name' => $log->subject_name,
                'meta' => $this->normalizeMeta($log->meta),
                'user_name' => $log->user?->name ?? 'Unknown user',
                'user_role' => $log->user?->role,
                'created_at' => optional($log->created_at)->toISOString(),
                'created_at_human' => optional($log->created_at)->diffForHumans(),
            ]);

        return response()->json($rows);
    }

    /**
     * Clear a page-scoped slice of the activity feed.
     *
     * Destructive: permanently deletes the matching activity_logs rows. The
     * caller must name the actions explicitly (e.g. ?actions=stock_received
     * from Stock Inventory) so a single page can never wipe the whole trail by
     * accident. Unknown action names are ignored; no recognised action = 422.
     *
     * Admin-only, like the read endpoint.
     */
    public function clear(Request $request): JsonResponse
    {
        if (! Auth::check()) {
            return response()->json(['message' => 'Authentication required.'], 401);
        }

        $allowed = [
            'product_created',
            'product_updated',
            'product_deactivated',
            'product_reactivated',
            'stock_received',
            'stock_adjusted',
            'sale_completed',
            'sale_refunded',
            'transactions_exported',
            'suggestion_ordered',
            'suggestion_dismissed',
            'category_created',
            'category_updated',
            'category_deleted',
            'supplier_created',
            'supplier_updated',
            'supplier_removed',
            'user_created',
            'user_updated',
            'user_deactivated',
            'user_reactivated',
            'user_password_reset',
            'password_reset_requested',
            'backup_created',
            'backup_deleted',
            'backup_downloaded',
        ];

        $actions = array_values(array_intersect(
            array_filter(array_map('trim', explode(',', $request->query('actions', '')))),
            $allowed,
        ));

        if (empty($actions)) {
            return response()->json([
                'message' => 'A valid actions filter is required to clear the activity log.',
            ], 422);
        }

        $deleted = ActivityLog::where('user_id', Auth::id())
            ->whereIn('action', $actions)
            ->delete();

        return response()->json([
            'message' => 'Activity log cleared.',
            'deleted' => $deleted,
        ]);
    }

    /**
     * Get the current Audit Log auto-delete (retention) policy (Admin only).
     */
    public function retention(Request $request): JsonResponse
    {
        if ($request->boolean('preview')) {
            $previewCfg = [
                'enabled' => true,
                'mode' => in_array($request->query('mode'), ['days', 'date'], true) ? $request->query('mode') : 'days',
                'retention_days' => max(1, min(3650, (int) $request->query('retention_days', 90))),
                'delete_before_date' => $request->query('delete_before_date') ?: null,
                'run_time' => $request->query('run_time') ?: '23:59',
                'module' => $request->query('module') ?: 'all-pages',
            ];

            return response()->json([
                'pending_count' => AuditRetentionService::pendingCount($previewCfg),
            ]);
        }

        $pruned = AuditRetentionService::pruneIfDue();
        $cfg = AuditRetentionService::get();

        return response()->json([
            'retention' => $cfg,
            'pending_count' => AuditRetentionService::pendingCount($cfg),
            'auto_deleted' => (int) ($pruned['deleted'] ?? 0),
        ]);
    }

    /**
     * Update the Audit Log auto-delete (retention) policy and optionally prune immediately.
     */
    public function updateRetention(Request $request): JsonResponse
    {
        $data = $request->validate([
            'enabled' => ['required', 'boolean'],
            'mode' => ['required', 'string', 'in:days,date'],
            'retention_days' => ['required_if:mode,days', 'integer', 'min:1', 'max:3650'],
            'delete_before_date' => ['required_if:mode,date', 'nullable', 'date_format:Y-m-d'],
            'run_time' => ['nullable', 'string', 'regex:/^(?:[01]\d|2[0-3]):[0-5]\d$/'],
            'module' => ['nullable', 'string', 'in:all,all-pages,stock-inventory,products,categories,suppliers,transactions,order-suggestions,users,backups'],
            'run_now' => ['sometimes', 'boolean'],
        ]);

        $saved = AuditRetentionService::save([
            'enabled' => (bool) $data['enabled'],
            'mode' => $data['mode'],
            'retention_days' => (int) ($data['retention_days'] ?? 90),
            'delete_before_date' => $data['delete_before_date'] ?? null,
            'run_time' => $data['run_time'] ?? '01:30',
            'module' => $data['module'] ?? 'all-pages',
        ]);

        $deleted = 0;
        if (! empty($data['run_now'])) {
            $result = AuditRetentionService::pruneNow();
            $deleted = (int) ($result['deleted'] ?? 0);
            $saved = AuditRetentionService::get();
        }

        $isAllPages = ($saved['module'] ?? 'all') === 'all-pages';

        return response()->json([
            'message' => ! empty($data['run_now'])
                ? ($isAllPages
                    ? "Deleted {$deleted} record(s) across all pages (admin & default accounts kept safe)."
                    : "Deleted {$deleted} old audit log(s).")
                : 'Auto-delete settings saved.',
            'retention' => $saved,
            'pending_count' => AuditRetentionService::pendingCount($saved),
            'deleted' => $deleted,
        ]);
    }

    /**
     * SS-24 / SS-107: Centralized Audit Logs table with date-range, module, and search filters.
     *
     * Admin-only paginated view across ALL recorded activity_logs rows.
     */
    public function logs(Request $request): JsonResponse
    {
        if (! Auth::check()) {
            return response()->json(['message' => 'Authentication required.'], 401);
        }

        AuditRetentionService::pruneIfDue();

        $isExport = $request->boolean('export');
        $perPage = $isExport ? 2000 : max(1, min((int) $request->query('per_page', 6), 50));
        $page = $isExport ? 1 : max(1, (int) $request->query('page', 1));
        $search = trim((string) $request->query('search', ''));
        $module = trim((string) $request->query('module', ''));
        $dateFrom = trim((string) $request->query('date_from', ''));
        $dateTo = trim((string) $request->query('date_to', ''));

        $moduleMap = self::ADMIN_MODULE_MAP;

        $query = ActivityLog::with('user:id,name,role')->latest('id');

        if ($module !== '' && isset($moduleMap[$module])) {
            $query->whereIn('action', $moduleMap[$module]);
        }

        if ($dateFrom !== '') {
            $query->whereDate('created_at', '>=', $dateFrom);
        }

        if ($dateTo !== '') {
            $query->whereDate('created_at', '<=', $dateTo);
        }

        if ($search !== '') {
            $this->applyAuditSearch($query, $search, false);
        }

        $total = (clone $query)->count();
        $lastPage = max(1, (int) ceil($total / $perPage));
        $safePage = min($page, $lastPage);

        $rows = $query
            ->skip(($safePage - 1) * $perPage)
            ->take($perPage)
            ->get()
            ->map(function (ActivityLog $log) {
                $moduleLabel = $this->resolveModuleLabel($log);

                return [
                    'id'               => $log->id,
                    'action'           => $log->action,
                    'action_label'     => ucfirst(str_replace('_', ' ', $log->action)),
                    'module'           => $moduleLabel,
                    'description'      => $this->replaceArrows($log->description),
                    'subject_type'     => $log->subject_type,
                    'subject_id'       => $log->subject_id,
                    'subject_name'     => $log->subject_name,
                    'meta'             => $this->normalizeMeta($log->meta),
                    'user_name'        => $log->user?->name ?? ($log->action === 'auth_login_failed' ? 'Guest / Unknown' : 'System'),
                    'user_role'        => $log->user?->role ?? ($log->action === 'auth_login_failed' ? 'guest' : 'admin'),
                    'timestamp'        => optional($log->created_at)->format('M d, Y g:i A'),
                    'created_at'       => optional($log->created_at)->toISOString(),
                    'created_at_human' => optional($log->created_at)->diffForHumans(),
                ];
            });

        return response()->json([
            'logs'      => $rows,
            'total'     => $total,
            'page'      => $safePage,
            'per_page'  => $perPage,
            'last_page' => $lastPage,
        ]);
    }

    /**
     * Export filtered Admin Audit Logs as CSV.
     */
    public function export(Request $request): StreamedResponse|JsonResponse
    {
        $user = Auth::user();
        if (! $user) {
            return response()->json(['message' => 'Authentication required.'], 401);
        }

        return $this->streamAuditCsv($request, $user, false);
    }

    /**
     * Cashier-scoped Recent Activity feed (POS Checkout & Transactions).
     *
     * Strictly scoped to the authenticated user's own activity (`user_id = Auth::id()`)
     * and cashier-relevant actions so Admin activity is never exposed.
     */
    public function cashierRecent(Request $request): JsonResponse
    {
        $user = Auth::user();
        if (! $user) {
            return response()->json(['message' => 'Authentication required.'], 401);
        }

        $limit = max(1, min((int) $request->query('limit', 12), 50));
        $allowed = ['sale_completed', 'sale_refunded', 'transactions_exported'];
        $requested = array_filter(array_map('trim', explode(',', (string) $request->query('actions', ''))));
        $actions = ! empty($requested) ? array_values(array_intersect($requested, $allowed)) : $allowed;

        if (empty($actions)) {
            return response()->json([]);
        }

        $cutoff = now()->subDay();

        $rows = ActivityLog::with('user:id,name,role')
            ->where('user_id', $user->id)
            ->where('created_at', '>=', $cutoff)
            ->whereIn('action', $actions)
            ->latest()
            ->limit($limit)
            ->get()
            ->map(fn (ActivityLog $log) => [
                'id' => $log->id,
                'action' => $log->action,
                'description' => $this->replaceArrows($log->description),
                'subject_type' => $log->subject_type,
                'subject_id' => $log->subject_id,
                'subject_name' => $log->subject_name,
                'meta' => $this->normalizeMeta($log->meta),
                'user_name' => $log->user?->name ?? 'Unknown user',
                'user_role' => $log->user?->role,
                'created_at' => optional($log->created_at)->toISOString(),
                'created_at_human' => optional($log->created_at)->diffForHumans(),
            ]);

        return response()->json($rows);
    }

    /**
     * Cashier-scoped Audit Logs table (own activity only — never Admin activity).
     */
    public function cashierLogs(Request $request): JsonResponse
    {
        $user = Auth::user();
        if (! $user) {
            return response()->json(['message' => 'Authentication required.'], 401);
        }

        $isExport = $request->boolean('export');
        $perPage = $isExport ? 2000 : max(1, min((int) $request->query('per_page', 6), 50));
        $page = $isExport ? 1 : max(1, (int) $request->query('page', 1));
        $search = trim((string) $request->query('search', ''));
        $module = trim((string) $request->query('module', ''));
        $dateFrom = trim((string) $request->query('date_from', ''));
        $dateTo = trim((string) $request->query('date_to', ''));

        $moduleMap = self::CASHIER_MODULE_MAP;

        $query = ActivityLog::with('user:id,name,role')
            ->where('user_id', $user->id)
            ->latest('id');

        if ($module !== '' && isset($moduleMap[$module])) {
            $query->whereIn('action', $moduleMap[$module]);
        }

        if ($dateFrom !== '') {
            $query->whereDate('created_at', '>=', $dateFrom);
        }

        if ($dateTo !== '') {
            $query->whereDate('created_at', '<=', $dateTo);
        }

        if ($search !== '') {
            $this->applyAuditSearch($query, $search, true);
        }

        $total = (clone $query)->count();
        $lastPage = max(1, (int) ceil($total / $perPage));
        $safePage = min($page, $lastPage);

        $rows = $query
            ->skip(($safePage - 1) * $perPage)
            ->take($perPage)
            ->get()
            ->map(function (ActivityLog $log) {
                $moduleLabel = $this->resolveModuleLabel($log);

                return [
                    'id'               => $log->id,
                    'action'           => $log->action,
                    'action_label'     => ucfirst(str_replace('_', ' ', $log->action)),
                    'module'           => $moduleLabel,
                    'description'      => $this->replaceArrows($log->description),
                    'subject_type'     => $log->subject_type,
                    'subject_id'       => $log->subject_id,
                    'subject_name'     => $log->subject_name,
                    'meta'             => $this->normalizeMeta($log->meta),
                    'user_name'        => $log->user?->name ?? 'System',
                    'user_role'        => $log->user?->role ?? 'cashier',
                    'timestamp'        => optional($log->created_at)->format('M d, Y g:i A'),
                    'created_at'       => optional($log->created_at)->toISOString(),
                    'created_at_human' => optional($log->created_at)->diffForHumans(),
                ];
            });

        return response()->json([
            'logs'      => $rows,
            'total'     => $total,
            'page'      => $safePage,
            'per_page'  => $perPage,
            'last_page' => $lastPage,
        ]);
    }

    /**
     * Export filtered Cashier Audit Logs (own activity only) as CSV.
     */
    public function cashierExport(Request $request): StreamedResponse|JsonResponse
    {
        $user = Auth::user();
        if (! $user) {
            return response()->json(['message' => 'Authentication required.'], 401);
        }

        return $this->streamAuditCsv($request, $user, true);
    }

    /**
     * Case-insensitive audit log search portable across PostgreSQL, MySQL, and SQLite.
     * Matches description, subject_name, action, user identity, Guest/System rows,
     * and Target Module display labels.
     */
    private function applyAuditSearch($query, string $search, bool $cashierOnly): void
    {
        $needle = mb_strtolower($search);
        $like = '%' . $needle . '%';

        $moduleLabels = [
            'auth'        => 'account access',
            'reset'       => 'password reset',
            'stock'       => 'stock inventory',
            'product'     => 'products',
            'transaction' => 'pos & sales',
            'category'    => 'categories',
            'supplier'    => 'suppliers',
            'suggestion'  => 'order suggestions',
            'user'        => 'users & account',
            'backup'      => 'backups & system',
        ];
        $matchedModuleActions = [];
        foreach ($moduleLabels as $key => $label) {
            if (str_contains($label, $needle) && isset(self::ADMIN_MODULE_MAP[$key])) {
                $matchedModuleActions = array_merge($matchedModuleActions, self::ADMIN_MODULE_MAP[$key]);
            }
        }
        $matchedModuleActions = array_values(array_unique($matchedModuleActions));

        $matchesGuest = str_contains('guest / unknown', $needle);
        $matchesSystem = str_contains('system', $needle);

        $query->where(function ($q) use ($like, $cashierOnly, $matchedModuleActions, $matchesGuest, $matchesSystem) {
            $q->whereRaw('LOWER(description) LIKE ?', [$like])
                ->orWhereRaw('LOWER(COALESCE(subject_name, \'\')) LIKE ?', [$like])
                ->orWhereRaw('LOWER(action) LIKE ?', [$like]);

            if (! empty($matchedModuleActions)) {
                $q->orWhereIn('action', $matchedModuleActions);
            }

            if (! $cashierOnly) {
                $q->orWhereHas('user', function ($u) use ($like) {
                    $u->whereRaw('LOWER(name) LIKE ?', [$like])
                        ->orWhereRaw('LOWER(username) LIKE ?', [$like])
                        ->orWhereRaw('LOWER(email) LIKE ?', [$like]);
                });

                if ($matchesGuest) {
                    $q->orWhere(function ($gq) {
                        $gq->whereNull('user_id')->where('action', 'auth_login_failed');
                    });
                }

                if ($matchesSystem) {
                    $q->orWhere(function ($sq) {
                        $sq->whereNull('user_id')->where('action', '!=', 'auth_login_failed');
                    });
                }
            }
        });
    }

    private function resolveModuleLabel(ActivityLog $log): string
    {
        $action = (string) $log->action;

        return match (true) {
            str_starts_with($action, 'auth_'), in_array($action, ['user_logged_in', 'user_logged_out'], true) => 'Account Access',
            str_starts_with($action, 'password_reset_'), $action === 'user_password_reset' => 'Password Reset',
            str_starts_with($action, 'stock_') => 'Stock Inventory',
            str_starts_with($action, 'product_') => 'Products',
            str_starts_with($action, 'category_') => 'Categories',
            str_starts_with($action, 'supplier_') => 'Suppliers',
            str_starts_with($action, 'sale_'), str_starts_with($action, 'transactions_') => 'POS & Sales',
            str_starts_with($action, 'suggestion_') => 'Order Suggestions',
            str_starts_with($action, 'user_'), str_starts_with($action, 'account_') => 'Users & Account',
            str_starts_with($action, 'backup_'), str_starts_with($action, 'system_'), $action === 'audit_exported' => 'Backups & System',
            default => ucfirst((string) ($log->subject_type ?? 'System')),
        };
    }

    private function streamAuditCsv(Request $request, \App\Models\User $actor, bool $cashierOnly): StreamedResponse
    {
        $search = trim((string) $request->query('search', ''));
        $module = trim((string) $request->query('module', ''));
        $dateFrom = trim((string) $request->query('date_from', ''));
        $dateTo = trim((string) $request->query('date_to', ''));

        $moduleMap = $cashierOnly ? self::CASHIER_MODULE_MAP : self::ADMIN_MODULE_MAP;

        $query = ActivityLog::with('user:id,name,role')->latest('id');
        if ($cashierOnly) {
            $query->where('user_id', $actor->id);
        }

        if ($module !== '' && isset($moduleMap[$module])) {
            $query->whereIn('action', $moduleMap[$module]);
        }

        if ($dateFrom !== '') {
            $query->whereDate('created_at', '>=', $dateFrom);
        }

        if ($dateTo !== '') {
            $query->whereDate('created_at', '<=', $dateTo);
        }

        if ($search !== '') {
            $this->applyAuditSearch($query, $search, $cashierOnly);
        }

        $rowCount = (clone $query)->count();
        ActivityLogger::safe(fn () => ActivityLogger::auditExported($actor, $rowCount, $module !== '' ? $module : null));

        $parts = ['smart-stock-audit-logs'];
        if ($module !== '' && isset($moduleMap[$module])) {
            $parts[] = $module;
        }
        $parts[] = now()->format('Y-m-d_His');
        $filename = implode('-', $parts) . '.csv';

        $safeCsv = static function (?string $value): string {
            $str = (string) ($value ?? '');
            if ($str !== '' && preg_match('/^[=+\-@\t\r]/', $str)) {
                return "'" . $str;
            }
            return $str;
        };

        $headers = [
            'Content-Type' => 'text/csv; charset=UTF-8',
            'Content-Disposition' => 'attachment; filename="' . $filename . '"',
        ];

        return response()->stream(function () use ($query, $safeCsv) {
            $out = fopen('php://output', 'w');
            fwrite($out, "\xEF\xBB\xBF");
            fputcsv($out, ['Timestamp', 'User Account', 'Role', 'Module', 'Action', 'Description', 'Subject']);
            $query->chunk(200, function ($chunk) use ($out, $safeCsv) {
                foreach ($chunk as $log) {
                    fputcsv($out, [
                        $safeCsv(optional($log->created_at)->format('Y-m-d H:i:s')),
                        $safeCsv($log->user?->name ?? ($log->action === 'auth_login_failed' ? 'Guest / Unknown' : 'System')),
                        $safeCsv($log->user?->role ?? ($log->action === 'auth_login_failed' ? 'guest' : 'admin')),
                        $safeCsv($this->resolveModuleLabel($log)),
                        $safeCsv(ucfirst(str_replace('_', ' ', (string) $log->action))),
                        $safeCsv($this->replaceArrows($log->description)),
                        $safeCsv($log->subject_name),
                    ]);
                }
            });
            fclose($out);
        }, 200, $headers);
    }

    private function replaceArrows(?string $text): ?string
    {
        if ($text === null) {
            return null;
        }

        return str_replace([" \u{2192} ", ' -> ', "\u{2192}"], [' to ', ' to ', ' to '], $text);
    }

    private function normalizeMeta(?array $meta): ?array
    {
        if ($meta === null) {
            return null;
        }

        if (isset($meta['changes']) && is_array($meta['changes'])) {
            $meta['changes'] = array_map(function ($change) {
                if (is_array($change) && isset($change['text']) && is_string($change['text'])) {
                    $change['text'] = $this->replaceArrows($change['text']);
                } elseif (is_string($change)) {
                    $change = $this->replaceArrows($change);
                }

                return $change;
            }, $meta['changes']);
        }

        return $meta;
    }
}
