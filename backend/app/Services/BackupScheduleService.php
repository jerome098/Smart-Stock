<?php

namespace App\Services;

use Carbon\CarbonImmutable;

class BackupScheduleService
{
    public const FREQUENCY_DAYS = [
        'daily' => 1,
        'every_3_days' => 3,
        'weekly' => 7,
    ];

    public static function path(): string
    {
        return storage_path('app/private/backup-schedule.json');
    }

    public static function defaults(): array
    {
        return [
            'enabled' => true,
            'frequency' => 'daily',
            'interval_days' => 1,
            'time' => '05:00',
            'module' => 'all',
            'format' => 'xlsx',
            'last_run_at' => null,
        ];
    }

    public static function get(): array
    {
        $path = self::path();
        $defaults = self::defaults();

        if (! is_file($path)) {
            return $defaults;
        }

        $decoded = json_decode((string) file_get_contents($path), true);
        if (! is_array($decoded)) {
            return $defaults;
        }

        return self::normalize(array_merge($defaults, $decoded));
    }

    public static function save(array $input): array
    {
        $current = self::get();
        $next = self::normalize(array_merge($current, $input));

        // If the user explicitly changed the scheduled time or turned automatic
        // backup back on, clear last_run_at so the newly chosen time can fire
        // today instead of being skipped because an earlier schedule already ran.
        if (! array_key_exists('last_run_at', $input)) {
            $timeChanged = ($next['time'] ?? null) !== ($current['time'] ?? null);
            $moduleChanged = ($next['module'] ?? 'all') !== ($current['module'] ?? 'all');
            $reEnabled = ! empty($next['enabled']) && empty($current['enabled']);
            if ($timeChanged || $moduleChanged || $reEnabled) {
                $next['last_run_at'] = null;
            }
        }

        $dir = dirname(self::path());
        if (! is_dir($dir)) {
            mkdir($dir, 0755, true);
        }

        file_put_contents(
            self::path(),
            json_encode($next, JSON_PRETTY_PRINT | JSON_UNESCAPED_UNICODE)
        );

        return $next;
    }

    public static function markRan(): array
    {
        return self::save([
            'last_run_at' => CarbonImmutable::now('Asia/Manila')->toIso8601String(),
        ]);
    }

    public static function isDue(?CarbonImmutable $now = null, bool $exactMinute = true): bool
    {
        $cfg = self::get();
        if (! $cfg['enabled']) {
            return false;
        }

        $manilaNow = ($now ?? CarbonImmutable::now('Asia/Manila'))->setTimezone('Asia/Manila');
        $currentHm = $manilaNow->format('H:i');
        if ($exactMinute ? ($currentHm !== $cfg['time']) : ($currentHm < $cfg['time'])) {
            return false;
        }

        if (empty($cfg['last_run_at'])) {
            return true;
        }

        try {
            $last = CarbonImmutable::parse($cfg['last_run_at'])->setTimezone('Asia/Manila');
        } catch (\Throwable) {
            return true;
        }

        // Compare calendar days in Manila so small timing drift never skips a scheduled day.
        $daysSince = $last->startOfDay()->diffInDays($manilaNow->startOfDay());

        return $daysSince >= max(1, (int) $cfg['interval_days']);
    }

    public static function describe(?array $cfg = null): string
    {
        $cfg ??= self::get();
        if (! $cfg['enabled']) {
            return 'Automatic backup is disabled (configured in Account Settings)';
        }

        $days = max(1, (int) $cfg['interval_days']);
        $freqLabel = match ($cfg['frequency']) {
            'daily' => 'daily',
            'every_3_days' => 'every 3 days',
            'weekly' => 'weekly',
            default => $days === 1 ? 'daily' : "every {$days} days",
        };

        $formattedTime = CarbonImmutable::createFromFormat('H:i', $cfg['time'], 'Asia/Manila')
            ->format('g:i A');

        return "Automatic backup {$freqLabel} at {$formattedTime} (Manila) · Excel (.xlsx)";
    }

    private static function normalize(array $data): array
    {
        $frequency = (string) ($data['frequency'] ?? 'daily');
        if (! in_array($frequency, ['daily', 'every_3_days', 'weekly', 'custom_days'], true)) {
            $frequency = 'daily';
        }

        $intervalDays = isset(self::FREQUENCY_DAYS[$frequency])
            ? self::FREQUENCY_DAYS[$frequency]
            : max(1, min(30, (int) ($data['interval_days'] ?? 1)));

        $time = (string) ($data['time'] ?? '05:00');
        if (! preg_match('/^(?:[01]\d|2[0-3]):[0-5]\d$/', $time)) {
            $time = '05:00';
        }

        $module = strtolower(trim((string) ($data['module'] ?? 'all')));
        if (! in_array($module, ['all', 'stock-inventory', 'products', 'categories', 'suppliers', 'transactions', 'order-suggestions', 'users', 'audit-logs'], true)) {
            $module = 'all';
        }

        return [
            'enabled' => (bool) ($data['enabled'] ?? true),
            'frequency' => $frequency,
            'interval_days' => $intervalDays,
            'time' => $time,
            'module' => $module,
            'format' => 'xlsx',
            'last_run_at' => $data['last_run_at'] ?: null,
        ];
    }
}
