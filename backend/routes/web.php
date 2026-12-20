<?php

use App\Http\Controllers\AccountController;
use App\Http\Controllers\ActivityLogController;
use App\Http\Controllers\BackupController;
use App\Http\Controllers\CategoryController;
use App\Http\Controllers\DashboardController;
use App\Http\Controllers\InventoryController;
use App\Http\Controllers\PosCheckoutController;
use App\Http\Controllers\ProductSuggestionController;
use App\Http\Controllers\SupplierController;
use App\Http\Controllers\SystemResetController;
use App\Http\Controllers\TransactionSuggestionController;
use App\Http\Controllers\UserController;
use App\Http\Controllers\Auth\ApiTokenController;
use App\Http\Controllers\Auth\AuthController;
use App\Http\Middleware\EnsureTokenCanAccess;
use App\Http\Middleware\EnsureUserIsAdmin;
use App\Http\Middleware\EnsureUserIsCashier;
use App\Http\Middleware\EnsureAccountSetupComplete;
use Illuminate\Support\Facades\Route;

/*
|--------------------------------------------------------------------------
| Smart-Stock API backend
|--------------------------------------------------------------------------
|
| Ang Laravel dito ay PURE API lamang — walang Blade pages at HINDI nito
| sine-serve ang frontend. Ang buong UI ay ang React SPA na pinapatakbo ng
| Vite dev server (http://localhost:5173) sa panahon ng development.
|
| Kaya kapag nag-`php artisan serve`, backend/API lang ang makikita mo.
| Para makita ang UI, patakbuhin ang Vite: `cd frontend && npm run dev`.
|
| Lahat ng data endpoints ay nasa ilalim ng /api. Sa dev, ang /api sa Vite
| ay naka-proxy dito (tingnan ang frontend/vite.config.js) kaya iisang
| origin ang nakikita ng browser — gumagana ang cookie + CSRF nang walang
| CORS configuration.
|
| BRD (Account Management) — Out of Scope: "Self-service account
| registration (staff cannot create their own accounts)." Walang /register;
| ang accounts ay ginagawa ng Admin sa /api/users.
|
*/

// Root: API-only ang backend. Walang rini-serve na HTML/frontend dito —
// lahat ng UI ay nasa Vite dev server. Ito ay plain status lang.
Route::get('/', fn () => response()->json([
    'name' => 'Smart-Stock API',
    'message' => 'API only. Ang frontend ay pinapatakbo ng Vite sa http://localhost:5173.',
]));

// Health check — JSON (200) din, hindi HTML page.
Route::get('/up', fn () => response()->json(['status' => 'ok']));

// Auth fallback: kapag nag-expire ang session at may kumatok sa isang
// protected endpoint nang walang Accept: application/json (hal. download
// link), dito bumabagsak ang auth middleware imbes na mag-404.
Route::get('/login', fn () => response()->json(['message' => 'Unauthenticated.'], 401))
    ->name('login');

// ------------------------------------------------------------------
// API auth endpoints (JSON responses)
// ------------------------------------------------------------------
// Security hardening (OWASP ZAP): 'throttle:login' = brute-force protection,
// tingnan ang AppServiceProvider::configureRateLimiting().
Route::post('/api/auth/login', [AuthController::class, 'apiLogin'])
    ->name('api.auth.login')
    ->middleware('throttle:login');
Route::post('/api/auth/token', [ApiTokenController::class, 'issue'])
    ->name('api.auth.token.issue')
    ->middleware('throttle:login');
Route::post('/api/auth/forgot-password', [AuthController::class, 'apiForgotPassword'])
    ->name('api.auth.forgot-password')
    ->middleware('throttle:login');
Route::post('/api/auth/reset-password', [AuthController::class, 'apiResetPassword'])
    ->name('api.auth.reset-password')
    ->middleware('throttle:login');
Route::post('/api/auth/logout', [AuthController::class, 'apiLogout'])->name('api.auth.logout')->middleware('auth');

// SPA bootstrap: returns the signed-in user (or null) and sets the
// XSRF-TOKEN cookie before the frontend's first POST.
Route::get('/api/auth/user', [AuthController::class, 'apiUser'])->name('api.auth.user');

