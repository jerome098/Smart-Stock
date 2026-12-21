<?php

namespace Tests\Feature;

use App\Models\Category;
use App\Models\Product;
use App\Models\Supplier;
use App\Models\User;
use Illuminate\Foundation\Testing\RefreshDatabase;
use Illuminate\Support\Facades\Hash;
use Tests\TestCase;

class NoDuplicateEntryTest extends TestCase
{
    use RefreshDatabase;

    private function admin(): User
    {
        return User::factory()->create([
            'name' => 'Store Admin',
            'username' => 'storeadmin',
            'email' => 'storeadmin@gmail.com',
            'password' => Hash::make('Admin123!'),
            'role' => 'admin',
            'is_active' => true,
        ]);
    }

    public function test_users_reject_case_insensitive_duplicate_username_and_email(): void
    {
        $admin = $this->admin();

        User::factory()->create([
            'name' => 'Juan Dela Cruz',
            'username' => 'jdelacruz',
            'email' => 'jdelacruz@gmail.com',
            'password' => Hash::make('Secret1!'),
            'role' => 'cashier',
            'is_active' => true,
        ]);

        $res = $this->actingAs($admin)->postJson('/api/users', [
            'name' => 'juan dela cruz',
            'username' => 'JDELACRUZ',
            'email' => 'JDelaCruz@Gmail.com',
            'role' => 'cashier',
            'password' => 'Secret1!',
            'password_confirmation' => 'Secret1!',
        ]);

        $res->assertStatus(422)
            ->assertJsonValidationErrors(['username', 'email']);
    }

    public function test_products_reject_case_insensitive_duplicate_name_and_sku(): void
    {
        $admin = $this->admin();

        Product::create([
            'name' => 'Claw Hammer 16oz',
            'sku' => 'CLA-HAM-16OZ',
            'category' => 'Hand Tools',
            'price' => 245,
            'current_stock' => 10,
            'reorder_threshold' => 3,
            'receiving_unit' => 'piece',
            'is_active' => true,
            'is_listed' => true,
            'is_defect' => false,
        ]);

        $res = $this->actingAs($admin)->postJson('/api/inventory/add', [
            'name' => 'claw hammer 16oz',
            'sku' => 'cla-ham-16oz',
            'category' => 'Hand Tools',
            'price' => 250,
            'current_stock' => 5,
            'reorder_threshold' => 2,
        ]);

        $res->assertStatus(422)
            ->assertJsonValidationErrors(['name', 'sku']);
    }

    public function test_categories_and_suppliers_reject_case_insensitive_duplicates(): void
    {
        $admin = $this->admin();

        Category::create(['name' => 'Hand Tools', 'description' => 'Manual tools']);
        Supplier::create(['name' => 'Metro Steel Supply', 'email' => 'sales@metrosteel.ph']);

        $catRes = $this->actingAs($admin)->postJson('/api/categories', [
            'name' => 'hand tools',
            'description' => 'Manual tools duplicate',
        ]);
        $catRes->assertStatus(422)->assertJsonValidationErrors(['name']);

        $supRes = $this->actingAs($admin)->postJson('/api/suppliers', [
            'name' => 'metro steel supply',
            'contact_person' => 'Juan Dela Cruz',
            'phone' => '0917-555-0199',
            'email' => 'SALES@METROSTEEL.PH',
        ]);
        $supRes->assertStatus(422)->assertJsonValidationErrors(['name', 'email']);
    }

    public function test_pos_checkout_blocks_rapid_duplicate_submission(): void
    {
        $admin = $this->admin();
        $product = Product::create([
            'name' => 'Latex Paint 4L',
            'sku' => 'LAT-PAI-4L',
            'category' => 'Paints',
            'price' => 680,
            'current_stock' => 10,
            'reorder_threshold' => 3,
            'receiving_unit' => 'gallon',
            'is_active' => true,
            'is_listed' => true,
            'is_defect' => false,
        ]);

        $payload = [
            'cart_items' => [['product_id' => $product->id, 'quantity' => 1]],
            'payment_amount' => 700,
        ];

        $first = $this->actingAs($admin)->postJson('/api/pos/checkout', $payload);
        $first->assertOk();

        $duplicate = $this->actingAs($admin)->postJson('/api/pos/checkout', $payload);
        $duplicate->assertStatus(409);

        $this->assertSame(9, $product->fresh()->current_stock);
    }
}
