<?php

namespace App\Console\Commands;

use App\Models\User;
use Illuminate\Console\Command;
use Laravel\Sanctum\PersonalAccessToken;

class TokenList extends Command
{
    protected $signature = 'token:list';

    protected $description = 'List all active Sanctum personal access tokens';

    public function handle(): int
    {
        $tokens = PersonalAccessToken::query()
            ->orderBy('id')
            ->get();

        if ($tokens->isEmpty()) {
            $this->info('No personal access tokens found.');
            return self::SUCCESS;
        }

        $users = User::query()
            ->whereIn('id', $tokens->pluck('tokenable_id')->unique())
            ->get()
            ->keyBy('id');

        $rows = $tokens->map(function (PersonalAccessToken $token) use ($users) {
            $owner = $users->get($token->tokenable_id);
            $abilities = is_array($token->abilities) ? $token->abilities : [];
            $scope = in_array('*', $abilities, true) ? 'full (*)' : implode(', ', $abilities);

            return [
                $token->id,
                $token->name,
                $owner ? "{$owner->username} ({$owner->role})" : "User #{$token->tokenable_id}",
                $scope,
                $token->last_used_at ? $token->last_used_at->diffForHumans() : 'Never',
                $token->expires_at ? $token->expires_at->toDateTimeString() : 'Never',
                $token->created_at ? $token->created_at->toDateTimeString() : '-',
            ];
        })->all();

        $this->table(
            ['ID', 'Name', 'Owner', 'Scope', 'Last Used', 'Expires At', 'Created At'],
            $rows
        );

        return self::SUCCESS;
    }
}
