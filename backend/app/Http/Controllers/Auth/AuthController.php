<?php

namespace App\Http\Controllers\Auth;

use App\Http\Controllers\Controller;
use App\Models\User;
use App\Services\ActivityLogger;
use App\Services\BrevoMailer;
use Illuminate\Http\JsonResponse;
use Illuminate\Http\Request;
use Illuminate\Support\Carbon;
use Illuminate\Support\Facades\Auth;
use Illuminate\Support\Facades\Cache;
use Illuminate\Support\Facades\Hash;
use Illuminate\Support\Facades\RateLimiter;
use Illuminate\Support\Str;
use Illuminate\Validation\ValidationException;

class AuthController extends Controller
{
    private const SUSPICIOUS_LOGIN_THRESHOLD = 2;
    private const FAILED_ATTEMPT_WINDOW_MINUTES = 3;
    private const LOCKOUT_TIERS = [
        ['attempts' => 3, 'minutes' => 15],
        ['attempts' => 2, 'minutes' => 30],
        ['attempts' => 1, 'minutes' => 60],
    ];

    /**
     * @return array{attempts: int, minutes: int}
     */
    private function lockoutRuleForLevel(int $level): array
    {
        $index = min(max(0, $level), count(self::LOCKOUT_TIERS) - 1);

        return self::LOCKOUT_TIERS[$index];
    }

    private function resolveFrontendBase(Request $request): string
    {
        $configuredBase = rtrim((string) config('app.frontend_url'), '/');
        $requestHost = strtolower((string) $request->getHost());
        $isDeployedRequest = $requestHost !== '' && ! in_array($requestHost, ['localhost', '127.0.0.1'], true);
        $looksLocalConfig = $configuredBase === '' || str_contains($configuredBase, 'localhost') || str_contains($configuredBase, '127.0.0.1');

        return ($isDeployedRequest && $looksLocalConfig)
            ? rtrim($request->getSchemeAndHttpHost(), '/')
            : $configuredBase;
    }

    private function formatRemainingLockout(int $remainingSeconds): string
    {
        if ($remainingSeconds >= 3600) {
            return '1 hour';
        }
        $minutes = max(1, (int) ceil($remainingSeconds / 60));

        return $minutes === 1 ? '1 minute' : "{$minutes} minutes";
    }

    private function lockoutResponse(Carbon $lockedUntil, bool $justLocked = false, int $lockMinutes = 5): JsonResponse
    {
        $remainingSeconds = max(1, (int) now()->diffInSeconds($lockedUntil, false));
        $remainingLabel = $this->formatRemainingLockout($remainingSeconds);
        $durationLabel = $lockMinutes >= 60 ? '1 hour' : ($lockMinutes === 1 ? '1 minute' : "{$lockMinutes} minutes");

        $message = $justLocked
            ? "Your account has been temporarily locked for {$durationLabel} due to too many failed sign-in attempts. A password reset link has been sent to your email so you can unlock your account immediately, or wait {$durationLabel} for the lock to expire."
            : "Your account is temporarily locked due to too many failed sign-in attempts. Please wait {$remainingLabel} before trying again, or reset your password using the link sent to your email to unlock your account immediately.";

        return response()->json([
            'message' => $message,
            'locked' => true,
            'just_locked' => $justLocked,
            'retry_after' => $remainingSeconds,
            'locked_until' => $lockedUntil->toISOString(),
            'lockout_minutes' => $lockMinutes,
        ], 429);
    }

    private function clearLoginAttemptsForUser(User $user, string $ip): void
    {
        $identifiers = array_unique(array_filter([
            strtolower(trim((string) $user->username)),
            strtolower(trim((string) $user->email)),
        ]));

        foreach ($identifiers as $id) {
            $hash = sha1($id . '|' . $ip);
            Cache::forget('auth_failed_attempts:' . $hash);
            Cache::forget('auth_lockout:' . $hash);
            Cache::forget('auth_lockout_level:' . $hash);
            RateLimiter::clear('login:' . $id . '|' . $ip);
            RateLimiter::clear('login-user:' . $id);
        }
        RateLimiter::clear('login-ip:' . $ip);
    }

    /**
     * Resolve the account for a username-only login identifier.
     */
    private function findAuthenticatable(string $identifier): ?User
    {
        return User::query()
            ->where('username', $identifier)
            ->first();
    }

    /**
     * BRD (Account Management) removes self-service registration, so the
     * public showRegister()/register() methods were deleted along with the
     * /register routes. Accounts are created by an Admin via
     * App\Http\Controllers\UserController (POST /api/users).
     */

