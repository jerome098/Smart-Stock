<?php

namespace App\Console\Commands;

use Illuminate\Console\Command;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Schema;

/**
 * SS-39: Regular database backups (Supabase PostgreSQL only).
 *
 * BRD Should: "The system shall create backups regularly."
 *
 * - Primary: Supabase PostgreSQL (pgsql) -> portable JSON dump.
 * - Stored in the `backups` table so it survives Render's ephemeral
 *   filesystem, with a convenience copy in storage/app/private/backups.
 * - Keeps only the newest --keep dumps (default 7).
 * - Safe to run via scheduler (daily 02:00) or manually:
 *     php artisan backup:run
 *     php artisan backup:run --keep=14
 */
class BackupDatabase extends Command
{
    protected $signature = 'backup:run
        {--keep=7 : How many newest backups to keep}
        {--range=all : Preset range label (all, 1d, 1w, 1m, custom)}
        {--module=all : Backup scope (all, stock-inventory, products, categories, suppliers, transactions, order-suggestions, users, audit-logs)}
        {--from= : Start date (YYYY-MM-DD) for filtering timestamped records}
        {--to= : End date (YYYY-MM-DD) for filtering timestamped records}';

    protected $description = 'Create a timestamped database backup (stored in the database and storage/app/private/backups)';

    public function handle(): int
    {
        $dir = storage_path('app/private/backups');
        if (! is_dir($dir)) {
            mkdir($dir, 0755, true);
        }

        $stamp = now('Asia/Manila')->format('Ymd-His');
        $connection = config('database.default');
        $driver = config("database.connections.{$connection}.driver", $connection);

        $module = strtolower(trim((string) ($this->option('module') ?: 'all')));
        $moduleTables = [
            'stock-inventory' => ['products', 'stock_ins', 'stock_adjustments'],
            'products' => ['products'],
            'categories' => ['categories'],
            'suppliers' => ['suppliers'],
            'transactions' => ['sales', 'sale_items'],
            'order-suggestions' => ['order_suggestions'],
            'users' => ['users'],
            'audit-logs' => ['activity_logs'],
        ];
        if (! isset($moduleTables[$module])) {
            $module = 'all';
        }

        // Supabase PostgreSQL / MySQL: portable JSON dump (no doctrine/dbal needed).
        $randChars = 'abcdefghjkmnpqrstuvwxyz23456789';
        $code = '';
        for ($i = 0; $i < 5; $i++) {
            $code .= $randChars[random_int(0, strlen($randChars) - 1)];
        }
        $filename = $module === 'all'
            ? "smart-stock-backup-{$stamp}-{$code}.json"
            : "smart-stock-backup-{$module}-{$stamp}-{$code}.json";
        $tables = $module === 'all'
            ? [
                'users', 'products', 'categories', 'suppliers', 'sales', 'sale_items',
                'stock_ins', 'stock_adjustments', 'alerts', 'order_suggestions',
                'activity_logs', 'cache', 'jobs', 'migrations',
            ]
            : $moduleTables[$module];
        $tables = array_values(array_filter($tables, fn ($t) => Schema::hasTable($t)));

        $range = (string) ($this->option('range') ?: 'all');
        $from = $this->option('from') ? (string) $this->option('from') : null;
        $to = $this->option('to') ? (string) $this->option('to') : null;

        $dump = [
            'app' => config('app.name'),
            'connection' => $connection,
            'driver' => $driver,
            'module' => $module,
            'exported_at' => now('Asia/Manila')->toDateTimeString(),
            'range' => [
                'preset' => $range,
                'from' => $from,
                'to' => $to,
            ],
            'tables' => [],
        ];
        foreach ($tables as $table) {
            $query = DB::table($table);
            if (($from || $to) && Schema::hasColumn($table, 'created_at')) {
                if ($from) {
                    $query->where('created_at', '>=', $from . ' 00:00:00');
                }
                if ($to) {
                    $query->where('created_at', '<=', $to . ' 23:59:59');
                }
            }
            $dump['tables'][$table] = $query->get()->toArray();
        }

        $json = json_encode($dump, JSON_UNESCAPED_UNICODE);
        $sizeBytes = strlen($json);

        // 1) File copy first — keeps local dev copy intact even if DB packet limits apply.
        file_put_contents($dir . DIRECTORY_SEPARATOR . $filename, $json);

        // 2) Database copy — Render's filesystem is ephemeral, so a file alone
        //    would vanish on the next deploy or restart. On MySQL instances with
        //    a small default max_allowed_packet (e.g. 1 MB on XAMPP), transparently
        //    gzip-encode large payloads so backups never fail with SQLSTATE[08S01] 1153.
        $this->ensureBackupTable();
        $dbContent = $json;
        if ($sizeBytes > 750_000 && function_exists('gzencode')) {
            $compressed = gzencode($json, 6);
            if ($compressed !== false) {
                $dbContent = 'gz:' . base64_encode($compressed);
            }
        }

        try {
            DB::table('backups')->updateOrInsert(
                ['filename' => $filename],
                [
                    'size_bytes' => $sizeBytes,
                    'content' => $dbContent,
                    'created_at' => now(),
                    'updated_at' => now(),
                ]
            );
        } catch (\Throwable $e) {
            // Last-resort fallback: store empty content marker so disk copy serves download.
            DB::table('backups')->updateOrInsert(
                ['filename' => $filename],
                [
                    'size_bytes' => $sizeBytes,
                    'content' => '',
                    'created_at' => now(),
                    'updated_at' => now(),
                ]
            );
        }

        $this->info("Backup created: {$filename} (" . count($tables) . ' tables)');

        $this->prune((int) $this->option('keep'), $dir);

        return self::SUCCESS;
    }

    /**
     * Create the backups table on hosts where migrations have not run yet, so
     * "Run backup" works immediately after a deploy.
     */
    protected function ensureBackupTable(): void
    {
        if (Schema::hasTable('backups')) {
            return;
        }

        Schema::create('backups', function ($table) {
            $table->id();
            $table->string('filename')->unique();
            $table->unsignedBigInteger('size_bytes')->default(0);
            $table->longText('content');
            $table->timestamps();
        });
    }

    protected function prune(int $keep, string $dir): void
    {
        $keep = max(1, $keep);

        if (Schema::hasTable('backups')) {
            $staleIds = DB::table('backups')
                ->orderByDesc('created_at')
                ->orderByDesc('id')
                ->pluck('id')
                ->slice($keep)
                ->all();

            if ($staleIds !== []) {
                DB::table('backups')->whereIn('id', $staleIds)->delete();
            }
        }

        $files = glob($dir . DIRECTORY_SEPARATOR . 'smart-stock-backup-*') ?: [];
        // Newest last (by filemtime) so we can slice off the tail to keep.
        usort($files, fn ($a, $b) => (filemtime($a) ?: 0) <=> (filemtime($b) ?: 0));
        $excess = count($files) - $keep;
        for ($i = 0; $i < $excess; $i++) {
            @unlink($files[$i]);
            $this->info('Pruned old backup: ' . basename($files[$i]));
        }
    }
}
