<?php

namespace App\Services;

use App\Models\Category;
use App\Models\Product;
use App\Models\Sale;
use App\Models\Supplier;
use App\Models\User;
use Illuminate\Http\JsonResponse;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Schema;

/**
 * Central 500-record capacity management service.
 *
 * Escalation tiers per module:
 * - <= 497 : normal
 * - 498    : notice  (2 slots left)
 * - 499    : warning (1 slot left)
 * - >= 500 : full    (create blocked; Admin must back up and batch-delete old records)
 */
class CapacityLimitService
{
    public const MAX_LIMIT = 500;
    public const NOTICE_AT = 498;
    public const WARNING_AT = 499;

    public const MODULES = [
        'products' => 'Products & Stock Inventory',
        'categories' => 'Categories',
        'suppliers' => 'Suppliers',
        'users' => 'Users',
        'transactions' => 'Transactions',
    ];

    public static function isSupported(string $module): bool
    {
        return array_key_exists($module, self::MODULES);
    }

    public static function countFor(string $module): int
    {
        return match ($module) {
            'products' => Product::count(),
            'categories' => Category::count(),
            'suppliers' => Supplier::count(),
            'users' => User::query()
                ->whereNotIn('username', ['jeromeadmin', 'jeromecashier', 'testadmin'])
                ->when(Schema::hasColumn('users', 'is_default'), fn ($q) => $q->where('is_default', false))
                ->count(),
            'transactions' => Sale::count(),
            default => 0,
        };
    }

    public static function levelFor(int $count): string
    {
        if ($count >= self::MAX_LIMIT) {
            return 'full';
        }
        if ($count === self::WARNING_AT) {
            return 'warning';
        }
        if ($count === self::NOTICE_AT) {
            return 'notice';
        }
        return 'normal';
    }

    public static function statusFor(string $module): array
    {
        $current = self::countFor($module);
        return [
            'module' => $module,
            'label' => self::MODULES[$module] ?? ucfirst($module),
            'current' => $current,
            'limit' => self::MAX_LIMIT,
            'remaining' => max(0, self::MAX_LIMIT - $current),
            'level' => self::levelFor($current),
        ];
    }

    public static function allStatuses(): array
    {
        $out = [];
        foreach (array_keys(self::MODULES) as $module) {
            $out[$module] = self::statusFor($module);
        }
        return $out;
    }

    /**
     * Returns a standardized 422 response when the module has reached MAX_LIMIT,
     * or null when creation is allowed.
     */
    public static function limitExceededResponse(string $module): ?JsonResponse
    {
        $status = self::statusFor($module);
        if ($status['current'] < self::MAX_LIMIT) {
            return null;
        }

        $label = $status['label'];
        return response()->json([
            'code' => 'CAPACITY_LIMIT_REACHED',
            'module' => $module,
            'label' => $label,
            'current' => $status['current'],
            'limit' => self::MAX_LIMIT,
            'message' => "{$label} has reached its maximum capacity of " . self::MAX_LIMIT . " records. Please back up and delete old records to continue.",
        ], 422);
    }

