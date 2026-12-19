<?php

namespace App\Http\Controllers;

use App\Models\User;
use App\Services\ActivityLogger;
use App\Services\BrevoMailer;
use Illuminate\Http\JsonResponse;
use Illuminate\Http\Request;
use Illuminate\Support\Facades\Cache;
use Illuminate\Support\Facades\Hash;
use Illuminate\Validation\Rule;
use Illuminate\Validation\ValidationException;

/**
 * Self-service account settings for the signed-in user.
 *
 * The Users page manages every OTHER account (Admin only). The account that is
 * currently signed in is edited from the header account menu instead, so this
 * controller is auth-guarded but role-agnostic: an Admin and a Cashier can each
 * update their own name, username, email and password — never their own role.
 *
 * BRD (Account Management) still forbids self-service REGISTRATION; this only
 * lets an existing account maintain its own details.
 */
class AccountController extends Controller
{
    /** Complete first-login setup and activate a provisioned account. */
    public function completePasswordSetup(Request $request): JsonResponse
    {
        $user = $request->user();

        if (! $user || ! $user->password_setup_pending) {
            return response()->json(['message' => 'No initial password setup is pending.'], 422);
        }

        $data = $request->validate([
            'password' => ['required', 'string', 'max:30', 'regex:/^(?=.*[a-z])(?=.*[A-Z])(?=.*\d)(?=.*[^A-Za-z0-9]).{8,}$/', 'confirmed'],
        ], [
            'password.regex' => 'Password must be at least 8 characters and include an uppercase letter, a lowercase letter, a special symbol, and a number.',
        ]);

        $user->forceFill([
            'password' => Hash::make($data['password']),
            'default_password_hint' => null,
            'password_setup_pending' => false,
            'is_active' => true,
        ])->save();

        $mailResult = ['sent' => false, 'notice' => null];
        try {
            $mailResult = BrevoMailer::sendPasswordChanged(
                $user->email,
                (string) $user->name,
                (string) $user->username,
                'Initial Account Password Setup'
            );
        } catch (\Throwable) {
            // Best-effort security confirmation email.
        }

        return response()->json([
            'message' => 'Password set successfully. Your account is now active.',
            'email_notified' => (bool) ($mailResult['sent'] ?? false),
            'email_notice' => $mailResult['notice'] ?? null,
            'user' => [
                'id' => $user->id,
                'name' => $user->name,
                'username' => $user->username,
                'email' => $user->email,
                'role' => $user->role,
                'password_setup_pending' => false,
            ],
        ]);
    }

    /**
     * Update the authenticated user's own account.
     */
    public function update(Request $request): JsonResponse
    {
        $user = $request->user();

        if (! $user) {
            return response()->json(['message' => 'Unauthenticated.'], 401);
        }

        $data = $request->validate([
            'name'     => ['sometimes', 'required', 'string', 'max:100', 'regex:/^[A-Za-zÑñ]+(?: [A-Za-zÑñ]+)*$/'],
            'username' => ['sometimes', 'required', 'string', 'min:3', 'max:255', 'regex:/^[A-Za-z0-9]+$/', Rule::unique('users', 'username')->ignore($user->id)],
        ], [
            'name.regex'     => 'Full name may only contain letters and spaces.',
            'username.regex' => 'Username may only contain letters and numbers, no special characters.',
        ]);

        $dupErrors = [];
        if (isset($data['username']) && User::where('id', '!=', $user->id)->whereRaw('LOWER(TRIM(username)) = ?', [strtolower(trim($data['username']))])->exists()) {
            $dupErrors['username'] = 'This username is already taken.';
        }
        if (! empty($dupErrors)) {
            throw ValidationException::withMessages($dupErrors);
        }

        // The role and email are intentionally NOT accepted here.
        $before = $user->only(['name', 'username', 'email', 'role']);

        $user->fill(array_intersect_key($data, array_flip(['name', 'username'])));
        $user->save();

        ActivityLogger::safe(fn () => ActivityLogger::userUpdated($user, $user->fresh(), $before, false));

        return response()->json([
            'message' => 'Account updated successfully.',
            'user'    => $this->present($user->fresh()),
        ]);
    }

