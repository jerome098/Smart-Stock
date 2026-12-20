<?php

namespace App\Services;

use App\Models\ActivityLog;
use App\Models\Product;
use App\Models\Sale;
use App\Models\StockAdjustment;
use App\Models\StockIn;
use App\Models\Supplier;
use App\Models\User;

/**
 * ActivityLogger — writes a single human-readable row to `activity_logs` for
 * every meaningful admin action, so the Products page can render a unified
 * "Recent Activity" feed.
 *
 * Each static helper builds the ready-to-render `description` sentence and an
 * optional structured `meta` payload. Logging is best-effort: a failure here
 * must never break the underlying business action, so callers use these inside
 * try/catch (see ActivityLogger::safe()).
 */
class ActivityLogger
{
    /** Human labels for the stock-adjustment reason keys. */
    private const REASON_LABELS = [
        'damaged' => 'Damaged items',
        'lost' => 'Lost / missing',
        'internal_transfer' => 'Internal transfer',
        'correction' => 'Count correction',
    ];

    /**
     * Wrap a logging call so an audit failure can never abort the real action.
     * (DB errors, missing tables during a partial deploy, etc.)
     */
    public static function safe(callable $fn): void
    {
        try {
            $fn();
        } catch (\Throwable $e) {
            report($e);
        }
    }

    private static function log(User $user, string $action, string $description, array $extra = []): void
    {
        ActivityLog::create(array_merge([
            'user_id' => $user->id,
            'action' => $action,
            'description' => $description,
        ], $extra));
    }

    public static function productCreated(User $user, Product $product): void
    {
        // A brand-new row has no "before", so the change list describes the
        // starting values that were written.
        $changes = [
            ['field' => 'name', 'text' => 'Name "'.$product->name.'"'],
            ['field' => 'sku', 'text' => 'SKU '.$product->sku],
            ['field' => 'category', 'text' => 'Category '.($product->category ?: 'Uncategorized')],
            ['field' => 'price', 'text' => 'Price ₱'.number_format((float) $product->price, 2)],
            ['field' => 'receiving_unit', 'text' => 'Unit '.($product->receiving_unit ?: 'piece')],
            ['field' => 'current_stock', 'text' => 'Starting stock '.(int) $product->current_stock],
            ['field' => 'reorder_threshold', 'text' => 'Reorder threshold '.(int) $product->reorder_threshold],
            ['field' => 'is_active', 'text' => 'Status Active'],
        ];

        self::log($user, 'product_created', "Added new product {$product->name}", [
            'subject_type' => 'product',
            'subject_id' => $product->id,
            'subject_name' => $product->name,
            'meta' => [
                'sku' => $product->sku,
                'category' => $product->category,
                'stock' => (int) $product->current_stock,
                'changes' => $changes,
            ],
        ]);
    }

    /**
     * Log a product edit, summarising only the fields that actually changed
     * (e.g. "Renamed Copper Wire 12 AWG → Copper Wire 10 AWG; price ₱850 → ₱900").
     * If nothing changed, no row is written.
     *
     * @param  array<string,mixed>  $before  product attribute snapshot BEFORE update
     */
    public static function productUpdated(User $user, Product $product, array $before): void
    {
        $changed = self::describeProductChanges($before, $product);
        if ($changed === []) {
            return;
        }

        // Lead with the most meaningful change (a rename), then the rest.
        $parts = array_map(fn ($c) => $c['text'], $changed);
        $description = "Edited {$product->name}: ".implode('; ', $parts);

        self::log($user, 'product_updated', $description, [
            'subject_type' => 'product',
            'subject_id' => $product->id,
            'subject_name' => $product->name,
            'meta' => ['changes' => $changed],
        ]);
    }

    public static function productDeactivated(User $user, Product $product): void
    {
        self::log($user, 'product_deactivated', "Deactivated {$product->name}", [
            'subject_type' => 'product',
            'subject_id' => $product->id,
            'subject_name' => $product->name,
            'meta' => [
                'changes' => [
                    ['field' => 'is_active', 'text' => 'Status Active to Deactivated'],
                    ['field' => 'visibility', 'text' => 'Hidden from Product List and POS catalog'],
                    ['field' => 'history', 'text' => 'Stock history kept, SKU stays reserved'],
                ],
            ],
        ]);
    }

    public static function productReactivated(User $user, Product $product): void
    {
        self::log($user, 'product_reactivated', "Reactivated {$product->name}", [
            'subject_type' => 'product',
            'subject_id' => $product->id,
            'subject_name' => $product->name,
            'meta' => [
                'changes' => [
                    ['field' => 'is_active', 'text' => 'Status Deactivated to Active'],
                    ['field' => 'visibility', 'text' => 'Back in Product List and POS catalog'],
                ],
            ],
        ]);
    }