    /**
     * Permanently delete (NO soft delete) oldest N records or explicit IDs
     * for a module inside a single FK-safe transaction.
     */
    public static function prune(string $module, ?int $oldestCount, ?array $ids, int $actorUserId): array
    {
        if (! self::isSupported($module)) {
            throw new \InvalidArgumentException("Unsupported capacity module: {$module}");
        }

        $targetIds = [];
        $skippedProtected = 0;

        if (is_array($ids) && ! empty($ids)) {
            $targetIds = array_values(array_unique(array_map('intval', $ids)));
        } else {
            $limit = max(1, min(10000, (int) ($oldestCount ?? 50)));
            $targetIds = self::resolveOldestIds($module, $limit, $actorUserId);
        }

        if (empty($targetIds)) {
            return [
                'deleted' => 0,
                'skipped' => 0,
                'status' => self::statusFor($module),
            ];
        }

        $deleted = 0;

        DB::transaction(function () use ($module, $targetIds, $actorUserId, &$deleted, &$skippedProtected) {
            if ($module === 'users') {
                // Never delete the signed-in admin or protected default accounts.
                $protectedIds = User::query()
                    ->whereIn('id', $targetIds)
                    ->where(function ($q) use ($actorUserId) {
                        $q->where('id', $actorUserId);
                        if (Schema::hasColumn('users', 'is_default')) {
                            $q->orWhere('is_default', true);
                        }
                    })
                    ->pluck('id')
                    ->all();

                // Also skip users referenced by sales (ON DELETE RESTRICT).
                $linkedToSales = DB::table('sales')
                    ->whereIn('user_id', $targetIds)
                    ->distinct()
                    ->pluck('user_id')
                    ->all();

                $blocked = array_unique(array_merge($protectedIds, $linkedToSales));
                $deletable = array_values(array_diff($targetIds, $blocked));
                $skippedProtected = count($targetIds) - count($deletable);

                if (! empty($deletable)) {
                    $deleted = DB::table('users')->whereIn('id', $deletable)->delete();
                }
                return;
            }

            if ($module === 'products') {
                if (Schema::hasTable('sale_items')) {
                    DB::table('sale_items')->whereIn('product_id', $targetIds)->delete();
                }
                if (Schema::hasTable('defective_purchase_orders')) {
                    DB::table('defective_purchase_orders')->whereIn('product_id', $targetIds)->delete();
                }
                if (Schema::hasTable('stock_ins')) {
                    DB::table('stock_ins')->whereIn('product_id', $targetIds)->delete();
                }
                if (Schema::hasTable('stock_adjustments')) {
                    DB::table('stock_adjustments')->whereIn('product_id', $targetIds)->delete();
                }
                if (Schema::hasTable('order_suggestions')) {
                    DB::table('order_suggestions')->whereIn('product_id', $targetIds)->delete();
                }
                if (Schema::hasTable('alerts')) {
                    DB::table('alerts')->whereIn('product_id', $targetIds)->delete();
                }
                $deleted = DB::table('products')->whereIn('id', $targetIds)->delete();
                return;
            }

            if ($module === 'transactions') {
                if (Schema::hasTable('sale_items')) {
                    DB::table('sale_items')->whereIn('sale_id', $targetIds)->delete();
                }
                $deleted = DB::table('sales')->whereIn('id', $targetIds)->delete();
                return;
            }

            if ($module === 'categories') {
                if (Schema::hasTable('products') && Schema::hasColumn('products', 'category_id')) {
                    DB::table('products')->whereIn('category_id', $targetIds)->update(['category_id' => null]);
                }
                $deleted = DB::table('categories')->whereIn('id', $targetIds)->delete();
                return;
            }

            if ($module === 'suppliers') {
                if (Schema::hasTable('defective_purchase_orders')) {
                    DB::table('defective_purchase_orders')->whereIn('supplier_id', $targetIds)->delete();
                }
                if (Schema::hasTable('stock_ins')) {
                    DB::table('stock_ins')->whereIn('supplier_id', $targetIds)->update(['supplier_id' => null]);
                }
                $deleted = DB::table('suppliers')->whereIn('id', $targetIds)->delete();
            }
        });

        return [
            'deleted' => $deleted,
            'skipped' => $skippedProtected,
            'status' => self::statusFor($module),
        ];
    }

    private static function resolveOldestIds(string $module, int $limit, int $actorUserId): array
    {
        return match ($module) {
            'products' => DB::table('products')->orderBy('id')->limit($limit)->pluck('id')->all(),
            'categories' => DB::table('categories')->orderBy('id')->limit($limit)->pluck('id')->all(),
            'suppliers' => DB::table('suppliers')->orderBy('id')->limit($limit)->pluck('id')->all(),
            'transactions' => DB::table('sales')->orderBy('id')->limit($limit)->pluck('id')->all(),
            'users' => DB::table('users')
                ->where('id', '!=', $actorUserId)
                ->when(Schema::hasColumn('users', 'is_default'), fn ($q) => $q->where('is_default', false))
                ->whereNotExists(function ($sub) {
                    $sub->select(DB::raw(1))
                        ->from('sales')
                        ->whereColumn('sales.user_id', 'users.id');
                })
                ->orderBy('id')
                ->limit($limit)
                ->pluck('id')
                ->all(),
            default => [],
        };
    }
}
