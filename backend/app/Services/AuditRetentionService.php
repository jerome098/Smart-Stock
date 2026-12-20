<?php

namespace App\Services;

use App\Models\ActivityLog;
use Carbon\CarbonImmutable;
use Illuminate\Support\Facades\Auth;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Schema;

/**
 * Configurable auto-delete (retention) policy for Audit Logs.
 *
 * Persisted in storage/app/private/audit-retention.json (mirroring
 * BackupScheduleService) so admins can configure either:
 *   - mode = 'days': auto-delete audit logs older than N days
 *   - mode = 'date': auto-delete audit logs created on/before a set date
 */
class AuditRetentionService
{
    public const MODULE_ACTIONS = [
        'stock-inventory' => ['stock_received', 'stock_adjusted'],
        'products' => ['product_created', 'product_updated', 'product_deactivated', 'product_reactivated'],
        'categories' => ['category_created', 'category_updated', 'category_deleted'],
        'suppliers' => ['supplier_created', 'supplier_updated', 'supplier_removed'],
        'transactions' => ['sale_completed', 'sale_refunded', 'transactions_exported'],
        'order-suggestions' => ['suggestion_ordered', 'suggestion_dismissed', 'suggestion_forecast_run', 'suggestion_exported'],
        'users' => [
            'user_created', 'user_updated', 'user_deactivated', 'user_reactivated',
            'account_updated', 'account_default_cashier_updated',
            'auth_login', 'auth_login_failed', 'auth_logout', 'user_logged_in', 'user_logged_out',
            'password_reset_requested', 'password_reset_completed', 'password_reset_failed', 'user_password_reset',
        ],
        'backups' => [
            'backup_created', 'backup_deleted', 'backup_downloaded',
            'system_backup_restored', 'system_dataset_imported', 'system_data_cleared',
            'audit_exported', 'capacity_pruned',
        ],
    ];

    public static function path(): string
    {
        return storage_path('app/private/audit-retention.json');
    }

    public static function defaults(): array
    {
        return [
            'enabled' => false,
            'mode' => 'days', // 'days' | 'date'
            'retention_days' => 90,
            'delete_before_date' => null,
            'run_time' => '01:30',
            'module' => 'all-pages',
            'next_run_at' => null,
            'last_run_at' => null,
            'last_deleted_count' => 0,
        ];
    }

    public static function get(): array
    {
        $path = self::path();
        $defaults = self::defaults();

        if (! is_file($path)) {
            return $defaults;
        }

        $decoded = json_decode((string) file_get_contents($path), true);
        if (! is_array($decoded)) {
            return $defaults;
        }

        return self::normalize(array_merge($defaults, $decoded));
    }

    public static function save(array $input): array
    {
        $current = self::get();
        $next = self::normalize(array_merge($current, $input));

        if (! array_key_exists('last_run_at', $input)) {
            $changed = ($next['run_time'] ?? null) !== ($current['run_time'] ?? null)
                || ($next['mode'] ?? null) !== ($current['mode'] ?? null)
                || ($next['delete_before_date'] ?? null) !== ($current['delete_before_date'] ?? null)
                || ($next['module'] ?? 'all') !== ($current['module'] ?? 'all')
                || (! empty($next['enabled']) && empty($current['enabled']));
            if ($changed) {
                $next['last_run_at'] = null;
            }

            // Compute exact future next_run_at in Asia/Manila whenever enabled or schedule changed
            // so turning Auto-Delete on with a future date/time (e.g. tomorrow 3:58 AM) NEVER fires early.
            if (! empty($next['enabled']) && ($changed || empty($next['next_run_at']))) {
                $next['next_run_at'] = self::computeNextRunAt($next);
            } elseif (empty($next['enabled'])) {
                $next['next_run_at'] = null;
            }
        }

        $dir = dirname(self::path());
        if (! is_dir($dir)) {
            mkdir($dir, 0755, true);
        }

        file_put_contents(
            self::path(),
            json_encode($next, JSON_PRETTY_PRINT | JSON_UNESCAPED_UNICODE)
        );

        return $next;
    }