    /**
     * Complete password change after email OTP verification (no current password needed).
     */
    public function changePassword(Request $request): JsonResponse
    {
        $user = $request->user();
        if (! $user) {
            return response()->json(['message' => 'Unauthenticated.'], 401);
        }

        $passwordOtp = Cache::get($this->passwordOtpCacheKey($user->id));
        if (! is_array($passwordOtp) || empty($passwordOtp['verified'])) {
            throw ValidationException::withMessages([
                'password' => 'Please verify your email with the code before changing your password.',
            ]);
        }

        $data = $request->validate([
            'password' => ['required', 'string', 'max:30', 'regex:/^(?=.*[a-z])(?=.*[A-Z])(?=.*\d)(?=.*[^A-Za-z0-9]).{8,}$/', 'confirmed'],
        ], [
            'password.regex' => 'Password must be at least 8 characters and include an uppercase letter, a lowercase letter, a special symbol, and a number.',
        ]);

        $before = $user->only(['name', 'username', 'email', 'role']);
        $user->password = Hash::make($data['password']);
        $user->save();

        Cache::forget($this->passwordOtpCacheKey($user->id));

        ActivityLogger::safe(fn () => ActivityLogger::userUpdated($user, $user->fresh(), $before, true));

        $mailResult = ['sent' => false, 'notice' => null];
        try {
            $mailResult = BrevoMailer::sendPasswordChanged(
                $user->email,
                (string) $user->name,
                (string) $user->username,
                'Self-Service Account Settings'
            );
        } catch (\Throwable) {
            // Best-effort security confirmation email.
        }

        return response()->json([
            'message' => 'Password changed successfully.',
            'email_notified' => (bool) ($mailResult['sent'] ?? false),
            'email_notice' => $mailResult['notice'] ?? null,
        ]);
    }

    /**
     * Verify the signed-in user's full email and send a 6-digit code for password change.
     */
    public function sendPasswordChangeCode(Request $request): JsonResponse
    {
        $user = $request->user();
        if (! $user) {
            return response()->json(['message' => 'Unauthenticated.'], 401);
        }

        $data = $request->validate([
            'email' => ['required', 'email', 'max:255'],
        ], [
            'email.required' => 'Please enter your complete email address.',
            'email.email'    => 'Please enter a valid email address.',
        ]);

        $enteredEmail = strtolower(trim((string) $data['email']));
        if ($enteredEmail !== strtolower(trim((string) $user->email))) {
            throw ValidationException::withMessages([
                'email' => 'The email address you entered does not match your account email.',
            ]);
        }

        $code = (string) random_int(100000, 999999);
        Cache::put($this->passwordOtpCacheKey($user->id), [
            'code'     => Hash::make($code),
            'verified' => false,
        ], now()->addMinutes(10));

        if (BrevoMailer::isConfigured()) {
            $sent = BrevoMailer::sendVerificationCode((string) $user->email, (string) $user->name, $code, 'password_change', 10);

            return response()->json([
                'message'    => $sent
                    ? 'Verification code sent to your email address.'
                    : 'Unable to send the verification code right now. Please try again.',
                'email_sent' => $sent,
            ], $sent ? 200 : 503);
        }

        return response()->json([
            'message'   => 'Verification code generated (demo mode).',
            'demo_mode' => true,
            'demo_code' => $code,
        ]);
    }

    /**
     * Verify the 6-digit code before revealing password change inputs.
     */
    public function verifyPasswordChangeCode(Request $request): JsonResponse
    {
        $user = $request->user();
        if (! $user) {
            return response()->json(['message' => 'Unauthenticated.'], 401);
        }

        $data = $request->validate([
            'code' => ['required', 'string', 'size:6'],
        ], [
            'code.required' => 'Please enter the 6-digit verification code.',
            'code.size'     => 'Verification code must be 6 digits.',
        ]);

        $entry = Cache::get($this->passwordOtpCacheKey($user->id));
        if (! is_array($entry) || ! Hash::check(trim((string) $data['code']), (string) ($entry['code'] ?? ''))) {
            throw ValidationException::withMessages([
                'code' => 'The verification code is invalid or has expired.',
            ]);
        }

        Cache::put($this->passwordOtpCacheKey($user->id), [
            'code'     => $entry['code'],
            'verified' => true,
        ], now()->addMinutes(15));

        return response()->json([
            'message'  => 'Email verified. You may now enter your current and new password.',
            'verified' => true,
        ]);
    }

    private function passwordOtpCacheKey(int $userId): string
    {
        return "account_password_otp:{$userId}";
    }

    /**
     * Fetch the protected default Cashier account for Settings -> Account -> Cashier Default (Admin only).
     */
    public function defaultCashier(): JsonResponse
    {
        $cashier = User::where('role', 'cashier')
            ->where('is_default', true)
            ->orderBy('id')
            ->first();

        return response()->json([
            'cashier' => $cashier ? $this->present($cashier) : null,
        ]);
    }

