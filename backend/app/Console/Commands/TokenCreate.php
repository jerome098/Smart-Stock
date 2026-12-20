<?php

namespace App\Console\Commands;

use App\Models\User;
use Illuminate\Console\Command;

class TokenCreate extends Command
{
    protected $signature = 'token:create
        {name? : Token label (e.g. local-full, staging-smoke, prod-smoke)}
        {--scope=read : Permission scope: read (GET only) or full (all methods)}
        {--user= : Admin username or email (defaults to primary active admin)}
        {--days= : Optional expiration in days (omit for no expiration)}';

    protected $description = 'Create a Laravel Sanctum personal access token for CLI, Postman, or smoke testing';

    public function handle(): int
    {
        $name = trim((string) ($this->argument('name') ?: $this->ask('Token name (e.g. local-full, prod-smoke)', 'api-token')));
        if ($name === '') {
            $this->error('Token name cannot be empty.');
            return self::FAILURE;
        }

        $scope = strtolower(trim((string) $this->option('scope')));
        if (! in_array($scope, ['read', 'full'], true)) {
            $this->error("Invalid --scope '{$scope}'. Allowed values: read, full");
            return self::FAILURE;
        }

        $userInput = trim((string) $this->option('user'));
        $user = $this->resolveAdminUser($userInput);
        if (! $user) {
            $this->error('No matching active admin account found.');
            return self::FAILURE;
        }

        $expiresAt = null;
        $daysOpt = $this->option('days');
        if ($daysOpt !== null && $daysOpt !== '') {
            if (! ctype_digit((string) $daysOpt) || (int) $daysOpt <= 0) {
                $this->error('Invalid --days value. Must be a positive integer.');
                return self::FAILURE;
            }
            $expiresAt = now()->addDays((int) $daysOpt);
        }

        $abilities = $scope === 'full' ? ['*'] : ['read'];
        $newToken = $user->createToken($name, $abilities, $expiresAt);

        $this->newLine();
        $this->info('Token created successfully (copy it now — it will NOT be shown again):');
        $this->newLine();
        $this->line('  ' . $newToken->plainTextToken);
        $this->newLine();
        $this->table(
            ['ID', 'Name', 'User', 'Scope', 'Expires At'],
            [[
                $newToken->accessToken->id,
                $name,
                "{$user->name} ({$user->username})",
                $scope === 'full' ? 'full (*)' : 'read (GET only)',
                $expiresAt ? $expiresAt->toDateTimeString() : 'Never',
            ]]
        );
        $this->line('Header usage: Authorization: Bearer ' . $newToken->plainTextToken);

        return self::SUCCESS;
    }

    private function resolveAdminUser(string $identifier): ?User
    {
        if ($identifier !== '') {
            return User::query()
                ->where('role', 'admin')
                ->where('is_active', true)
                ->where(function ($q) use ($identifier) {
                    $q->where('username', $identifier)->orWhere('email', $identifier);
                })
                ->first();
        }

        return User::query()
            ->where('role', 'admin')
            ->where('is_active', true)
            ->orderByDesc('is_default')
            ->orderBy('id')
            ->first();
    }
}