    public static function cutoff(?array $cfg = null, ?CarbonImmutable $now = null): ?CarbonImmutable
    {
        $cfg ??= self::get();
        $manilaNow = ($now ?? CarbonImmutable::now('Asia/Manila'))->setTimezone('Asia/Manila');

        if (($cfg['mode'] ?? 'days') === 'date') {
            $rawDate = trim((string) ($cfg['delete_before_date'] ?? ''));
            if ($rawDate === '') {
                return null;
            }
            $runTime = trim((string) ($cfg['run_time'] ?? '23:59'));
            if (! preg_match('/^(?:[01]\d|2[0-3]):[0-5]\d$/', $runTime)) {
                $runTime = '23:59';
            }
            try {
                return CarbonImmutable::createFromFormat('Y-m-d H:i', "{$rawDate} {$runTime}", 'Asia/Manila')
                    ->endOfMinute();
            } catch (\Throwable) {
                return null;
            }
        }

        $days = max(1, min(3650, (int) ($cfg['retention_days'] ?? 90)));

        return $manilaNow->subDays($days)->startOfDay();
    }

    public static function pendingCount(?array $cfg = null): int
    {
        if (! Schema::hasTable('activity_logs')) {
            return 0;
        }

        $cfg ??= self::get();
        $cutoff = self::cutoff($cfg);
        if (! $cutoff) {
            return 0;
        }

        $operator = ($cfg['mode'] ?? 'days') === 'date' ? '<=' : '<';
        $cutoffUtc = $cutoff->utc();
        $module = (string) ($cfg['module'] ?? 'all-pages');

        if ($module === 'all-pages') {
            return self::countAllPages($operator, $cutoffUtc);
        }

        $query = ActivityLog::where('created_at', $operator, $cutoffUtc);
        if ($module !== 'all' && isset(self::MODULE_ACTIONS[$module])) {
            $query->whereIn('action', self::MODULE_ACTIONS[$module]);
        }

        return $query->count();
    }

    private static function countAllPages(string $operator, CarbonImmutable $cutoffUtc): int
    {
        $total = 0;

        foreach (['sales', 'stock_ins', 'stock_adjustments', 'defective_purchase_orders', 'order_suggestions', 'alerts', 'products', 'categories', 'suppliers', 'backups', 'activity_logs'] as $tbl) {
            if (Schema::hasTable($tbl) && Schema::hasColumn($tbl, 'created_at')) {
                $total += DB::table($tbl)->where('created_at', $operator, $cutoffUtc)->count();
            }
        }

        if (Schema::hasTable('users')) {
            $userQuery = DB::table('users')
                ->where('created_at', $operator, $cutoffUtc)
                ->whereNotIn('username', ['jeromeadmin', 'jeromecashier', 'testadmin']);
            if (Schema::hasColumn('users', 'is_default')) {
                $userQuery->where('is_default', false);
            }
            if (Auth::id()) {
                $userQuery->where('id', '!=', Auth::id());
            }
            $total += $userQuery->count();
        }

        return $total;
    }

    public static function pruneNow(): array
    {
        if (! Schema::hasTable('activity_logs')) {
            return ['deleted' => 0, 'cutoff' => null];
        }

        $cfg = self::get();
        $cutoff = self::cutoff($cfg);
        if (! $cutoff) {
            return ['deleted' => 0, 'cutoff' => null];
        }

        $operator = ($cfg['mode'] ?? 'days') === 'date' ? '<=' : '<';
        $cutoffUtc = $cutoff->utc();
        $module = (string) ($cfg['module'] ?? 'all');

        if ($module === 'all-pages') {
            $deleted = self::pruneAllPages($operator, $cutoffUtc);
        } else {
            $query = ActivityLog::where('created_at', $operator, $cutoffUtc);
            if ($module !== 'all' && isset(self::MODULE_ACTIONS[$module])) {
                $query->whereIn('action', self::MODULE_ACTIONS[$module]);
            }
            $deleted = $query->delete();
        }

        self::save([
            'last_run_at' => CarbonImmutable::now('Asia/Manila')->toIso8601String(),
            'last_deleted_count' => $deleted,
        ]);

        return [
            'deleted' => $deleted,
            'cutoff' => $cutoff->toIso8601String(),
        ];
    }

