<?php

namespace Tests\Feature;

use App\Models\Product;
use App\Models\User;
use Illuminate\Foundation\Testing\RefreshDatabase;
use Illuminate\Support\Facades\Hash;
use Tests\TestCase;

/**
 * Jira SS-99 (Parent SS-38: Manual Stock Adjustment - Lost/Damaged Items)
 * [Testing] Test manual stock reduction and verify reason logging
 */
class SS_99_ManualStockAdjustmentTest extends TestCase
{
    use RefreshDatabase;

    public function test_ss99_manual_stock_reduction_updates_stock_and_logs_reason(): void
    {
        $admin = User::factory()->create([
            'name' => 'Adjust Admin',
            'username' => 'adjadmin',
            'email' => 'adjadmin@example.com',
            'password' => Hash::make('123456'),
            'role' => 'admin',
            'is_active' => true,
        ]);

        $product = Product::create([
            'user_id' => $admin->id,
            'name' => 'Angle Grinder 4in',
            'sku' => 'ANG-GRI-4IN',
            'category' => 'Power Tools',
            'price' => 1450,
            'current_stock' => 10,
            'reorder_threshold' => 3,
            'receiving_unit' => 'piece',
            'is_active' => true,
        ]);

        $this->actingAs($admin)->postJson('/api/inventory/adjust', [
            'product_id' => $product->id,
            'delta' => 2,
            'reason' => 'damaged',
            'reason_note' => 'Cracked casing in box',
        ])->assertOk();

        $this->assertSame(8, $product->fresh()->current_stock);
        $this->assertDatabaseHas('stock_adjustments', [
            'product_id' => $product->id,
            'delta' => -2,
            'reason' => 'damaged',
            'stock_before' => 10,
            'stock_after' => 8,
        ]);
        $this->assertDatabaseHas('activity_logs', [
            'action' => 'stock_adjusted',
            'subject_id' => $product->id,
        ]);
    }
}
