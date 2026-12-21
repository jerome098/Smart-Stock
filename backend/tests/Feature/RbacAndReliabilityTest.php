<?php

namespace Tests\Feature;

use App\Models\OrderSuggestion;
use App\Models\Product;
use App\Models\Sale;
use App\Models\User;
use App\Services\ForecastingService;
use Illuminate\Foundation\Testing\RefreshDatabase;
use Illuminate\Support\Facades\Hash;
use Tests\TestCase;

/**
 * RBAC, POS atomicity, and forecasting reliability verification:
 *  - POS checkout atomicity and overselling prevention (multi-item rollback)
 *  - Full Cashier -> Admin endpoint 403 Forbidden matrix
 *  - Forecasting static threshold fallback when product has < 7 days sales history
 */
class RbacAndReliabilityTest extends TestCase
{
    use RefreshDatabase;

    private function admin(): User
    {
        return User::factory()->create([
            'name' => 'Store Admin',
            'username' => 'storeadmin',
            'email' => 'storeadmin@example.com',
            'password' => Hash::make('Admin123!'),
            'role' => 'admin',
            'is_active' => true,
        ]);
    }

    private function cashier(): User
    {
        return User::factory()->create([
            'name' => 'Store Cashier',
            'username' => 'storecashier',
            'email' => 'storecashier@example.com',
            'password' => Hash::make('Cashier123!'),
            'role' => 'cashier',
            'is_active' => true,
        ]);
    }

    public function test_pos_checkout_blocks_overselling_and_preserves_atomicity(): void
    {
        $cashier = $this->cashier();

        $itemA = Product::create([
            'user_id' => $cashier->id,
            'name' => 'Claw Hammer 16oz',
            'sku' => 'CLA-HAM-16OZ',
            'category' => 'Hand Tools',
            'price' => 250,
            'current_stock' => 10,
            'reorder_threshold' => 3,
            'receiving_unit' => 'piece',
            'is_active' => true,
            'is_listed' => true,
        ]);

        $itemB = Product::create([
            'user_id' => $cashier->id,
            'name' => 'Portland Cement 40kg',
            'sku' => 'POR-CEM-40KG',
            'category' => 'Building Materials',
            'price' => 260,
            'current_stock' => 2,
            'reorder_threshold' => 5,
            'receiving_unit' => 'sack',
            'is_active' => true,
            'is_listed' => true,
        ]);

        // Item A has enough stock (3 <= 10), Item B oversells (5 > 2) -> 409 Conflict
        $this->actingAs($cashier)->postJson('/api/pos/checkout', [
            'cart_items' => [
                ['product_id' => $itemA->id, 'quantity' => 3],
                ['product_id' => $itemB->id, 'quantity' => 5],
            ],
            'payment_amount' => 5000,
        ])->assertStatus(409);

        // Atomicity: neither item's stock was deducted and no partial sale was created
        $this->assertSame(10, $itemA->fresh()->current_stock);
        $this->assertSame(2, $itemB->fresh()->current_stock);
        $this->assertSame(0, Sale::count());
    }

    public function test_cashier_receives_403_across_all_admin_only_endpoints(): void
    {
        $cashier = $this->cashier();

        $adminGetEndpoints = [
            '/api/inventory/products',
            '/api/inventory/alerts',
            '/api/inventory/defects',
            '/api/users',
            '/api/suppliers/active',
            '/api/categories',
            '/api/dashboard/stats',
            '/api/dashboard/revenue-chart',
            '/api/dashboard/top-products',
            '/api/dashboard/recent-sales',
            '/api/dashboard/recent-stockins',
            '/api/dashboard/transactions',
            '/api/dashboard/transactions/export',
            '/api/dashboard/order-suggestions',
            '/api/dashboard/order-suggestions/export',
            '/api/backups',
            '/api/activity/recent',
            '/api/activity/logs',
            '/api/account/default-cashier',
        ];

        foreach ($adminGetEndpoints as $endpoint) {
            $this->actingAs($cashier)
                ->getJson($endpoint)
                ->assertStatus(403, "Expected 403 Forbidden for Cashier on GET {$endpoint}");
        }

        $adminWriteEndpoints = [
            ['POST', '/api/inventory/add', ['name' => 'Unauthorized Item']],
            ['POST', '/api/users', ['name' => 'Unauthorized User']],
            ['POST', '/api/suppliers', ['name' => 'Unauthorized Supplier']],
            ['POST', '/api/categories', ['name' => 'Unauthorized Category']],
            ['POST', '/api/backups/run', []],
            ['POST', '/api/system/selective-clear', [
                'areas' => ['sales'],
                'review_acknowledged' => true,
                'final_confirmed' => true,
                'password' => 'Cashier123!',
            ]],
            ['DELETE', '/api/activity/recent?actions=sale_completed', []],
        ];

        foreach ($adminWriteEndpoints as [$method, $endpoint, $payload]) {
            $this->actingAs($cashier)
                ->json($method, $endpoint, $payload)
                ->assertStatus(403, "Expected 403 Forbidden for Cashier on {$method} {$endpoint}");
        }
    }

    public function test_forecast_uses_static_threshold_fallback_when_less_than_7_days_sales_history(): void
    {
        $admin = $this->admin();

        // Product with ZERO sales history (< 7 days) and stock below static threshold (4 <= 8)
        $lowItem = Product::create([
            'user_id' => $admin->id,
            'name' => 'Paint Brush 2in',
            'sku' => 'PAI-BRU-2IN',
            'category' => 'Paints',
            'price' => 45,
            'current_stock' => 4,
            'reorder_threshold' => 8,
            'receiving_unit' => 'piece',
            'is_active' => true,
            'is_listed' => true,
        ]);

        // Product with ZERO sales history and healthy stock (50 > 8) -> should NOT be flagged
        $healthyItem = Product::create([
            'user_id' => $admin->id,
            'name' => 'Masking Tape 1in',
            'sku' => 'MAS-TAP-1IN',
            'category' => 'Paints',
            'price' => 35,
            'current_stock' => 50,
            'reorder_threshold' => 8,
            'receiving_unit' => 'roll',
            'is_active' => true,
            'is_listed' => true,
        ]);

        $stats = app(ForecastingService::class)->generate();

        $this->assertGreaterThanOrEqual(1, $stats['created']);

        $suggestion = OrderSuggestion::where('product_id', $lowItem->id)
            ->where('status', OrderSuggestion::STATUS_ACTIVE)
            ->first();

        $this->assertNotNull($suggestion);
        $this->assertGreaterThan(0, (int) $suggestion->suggested_qty);
        $this->assertDatabaseMissing('order_suggestions', [
            'product_id' => $healthyItem->id,
        ]);
    }
}