    /**
     * Clear matching operational records across all dashboard pages up to the
     * cutoff date/time while keeping Admin & default accounts completely intact.
     */
    private static function pruneAllPages(string $operator, CarbonImmutable $cutoffUtc): int
    {
        $totalDeleted = 0;

        DB::transaction(function () use ($operator, $cutoffUtc, &$totalDeleted) {
            if (Schema::hasTable('sales')) {
                $saleIds = DB::table('sales')
                    ->where('created_at', $operator, $cutoffUtc)
                    ->pluck('id')
                    ->all();
                if ($saleIds !== [] && Schema::hasTable('sale_items')) {
                    DB::table('sale_items')->whereIn('sale_id', $saleIds)->delete();
                }
                if ($saleIds !== []) {
                    $totalDeleted += DB::table('sales')->whereIn('id', $saleIds)->delete();
                }
            }

            foreach (['stock_ins', 'stock_adjustments', 'defective_purchase_orders', 'order_suggestions', 'alerts'] as $tbl) {
                if (Schema::hasTable($tbl) && Schema::hasColumn($tbl, 'created_at')) {
                    $totalDeleted += DB::table($tbl)->where('created_at', $operator, $cutoffUtc)->delete();
                }
            }

            if (Schema::hasTable('products')) {
                $prodQuery = DB::table('products')->where('created_at', $operator, $cutoffUtc);
                if (Schema::hasTable('sale_items')) {
                    $prodQuery->whereNotIn('id', DB::table('sale_items')->select('product_id'));
                }
                $totalDeleted += $prodQuery->delete();
            }

            if (Schema::hasTable('categories')) {
                $catQuery = DB::table('categories')->where('created_at', $operator, $cutoffUtc);
                if (Schema::hasTable('products') && Schema::hasColumn('products', 'category_id')) {
                    $catQuery->whereNotIn('id', DB::table('products')->whereNotNull('category_id')->select('category_id'));
                }
                $totalDeleted += $catQuery->delete();
            }

            if (Schema::hasTable('suppliers')) {
                $supQuery = DB::table('suppliers')->where('created_at', $operator, $cutoffUtc);
                if (Schema::hasTable('products') && Schema::hasColumn('products', 'supplier_id')) {
                    $supQuery->whereNotIn('id', DB::table('products')->whereNotNull('supplier_id')->select('supplier_id'));
                }
                $totalDeleted += $supQuery->delete();
            }

            if (Schema::hasTable('backups')) {
                $totalDeleted += DB::table('backups')->where('created_at', $operator, $cutoffUtc)->delete();
            }

            if (Schema::hasTable('users')) {
                $userQuery = DB::table('users')
                    ->where('created_at', $operator, $cutoffUtc)
                    ->whereNotIn('username', ['jeromeadmin', 'jeromecashier', 'testadmin']);
                if (Schema::hasColumn('users', 'is_default')) {
                    $userQuery->where('is_default', false);
                }
                if (Auth::id()) {
                    $userQuery->where('id', '!=', Auth::id());
                }
                $totalDeleted += $userQuery->delete();
            }

            if (Schema::hasTable('activity_logs')) {
                $totalDeleted += DB::table('activity_logs')->where('created_at', $operator, $cutoffUtc)->delete();
            }
        });

        return $totalDeleted;
    }

    public static function computeNextRunAt(array $cfg, ?CarbonImmutable $now = null): ?string
    {
        $manilaNow = ($now ?? CarbonImmutable::now('Asia/Manila'))->setTimezone('Asia/Manila');
        $runTime = (string) ($cfg['run_time'] ?? '01:30');
        if (! preg_match('/^(?:[01]\d|2[0-3]):[0-5]\d$/', $runTime)) {
            $runTime = '01:30';
        }

        if (($cfg['mode'] ?? 'days') === 'date' && ! empty($cfg['delete_before_date'])) {
            try {
                $scheduled = CarbonImmutable::createFromFormat(
                    'Y-m-d H:i',
                    "{$cfg['delete_before_date']} {$runTime}",
                    'Asia/Manila'
                );
                return $scheduled->toIso8601String();
            } catch (\Throwable) {
                // Fall through to daily time calculation
            }
        }

        $todayAtTime = CarbonImmutable::createFromFormat(
            'Y-m-d H:i',
            $manilaNow->format('Y-m-d') . ' ' . $runTime,
            'Asia/Manila'
        );

        // If today's time has already passed (or is right now), schedule for tomorrow at run_time.
        if ($todayAtTime->lessThanOrEqualTo($manilaNow)) {
            $todayAtTime = $todayAtTime->addDay();
        }

        return $todayAtTime->toIso8601String();
    }

