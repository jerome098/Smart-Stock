<?php

namespace Tests\Feature;

use App\Models\User;
use Illuminate\Foundation\Testing\RefreshDatabase;
use Illuminate\Support\Facades\Hash;
use Tests\TestCase;

/**
 * Jira SS-217 (Parent SS-201: Users Page - Account Activity Feed)
 * [Testing] Test each user action appears in the feed with correct details and no password data
 */
class SS_217_UsersActivityFeedTest extends TestCase
{
    use RefreshDatabase;

    public function test_ss217_user_actions_appear_in_feed_without_leaking_passwords(): void
    {
        $admin = User::factory()->create([
            'name' => 'Feed Admin',
            'username' => 'feedadmin',
            'email' => 'feedadmin@gmail.com',
            'password' => Hash::make('123456'),
            'role' => 'admin',
            'is_active' => true,
        ]);

        $secretCreate = 'UniqueSecretCreate99!';

        $created = $this->actingAs($admin)->postJson('/api/users', [
            'name' => 'Audit Target',
            'username' => 'audittarget',
            'email' => 'audittarget@gmail.com',
            'role' => 'cashier',
            'password' => $secretCreate,
            'password_confirmation' => $secretCreate,
        ])->assertStatus(201);
        $userId = (int) $created->json('user.id');
        User::whereKey($userId)->update(['is_active' => true, 'password_setup_pending' => false]);

        $this->actingAs($admin)->putJson("/api/users/{$userId}", [
            'name' => 'Audit Target Two',
            'username' => 'audittarget',
            'email' => 'audittarget@gmail.com',
            'role' => 'cashier',
        ])->assertOk();

        // Reactivate an inactive user, then deactivate (deletes when unreferenced)
        User::whereKey($userId)->update(['is_active' => false]);
        $this->actingAs($admin)->postJson("/api/users/{$userId}/activate")->assertOk();
        $this->actingAs($admin)->postJson("/api/users/{$userId}/deactivate")->assertOk();

        $feed = $this->actingAs($admin)->getJson(
            '/api/activity/recent?limit=20&actions=user_created,user_updated,user_deactivated,user_reactivated'
        );
        $feed->assertOk();

        $actions = collect($feed->json())->pluck('action')->all();
        $this->assertContains('user_created', $actions);
        $this->assertContains('user_updated', $actions);
        $this->assertContains('user_deactivated', $actions);
        $this->assertContains('user_reactivated', $actions);

        $rawJson = (string) $feed->getContent();
        $this->assertStringNotContainsString($secretCreate, $rawJson);
    }
}
