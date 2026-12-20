<?php

namespace App\Http\Middleware;

use Illuminate\Foundation\Http\Middleware\ValidateCsrfToken;

class VerifyCsrfToken extends ValidateCsrfToken
{
    /**
     * Skip CSRF verification only for stateless API requests carrying a
     * Sanctum Bearer token (with no browser session cookie). Browser SPA
     * cookie sessions remain 100% CSRF-protected.
     */
    protected function inExceptArray($request): bool
    {
        if (
            $request->is('api/*')
            && $request->bearerToken() !== null
            && ! $request->hasCookie(config('session.cookie'))
        ) {
            return true;
        }

        return parent::inExceptArray($request);
    }
}
