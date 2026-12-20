<?php

namespace App\Http\Middleware;

use Closure;
use Illuminate\Http\Request;
use Laravel\Sanctum\PersonalAccessToken;
use Symfony\Component\HttpFoundation\Response;

class EnsureTokenCanAccess
{
    /**
     * Enforce Sanctum token abilities on API requests.
     *
     * - Browser session requests (TransientToken / no PAT) pass through untouched.
     * - Full-access tokens ('*') can run all HTTP methods.
     * - Read-only tokens ('read') can only run GET / HEAD / OPTIONS requests.
     */
    public function handle(Request $request, Closure $next): Response
    {
        $user = $request->user();
        $token = $user?->currentAccessToken();

        if (! $token instanceof PersonalAccessToken) {
            return $next($request);
        }

        if ($token->can('*')) {
            return $next($request);
        }

        if ($request->isMethodSafe() && $token->can('read')) {
            return $next($request);
        }

        return response()->json([
            'message' => 'This access token does not have permission for this action (read-only token).',
        ], 403);
    }
}
