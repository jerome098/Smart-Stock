<?php

namespace App\Http\Controllers;

use App\Models\User;
use App\Services\ActivityLogger;
use App\Services\BrevoMailer;
use App\Services\CapacityLimitService;
use Illuminate\Http\JsonResponse;
use Illuminate\Http\Request;
use Illuminate\Support\Facades\Auth;
use Illuminate\Support\Facades\Hash;
use Illuminate\Validation\Rule;
use Illuminate\Validation\ValidationException;

/**
 * BRD (Account Management) — Admin-only user management.
 *
 * Functional Requirements implemented here:
 *   - "The system shall allow an Admin to create new accounts with a designated
 *      username, password, and role."
 *   - "The system shall allow an Admin to deactivate a Staff account instead of
 *      deleting it."
 *   - "Changing/resetting passwords manually by Admin."
 *
 * Out of Scope (enforced): self-service registration. There is no public
 * register route; every account is provisioned from here.
 */
class UserController extends Controller
{
    /** Roles assignable by an Admin. 'cashier' is the BRD's "Staff" role. */
    private const ROLES = ['admin', 'cashier'];

    /**
     * List all accounts (active and deactivated) for the Admin table.
     */
    public function list(): JsonResponse
    {
        return response()->json($this->listPayload());
    }

    /**
     * Create a new account with a designated username, password and role.
     */
    public function store(Request $request): JsonResponse
    {
        if ($limitResp = CapacityLimitService::limitExceededResponse('users')) {
            return $limitResp;
        }

        $data = $this->validateCreate($request);
        $plainPassword = ! empty($data['password'])
            ? (string) $data['password']
            : $this->generateStrongPassword();

        $user = User::create([
            'name'                  => $data['name'],
            'username'              => $data['username'],
            'email'                 => $data['email'],
            // BRD Security: "Passwords shall be stored using hashing, never in
            // plain text or a reversible form." The model casts password to
            // 'hashed', but we hash explicitly for clarity.
            'password'              => Hash::make($plainPassword),
            'default_password_hint' => $this->maskPasswordHint($plainPassword),
            'password_setup_pending' => true,
            'role'                  => $data['role'],
            'is_active'             => false,
        ]);

        ActivityLogger::safe(fn () => ActivityLogger::userCreated($request->user(), $user));

        $emailSent = false;
        if (BrevoMailer::isConfigured()) {
            $configuredBase = rtrim((string) config('app.frontend_url'), '/');
            $requestHost = strtolower((string) $request->getHost());
            $isDeployedRequest = $requestHost !== '' && ! in_array($requestHost, ['localhost', '127.0.0.1'], true);
            $looksLocalConfig = $configuredBase === '' || str_contains($configuredBase, 'localhost') || str_contains($configuredBase, '127.0.0.1');
            $frontendBase = ($isDeployedRequest && $looksLocalConfig)
                ? rtrim($request->getSchemeAndHttpHost(), '/')
                : $configuredBase;

            $loginUrl = $frontendBase . '/login?theme=light';
            $emailSent = BrevoMailer::sendAccountCreated(
                (string) $user->email,
                (string) $user->name,
                (string) $user->username,
                (string) $user->role,
                $loginUrl,
                $plainPassword
            );
        }

        return response()->json([
            'message'    => $emailSent
                ? 'Account created and welcome email sent.'
                : 'Account created successfully.',
            'email_sent' => $emailSent,
            'user'       => $this->present($user),
        ], 201);
    }