    public static function stockReceived(User $user, StockIn $stockIn, ?Product $product = null): void
    {
        $name = $product?->name ?? $stockIn->product?->name ?? 'product';
        $unit = $stockIn->unit_of_measure ?: 'unit';
        $ref = $stockIn->reference_id ? " [{$stockIn->reference_id}]" : '';
        $description = "Received {$stockIn->quantity_received} {$unit} of {$name}{$ref}";

        self::log($user, 'stock_received', $description, [
            'subject_type' => 'product',
            'subject_id' => $stockIn->product_id,
            'subject_name' => $name,
            'meta' => [
                'reference_id' => $stockIn->reference_id,
                'quantity' => (int) $stockIn->quantity_received,
                'unit' => $unit,
                'stock_before' => (int) $stockIn->stock_before,
                'stock_after' => (int) $stockIn->stock_after,
                'piece_delta' => (int) $stockIn->piece_delta,
                'changes' => array_values(array_filter([
                    $stockIn->reference_id
                        ? ['field' => 'reference_id', 'text' => 'Ref '.$stockIn->reference_id]
                        : null,
                    ['field' => 'stock', 'text' => 'Stock '.$stockIn->stock_before.' to '.$stockIn->stock_after],
                    ['field' => 'received', 'text' => 'Received '.(int) $stockIn->quantity_received.' '.$unit],
                    $stockIn->piece_delta
                        ? ['field' => 'pieces', 'text' => 'Pieces '.($stockIn->piece_delta > 0 ? '+' : '').(int) $stockIn->piece_delta]
                        : null,
                ])),
            ],
        ]);
    }

    public static function stockAdjusted(User $user, StockAdjustment $adjustment, ?Product $product = null): void
    {
        $name = $product?->name ?? $adjustment->product?->name ?? 'product';
        $reason = self::REASON_LABELS[$adjustment->reason] ?? ucfirst((string) $adjustment->reason);
        $sign = $adjustment->delta > 0 ? "+{$adjustment->delta}" : (string) $adjustment->delta;
        $description = "Adjusted {$name}: {$adjustment->stock_before} to {$adjustment->stock_after} ({$reason}, {$sign})";

        $changes = array_values(array_filter([
            ['field' => 'stock', 'text' => 'Stock '.$adjustment->stock_before.' to '.$adjustment->stock_after],
            ['field' => 'delta', 'text' => 'Delta '.$sign],
            ['field' => 'reason', 'text' => 'Reason '.$reason],
            $adjustment->reason_note
                ? ['field' => 'note', 'text' => 'Note '.$adjustment->reason_note]
                : null,
        ]));

        self::log($user, 'stock_adjusted', $description, [
            'subject_type' => 'product',
            'subject_id' => $adjustment->product_id,
            'subject_name' => $name,
            'meta' => [
                'reason' => $adjustment->reason,
                'reason_label' => $reason,
                'delta' => (int) $adjustment->delta,
                'stock_before' => (int) $adjustment->stock_before,
                'stock_after' => (int) $adjustment->stock_after,
                'changes' => $changes,
            ],
        ]);
    }

    /**
     * Sale completed on either POS till (Admin or Cashier).
     *
     * Scoped to the POS Checkout page's Recent Activity List: the default
     * Products feed excludes `sale_completed`, and Transactions remains the
     * source of truth for sale records. `meta.items` keeps the receipt lines
     * so the detail popup can list what was sold without a second request.
     *
     * @param  array<int, array{name?:string,quantity:int,unit_price:float,line_total:float}>  $lines
     */
    public static function saleCompleted(User $user, Sale $sale, array $lines = []): void
    {
        $receipt = 'SS-' . str_pad((string) $sale->id, 6, '0', STR_PAD_LEFT);
        $channel = $sale->channel === 'admin' ? 'Admin POS' : 'Cashier POS';
        $total   = number_format((float) $sale->total_amount, 2);

        $items = array_map(fn (array $line) => [
            'name'       => $line['name'] ?? 'Item',
            'quantity'   => (int) ($line['quantity'] ?? 0),
            'unit_price' => (float) ($line['unit_price'] ?? 0),
            'line_total' => (float) ($line['line_total'] ?? 0),
        ], $lines);

        $changes = [
            ['field' => 'receipt', 'text' => "Receipt {$receipt}"],
            ['field' => 'channel', 'text' => "Channel {$channel}"],
            ['field' => 'total', 'text' => "Total \u{20B1}{$total}"],
        ];

        foreach ($items as $item) {
            $linePrice = number_format($item['unit_price'], 2);
            $lineTotal = number_format($item['line_total'], 2);
            $changes[] = [
                'field' => 'item',
                'text'  => "{$item['name']} (\u{20B1}{$linePrice}) \u{00D7} {$item['quantity']} = \u{20B1}{$lineTotal}",
            ];
        }

        self::log($user, 'sale_completed', "Completed sale #{$receipt} ({$channel})", [
            'subject_type' => 'sale',
            'subject_id'   => $sale->id,
            'subject_name' => $receipt,
            'meta' => [
                'receipt_no'     => $receipt,
                'channel'        => $sale->channel,
                'total_amount'   => (float) $sale->total_amount,
                'payment_amount' => (float) $sale->payment_amount,
                'change_amount'  => (float) $sale->change_amount,
                'items'          => $items,
                'changes'        => $changes,
            ],
        ]);
    }

