<?php

namespace Tests\Feature;

use App\Models\User;
use Illuminate\Foundation\Testing\RefreshDatabase;
use Illuminate\Support\Facades\Hash;
use Tests\TestCase;

class DefaultCashierAccountTest extends TestCase
{
    use RefreshDatabase;

    public function test_default_cashier_is_relocated_editable_and_protected_from_clear_all_and_delete_all(): void
    {
        $admin = User::factory()->create([
            'name' => 'Store Admin',
            'username' => 'storeadmin',
            'email' => 'storeadmin@example.com',
            'password' => Hash::make('Admin123!'),
            'role' => 'admin',
            'is_active' => true,
        ]);

        $defaultCashier = User::factory()->create([
            'name' => 'Default Cashier',
            'username' => 'defaultcashier',
            'email' => 'jjjjema09@gmail.com',
            'password' => Hash::make('Cashier123!'),
            'role' => 'cashier',
            'is_active' => true,
            'is_default' => true,
        ]);

        $regularCashier = User::factory()->create([
            'name' => 'Regular Cashier',
            'username' => 'regularcashier',
            'email' => 'regular@example.com',
            'password' => Hash::make('Cashier123!'),
            'role' => 'cashier',
            'is_active' => true,
            'is_default' => false,
        ]);

        // 1. Default cashier is excluded from Users directory (relocated to Settings -> Account)
        $list = $this->actingAs($admin)->getJson('/api/users')->assertOk();
        $ids = collect($list->json('users'))->pluck('id')->all();
        $this->assertNotContains($defaultCashier->id, $ids);
        $this->assertContains($regularCashier->id, $ids);

        // 2. Admin can read and edit the default cashier via /api/account/default-cashier
        $this->actingAs($admin)->getJson('/api/account/default-cashier')
            ->assertOk()
            ->assertJsonPath('cashier.email', 'jjjjema09@gmail.com');

        $this->actingAs($admin)->putJson('/api/account/default-cashier', [
            'name' => 'Main Counter Cashier',
            'username' => 'maincashier',
            'email' => 'jjjjema09@gmail.com',
            'password' => 'NewPass123!',
            'password_confirmation' => 'NewPass123!',
        ])->assertOk()
            ->assertJsonPath('cashier.name', 'Main Counter Cashier')
            ->assertJsonPath('cashier.username', 'maincashier');

        $this->assertTrue(Hash::check('NewPass123!', $defaultCashier->fresh()->password));

        // 3. Cashier cannot access admin default-cashier endpoint
        $this->actingAs($defaultCashier)->getJson('/api/account/default-cashier')->assertStatus(403);

        // 4. Users Delete All removes regular cashier but keeps default cashier
        $this->actingAs($admin)->deleteJson('/api/users')->assertOk();
        $this->assertDatabaseHas('users', ['id' => $defaultCashier->id, 'is_default' => true]);
        $this->assertDatabaseMissing('users', ['id' => $regularCashier->id]);

        // 5. Settings -> Selective Clear keeps both Admin and Default Cashier intact
        $this->actingAs($admin)->postJson('/api/system/selective-clear', [
            'areas' => ['sales'],
            'review_acknowledged' => true,
            'final_confirmed' => true,
            'password' => 'Admin123!',
        ])->assertOk();

        $this->assertDatabaseHas('users', ['id' => $admin->id]);
        $this->assertDatabaseHas('users', ['id' => $defaultCashier->id, 'is_default' => true]);
    }
}
