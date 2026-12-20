<?php

use App\Services\BackupScheduleService;
use Illuminate\Foundation\Inspiring;
use Illuminate\Support\Facades\Artisan;
use Illuminate\Support\Facades\Schedule;

Artisan::command('inspire', function () {
    $this->comment(Inspiring::quote());
})->purpose('Display an inspiring quote');

// SS-39: Regular backups — reads Admin-configured frequency and time
// (stored in storage/app/private/backup-schedule.json) in Asia/Manila.
Schedule::call(function () {
    if (! BackupScheduleService::isDue()) {
        return;
    }

    $schedModule = BackupScheduleService::get()['module'] ?? 'all';
    $exit = Artisan::call('backup:run', ['--keep' => 7, '--module' => $schedModule]);
    if ($exit === 0) {
        BackupScheduleService::markRan();
    }
})->everyMinute()->timezone('Asia/Manila')->name('smartstock:auto-backup')->withoutOverlapping();

// BRD (Demand Forecasting & Order Suggestions) Performance:
// "Forecasting calculations shall run asynchronously (e.g., via a scheduled
//  nightly job) to prevent UI lag during regular business hours."
// BRD (Inventory Management) Reliability:
// "The Demand Forecasting algorithm shall run as a nightly scheduled task
//  (or background process) so that loading the suggestions page does not slow
//  down the application."
//
// Runs at 01:00 (before the 02:00 backup) and writes the pre-computed rows the
// Order Suggestions dashboard reads. Run manually with: php artisan forecast:orders
Schedule::command('forecast:orders')->dailyAt('01:00')->timezone('Asia/Manila')
    ->withoutOverlapping();

Schedule::command('inventory:notify-low-stock')->dailyAt('01:15')->timezone('Asia/Manila')
    ->withoutOverlapping();

Schedule::command('audit:prune')->everyMinute()->timezone('Asia/Manila')
    ->withoutOverlapping();