    /**
     * Transactions feed: a completed sale was refunded and its items returned to stock.
     */
    public static function saleRefunded(User $user, Sale $sale, array $lines = [], bool $routedToDefect = false): void
    {
        $receipt      = 'SS-' . str_pad((string) $sale->id, 6, '0', STR_PAD_LEFT);
        $total        = number_format((float) $sale->total_amount, 2);
        $paidMethod   = ($sale->payment_method ?? 'cash') === 'gcash' ? 'GCash' : 'Cash';
        $refundRaw    = $sale->refund_method ?? ($sale->payment_method ?? 'cash');
        $refundMethod = $refundRaw === 'gcash' ? 'GCash' : 'Cash';
        $reason       = trim((string) ($sale->refund_reason ?? ''));

        $changes = array_values(array_filter([
            ['field' => 'receipt', 'text' => "Receipt {$receipt}"],
            ['field' => 'payment', 'text' => "Paid via {$paidMethod}"],
            ['field' => 'refund_method', 'text' => "Refunded via {$refundMethod}"],
            $reason !== '' ? ['field' => 'reason', 'text' => "Reason {$reason}"] : null,
            ['field' => 'total', 'text' => "Refunded \u{20B1}{$total}"],
        ]));
        foreach ($lines as $line) {
            $changes[] = [
                'field' => 'item',
                'text'  => $routedToDefect
                    ? "Moved {$line['quantity']}\u{00D7} {$line['name']} to Defect Items"
                    : "Returned {$line['quantity']}\u{00D7} {$line['name']} to stock",
            ];
        }

        self::log($user, 'sale_refunded', "Refunded sale #{$receipt} via {$refundMethod}", [
            'subject_type' => 'sale',
            'subject_id'   => $sale->id,
            'subject_name' => $receipt,
            'meta' => [
                'receipt_no'       => $receipt,
                'payment_method'   => $sale->payment_method ?? 'cash',
                'refund_method'    => $refundRaw,
                'refund_reason'    => $reason !== '' ? $reason : null,
                'routed_to_defect' => $routedToDefect,
                'total_amount'     => (float) $sale->total_amount,
                'items'            => $lines,
                'changes'          => $changes,
            ],
        ]);
    }

    /**
     * Suppliers page feed: a new supplier joined the directory.
     */
    public static function supplierCreated(User $user, Supplier $supplier): void
    {
        $changes = array_values(array_filter([
            ['field' => 'name', 'text' => 'Name "'.$supplier->name.'"'],
            $supplier->contact_person
                ? ['field' => 'contact_person', 'text' => 'Contact '.$supplier->contact_person]
                : null,
            $supplier->phone
                ? ['field' => 'phone', 'text' => 'Phone '.$supplier->phone]
                : null,
            $supplier->email
                ? ['field' => 'email', 'text' => 'Email '.$supplier->email]
                : null,
            ['field' => 'is_active', 'text' => 'Status Active'],
        ]));

        self::log($user, 'supplier_created', "Added new supplier {$supplier->name}", [
            'subject_type' => 'supplier',
            'subject_id' => $supplier->id,
            'subject_name' => $supplier->name,
            'meta' => [
                'contact_person' => $supplier->contact_person,
                'phone' => $supplier->phone,
                'email' => $supplier->email,
                'changes' => $changes,
            ],
        ]);
    }

    /**
     * Suppliers page feed: a supplier was removed (soft-deactivated) from the
     * active directory. Stock-in history keeps the reference.
     */
    public static function supplierRemoved(User $user, Supplier $supplier): void
    {
        self::log($user, 'supplier_removed', "Removed supplier {$supplier->name}", [
            'subject_type' => 'supplier',
            'subject_id' => $supplier->id,
            'subject_name' => $supplier->name,
            'meta' => [
                'changes' => [
                    ['field' => 'is_active', 'text' => 'Status Active to Removed'],
                    ['field' => 'visibility', 'text' => 'Hidden from the Supplier List and Stock-In'],
                    ['field' => 'history', 'text' => 'Past stock-in records keep this supplier'],
                ],
            ],
        ]);
    }

    /**
     * Users page feed: a new account was provisioned by an Admin.
     */
    public static function userCreated(User $actor, User $account): void
    {
        self::log($actor, 'user_created', "Created account for {$account->name}", [
            'subject_type' => 'user',
            'subject_id' => $account->id,
            'subject_name' => $account->name,
            'meta' => [
                'username' => $account->username,
                'role' => $account->role,
                'changes' => [
                    ['field' => 'name', 'text' => 'Name "'.$account->name.'"'],
                    ['field' => 'username', 'text' => 'Username '.$account->username],
                    ['field' => 'email', 'text' => 'Email '.$account->email],
                    ['field' => 'role', 'text' => 'Role '.ucfirst((string) $account->role)],
                    ['field' => 'is_active', 'text' => 'Status Pending (awaiting password setup)'],
                ],
            ],
        ]);
    }