// Public aggregate counters for the landing page (no auth, counts only).
Route::get('/api/public/stats', [DashboardController::class, 'publicStats'])->name('public.stats');

// ------------------------------------------------------------------
// Authenticated API (Browser Session Cookie OR Sanctum Bearer Token)
// ------------------------------------------------------------------
Route::middleware(['auth:sanctum', EnsureTokenCanAccess::class, EnsureAccountSetupComplete::class])->group(function () {
    Route::get('/api/auth/tokens', [ApiTokenController::class, 'index'])
        ->name('api.auth.tokens.index')
        ->middleware(EnsureUserIsAdmin::class);
    Route::delete('/api/auth/tokens/{id}', [ApiTokenController::class, 'destroy'])
        ->where('id', '[0-9]{1,18}')
        ->name('api.auth.tokens.destroy')
        ->middleware(EnsureUserIsAdmin::class);

    // API routes — read-only for cashier, write ops admin-only per BRD
    Route::post('/api/inventory/add', [InventoryController::class, 'store'])->name('inventory.add')->middleware(EnsureUserIsAdmin::class);
    Route::put('/api/inventory/update', [InventoryController::class, 'updateProduct'])->name('inventory.update.product')->middleware(EnsureUserIsAdmin::class);
    Route::put('/api/inventory/{product}', [InventoryController::class, 'update'])
        ->where('product', '[0-9]{1,18}')
        ->name('inventory.update')
        ->middleware(EnsureUserIsAdmin::class);

    // BRD (Account Management / Inventory) Security: "No Staff account shall be
    // able to read or modify Admin dashboard data by any route, including direct
    // URL manipulation." These read endpoints expose pricing and stock levels, so
    // they are Admin-only. Staff use /api/inventory/pos-catalog instead.
    Route::get('/api/inventory/alerts', [InventoryController::class, 'getAlerts'])
        ->name('inventory.alerts')
        ->middleware(EnsureUserIsAdmin::class);
    Route::get('/api/inventory/products', [InventoryController::class, 'getProducts'])
        ->name('inventory.products')
        ->middleware(EnsureUserIsAdmin::class);
    Route::get('/api/inventory/defects', [InventoryController::class, 'defectCount'])
        ->name('inventory.defects')
        ->middleware(EnsureUserIsAdmin::class);
    Route::get('/api/inventory/defective-pos', [InventoryController::class, 'defectivePos'])
        ->name('inventory.defectivePos')
        ->middleware(EnsureUserIsAdmin::class);
    Route::post('/api/inventory/defective-pos/{id}/resolve', [InventoryController::class, 'resolveDefectivePo'])
        ->where('id', '[0-9]{1,18}')
        ->name('inventory.defectivePos.resolve')
        ->middleware(EnsureUserIsAdmin::class);
    // AI product-field suggestions (Google Gemini) for the Add/Edit form.
    Route::post('/api/inventory/suggest', [ProductSuggestionController::class, 'suggest'])
        ->name('inventory.suggest')
        ->middleware(EnsureUserIsAdmin::class);
    Route::post('/api/inventory/suggest-names', [ProductSuggestionController::class, 'suggestNames'])
        ->name('inventory.suggestNames')
        ->middleware(EnsureUserIsAdmin::class);
    Route::get('/api/inventory/placeholder-sample', [ProductSuggestionController::class, 'placeholderSample'])
        ->name('inventory.placeholderSample')
        ->middleware(EnsureUserIsAdmin::class);
    Route::post('/api/inventory/seed', [InventoryController::class, 'seed'])->name('inventory.seed')->middleware(EnsureUserIsAdmin::class);
    Route::delete('/api/inventory', [InventoryController::class, 'destroyAll'])->name('inventory.destroyAll')->middleware(EnsureUserIsAdmin::class);
    Route::delete('/api/inventory/{product}', [InventoryController::class, 'destroy'])
        ->where('product', '[0-9]{1,18}')
        ->name('inventory.destroy')
        ->middleware(EnsureUserIsAdmin::class);
    Route::post('/api/inventory/adjust', [InventoryController::class, 'adjustStock'])
        ->name('inventory.adjust')
        ->middleware(EnsureUserIsAdmin::class);

    // Recent Activity feed (unified audit stream shown on the Products page).
    // Admin-only: it surfaces staff activity + inventory movements.
    Route::get('/api/activity/recent', [ActivityLogController::class, 'recent'])
        ->name('activity.recent')
        ->middleware(EnsureUserIsAdmin::class);
    // SS-24 / SS-107: centralized Audit Logs table & CSV export with date-range & module filters
    Route::get('/api/activity/logs', [ActivityLogController::class, 'logs'])
        ->name('activity.logs')
        ->middleware(EnsureUserIsAdmin::class);
    Route::get('/api/activity/logs/export', [ActivityLogController::class, 'export'])
        ->name('activity.logs.export')
        ->middleware(EnsureUserIsAdmin::class);
    Route::get('/api/activity/retention', [ActivityLogController::class, 'retention'])
        ->name('activity.retention')
        ->middleware(EnsureUserIsAdmin::class);
    Route::put('/api/activity/retention', [ActivityLogController::class, 'updateRetention'])
        ->name('activity.retention.update')
        ->middleware(EnsureUserIsAdmin::class);
    // Destructive: clears a page-scoped slice of the feed (?actions=...).
    Route::delete('/api/activity/recent', [ActivityLogController::class, 'clear'])
        ->name('activity.clear')
        ->middleware(EnsureUserIsAdmin::class);

    // SS-88: Stock-In / Receiving API endpoint
    Route::post('/api/inventory/stock-in', [InventoryController::class, 'storeStockIn'])
        ->name('inventory.stock-in')
        ->middleware(EnsureUserIsAdmin::class);

    // POS checkout API route (cashier-only; admin retains full access)
    Route::post('/api/pos/checkout', [PosCheckoutController::class, 'checkout'])
        ->name('pos.checkout')
        ->middleware(EnsureUserIsCashier::class);

    // Xendit GCash Sandbox QR checkout endpoints
    Route::post('/api/pos/gcash/initiate', [PosCheckoutController::class, 'initiateGcash'])
        ->name('pos.gcash.initiate')
        ->middleware(EnsureUserIsCashier::class);
    Route::get('/api/pos/gcash/{invoiceId}/status', [PosCheckoutController::class, 'gcashStatus'])
        ->name('pos.gcash.status')
        ->middleware(EnsureUserIsCashier::class);

    // Cashier-safe product catalog for the POS screen.
    // BRD (POS): Staff may "browse or search for available hardware items".
    // This intentionally exposes only the fields a cashier needs (no cost data,
    // no supplier info) and excludes deactivated products.
    Route::get('/api/pos/products', [PosCheckoutController::class, 'catalog'])
        ->name('pos.products')
        ->middleware(EnsureUserIsCashier::class);

    // Cashier-scoped Activity, Transactions & Audit Logs (own cashier activity only;
    // Admin endpoints remain strictly Admin-only).
    Route::get('/api/cashier/activity/recent', [ActivityLogController::class, 'cashierRecent'])
        ->name('cashier.activity.recent')
        ->middleware(EnsureUserIsCashier::class);
    Route::get('/api/cashier/activity/logs', [ActivityLogController::class, 'cashierLogs'])
        ->name('cashier.activity.logs')
        ->middleware(EnsureUserIsCashier::class);
    Route::get('/api/cashier/activity/logs/export', [ActivityLogController::class, 'cashierExport'])
        ->name('cashier.activity.logs.export')
        ->middleware(EnsureUserIsCashier::class);
    Route::get('/api/cashier/transactions', [DashboardController::class, 'cashierTransactionHistory'])
        ->name('cashier.transactions')
        ->middleware(EnsureUserIsCashier::class);
    Route::get('/api/cashier/transactions/export', [DashboardController::class, 'cashierExportTransactions'])
        ->name('cashier.transactions.export')
        ->middleware(EnsureUserIsCashier::class);

    // Self-service account settings for the signed-in user (Admin or Cashier).
    // The header account menu edits the "Currently Using" account from here;
    // /api/users remains the Admin-only surface for every OTHER account.
    Route::put('/api/account', [AccountController::class, 'update'])->name('account.update');
    Route::post('/api/account/password/send-code', [AccountController::class, 'sendPasswordChangeCode'])
        ->name('account.password.sendCode');
    Route::post('/api/account/password/verify-code', [AccountController::class, 'verifyPasswordChangeCode'])
        ->name('account.password.verifyCode');
    Route::post('/api/account/password/change', [AccountController::class, 'changePassword'])
        ->name('account.password.change');
    Route::post('/api/account/complete-password-setup', [AccountController::class, 'completePasswordSetup'])
        ->name('account.complete-setup');
    Route::get('/api/account/default-cashier', [AccountController::class, 'defaultCashier'])
        ->name('account.defaultCashier')
        ->middleware(EnsureUserIsAdmin::class);
    Route::put('/api/account/default-cashier', [AccountController::class, 'updateDefaultCashier'])
        ->name('account.defaultCashier.update')
        ->middleware(EnsureUserIsAdmin::class);

    // Backup restore and dataset import (Admin only, password-confirmed).
    Route::post('/api/system/verify-password', [SystemResetController::class, 'verifyPassword'])
        ->name('system.verifyPassword')
        ->middleware(EnsureUserIsAdmin::class);
    Route::post('/api/system/restore-backup', [SystemResetController::class, 'restoreBackup'])
        ->name('system.restoreBackup')
        ->middleware(EnsureUserIsAdmin::class);
    Route::post('/api/system/import-dataset', [SystemResetController::class, 'importDataset'])
        ->name('system.importDataset')
        ->middleware(EnsureUserIsAdmin::class);
    Route::get('/api/system/capacity-status', [SystemResetController::class, 'capacityStatus'])
        ->name('system.capacityStatus')
        ->middleware(EnsureUserIsAdmin::class);
    Route::post('/api/system/capacity-prune', [SystemResetController::class, 'capacityPrune'])
        ->name('system.capacityPrune')
        ->middleware(EnsureUserIsAdmin::class);

    // SS-292 / SS-299: Admin-only selective data clearing with multi-step safeguards.
    Route::get('/api/system/selective-clear/areas', [SystemResetController::class, 'selectiveClearAreas'])
        ->name('system.selectiveClear.areas')
        ->middleware(EnsureUserIsAdmin::class);
    Route::post('/api/system/selective-clear/preview', [SystemResetController::class, 'previewSelectiveClear'])
        ->name('system.selectiveClear.preview')
        ->middleware(EnsureUserIsAdmin::class);
    Route::post('/api/system/selective-clear', [SystemResetController::class, 'executeSelectiveClear'])
        ->name('system.selectiveClear.execute')
        ->middleware(EnsureUserIsAdmin::class);

    // User management API (Admin only) — BRD (Account Management)
    Route::get('/api/users', [UserController::class, 'list'])->name('users.index')->middleware(EnsureUserIsAdmin::class);
    Route::post('/api/users', [UserController::class, 'store'])->name('users.store')->middleware(EnsureUserIsAdmin::class);
    Route::post('/api/users/seed', [UserController::class, 'seed'])->name('users.seed')->middleware(EnsureUserIsAdmin::class);
    Route::delete('/api/users', [UserController::class, 'destroyAll'])->name('users.destroyAll')->middleware(EnsureUserIsAdmin::class);
    Route::put('/api/users/{user}', [UserController::class, 'update'])->where('user', '[0-9]{1,18}')->name('users.update')->middleware(EnsureUserIsAdmin::class);
    Route::post('/api/users/{user}/deactivate', [UserController::class, 'deactivate'])->where('user', '[0-9]{1,18}')->name('users.deactivate')->middleware(EnsureUserIsAdmin::class);
    Route::post('/api/users/{user}/activate', [UserController::class, 'activate'])->where('user', '[0-9]{1,18}')->name('users.activate')->middleware(EnsureUserIsAdmin::class);
    // BRD Constraint: "No external email service integration; all password
    // resets must be done manually by the Admin within the system."

    // Order Suggestions API (Admin only) — BRD (Demand Forecasting)
    // BRD Security: "Any attempt to access the suggestion export endpoint
    // without a valid Admin session token shall result in a 403 Forbidden."
    Route::get('/api/dashboard/order-suggestions', [TransactionSuggestionController::class, 'index'])
        ->name('dashboard.orderSuggestions')
        ->middleware(EnsureUserIsAdmin::class);
    Route::post('/api/dashboard/order-suggestions/seed', [TransactionSuggestionController::class, 'seed'])
        ->name('dashboard.orderSuggestions.seed')
        ->middleware(EnsureUserIsAdmin::class);
    Route::delete('/api/dashboard/order-suggestions', [TransactionSuggestionController::class, 'destroyAll'])
        ->name('dashboard.orderSuggestions.destroyAll')
        ->middleware(EnsureUserIsAdmin::class);
    Route::post('/api/dashboard/order-suggestions/{id}/ordered', [TransactionSuggestionController::class, 'markOrdered'])
        ->where('id', '[0-9]{1,18}')
        ->name('dashboard.orderSuggestions.ordered')
        ->middleware(EnsureUserIsAdmin::class);
    Route::post('/api/dashboard/order-suggestions/{id}/dismiss', [TransactionSuggestionController::class, 'dismiss'])
        ->where('id', '[0-9]{1,18}')
        ->name('dashboard.orderSuggestions.dismiss')
        ->middleware(EnsureUserIsAdmin::class);
    Route::get('/api/dashboard/order-suggestions/export', [TransactionSuggestionController::class, 'export'])
        ->name('dashboard.orderSuggestions.export')
        ->middleware(EnsureUserIsAdmin::class);

    // Supplier directory API routes
    Route::get('/api/suppliers/active', [SupplierController::class, 'getActive'])
        ->name('suppliers.active')
        ->middleware(EnsureUserIsAdmin::class);
    Route::post('/api/suppliers', [SupplierController::class, 'store'])
        ->name('suppliers.store')
        ->middleware(EnsureUserIsAdmin::class);
    Route::put('/api/suppliers/{id}', [SupplierController::class, 'update'])
        ->where('id', '[0-9]{1,18}')
        ->name('suppliers.update')
        ->middleware(EnsureUserIsAdmin::class);
    Route::post('/api/suppliers/{id}/activate', [SupplierController::class, 'activate'])
        ->where('id', '[0-9]{1,18}')
        ->name('suppliers.activate')
        ->middleware(EnsureUserIsAdmin::class);
    Route::post('/api/suppliers/seed', [SupplierController::class, 'seed'])
        ->name('suppliers.seed')
        ->middleware(EnsureUserIsAdmin::class);
    Route::delete('/api/suppliers', [SupplierController::class, 'destroyAll'])
        ->name('suppliers.destroyAll')
        ->middleware(EnsureUserIsAdmin::class);
    Route::delete('/api/suppliers/{id}', [SupplierController::class, 'destroy'])
        ->where('id', '[0-9]{1,18}')
        ->name('suppliers.destroy')
        ->middleware(EnsureUserIsAdmin::class);

    // Hardware Categories CRUD API (SS-123 / SS-140)
    Route::get('/api/categories', [CategoryController::class, 'index'])
        ->name('categories.index')
        ->middleware(EnsureUserIsAdmin::class);
    Route::post('/api/categories', [CategoryController::class, 'store'])
        ->name('categories.store')
        ->middleware(EnsureUserIsAdmin::class);
    Route::post('/api/categories/seed', [CategoryController::class, 'seed'])
        ->name('categories.seed')
        ->middleware(EnsureUserIsAdmin::class);
    Route::delete('/api/categories', [CategoryController::class, 'destroyAll'])
        ->name('categories.destroyAll')
        ->middleware(EnsureUserIsAdmin::class);
    Route::put('/api/categories/{id}', [CategoryController::class, 'update'])
        ->where('id', '[0-9]{1,18}')
        ->name('categories.update')
        ->middleware(EnsureUserIsAdmin::class);
    Route::delete('/api/categories/{id}', [CategoryController::class, 'destroy'])
        ->where('id', '[0-9]{1,18}')
        ->name('categories.destroy')
        ->middleware(EnsureUserIsAdmin::class);

    // Dashboard API endpoints (admin overview)
    // SS-35: demand-based restocking suggestions (Admin only per BRD)
    Route::get('/api/dashboard/restock-suggestions', [DashboardController::class, 'restockSuggestions'])
        ->name('dashboard.restockSuggestions')
        ->middleware(EnsureUserIsAdmin::class);
    // SS-24: paginated transaction history with staff name (Admin only)
    Route::get('/api/dashboard/transactions', [DashboardController::class, 'transactionHistory'])
        ->name('dashboard.transactions')
        ->middleware(EnsureUserIsAdmin::class);
    Route::post('/api/dashboard/transactions/seed', [DashboardController::class, 'seedTransactions'])
        ->name('dashboard.transactions.seed')
        ->middleware(EnsureUserIsAdmin::class);
    Route::delete('/api/dashboard/transactions', [DashboardController::class, 'destroyAllTransactions'])
        ->name('dashboard.transactions.destroyAll')
        ->middleware(EnsureUserIsAdmin::class);
    Route::post('/api/dashboard/transactions/{sale}/refund', [DashboardController::class, 'refundTransaction'])
        ->where('sale', '[0-9]{1,18}')
        ->name('dashboard.transactions.refund')
        ->middleware(EnsureUserIsAdmin::class);
    // SS-25 / SS-34: downloadable transaction summary CSV (Admin only)
    Route::get('/api/dashboard/transactions/export', [DashboardController::class, 'exportTransactions'])
        ->name('dashboard.transactions.export')
        ->middleware(EnsureUserIsAdmin::class);
    // SS-39: backup management API (Admin only)
    Route::get('/api/backups', [BackupController::class, 'list'])
        ->name('backups.list')
        ->middleware(EnsureUserIsAdmin::class);
    Route::get('/api/backups/schedule', [BackupController::class, 'getSchedule'])
        ->name('backups.schedule.get')
        ->middleware(EnsureUserIsAdmin::class);
    Route::put('/api/backups/schedule', [BackupController::class, 'updateSchedule'])
        ->name('backups.schedule.update')
        ->middleware(EnsureUserIsAdmin::class);
    Route::post('/api/backups/run', [BackupController::class, 'run'])
        ->name('backups.run')
        ->middleware(EnsureUserIsAdmin::class);
    Route::get('/api/backups/download/{file}', [BackupController::class, 'download'])
        ->name('backups.download')
        ->middleware(EnsureUserIsAdmin::class);
    Route::delete('/api/backups/{file}', [BackupController::class, 'destroy'])
        ->name('backups.destroy')
        ->middleware(EnsureUserIsAdmin::class);
    Route::post('/api/backups/seed', [BackupController::class, 'seed'])
        ->name('backups.seed')
        ->middleware(EnsureUserIsAdmin::class);
    Route::delete('/api/backups', [BackupController::class, 'destroyAll'])
        ->name('backups.destroyAll')
        ->middleware(EnsureUserIsAdmin::class);
    // BRD (Account Management / Inventory) Security: "No Staff account shall be
    // able to read or modify Admin dashboard data by any route, including direct
    // URL manipulation." These five endpoints expose revenue, sales counts and
    // supplier activity, so they are Admin-only.
    Route::get('/api/dashboard/stats', [DashboardController::class, 'stats'])
        ->name('dashboard.stats')
        ->middleware(EnsureUserIsAdmin::class);
    Route::get('/api/dashboard/revenue-chart', [DashboardController::class, 'revenueChart'])
        ->name('dashboard.revenueChart')
        ->middleware(EnsureUserIsAdmin::class);
    Route::get('/api/dashboard/top-products', [DashboardController::class, 'topProducts'])
        ->name('dashboard.topProducts')
        ->middleware(EnsureUserIsAdmin::class);
    Route::get('/api/dashboard/recent-stockins', [DashboardController::class, 'recentStockIns'])
        ->name('dashboard.recentStockIns')
        ->middleware(EnsureUserIsAdmin::class);
    Route::get('/api/dashboard/recent-sales', [DashboardController::class, 'recentSales'])
        ->name('dashboard.recentSales')
        ->middleware(EnsureUserIsAdmin::class);

    // BRD (Demand Forecasting): "Forecasting calculations shall run asynchronously
    // (e.g., via a scheduled nightly job)." This endpoint lets the Admin trigger
    // the same job manually without waiting for the nightly schedule.
    Route::post('/api/dashboard/order-suggestions/run', [TransactionSuggestionController::class, 'runForecast'])
        ->name('dashboard.orderSuggestions.run')
        ->middleware(EnsureUserIsAdmin::class);
});