    public static function pruneIfDue(?CarbonImmutable $now = null): ?array
    {
        $cfg = self::get();
        if (! $cfg['enabled']) {
            return null;
        }

        $manilaNow = ($now ?? CarbonImmutable::now('Asia/Manila'))->setTimezone('Asia/Manila');

        // 1. Respect explicit scheduled next_run_at timestamp (prevents firing early across midnight)
        if (! empty($cfg['next_run_at'])) {
            try {
                $nextRun = CarbonImmutable::parse($cfg['next_run_at'])->setTimezone('Asia/Manila');
                if ($manilaNow->lessThan($nextRun)) {
                    return null;
                }
            } catch (\Throwable) {
                // Fall through to date/time checks
            }
        }

        // 2. For Exact Date mode, never fire before the scheduled date + time arrives in Manila
        if (($cfg['mode'] ?? 'days') === 'date' && ! empty($cfg['delete_before_date'])) {
            $runTime = (string) ($cfg['run_time'] ?? '01:30');
            try {
                $scheduled = CarbonImmutable::createFromFormat(
                    'Y-m-d H:i',
                    "{$cfg['delete_before_date']} {$runTime}",
                    'Asia/Manila'
                );
                if ($manilaNow->lessThan($scheduled)) {
                    return null;
                }
            } catch (\Throwable) {
                // Continue
            }
        } else {
            $runTime = (string) ($cfg['run_time'] ?? '01:30');
            if ($manilaNow->format('H:i') < $runTime) {
                return null;
            }
        }

        if (! empty($cfg['last_run_at'])) {
            try {
                $last = CarbonImmutable::parse($cfg['last_run_at'])->setTimezone('Asia/Manila');
                if ($last->isSameDay($manilaNow)) {
                    return null;
                }
            } catch (\Throwable) {
                // Continue and run prune
            }
        }

        $result = self::pruneNow();

        // Reset auto-delete back to OFF after completing so it never runs again unintentionally.
        self::save([
            'enabled' => false,
            'next_run_at' => null,
            'last_run_at' => $manilaNow->toIso8601String(),
        ]);

        return $result;
    }

    private static function normalize(array $raw): array
    {
        $mode = in_array($raw['mode'] ?? 'days', ['days', 'date'], true)
            ? $raw['mode']
            : 'days';

        $days = max(1, min(3650, (int) ($raw['retention_days'] ?? 90)));

        $date = trim((string) ($raw['delete_before_date'] ?? ''));
        if ($date !== '' && ! preg_match('/^\d{4}-\d{2}-\d{2}$/', $date)) {
            $date = '';
        }

        $runTime = trim((string) ($raw['run_time'] ?? '01:30'));
        if (! preg_match('/^(?:[01]\d|2[0-3]):[0-5]\d$/', $runTime)) {
            $runTime = '01:30';
        }

        $module = strtolower(trim((string) ($raw['module'] ?? 'all-pages')));
        if ($module !== 'all' && $module !== 'all-pages' && ! isset(self::MODULE_ACTIONS[$module])) {
            $module = 'all-pages';
        }

        return [
            'enabled' => (bool) ($raw['enabled'] ?? false),
            'mode' => $mode,
            'retention_days' => $days,
            'delete_before_date' => $date !== '' ? $date : null,
            'run_time' => $runTime,
            'module' => $module,
            'next_run_at' => $raw['next_run_at'] ?? null,
            'last_run_at' => $raw['last_run_at'] ?? null,
            'last_deleted_count' => max(0, (int) ($raw['last_deleted_count'] ?? 0)),
        ];
    }
}