    /**
     * Users page feed: an account's details or role changed.
     *
     * @param  array<string,mixed>  $before  account attributes snapshot BEFORE update
     * @param  bool  $passwordChanged  true when the same save also rotated the password
     *                                 (self-service Account modal); the password itself is never logged.
     */
    public static function userUpdated(User $actor, User $account, array $before, bool $passwordChanged = false): void
    {
        $changes = [];

        foreach (['name', 'username', 'email', 'role'] as $field) {
            $old = $before[$field] ?? null;
            $new = $account->{$field};
            if ($old !== null && (string) $old !== (string) $new) {
                $changes[] = [
                    'field' => $field,
                    'text' => ucfirst($field).' '.($old !== '' ? $old : '—').' to '.($new !== '' ? $new : '—'),
                ];
            }
        }

        if ($passwordChanged) {
            $changes[] = ['field' => 'password', 'text' => 'Password changed'];
        }

        if ($changes === []) {
            return;
        }

        $parts = array_map(fn (array $change) => $change['text'], $changes);

        self::log($actor, 'user_updated', "Updated account for {$account->name}: ".implode('; ', $parts), [
            'subject_type' => 'user',
            'subject_id' => $account->id,
            'subject_name' => $account->name,
            'meta' => ['changes' => $changes],
        ]);
    }

    /**
     * Users page feed: an account was deactivated (history is preserved).
     */
    public static function userDeactivated(User $actor, User $account): void
    {
        self::log($actor, 'user_deactivated', "Deactivated account for {$account->name}", [
            'subject_type' => 'user',
            'subject_id' => $account->id,
            'subject_name' => $account->name,
            'meta' => [
                'changes' => [
                    ['field' => 'is_active', 'text' => 'Status Active to Inactive'],
                    ['field' => 'access', 'text' => 'Cannot sign in until reactivated'],
                    ['field' => 'history', 'text' => 'Past sales stay linked to this account'],
                ],
            ],
        ]);
    }

    /**
     * Users page feed: an account was reactivated.
     */
    public static function userReactivated(User $actor, User $account): void
    {
        self::log($actor, 'user_reactivated', "Reactivated account for {$account->name}", [
            'subject_type' => 'user',
            'subject_id' => $account->id,
            'subject_name' => $account->name,
            'meta' => [
                'changes' => [
                    ['field' => 'is_active', 'text' => 'Status Inactive to Active'],
                    ['field' => 'access', 'text' => 'Can sign in again'],
                ],
            ],
        ]);
    }

    /**
     * Users page feed: an Admin manually reset a password.
     *
     * The password itself is never logged — only the fact that it changed.
     */
    public static function userPasswordReset(User $actor, User $account): void
    {
        self::log($actor, 'user_password_reset', "Reset password for {$account->name}", [
            'subject_type' => 'user',
            'subject_id' => $account->id,
            'subject_name' => $account->name,
            'meta' => [
                'changes' => [
                    ['field' => 'password', 'text' => 'Password reset by Admin'],
                    ['field' => 'access', 'text' => 'Previous password no longer works'],
                ],
            ],
        ]);
    }

    /**
     * SS-120 / D3: a self-service password reset was requested.
     *
     * Only the fact of the request is logged — never the token or the link.
     */
    public static function passwordResetRequested(User $user, bool $viaEmail): void
    {
        self::log($user, 'password_reset_requested', "Password reset link requested for {$user->name}", [
            'subject_type' => 'user',
            'subject_id' => $user->id,
            'subject_name' => $user->name,
            'meta' => [
                'delivery' => $viaEmail ? 'Brevo (API/SMTP)' : 'Local demo link (no mail provider)',
            ],
        ]);
    }

    /**
     * Backups page feed: an on-demand backup completed successfully.
     */
    public static function backupCreated(User $user, ?string $filename, int $keep = 7): void
    {
        $name = $filename ?: 'Database backup';

        self::log($user, 'backup_created', $filename ? "Created backup {$filename}" : 'Created a database backup', [
            'subject_type' => 'backup',
            'subject_id' => null,
            'subject_name' => $name,
            'meta' => [
                'filename' => $filename,
                'keep' => $keep,
                'changes' => array_values(array_filter([
                    $filename ? ['field' => 'file', 'text' => 'File '.$filename] : null,
                    ['field' => 'retention', 'text' => 'Keep the newest '.$keep.' backups'],
                    ['field' => 'storage', 'text' => 'Stored in the database and on the server'],
                ])),
            ],
        ]);
    }

    /**
     * Backups page feed: a backup file was deleted.
     */
    public static function backupDeleted(User $user, string $filename): void
    {
        self::log($user, 'backup_deleted', "Deleted backup {$filename}", [
            'subject_type' => 'backup',
            'subject_id' => null,
            'subject_name' => $filename,
            'meta' => [
                'filename' => $filename,
                'changes' => [
                    ['field' => 'file', 'text' => 'File '.$filename],
                    ['field' => 'storage', 'text' => 'Removed from the database and server storage'],
                ],
            ],
        ]);
    }

    /**
     * Backups page feed: a backup file was downloaded.
     */
    public static function backupDownloaded(User $user, string $filename): void
    {
        self::log($user, 'backup_downloaded', "Downloaded backup {$filename}", [
            'subject_type' => 'backup',
            'subject_id' => null,
            'subject_name' => $filename,
            'meta' => [
                'filename' => $filename,
                'changes' => [
                    ['field' => 'file', 'text' => 'File '.$filename],
                    ['field' => 'format', 'text' => 'JSON database dump'],
                ],
            ],
        ]);
    }