    /**
     * Who is signed in? Used by the React SPA on boot.
     *
     * Public on purpose: the SPA asks this before it knows whether a session
     * exists, and the response also carries the XSRF-TOKEN cookie the SPA
     * needs before its first POST.
     */
    public function apiUser(Request $request): JsonResponse
    {
        $user = $request->user();

        return response()->json([
            'user' => $user ? [
                'id'       => $user->id,
                'name'     => $user->name,
                'username' => $user->username,
                'email'    => $user->email,
                'role'     => $user->role,
                'password_setup_pending' => (bool) $user->password_setup_pending,
            ] : null,
        ]);
    }

    /**
     * SS-59: Handle API login — returns JSON.
     *
     * Username-only login, deactivated accounts rejected, and the response
     * reports the role plus the SPA landing path so the client can route to
     * the POS or dashboard.
     */
    public function apiLogin(Request $request): \Illuminate\Http\JsonResponse
    {
        $validated = $request->validate([
            'username' => ['required', 'string', 'max:30', 'regex:/^[A-Za-z0-9]+$/'],
            'password' => 'required|string|min:8|max:30',
        ], [
            'username.regex' => 'Username may only contain letters and numbers, no special characters.',
        ]);

        $identifier = trim((string) $validated['username']);
        $emojiPattern = '/[\x{1F000}-\x{1FAFF}\x{2600}-\x{27BF}\x{FE0F}\x{200D}]/u';
        if (preg_match($emojiPattern, $identifier) || preg_match($emojiPattern, (string) $validated['password'])) {
            return response()->json([
                'message' => 'Emojis are not allowed in login credentials.',
            ], 422);
        }

        $user = $this->findAuthenticatable($identifier);

        $attemptHash = sha1(strtolower($identifier) . '|' . (string) $request->ip());
        $failCounterKey = 'auth_failed_attempts:' . $attemptHash;
        $lockoutCacheKey = 'auth_lockout:' . $attemptHash;
        $lockLevelKey = 'auth_lockout_level:' . $attemptHash;
        $lockLevel = (int) Cache::get($lockLevelKey, 0);
        $lockRule = $this->lockoutRuleForLevel($lockLevel);
        $maxAttempts = $lockRule['attempts'];
        $lockMinutes = $lockRule['minutes'];

        // Check active progressive account lockout before authenticating.
        $lockedUntil = null;
        if ($user && $user->locked_until) {
            if ($user->locked_until->isFuture()) {
                $lockedUntil = $user->locked_until;
            } else {
                $user->forceFill(['locked_until' => null])->save();
            }
        }
        if (! $lockedUntil) {
            $cachedLockTs = Cache::get($lockoutCacheKey);
            if (is_numeric($cachedLockTs) && (int) $cachedLockTs > now()->timestamp) {
                $lockedUntil = Carbon::createFromTimestamp((int) $cachedLockTs);
            }
        }
        if ($lockedUntil) {
            $activeLockMinutes = max(1, (int) ceil(max(1, now()->diffInSeconds($lockedUntil, false)) / 60));
            ActivityLogger::safe(fn () => ActivityLogger::authLoginFailed(
                (string) $validated['username'],
                "Account locked ({$activeLockMinutes} min)",
                $user,
                $request->ip()
            ));

            return $this->lockoutResponse($lockedUntil, false, $activeLockMinutes);
        }

        // Security hardening: laging mag-bcrypt check kahit walang user, para
        // pareho ang response time ng "walang ganitong username" at "maling
        // password" (iwas username enumeration sa pamamagitan ng timing).
        $passwordOk = Hash::check(
            $validated['password'],
            $user?->password ?? '$2y$12$pYR/XLCnZWxT4j7B.T6xTOkgzIzzkTC3MmqmkosY1gYk50ayejHiK'
        );

        if (! $user || (! $user->isActive() && ! $user->password_setup_pending) || ! $passwordOk) {
            $reason = ! $user
                ? 'Unknown account'
                : ((! $user->isActive() && ! $user->password_setup_pending) ? 'Deactivated account' : 'Invalid password');
            ActivityLogger::safe(fn () => ActivityLogger::authLoginFailed(
                (string) $validated['username'],
                $reason,
                $user,
                $request->ip()
            ));

            $attempts = (int) Cache::get($failCounterKey, 0) + 1;
            Cache::put($failCounterKey, $attempts, now()->addMinutes(self::FAILED_ATTEMPT_WINDOW_MINUTES));

            if ($attempts >= $maxAttempts) {
                $lockedUntil = now()->addMinutes($lockMinutes);
                Cache::forget($failCounterKey);
                Cache::put($lockoutCacheKey, $lockedUntil->timestamp, $lockedUntil);
                Cache::put($lockLevelKey, $lockLevel + 1, now()->addHours(24));

                if ($user && ($user->isActive() || $user->password_setup_pending)) {
                    $plainToken = Str::random(64);
                    $user->forceFill([
                        'locked_until' => $lockedUntil,
                        'reset_token' => hash('sha256', $plainToken),
                        'reset_token_expires_at' => $lockedUntil,
                    ])->save();

                    $resetUrl = $this->resolveFrontendBase($request) . "/reset-password?token={$plainToken}&theme=light";

                    try {
                        BrevoMailer::sendAccountLocked(
                            (string) $user->email,
                            (string) $user->name,
                            $identifier,
                            (string) $request->ip(),
                            $attempts,
                            $resetUrl,
                            $lockMinutes
                        );
                    } catch (\Throwable) {
                        // Best-effort account lockout security email.
                    }
                }

                return $this->lockoutResponse($lockedUntil, true, $lockMinutes);
            }

            if ($attempts >= self::SUSPICIOUS_LOGIN_THRESHOLD) {
                try {
                    BrevoMailer::sendSuspiciousLoginAlert(
                        $identifier,
                        (string) $request->ip(),
                        $attempts,
                        $user
                    );
                } catch (\Throwable) {
                    // Best-effort security alert.
                }
            }

            $remainingAttempts = max(0, $maxAttempts - $attempts);
            $showAttemptWarning = $remainingAttempts > 0;

            return response()->json([
                'message' => 'The provided credentials do not match our records.',
                'failed_attempts' => $attempts,
                'max_attempts' => $maxAttempts,
                'remaining_attempts' => $remainingAttempts,
                'show_attempt_warning' => $showAttemptWarning,
                'attempt_window_minutes' => self::FAILED_ATTEMPT_WINDOW_MINUTES,
                'lockout_minutes' => $lockMinutes,
            ], 401);
        }

        Cache::forget($failCounterKey);
        Cache::forget($lockoutCacheKey);
        Cache::forget($lockLevelKey);
        Auth::login($user, $request->boolean('remember'));
        $request->session()->regenerate();

        ActivityLogger::safe(fn () => ActivityLogger::userLoggedIn($user, $request->ip()));

        return response()->json([
            'message' => 'Login successful.',
            // SPA landing path per role. Admin -> Stock Inventory (the first
            // sidebar page, daily entry point), cashier -> POS. Mirrors the
            // SPA homeFor() helper.
            'redirect' => $user->isAdmin() ? '/dashboard' : '/pos',
            'user'    => [
                'id'       => $user->id,
                'name'     => $user->name,
                'username' => $user->username,
                'email'    => $user->email,
                'role'     => $user->role,
                'password_setup_pending' => (bool) $user->password_setup_pending,
            ],
        ]);
    }

