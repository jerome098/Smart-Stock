<?php

namespace Tests\Feature;

use App\Models\ActivityLog;
use App\Models\Product;
use App\Models\User;
use Illuminate\Foundation\Testing\RefreshDatabase;
use Illuminate\Support\Facades\Hash;
use Tests\TestCase;

/**
 * Jira SS-226 (Parent SS-204: POS Checkout Page - Recent Sales Activity List)
 * [Testing] Test Admin and Cashier sales both log correctly and Cashier POS does not show the list
 */
class SS_226_PosRecentSalesActivityTest extends TestCase
{
    use RefreshDatabase;

    public function test_ss226_admin_and_cashier_sales_log_and_cashier_cannot_read_activity_feed(): void
    {
        $admin = User::factory()->create([
            'name' => 'POS Admin',
            'username' => 'posadmin',
            'email' => 'posadmin@example.com',
            'password' => Hash::make('123456'),
            'role' => 'admin',
            'is_active' => true,
        ]);

        $cashier = User::factory()->create([
            'name' => 'POS Cashier',
            'username' => 'poscashier',
            'email' => 'poscashier@example.com',
            'password' => Hash::make('123456'),
            'role' => 'cashier',
            'is_active' => true,
        ]);

        $product = Product::create([
            'user_id' => $admin->id,
            'name' => 'LED Bulb 9W',
            'sku' => 'LED-BUL-9W',
            'category' => 'Lighting & Fixtures',
            'price' => 110,
            'current_stock' => 20,
            'reorder_threshold' => 5,
            'receiving_unit' => 'piece',
            'is_active' => true,
            'is_listed' => true,
        ]);

        // Admin sale
        $this->actingAs($admin)->postJson('/api/pos/checkout', [
            'cart_items' => [['product_id' => $product->id, 'quantity' => 1]],
            'payment_amount' => 110,
        ])->assertOk();

        // Cashier sale
        $this->actingAs($cashier)->postJson('/api/pos/checkout', [
            'cart_items' => [['product_id' => $product->id, 'quantity' => 2]],
            'payment_amount' => 250,
        ])->assertOk();

        // Cashier is blocked from reading the Admin activity feed -> 403
        $this->actingAs($cashier)->getJson('/api/activity/recent?actions=sale_completed')
            ->assertStatus(403);

        // Admin recent activity feed is scoped to the signed-in user (1 admin sale),
        // while Audit Logs retains both Admin and Cashier sales (2 total)
        $this->actingAs($admin)->getJson('/api/activity/recent?limit=12&actions=sale_completed')
            ->assertOk()
            ->assertJsonCount(1);

        $this->assertSame(2, ActivityLog::where('action', 'sale_completed')->count());
    }
}