    /**
     * Transactions page feed: the admin exported the transaction history as CSV.
     *
     * Scoped to the Transactions page's Recent Activity List — the page shows
     * export events (not sales) so the audit trail names every download of the
     * sales report. meta keeps the applied filters and the exported row count.
     *
     * @param  array<string, string|null>  $filters  search/cashier/channel/date_from/date_to
     */
    public static function transactionsExported(User $user, string $filename, int $rows, array $filters = []): void
    {
        $changes = [
            ['field' => 'file', 'text' => 'File '.$filename],
            ['field' => 'rows', 'text' => $rows.' transaction'.($rows === 1 ? '' : 's').' exported'],
            ['field' => 'format', 'text' => 'CSV file (Excel-compatible)'],
        ];

        $filterLines = array_values(array_filter([
            ! empty($filters['search']) ? ['field' => 'search', 'text' => 'Search "'.$filters['search'].'"'] : null,
            ! empty($filters['cashier']) ? ['field' => 'cashier', 'text' => 'Cashier '.$filters['cashier']] : null,
            ! empty($filters['channel']) ? ['field' => 'channel', 'text' => 'Channel '.($filters['channel'] === 'admin' ? 'Admin POS' : 'Cashier POS')] : null,
            ! empty($filters['date_from']) ? ['field' => 'date_from', 'text' => 'From '.$filters['date_from']] : null,
            ! empty($filters['date_to']) ? ['field' => 'date_to', 'text' => 'To '.$filters['date_to']] : null,
        ]));

        if ($filterLines === []) {
            $changes[] = ['field' => 'scope', 'text' => 'All transactions (no filters)'];
        } else {
            $changes = array_merge($changes, $filterLines);
        }

        self::log($user, 'transactions_exported', "Exported {$rows} transactions to {$filename}", [
            'subject_type' => 'export',
            'subject_id' => null,
            'subject_name' => $filename,
            'meta' => [
                'filename' => $filename,
                'rows' => $rows,
                'filters' => $filters,
                'changes' => $changes,
            ],
        ]);
    }

    public static function suggestionOrdered(User $user, \App\Models\OrderSuggestion $suggestion): void
    {
        $name = $suggestion->product?->name ?? 'product';
        $sku  = $suggestion->product?->sku  ?? '—';

        self::log($user, 'suggestion_ordered', "Marked order suggestion as ordered: {$name}", [
            'subject_type' => 'suggestion',
            'subject_id'   => $suggestion->id,
            'subject_name' => $name,
            'meta' => [
                'sku'           => $sku,
                'suggested_qty' => (int) ceil((float) $suggestion->suggested_qty),
                'urgency'       => $suggestion->urgency,
                'changes' => [
                    ['field' => 'status', 'text' => 'Status Active to Ordered'],
                    ['field' => 'product', 'text' => "Product {$name} ({$sku})"],
                    ['field' => 'qty', 'text' => 'Suggested qty '.(int) ceil((float) $suggestion->suggested_qty)],
                    ['field' => 'urgency', 'text' => 'Urgency '.ucfirst($suggestion->urgency)],
                ],
            ],
        ]);
    }

    public static function suggestionDismissed(User $user, \App\Models\OrderSuggestion $suggestion): void
    {
        $name = $suggestion->product?->name ?? 'product';
        $sku  = $suggestion->product?->sku  ?? '—';

        self::log($user, 'suggestion_dismissed', "Dismissed order suggestion: {$name}", [
            'subject_type' => 'suggestion',
            'subject_id'   => $suggestion->id,
            'subject_name' => $name,
            'meta' => [
                'sku'     => $sku,
                'urgency' => $suggestion->urgency,
                'changes' => [
                    ['field' => 'status', 'text' => 'Status Active to Dismissed'],
                    ['field' => 'product', 'text' => "Product {$name} ({$sku})"],
                    ['field' => 'urgency', 'text' => 'Urgency '.ucfirst($suggestion->urgency)],
                ],
            ],
        ]);
    }