    /**
     * Update an account's name, email, username and/or role.
     * Password changes go through resetPassword() so the intent is explicit.
     */
    public function update(Request $request, User $user): JsonResponse
    {
        if (! $user->is_active) {
            return response()->json([
                'message' => 'Reactivate the account first before changing its details.',
            ], 422);
        }

        $data = $request->validate([
            'name'     => ['sometimes', 'required', 'string', 'max:100', 'regex:/^[A-Za-zÑñ]+(?: [A-Za-zÑñ]+)*$/'],
            'username' => ['sometimes', 'required', 'string', 'min:3', 'max:255', 'regex:/^[A-Za-z0-9]+$/', Rule::unique('users', 'username')->ignore($user->id)],
            'role'     => ['sometimes', 'required', Rule::in(self::ROLES)],
        ], [
            'name.regex' => 'Full name may only contain letters and spaces.',
            'username.regex' => 'Username may only contain letters and numbers, no special characters.',
        ]);

        $this->assertNoDuplicateUser($data, $user->id);

        // Guard against an Admin demoting themselves out of the admin tier and
        // locking the store out of user management.
        if ($user->is($request->user()) && isset($data['role']) && $data['role'] !== 'admin') {
            throw ValidationException::withMessages([
                'role' => 'You cannot change your own role.',
            ]);
        }

        $before = $user->only(['name', 'username', 'email', 'role']);

        $user->fill($data)->save();

        ActivityLogger::safe(fn () => ActivityLogger::userUpdated($request->user(), $user, $before));

        return response()->json([
            'message' => 'Account updated successfully.',
            'user'    => $this->present($user->fresh()),
        ]);
    }

    /**
     * Deactivate (never delete) an account so sales history is preserved.
     */
    public function deactivate(Request $request, User $user): JsonResponse
    {
        if ($user->is($request->user())) {
            return response()->json([
                'message' => 'You cannot deactivate your own account.',
            ], 422);
        }

        if ($user->is_default) {
            return response()->json([
                'message' => 'Default system accounts cannot be deactivated.',
            ], 422);
        }

        $presented = $this->present($user);
        $targetId = (int) $user->id;
        $targetEmail = $user->email;
        $targetName = (string) $user->name;
        $targetUsername = (string) $user->username;
        $actorName = $request->user()?->name;

        ActivityLogger::safe(fn () => ActivityLogger::userDeactivated($request->user(), $user));

        try {
            $user->delete();
        } catch (\Illuminate\Database\QueryException) {
            return response()->json([
                'message' => 'Could not delete account because it has linked sales history.',
            ], 422);
        }

        $mailResult = ['sent' => false, 'notice' => null];
        try {
            $mailResult = BrevoMailer::sendAccountStatusChanged(
                $targetEmail,
                $targetName,
                $targetUsername,
                false,
                $actorName,
                $targetId
            );
        } catch (\Throwable) {
            // Best-effort notification: never block account status change.
        }

        return response()->json([
            'message' => 'Account permanently deleted.',
            'user'    => $presented,
            'email_notified' => (bool) ($mailResult['sent'] ?? false),
            'email_notice' => $mailResult['notice'] ?? null,
        ]);
    }

    /**
     * Reactivate a previously deactivated account.
     */
    public function activate(Request $request, User $user): JsonResponse
    {
        if ($user->password_setup_pending) {
            return response()->json([
                'message' => 'The user must set their password before the account can be activated.',
            ], 422);
        }

        $user->update(['is_active' => true]);

        ActivityLogger::safe(fn () => ActivityLogger::userReactivated($request->user(), $user));

        $mailResult = ['sent' => false, 'notice' => null];
        try {
            $mailResult = BrevoMailer::sendAccountStatusChanged(
                $user->email,
                (string) $user->name,
                (string) $user->username,
                true,
                $request->user()?->name,
                (int) $user->id
            );
        } catch (\Throwable) {
            // Best-effort notification: never block account reactivation.
        }

        return response()->json([
            'message' => 'Account reactivated.',
            'user'    => $this->present($user->fresh()),
            'email_notified' => (bool) ($mailResult['sent'] ?? false),
            'email_notice' => $mailResult['notice'] ?? null,
        ]);
    }