    /**
     * Update (or create if missing) the protected default Cashier account (Admin only).
     */
    public function updateDefaultCashier(Request $request): JsonResponse
    {
        $admin = $request->user();
        if (! $admin) {
            return response()->json(['message' => 'Unauthenticated.'], 401);
        }

        $cashier = User::where('role', 'cashier')
            ->where('is_default', true)
            ->orderBy('id')
            ->first();

        $ignoreId = $cashier?->id;

        $data = $request->validate([
            'name'     => ['required', 'string', 'max:100', 'regex:/^[A-Za-zÑñ]+(?: [A-Za-zÑñ]+)*$/'],
            'username' => ['required', 'string', 'min:3', 'max:255', 'regex:/^[A-Za-z0-9]+$/', Rule::unique('users', 'username')->ignore($ignoreId)],
            'email'    => ['required', 'email', 'max:255', Rule::unique('users', 'email')->ignore($ignoreId)],
            'password' => [$cashier ? 'nullable' : 'required', 'string', 'max:30', 'regex:/^(?=.*[a-z])(?=.*[A-Z])(?=.*\d)(?=.*[^A-Za-z0-9]).{8,}$/', 'confirmed'],
        ], [
            'name.regex' => 'Full name may only contain letters and spaces.',
            'username.regex' => 'Username may only contain letters and numbers, no special characters.',
            'password.regex' => 'Password must be 8–30 characters and include uppercase, lowercase, a number, and a special character.',
        ]);

        $dupErrors = [];
        $usernameQ = User::whereRaw('LOWER(TRIM(username)) = ?', [strtolower(trim($data['username']))]);
        if ($ignoreId !== null) {
            $usernameQ->where('id', '!=', $ignoreId);
        }
        if ($usernameQ->exists()) {
            $dupErrors['username'] = 'This username is already taken.';
        }

        $emailQ = User::whereRaw('LOWER(TRIM(email)) = ?', [strtolower(trim($data['email']))]);
        if ($ignoreId !== null) {
            $emailQ->where('id', '!=', $ignoreId);
        }
        if ($emailQ->exists()) {
            $dupErrors['email'] = 'This email address is already registered.';
        }

        if (! empty($dupErrors)) {
            throw ValidationException::withMessages($dupErrors);
        }

        $passwordChanged = ! empty($data['password']);

        if (! $cashier) {
            $cashier = User::create([
                'name'       => $data['name'],
                'username'   => $data['username'],
                'email'      => $data['email'],
                'password'   => Hash::make((string) $data['password']),
                'role'       => 'cashier',
                'is_active'  => true,
                'is_default' => true,
            ]);

            ActivityLogger::safe(fn () => ActivityLogger::userCreated($admin, $cashier));

            return response()->json([
                'message' => 'Default cashier account created successfully.',
                'cashier' => $this->present($cashier->fresh()),
            ], 201);
        }

        $before = $cashier->only(['name', 'username', 'email', 'role']);
        $cashier->fill([
            'name'       => $data['name'],
            'username'   => $data['username'],
            'email'      => $data['email'],
            'is_active'  => true,
            'is_default' => true,
        ]);

        if ($passwordChanged) {
            $cashier->password = Hash::make((string) $data['password']);
            $cashier->default_password_hint = null;
        }

        $cashier->save();

        ActivityLogger::safe(fn () => ActivityLogger::userUpdated($admin, $cashier->fresh(), $before, $passwordChanged));

        $mailResult = ['sent' => false, 'notice' => null];
        if ($passwordChanged) {
            try {
                $mailResult = BrevoMailer::sendPasswordChanged(
                    $cashier->email,
                    (string) $cashier->name,
                    (string) $cashier->username,
                    'Administrator Password Reset',
                    (string) $admin->name
                );
            } catch (\Throwable) {
                // Best-effort security confirmation email.
            }
        }

        return response()->json([
            'message' => $passwordChanged
                ? 'Default cashier account and password updated successfully.'
                : 'Default cashier account updated successfully.',
            'cashier' => $this->present($cashier->fresh()),
            'email_notified' => $passwordChanged ? (bool) ($mailResult['sent'] ?? false) : null,
            'email_notice' => $passwordChanged ? ($mailResult['notice'] ?? null) : null,
        ]);
    }

    /**
     * Shape the account for the SPA (never leak the password hash).
     */
    private function present(User $user): array
    {
        return [
            'id'       => $user->id,
            'name'     => $user->name,
            'username' => $user->username,
            'email'    => $user->email,
            'role'     => $user->role,
        ];
    }
}