    /**
     * Compare a before-snapshot against the freshly-saved product and return a
     * list of {field, text} entries for the fields that changed.
     *
     * @param  array<string,mixed>  $before
     * @return array<int,array{field:string,text:string}>
     */
    private static function describeProductChanges(array $before, Product $product): array
    {
        $changes = [];

        $oldName = (string) ($before['name'] ?? '');
        $newName = (string) $product->name;
        if ($oldName !== '' && $oldName !== $newName) {
            $changes[] = ['field' => 'name', 'text' => "\"{$oldName}\" to \"{$newName}\""];
        }

        $oldSku = (string) ($before['sku'] ?? '');
        if ($oldSku !== '' && $oldSku !== (string) $product->sku) {
            $changes[] = ['field' => 'sku', 'text' => "SKU {$oldSku} to {$product->sku}"];
        }

        $oldCat = (string) ($before['category'] ?? '');
        $newCat = (string) ($product->category ?? '');
        if ($oldCat !== $newCat) {
            $changes[] = [
                'field' => 'category',
                'text' => 'Category '.($oldCat !== '' ? $oldCat : '—').' to '.($newCat !== '' ? $newCat : '—'),
            ];
        }

        $oldPrice = (float) ($before['price'] ?? 0);
        $newPrice = (float) $product->price;
        if (round($oldPrice, 2) !== round($newPrice, 2)) {
            $changes[] = [
                'field' => 'price',
                'text' => 'Price ₱'.number_format($oldPrice, 2).' to ₱'.number_format($newPrice, 2),
            ];
        }

        $oldUnit = (string) ($before['receiving_unit'] ?? '');
        $newUnit = (string) ($product->receiving_unit ?? '');
        if ($oldUnit !== $newUnit) {
            $changes[] = ['field' => 'receiving_unit', 'text' => "Unit {$oldUnit} to {$newUnit}"];
        }

        $oldThreshold = (int) ($before['reorder_threshold'] ?? 0);
        $newThreshold = (int) $product->reorder_threshold;
        if ($oldThreshold !== $newThreshold) {
            $changes[] = [
                'field' => 'reorder_threshold',
                'text' => "Reorder threshold {$oldThreshold} to {$newThreshold}",
            ];
        }

        // NOTE: current_stock is deliberately excluded here — stock changes flow
        // through Adjust / Receive which log their own, more precise rows. An
        // edit that only touches stock fields will not duplicate that here.

        return $changes;
    }

    /**
     * Suppliers page feed: an Admin edited a supplier record (SS-124).
     *
     * @param  array<string,mixed>  $before
     */
    public static function supplierUpdated(User $actor, \App\Models\Supplier $supplier, array $before): void
    {
        $changes = [];
        $labels = [
            'name' => 'Name',
            'contact_person' => 'Contact person',
            'phone' => 'Phone',
            'email' => 'Email',
        ];

        foreach ($labels as $field => $label) {
            $old = trim((string) ($before[$field] ?? ''));
            $new = trim((string) ($supplier->{$field} ?? ''));
            if ($old !== $new) {
                $changes[] = [
                    'field' => $field,
                    'text' => "{$label} ".($old !== '' ? $old : '—').' to '.($new !== '' ? $new : '—'),
                ];
            }
        }

        if ($changes === []) {
            return;
        }

        $parts = array_map(fn (array $c) => $c['text'], $changes);

        self::log($actor, 'supplier_updated', "Updated {$supplier->name}: ".implode('; ', $parts), [
            'subject_type' => 'supplier',
            'subject_id' => $supplier->id,
            'subject_name' => $supplier->name,
            'meta' => ['changes' => $changes],
        ]);
    }

    /**
     * Categories page feed: an Admin created a hardware category (SS-123).
     */
    public static function categoryCreated(User $actor, \App\Models\Category $category): void
    {
        $changes = [
            ['field' => 'name', 'text' => "Name {$category->name}"],
        ];
        if ($category->description) {
            $changes[] = ['field' => 'description', 'text' => "Description {$category->description}"];
        }

        self::log($actor, 'category_created', "Added category {$category->name}", [
            'subject_type' => 'category',
            'subject_id' => $category->id,
            'subject_name' => $category->name,
            'meta' => ['changes' => $changes],
        ]);
    }

    /**
     * Categories page feed: an Admin renamed or updated a category (SS-123).
     *
     * @param  array<string,mixed>  $before
     */
    public static function categoryUpdated(User $actor, \App\Models\Category $category, array $before): void
    {
        $changes = [];
        foreach (['name' => 'Name', 'description' => 'Description'] as $field => $label) {
            $old = trim((string) ($before[$field] ?? ''));
            $new = trim((string) ($category->{$field} ?? ''));
            if ($old !== $new) {
                $changes[] = [
                    'field' => $field,
                    'text' => "{$label} ".($old !== '' ? $old : '—').' to '.($new !== '' ? $new : '—'),
                ];
            }
        }

        if ($changes === []) {
            return;
        }

        $parts = array_map(fn (array $c) => $c['text'], $changes);

        self::log($actor, 'category_updated', "Updated category {$category->name}: ".implode('; ', $parts), [
            'subject_type' => 'category',
            'subject_id' => $category->id,
            'subject_name' => $category->name,
            'meta' => ['changes' => $changes],
        ]);
    }

    /**
     * Categories page feed: an Admin deleted an unused category (SS-123).
     */
    public static function categoryDeleted(User $actor, string $name, int $id): void
    {
        self::log($actor, 'category_deleted', "Deleted category {$name}", [
            'subject_type' => 'category',
            'subject_id' => $id,
            'subject_name' => $name,
            'meta' => [
                'changes' => [
                    ['field' => 'deleted', 'text' => "Removed category {$name}"],
                ],
            ],
        ]);
    }