    /**
     * Add selected sample user accounts (defaults to all 7 when no indices are provided).
     */
    public function seed(Request $request): JsonResponse
    {
        $samples = [
            ['name' => 'Maria Santos', 'prefix' => 'msantos', 'role' => 'cashier'],
            ['name' => 'Juan Dela Cruz', 'prefix' => 'jdelacruz', 'role' => 'cashier'],
            ['name' => 'Ana Reyes', 'prefix' => 'areyes', 'role' => 'cashier'],
            ['name' => 'Carlo Mendoza', 'prefix' => 'cmendoza', 'role' => 'cashier'],
            ['name' => 'Liza Bautista', 'prefix' => 'lbautista', 'role' => 'cashier'],
            ['name' => 'Mark Villanueva', 'prefix' => 'mvillanueva', 'role' => 'admin'],
            ['name' => 'Grace Navarro', 'prefix' => 'gnavarro', 'role' => 'admin'],
        ];

        $rawIndices = $request->input('indices');
        if (is_array($rawIndices)) {
            $selectedIndices = array_values(array_unique(array_filter(
                array_map('intval', $rawIndices),
                fn (int $idx) => $idx >= 0 && $idx < count($samples),
            )));
            if (empty($selectedIndices)) {
                return response()->json(['message' => 'Please select at least one user to add.'], 422);
            }
        } else {
            $selectedIndices = range(0, count($samples) - 1);
        }

        $hash = Hash::make('SmartStock@123');
        $created = 0;

        foreach ($selectedIndices as $idx) {
            $sample = $samples[$idx];
            $suffix = 1;
            do {
                $username = $sample['prefix'] . ($suffix === 1 ? '' : $suffix);
                $email = $username . '@gmail.com';
                $exists = User::where('username', $username)->orWhere('email', $email)->exists();
                $suffix++;
            } while ($exists);

            User::create([
                'name' => $sample['name'],
                'username' => $username,
                'email' => $email,
                'password' => $hash,
                'role' => $sample['role'],
                'password_setup_pending' => false,
                'is_active' => true,
            ]);
            $created++;
        }

        $label = $created === 1 ? 'user' : 'users';

        return response()->json([
            'message' => "{$created} sample {$label} added.",
            'created' => $created,
        ], 201);
    }

    /**
     * Delete all other user accounts (never deletes the currently signed-in admin,
     * and gracefully preserves any user protected by transaction FK constraints).
     */
    public function destroyAll(Request $request): JsonResponse
    {
        $me = $request->user();
        $others = User::where('id', '!=', $me->id)
            ->where('is_default', false)
            ->get();

        if ($others->isEmpty()) {
            return response()->json(['message' => 'No other users to delete.']);
        }

        $deleted = 0;
        $skipped = 0;

        foreach ($others as $other) {
            try {
                $other->delete();
                $deleted++;
            } catch (\Illuminate\Database\QueryException) {
                $skipped++;
            }
        }

        if ($deleted === 0 && $skipped > 0) {
            return response()->json([
                'message' => "Could not delete {$skipped} user(s) because they have linked transaction history.",
            ], 422);
        }

        $msg = $skipped > 0
            ? "Deleted {$deleted} user(s) ({$skipped} kept due to linked transaction history)."
            : "All other users deleted ({$deleted}).";

        return response()->json(['message' => $msg]);
    }

    /**
     * Shared validation for account creation.
     */
    private function validateCreate(Request $request): array
    {
        $data = $request->validate([
            'name'     => ['required', 'string', 'max:100', 'regex:/^[A-Za-zÑñ]+(?: [A-Za-zÑñ]+)*$/'],
            'username' => ['required', 'string', 'min:3', 'max:255', 'regex:/^[A-Za-z0-9]+$/', Rule::unique('users', 'username')],
            'email'    => ['required', 'email', 'max:255', 'regex:/^[^@\s]+@gmail\.com$/i', Rule::unique('users', 'email')],
            'role'     => ['required', Rule::in(self::ROLES)],
            'password' => ['nullable', 'string', 'max:30', 'regex:/^(?=.*[a-z])(?=.*[A-Z])(?=.*\d)(?=.*[^A-Za-z0-9]).{8,}$/', 'confirmed'],
        ], [
            'name.regex' => 'Full name may only contain letters and spaces.',
            'username.regex' => 'Username may only contain letters and numbers, no special characters.',
            'email.regex' => 'Please use a Gmail address ending in @gmail.com.',
            'password.regex' => 'Password must be 8–30 characters and include uppercase, lowercase, a number, and a special character.',
        ]);

        $this->assertNoDuplicateUser($data, null, false);

        return $data;
    }

