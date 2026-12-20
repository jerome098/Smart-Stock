<?php

namespace App\Console\Commands;

use Illuminate\Console\Command;
use Laravel\Sanctum\PersonalAccessToken;

class TokenRevoke extends Command
{
    protected $signature = 'token:revoke
        {id? : ID of the token to revoke (see php artisan token:list)}
        {--all : Revoke all personal access tokens}';

    protected $description = 'Revoke one or all Sanctum personal access tokens immediately';

    public function handle(): int
    {
        if ($this->option('all')) {
            $count = PersonalAccessToken::query()->delete();
            $this->info("Revoked {$count} token(s).");
            return self::SUCCESS;
        }

        $id = $this->argument('id');
        if ($id === null || $id === '' || ! ctype_digit((string) $id)) {
            $this->error('Please provide a valid numeric token ID (run php artisan token:list) or use --all.');
            return self::FAILURE;
        }

        $token = PersonalAccessToken::find((int) $id);
        if (! $token) {
            $this->error("Token ID #{$id} not found.");
            return self::FAILURE;
        }

        $name = $token->name;
        $token->delete();
        $this->info("Revoked token #{$id} ({$name}).");

        return self::SUCCESS;
    }
}