    /**
     * Session tracking: user signed in.
     */
    public static function userLoggedIn(User $user, ?string $ipAddress = null): void
    {
        $changes = [
            ['field' => 'session', 'text' => "Signed in as {$user->username} ({$user->role})"],
        ];
        if ($ipAddress) {
            $changes[] = ['field' => 'ip', 'text' => "IP address {$ipAddress}"];
        }

        self::log($user, 'user_logged_in', "Signed in ({$user->role})", [
            'subject_type' => 'session',
            'subject_id' => $user->id,
            'subject_name' => $user->name,
            'meta' => [
                'role' => $user->role,
                'username' => $user->username,
                'ip' => $ipAddress,
                'changes' => $changes,
            ],
        ]);
    }

    /**
     * Session tracking: user signed out.
     */
    public static function userLoggedOut(User $user, ?string $ipAddress = null): void
    {
        $changes = [
            ['field' => 'session', 'text' => "Signed out from {$user->username} ({$user->role})"],
        ];
        if ($ipAddress) {
            $changes[] = ['field' => 'ip', 'text' => "IP address {$ipAddress}"];
        }

        self::log($user, 'user_logged_out', "Signed out ({$user->role})", [
            'subject_type' => 'session',
            'subject_id' => $user->id,
            'subject_name' => $user->name,
            'meta' => [
                'role' => $user->role,
                'username' => $user->username,
                'ip' => $ipAddress,
                'changes' => $changes,
            ],
        ]);
    }

    public static function authLogin(User $user, ?string $ip = null): void
    {
        $role = $user->role === 'admin' ? 'Admin' : 'Cashier';
        self::log($user, 'auth_login', "Signed in as {$user->username} ({$role})", [
            'subject_type' => 'auth',
            'subject_id' => $user->id,
            'subject_name' => $user->username,
            'meta' => [
                'ip' => $ip,
                'changes' => array_values(array_filter([
                    ['field' => 'account', 'text' => "Account {$user->name} (@{$user->username})"],
                    ['field' => 'role', 'text' => "Role {$role}"],
                    $ip ? ['field' => 'ip', 'text' => "IP {$ip}"] : null,
                ])),
            ],
        ]);
    }

    public static function authLoginFailed(string $identifier, string $reason, ?User $user = null, ?string $ip = null): void
    {
        $safeId = mb_substr(trim($identifier), 0, 100);
        ActivityLog::create([
            'user_id' => $user?->id,
            'action' => 'auth_login_failed',
            'description' => "Failed sign-in attempt for \"{$safeId}\" ({$reason})",
            'subject_type' => 'auth',
            'subject_id' => $user?->id,
            'subject_name' => $safeId,
            'meta' => [
                'reason' => $reason,
                'ip' => $ip,
                'changes' => array_values(array_filter([
                    ['field' => 'identifier', 'text' => "Attempted identifier {$safeId}"],
                    ['field' => 'reason', 'text' => "Reason {$reason}"],
                    $ip ? ['field' => 'ip', 'text' => "IP {$ip}"] : null,
                ])),
            ],
        ]);
    }

    public static function authLogout(User $user, ?string $ip = null): void
    {
        self::log($user, 'auth_logout', "Signed out ({$user->username})", [
            'subject_type' => 'auth',
            'subject_id' => $user->id,
            'subject_name' => $user->username,
            'meta' => [
                'ip' => $ip,
                'changes' => array_values(array_filter([
                    ['field' => 'account', 'text' => "Signed out {$user->name} (@{$user->username})"],
                    $ip ? ['field' => 'ip', 'text' => "IP {$ip}"] : null,
                ])),
            ],
        ]);
    }

    public static function passwordResetCompleted(User $user, ?string $ip = null): void
    {
        self::log($user, 'password_reset_completed', "Completed password reset for {$user->username}", [
            'subject_type' => 'auth',
            'subject_id' => $user->id,
            'subject_name' => $user->username,
            'meta' => [
                'ip' => $ip,
                'changes' => array_values(array_filter([
                    ['field' => 'password', 'text' => "Password updated for {$user->name} (@{$user->username})"],
                    $ip ? ['field' => 'ip', 'text' => "IP {$ip}"] : null,
                ])),
            ],
        ]);
    }

    public static function passwordResetFailed(string $reason, ?User $user = null, ?string $ip = null): void
    {
        ActivityLog::create([
            'user_id' => $user?->id,
            'action' => 'password_reset_failed',
            'description' => "Failed password reset attempt ({$reason})",
            'subject_type' => 'auth',
            'subject_id' => $user?->id,
            'subject_name' => $user?->username ?? 'reset-token',
            'meta' => [
                'reason' => $reason,
                'ip' => $ip,
                'changes' => array_values(array_filter([
                    ['field' => 'reason', 'text' => "Reason {$reason}"],
                    $ip ? ['field' => 'ip', 'text' => "IP {$ip}"] : null,
                ])),
            ],
        ]);
    }

    public static function suggestionForecastRun(User $actor, int $generatedCount): void
    {
        self::log($actor, 'suggestion_forecast_run', "Ran demand forecast ({$generatedCount} suggestions)", [
            'subject_type' => 'suggestion',
            'subject_name' => 'Demand Forecast',
            'meta' => [
                'generated' => $generatedCount,
                'changes' => [
                    ['field' => 'forecast', 'text' => "Generated {$generatedCount} order suggestion(s)"],
                ],
            ],
        ]);
    }