    /**
     * SS-59: Handle API logout — returns JSON and invalidates session.
     */
    public function apiLogout(Request $request): \Illuminate\Http\JsonResponse
    {
        $user = Auth::user();
        if ($user instanceof User) {
            ActivityLogger::safe(fn () => ActivityLogger::userLoggedOut($user, $request->ip()));
        }

        Auth::logout();

        $request->session()->invalidate();
        $request->session()->regenerateToken();

        return response()->json([
            'message' => 'Logged out successfully.',
        ]);
    }

    /**
     * SS-120 / SS-126 / D3: Request a password reset token.
     *
     * Stores a SHA-256 hash of the token plus a 30-minute expiry on the user
     * record (SS-128). When Brevo is configured (BREVO_API_KEY primary, or
     * MAIL_USERNAME + MAIL_PASSWORD SMTP relay fallback), the link is emailed
     * to the account and the raw token is NEVER returned in the JSON response.
     * Without any Brevo credentials (local demo), the documented BRD fallback
     * still returns the link in the response so the flow works.
     */
    public function apiForgotPassword(Request $request): JsonResponse
    {
        if (! $request->filled('email') && $request->filled('identifier')) {
            $request->merge([
                'email' => $request->input('identifier'),
            ]);
        }

        $validated = $request->validate([
            'email' => ['required', 'email', 'max:30'],
        ], [
            'email.required' => 'Please enter your email address.',
            'email.email' => 'Please enter a valid email address.',
            'email.max' => 'Email address cannot exceed 30 characters.',
        ]);

        $email = strtolower(trim($validated['email']));
        $emojiPattern = '/[\x{1F000}-\x{1FAFF}\x{2600}-\x{27BF}\x{FE0F}\x{200D}]/u';
        if (preg_match($emojiPattern, $email)) {
            return response()->json([
                'message' => 'Emojis are not allowed in email address.',
            ], 422);
        }
        $user = User::whereRaw('LOWER(email) = ?', [$email])->first();

        if (! $user) {
            return response()->json([
                'message' => 'No account found with that email address.',
            ], 404);
        }

        if (! $user->isActive() && ! $user->password_setup_pending) {
            return response()->json([
                'message' => 'This account is inactive. Please contact an administrator.',
            ], 403);
        }

        $plainToken = Str::random(64);
        $expiresAt = now()->addMinutes(30);

        $user->forceFill([
            'reset_token' => hash('sha256', $plainToken),
            'reset_token_expires_at' => $expiresAt,
        ])->save();

        $resetPath = "/reset-password?token={$plainToken}";

        ActivityLogger::safe(fn () => ActivityLogger::passwordResetRequested(
            $user,
            BrevoMailer::isConfigured()
        ));

        // SECURE PATH: Brevo configured (API or SMTP) -> email the link; no token in JSON.
        if (BrevoMailer::isConfigured()) {
            // Emailed links must open the SPA, not the API-only backend.
            // Production: FRONTEND_URL = deployed domain (same service).
            // Local: FRONTEND_URL = http://localhost:5173 (Vite).
            $frontendBase = $this->resolveFrontendBase($request);

            $resetUrl = $frontendBase . $resetPath . '&theme=light';

            $sent = BrevoMailer::sendPasswordReset(
                (string) $user->email,
                (string) $user->name,
                $resetUrl,
                30
            );

            return response()->json([
                'message' => $sent
                    ? 'A password reset link has been sent to the registered email address.'
                    : 'Unable to send the reset email right now. Please try again or contact the administrator.',
                'email_sent' => $sent,
            ], $sent ? 200 : 503);
        }

        // BRD fallback (no SMTP credentials): keep the demo usable without
        // leaking anything when a real mail provider IS available.
        return response()->json([
            'message' => 'Password reset link generated. It will expire in 30 minutes.',
            'reset_token' => $plainToken,
            'reset_url' => $resetPath,
            'expires_at' => $expiresAt->toISOString(),
            'demo_mode' => true,
        ]);
    }

