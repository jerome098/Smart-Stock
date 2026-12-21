<?php

namespace Tests\Feature;

use App\Models\Product;
use App\Models\User;
use Illuminate\Foundation\Testing\RefreshDatabase;
use Illuminate\Support\Facades\Hash;
use Tests\TestCase;

/**
 * Jira SS-86 (Parent SS-21: Edit and Update Product Details)
 * [Testing] Test editing product details and verify UI table refresh
 */
class SS_86_EditProductDetailsTest extends TestCase
{
    use RefreshDatabase;

    public function test_ss86_admin_can_edit_product_details_and_refetch_updated_record(): void
    {
        $admin = User::factory()->create([
            'name' => 'Edit Admin',
            'username' => 'editadmin',
            'email' => 'editadmin@example.com',
            'password' => Hash::make('123456'),
            'role' => 'admin',
            'is_active' => true,
        ]);

        $product = Product::create([
            'user_id' => $admin->id,
            'name' => 'Paint Brush 2in',
            'sku' => 'PAI-BRU-2IN',
            'category' => 'Paints & Coatings',
            'price' => 45,
            'current_stock' => 30,
            'reorder_threshold' => 10,
            'receiving_unit' => 'piece',
            'is_active' => true,
        ]);

        $this->actingAs($admin)->putJson("/api/inventory/{$product->id}", [
            'name' => 'Paint Brush 3in',
            'sku' => 'PAI-BRU-3IN',
            'category' => 'Paints & Coatings',
            'price' => 65,
            'reorder_threshold' => 12,
            'receiving_unit' => 'piece',
        ])->assertOk();

        // SKU is immutable once a product exists (panel recommendation)
        $this->actingAs($admin)->getJson('/api/inventory/products')
            ->assertOk()
            ->assertJsonPath('0.name', 'Paint Brush 3in')
            ->assertJsonPath('0.sku', 'PAI-BRU-2IN')
            ->assertJsonPath('0.reorder_threshold', 12);
    }
}