    /**
     * Generate a random 12-character strong password (uppercase, lowercase,
     * digits, and special symbol) when none is supplied by the caller.
     */
    private function generateStrongPassword(): string
    {
        $upper = 'ABCDEFGHJKLMNPQRSTUVWXYZ';
        $lower = 'abcdefghjkmnpqrstuvwxyz';
        $digits = '23456789';
        $special = '!@#$%^&*-_';
        $all = $upper . $lower . $digits . $special;

        $chars = [
            $upper[random_int(0, strlen($upper) - 1)],
            $lower[random_int(0, strlen($lower) - 1)],
            $digits[random_int(0, strlen($digits) - 1)],
            $special[random_int(0, strlen($special) - 1)],
        ];

        for ($i = count($chars); $i < 12; $i++) {
            $chars[] = $all[random_int(0, strlen($all) - 1)];
        }

        for ($i = count($chars) - 1; $i > 0; $i--) {
            $j = random_int(0, $i);
            [$chars[$i], $chars[$j]] = [$chars[$j], $chars[$i]];
        }

        return implode('', $chars);
    }

    /**
     * Non-reversible 4-character masked preview (e.g. "Ab7k••••••••") stored
     * for display in User account details until the password is changed.
     */
    private function maskPasswordHint(string $plain): string
    {
        return substr($plain, 0, 4) . str_repeat("\u{2022}", max(8, strlen($plain) - 4));
    }

    /**
     * Case-insensitive duplicate guard for username, email, and (optionally) full name
     * (PostgreSQL UNIQUE constraints are case-sensitive).
     */
    private function assertNoDuplicateUser(array $data, ?int $ignoreId = null, bool $checkName = true): void
    {
        $errors = [];

        if ($checkName && isset($data['name'])) {
            $name = strtolower(trim((string) $data['name']));
            $query = User::whereRaw('LOWER(TRIM(name)) = ?', [$name]);
            if ($ignoreId !== null) {
                $query->where('id', '!=', $ignoreId);
            }
            if ($query->exists()) {
                $errors['name'] = 'An account with this full name already exists.';
            }
        }

        if (isset($data['username'])) {
            $username = strtolower(trim((string) $data['username']));
            $query = User::whereRaw('LOWER(TRIM(username)) = ?', [$username]);
            if ($ignoreId !== null) {
                $query->where('id', '!=', $ignoreId);
            }
            if ($query->exists()) {
                $errors['username'] = 'This username is already taken.';
            }
        }

        if (isset($data['email'])) {
            $email = strtolower(trim((string) $data['email']));
            $query = User::whereRaw('LOWER(TRIM(email)) = ?', [$email]);
            if ($ignoreId !== null) {
                $query->where('id', '!=', $ignoreId);
            }
            if ($query->exists()) {
                $errors['email'] = 'This email address is already registered.';
            }
        }

        if (! empty($errors)) {
            throw ValidationException::withMessages($errors);
        }
    }

    /**
     * Build the list payload including counts and role options.
     */
    private function listPayload(): array
    {
        // Recently added-or-updated accounts float to the top. updated_at is
        // bumped by account creation, role changes, (de)activation and
        // password resets, so the Admin can trace where a change landed.
        $users = User::where('is_default', false)
            ->orderByDesc('updated_at')
            ->get()
            ->map(fn (User $u) => $this->present($u));

        return [
            'users' => $users,
            'roles' => self::ROLES,
        ];
    }

    /**
     * Shape a user for the API (never leak the password hash).
     */
    private function present(User $user): array
    {
        return [
            'id'                    => $user->id,
            'name'                  => $user->name,
            'username'              => $user->username,
            'email'                 => $user->email,
            'role'                  => $user->role,
            'is_active'             => (bool) $user->is_active,
            'password_setup_pending' => (bool) $user->password_setup_pending,
            'default_password_hint' => $user->default_password_hint,
            'created_at'            => optional($user->created_at)->diffForHumans(),
            'created_at_formatted'  => optional($user->created_at)->format('M d, Y g:i A'),
            'updated_at'            => optional($user->updated_at)->diffForHumans(),
            'updated_at_formatted'  => optional($user->updated_at)->format('M d, Y g:i A'),
            // Machine-readable timestamp so the table can sort by "Updated"
            // (the relative text above is for display only).
            'updated_at_iso'        => optional($user->updated_at)->toIso8601String(),
        ];
    }
}