    /**
     * SS-120 / SS-127: Complete a password reset using a valid, non-expired token.
     */
    public function apiResetPassword(Request $request): JsonResponse
    {
        $validated = $request->validate([
            'token' => ['required', 'string'],
            'password' => ['required', 'string', 'max:30', 'regex:/^(?=.*[a-z])(?=.*[A-Z])(?=.*\d)(?=.*[^A-Za-z0-9]).{8,}$/', 'confirmed'],
        ], [
            'password.regex' => 'Password must be at least 8 characters and include an uppercase letter, a lowercase letter, a special symbol, and a number.',
        ]);

        $hashedToken = hash('sha256', trim($validated['token']));
        $user = User::where('reset_token', $hashedToken)->first();

        if (! $user || (! $user->isActive() && ! $user->password_setup_pending)) {
            ActivityLogger::safe(fn () => ActivityLogger::passwordResetFailed(
                ! $user ? 'Invalid reset token' : 'Deactivated account',
                $user,
                $request->ip()
            ));

            return response()->json([
                'message' => 'This password reset token is invalid.',
            ], 422);
        }

        if (! $user->reset_token_expires_at || $user->reset_token_expires_at->isPast()) {
            $user->forceFill([
                'reset_token' => null,
                'reset_token_expires_at' => null,
            ])->save();

            ActivityLogger::safe(fn () => ActivityLogger::passwordResetFailed(
                'Expired reset token',
                $user,
                $request->ip()
            ));

            return response()->json([
                'message' => 'This password reset token has expired. Please request a new one.',
            ], 422);
        }

        if (Hash::check($validated['password'], $user->password)) {
            throw ValidationException::withMessages([
                'password' => 'Your new password must be different from your current password.',
            ]);
        }

        $user->forceFill([
            'password' => Hash::make($validated['password']),
            'reset_token' => null,
            'reset_token_expires_at' => null,
            'locked_until' => null,
            'default_password_hint' => null,
            'password_setup_pending' => false,
            'is_active' => true,
        ])->save();

        $this->clearLoginAttemptsForUser($user, (string) $request->ip());

        ActivityLogger::safe(fn () => ActivityLogger::passwordResetCompleted($user, $request->ip()));

        $mailResult = ['sent' => false, 'notice' => null];
        try {
            $mailResult = BrevoMailer::sendPasswordChanged(
                $user->email,
                (string) $user->name,
                (string) $user->username,
                'Forgot Password Reset'
            );
        } catch (\Throwable) {
            // Best-effort security confirmation email.
        }

        return response()->json([
            'message' => 'Your password has been reset. You can now sign in with your new password.',
            'email' => $user->email,
            'email_notified' => (bool) ($mailResult['sent'] ?? false),
            'email_notice' => $mailResult['notice'] ?? null,
        ]);
    }
}