    public static function suggestionExported(User $actor, int $rowCount): void
    {
        self::log($actor, 'suggestion_exported', "Exported {$rowCount} order suggestion(s) to CSV", [
            'subject_type' => 'suggestion',
            'subject_name' => 'Order Suggestions CSV',
            'meta' => [
                'rows' => $rowCount,
                'changes' => [
                    ['field' => 'export', 'text' => "Downloaded CSV with {$rowCount} row(s)"],
                ],
            ],
        ]);
    }

    public static function accountUpdated(User $actor, array $changes): void
    {
        if ($changes === []) {
            return;
        }
        $parts = array_map(fn (array $c) => $c['text'], $changes);
        self::log($actor, 'account_updated', "Updated own account: ".implode('; ', $parts), [
            'subject_type' => 'user',
            'subject_id' => $actor->id,
            'subject_name' => $actor->username,
            'meta' => ['changes' => $changes],
        ]);
    }

    public static function defaultCashierUpdated(User $actor, string $cashierName): void
    {
        self::log($actor, 'account_default_cashier_updated', "Updated default cashier ({$cashierName})", [
            'subject_type' => 'user',
            'subject_name' => $cashierName,
            'meta' => [
                'changes' => [
                    ['field' => 'default_cashier', 'text' => "Updated default cashier account {$cashierName}"],
                ],
            ],
        ]);
    }

    public static function systemBackupRestored(User $actor, string $filename): void
    {
        self::log($actor, 'system_backup_restored', "Restored system backup {$filename}", [
            'subject_type' => 'backup',
            'subject_name' => $filename,
            'meta' => [
                'changes' => [
                    ['field' => 'restore', 'text' => "Restored snapshot {$filename}"],
                ],
            ],
        ]);
    }

    public static function systemDatasetImported(User $actor, int $productsCount): void
    {
        self::log($actor, 'system_dataset_imported', "Imported seed dataset ({$productsCount} products)", [
            'subject_type' => 'system',
            'subject_name' => 'Seed Dataset',
            'meta' => [
                'changes' => [
                    ['field' => 'import', 'text' => "Imported {$productsCount} products and sample records"],
                ],
            ],
        ]);
    }

    public static function systemDataCleared(User $actor): void
    {
        self::log($actor, 'system_data_cleared', 'Cleared system operational data', [
            'subject_type' => 'system',
            'subject_name' => 'System Reset',
            'meta' => [
                'changes' => [
                    ['field' => 'reset', 'text' => 'Cleared operational inventory and sales records'],
                ],
            ],
        ]);
    }

    public static function selectiveDataCleared(
        User $actor,
        array $areas,
        array $affectedCounts,
        string $outcome,
        ?string $reason = null
    ): void {
        $areaList = implode(', ', $areas);
        $total = array_sum(array_map('intval', $affectedCounts));
        $action = $outcome === 'success' ? 'selective_data_cleared' : 'selective_data_clear_failed';
        $description = $outcome === 'success'
            ? "Selectively cleared {$total} record(s) across: {$areaList}"
            : "Selective data clearing failed ({$areaList})" . ($reason ? ": {$reason}" : '');

        self::log($actor, $action, $description, [
            'subject_type' => 'system',
            'subject_name' => 'Selective Data Clearing',
            'meta' => [
                'areas' => array_values($areas),
                'affected_counts' => $affectedCounts,
                'total_affected' => $total,
                'outcome' => $outcome,
                'reason' => $reason,
                'changes' => [
                    ['field' => 'areas', 'text' => 'Areas: ' . $areaList],
                    ['field' => 'outcome', 'text' => 'Outcome: ' . ucfirst($outcome) . " ({$total} records)"],
                ],
            ],
        ]);
    }

    public static function auditExported(User $actor, int $rowCount, ?string $module = null): void
    {
        $scopeLabel = $module ? " ({$module})" : ' (all modules)';
        self::log($actor, 'audit_exported', "Exported {$rowCount} audit log(s) to CSV{$scopeLabel}", [
            'subject_type' => 'system',
            'subject_name' => 'Audit Logs CSV',
            'meta' => [
                'rows' => $rowCount,
                'module' => $module,
                'changes' => [
                    ['field' => 'export', 'text' => "Exported {$rowCount} audit log row(s){$scopeLabel}"],
                ],
            ],
        ]);
    }

    public static function capacityPruned(User $actor, string $moduleLabel, int $deletedCount, int $remainingCount): void
    {
        self::log($actor, 'system_capacity_pruned', "Permanently deleted {$deletedCount} old {$moduleLabel} record(s) after backup", [
            'subject_type' => 'system',
            'subject_name' => $moduleLabel,
            'meta' => [
                'deleted' => $deletedCount,
                'remaining' => $remainingCount,
                'changes' => [
                    ['field' => 'cleanup', 'text' => "Deleted {$deletedCount} record(s); {$remainingCount} remaining"],
                ],
            ],
        ]);
    }
}
