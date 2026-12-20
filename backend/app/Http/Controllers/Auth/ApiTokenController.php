<?php

namespace App\Http\Controllers\Auth;

use App\Http\Controllers\Controller;
use App\Models\User;
use Illuminate\Http\JsonResponse;
use Illuminate\Http\Request;
use Illuminate\Support\Facades\Hash;
use Laravel\Sanctum\PersonalAccessToken;

class ApiTokenController extends Controller
{
    /**
     * Issue a Sanctum personal access token for an active Admin account
     * (useful on Render Free Tier where no remote shell is available).
     */
    public function issue(Request $request): JsonResponse
    {
        $validated = $request->validate([
            'username' => ['required', 'string', 'max:100'],
            'password' => ['required', 'string', 'max:200'],
            'name'     => ['nullable', 'string', 'max:60'],
            'scope'    => ['nullable', 'in:read,full'],
            'days'     => ['nullable', 'integer', 'min:1', 'max:3650'],
        ]);

        $identifier = trim($validated['username']);
        $user = User::query()
            ->where('role', 'admin')
            ->where('is_active', true)
            ->where(function ($q) use ($identifier) {
                $q->where('username', $identifier)->orWhere('email', $identifier);
            })
            ->first();

        if (! $user || ! Hash::check($validated['password'], $user->password)) {
            return response()->json([
                'message' => 'Invalid admin credentials.',
            ], 401);
        }

        $name = trim((string) ($validated['name'] ?? '')) ?: 'cli-token';
        $scope = ($validated['scope'] ?? 'read') === 'full' ? 'full' : 'read';
        $abilities = $scope === 'full' ? ['*'] : ['read'];
        $expiresAt = isset($validated['days']) ? now()->addDays((int) $validated['days']) : null;

        $newToken = $user->createToken($name, $abilities, $expiresAt);

        return response()->json([
            'message'    => 'Access token created.',
            'id'         => $newToken->accessToken->id,
            'name'       => $name,
            'scope'      => $scope,
            'expires_at' => $expiresAt?->toIso8601String(),
            'token'      => $newToken->plainTextToken,
        ], 201);
    }

    /**
     * List active personal access tokens (never exposes plain text or hash).
     */
    public function index(): JsonResponse
    {
        $tokens = PersonalAccessToken::query()->orderBy('id')->get();
        $users = User::query()
            ->whereIn('id', $tokens->pluck('tokenable_id')->unique())
            ->get()
            ->keyBy('id');

        $rows = $tokens->map(function (PersonalAccessToken $token) use ($users) {
            $owner = $users->get($token->tokenable_id);
            $abilities = is_array($token->abilities) ? $token->abilities : [];

            return [
                'id'           => $token->id,
                'name'         => $token->name,
                'owner'        => $owner ? $owner->username : "User #{$token->tokenable_id}",
                'scope'        => in_array('*', $abilities, true) ? 'full' : implode(',', $abilities),
                'last_used_at' => $token->last_used_at?->toIso8601String(),
                'expires_at'   => $token->expires_at?->toIso8601String(),
                'created_at'   => $token->created_at?->toIso8601String(),
            ];
        })->values();

        return response()->json([
            'count'  => $rows->count(),
            'tokens' => $rows,
        ]);
    }

    /**
     * Immediately revoke a personal access token by ID.
     */
    public function destroy(int $id): JsonResponse
    {
        $token = PersonalAccessToken::find($id);
        if (! $token) {
            return response()->json(['message' => 'Token not found.'], 404);
        }

        $name = $token->name;
        $token->delete();

        return response()->json([
            'message' => "Revoked token #{$id} ({$name}).",
        ]);
    }
}
