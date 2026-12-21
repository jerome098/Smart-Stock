<?php

namespace Tests\Feature;

use App\Models\User;
use Illuminate\Foundation\Testing\RefreshDatabase;
use Illuminate\Support\Facades\Hash;
use Tests\TestCase;

/**
 * Jira SS-64 (Parent SS-16: Register Hardware Admin / Cashier Account)
 * [Testing] Test registration flow and verify duplicate username/email prevention
 */
class SS_64_RegisterAccountTest extends TestCase
{
    use RefreshDatabase;

    public function test_ss64_admin_registers_account_and_duplicate_username_email_are_blocked(): void
    {
        $admin = User::factory()->create([
            'name' => 'Store Admin',
            'username' => 'storeadmin',
            'email' => 'storeadmin@gmail.com',
            'password' => Hash::make('123456'),
            'role' => 'admin',
            'is_active' => true,
        ]);

        $this->actingAs($admin)->postJson('/api/users', [
            'name' => 'Maria Santos',
            'username' => 'msantos',
            'email' => 'msantos@gmail.com',
            'role' => 'cashier',
            'password' => 'Pass1234!',
            'password_confirmation' => 'Pass1234!',
        ])->assertStatus(201)
            ->assertJsonPath('user.username', 'msantos')
            ->assertJsonPath('user.role', 'cashier');

        $this->assertDatabaseHas('users', ['username' => 'msantos', 'email' => 'msantos@gmail.com']);
        $this->assertDatabaseHas('users', [
            'username' => 'msantos',
            'is_active' => false,
            'password_setup_pending' => true,
        ]);

        // Duplicate username -> 422
        $this->actingAs($admin)->postJson('/api/users', [
            'name' => 'Maria Two',
            'username' => 'msantos',
            'email' => 'msantos2@gmail.com',
            'role' => 'cashier',
            'password' => 'Pass1234!',
            'password_confirmation' => 'Pass1234!',
        ])->assertStatus(422)->assertJsonValidationErrors(['username']);

        // Duplicate email -> 422
        $this->actingAs($admin)->postJson('/api/users', [
            'name' => 'Maria Three',
            'username' => 'msantos3',
            'email' => 'msantos@gmail.com',
            'role' => 'cashier',
            'password' => 'Pass1234!',
            'password_confirmation' => 'Pass1234!',
        ])->assertStatus(422)->assertJsonValidationErrors(['email']);
    }

    public function test_ss64_account_creation_rejects_non_gmail_addresses(): void
    {
        $admin = User::factory()->create([
            'name' => 'Store Admin',
            'username' => 'storeadmin',
            'email' => 'storeadmin@gmail.com',
            'password' => Hash::make('123456'),
            'role' => 'admin',
            'is_active' => true,
        ]);

        $this->actingAs($admin)->postJson('/api/users', [
            'name' => 'Maria Santos',
            'username' => 'msantos',
            'email' => 'msantos@example.com',
            'role' => 'cashier',
            'password' => 'Pass1234!',
            'password_confirmation' => 'Pass1234!',
        ])->assertStatus(422)->assertJsonValidationErrors(['email']);
    }

    public function test_pending_account_activates_only_after_user_sets_a_password(): void
    {
        $admin = User::factory()->create([
            'name' => 'Store Admin',
            'username' => 'storeadmin',
            'email' => 'storeadmin@gmail.com',
            'password' => Hash::make('123456'),
            'role' => 'admin',
            'is_active' => true,
        ]);

        $created = $this->actingAs($admin)->postJson('/api/users', [
            'name' => 'Maria Santos',
            'username' => 'msantos',
            'email' => 'msantos@gmail.com',
            'role' => 'cashier',
            'password' => 'TempPass123!',
            'password_confirmation' => 'TempPass123!',
        ])->assertCreated();

        $userId = $created->json('user.id');

        $this->postJson("/api/users/{$userId}/activate")->assertStatus(422);

        // Clear all cached test auth guards before logging in as the new pending cashier
        auth()->forgetGuards();
        auth()->shouldUse('web');
        auth()->guard('web')->logout();

        $this->postJson('/api/auth/login', [
            'username' => 'msantos',
            'password' => 'TempPass123!',
        ])->assertOk()->assertJsonPath('user.password_setup_pending', true);

        auth()->forgetGuards();

        $this->putJson('/api/account', ['name' => 'Maria Santos'])->assertStatus(423);

        $this->postJson('/api/account/complete-password-setup', [
            'password' => 'SecureNewPass123!',
            'password_confirmation' => 'SecureNewPass123!',
        ])->assertOk()->assertJsonPath('user.password_setup_pending', false);

        $this->assertDatabaseHas('users', [
            'id' => $userId,
            'is_active' => true,
            'password_setup_pending' => false,
        ]);

        $this->putJson('/api/account', ['name' => 'Maria Santos'])->assertOk();
    }
}
