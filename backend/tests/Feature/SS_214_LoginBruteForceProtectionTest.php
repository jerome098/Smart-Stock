<?php

namespace Tests\Feature;

use App\Models\User;
use Illuminate\Foundation\Testing\RefreshDatabase;
use Illuminate\Support\Facades\Hash;
use Illuminate\Support\Facades\RateLimiter;
use Tests\TestCase;

/**
 * Jira SS-214 (Parent SS-200: Login Brute-Force Protection & Timing-Safe Credential Check)
 * [Testing] Test lockout after repeated failed logins and same response for unknown username vs wrong password
 */
class SS_214_LoginBruteForceProtectionTest extends TestCase
{
    use RefreshDatabase;

    public function test_ss214_repeated_failed_logins_trigger_429_and_unknown_vs_wrong_password_match(): void
    {
        User::factory()->create([
            'name' => 'Target User',
            'username' => 'targetuser',
            'email' => 'targetuser@example.com',
            'password' => Hash::make('RealPass123'),
            'role' => 'cashier',
            'is_active' => true,
        ]);

        // Same 401 message for unknown username vs wrong password
        $unknown = $this->postJson('/api/auth/login', [
            'username' => 'nobodyhere999',
            'password' => 'WrongPass1!',
        ])->assertStatus(401);

        $wrongPw = $this->postJson('/api/auth/login', [
            'username' => 'targetuser',
            'password' => 'WrongPass1!',
        ])->assertStatus(401);

        $this->assertSame($unknown->json('message'), $wrongPw->json('message'));

        // Repeated failed attempts for same username+IP hit 429 lockout
        $hitLockout = false;
        for ($i = 0; $i < 8; $i++) {
            $res = $this->postJson('/api/auth/login', [
                'username' => 'brutetestuser',
                'password' => 'BadPass123!',
            ]);
            if ($res->getStatusCode() === 429) {
                $hitLockout = true;
                break;
            }
        }

        $this->assertTrue($hitLockout, 'Expected HTTP 429 Too Many Requests after repeated failed logins.');
        RateLimiter::clear('login');
    }
}
