<?php

namespace App\Mail;

use Illuminate\Bus\Queueable;
use Illuminate\Mail\Mailable;
use Illuminate\Queue\SerializesModels;

/**
 * Operational oversight email sent when a Cash or GCash sale is refunded.
 */
class TransactionRefundMail extends Mailable
{
    use Queueable;
    use SerializesModels;

    public string $mailSubject;
    public string $htmlBody;
    public string $textBody;
    public string $fromEmail;
    public string $fromName;

    /**
     * @param  array<int, array{name:string, quantity:int, unit_price:float, line_total:float}>  $items
     */
    public function __construct(
        string $toName,
        string $receiptNo,
        string $paymentMethod,
        float $totalAmount,
        string $refundedBy,
        string $cashierName,
        ?string $reason,
        array $items,
        string $transactionsUrl,
        string $fromEmail,
        string $fromName
    ) {
        $this->fromEmail = $fromEmail;
        $this->fromName = $fromName;
        $methodLabel = strtolower($paymentMethod) === 'gcash' ? 'GCash' : 'Cash';
        $this->mailSubject = "Smart-Stock Refund Notice: {$receiptNo} ({$methodLabel})";

        $safeName = e($toName);
        $safeReceipt = e($receiptNo);
        $safeUrl = e($transactionsUrl);
        $formattedTotal = 'PHP ' . number_format($totalAmount, 2);
        $sentAt = now('Asia/Manila')->format('M d, Y g:i A');

        $itemsRowsHtml = '';
        $itemsText = '';
        foreach ($items as $item) {
            $itemsRowsHtml .= '<tr>'
                . '<td style="padding:6px 8px;border:1px solid #cbd5e1;text-align:center">' . (int) $item['quantity'] . '</td>'
                . '<td style="padding:6px 8px;border:1px solid #cbd5e1">' . e($item['name']) . '</td>'
                . '<td style="padding:6px 8px;border:1px solid #cbd5e1;text-align:right">PHP ' . number_format((float) $item['unit_price'], 2) . '</td>'
                . '<td style="padding:6px 8px;border:1px solid #cbd5e1;text-align:right"><strong>PHP ' . number_format((float) $item['line_total'], 2) . '</strong></td>'
                . '</tr>';
            $itemsText .= sprintf(
                "- %d x %s @ PHP %.2f = PHP %.2f\n",
                (int) $item['quantity'],
                $item['name'],
                (float) $item['unit_price'],
                (float) $item['line_total']
            );
        }

        $gcashNoticeHtml = strtolower($paymentMethod) === 'gcash'
            ? '<p style="background:#eff6ff;color:#1e40af;padding:10px 12px;border-radius:6px;font-size:13px">'
                . '<strong>GCash Reminder:</strong> Smart-Stock has restored inventory stock and marked this sale refunded, but the GCash/Xendit payment must still be refunded manually in your GCash or Xendit dashboard.'
                . '</p>'
            : '';
        $gcashNoticeText = strtolower($paymentMethod) === 'gcash'
            ? "\nGCash Reminder: Inventory has been restored in Smart-Stock, but the GCash/Xendit payment must still be refunded manually in your GCash or Xendit dashboard.\n"
            : '';

        $reasonHtml = filled($reason) ? '<p style="margin:4px 0"><strong>Refund Reason:</strong> ' . e((string) $reason) . '</p>' : '';
        $reasonText = filled($reason) ? "- Refund Reason: {$reason}\n" : '';

        $this->htmlBody = '<div style="font-family:Arial,sans-serif;max-width:620px;color:#0f172a;border:1px solid #cbd5e1;padding:18px;border-radius:6px">'
            . '<table style="width:100%;margin-bottom:6px"><tr>'
            . '<td><strong style="font-size:17px;letter-spacing:0.8px">SMART-STOCK HARDWARE</strong><br><span style="display:inline-block;margin-top:4px;padding:2px 8px;border:1px solid #475569;font-size:11px;font-weight:700;letter-spacing:0.8px">SALES RECEIPT (REFUNDED)</span></td>'
            . '<td style="text-align:right;vertical-align:top;font-weight:700;font-family:monospace">No. <span style="color:#dc2626">' . $safeReceipt . '</span></td>'
            . '</tr></table>'
            . '<hr style="border:none;border-top:2px solid #0f172a;margin:10px 0">'
            . "<p>Hello {$safeName},</p>"
            . "<p>Sale receipt <strong>{$safeReceipt}</strong> has been refunded and its items have been returned to inventory.</p>"
            . '<p style="margin:4px 0"><strong>Date:</strong> ' . e($sentAt) . '</p>'
            . '<p style="margin:4px 0"><strong>Cashier:</strong> ' . e($cashierName) . " &nbsp;|&nbsp; <strong>Payment:</strong> {$methodLabel}</p>"
            . '<p style="margin:4px 0"><strong>Refunded By:</strong> ' . e($refundedBy) . '</p>'
            . $reasonHtml
            . '<table style="width:100%;border-collapse:collapse;margin:12px 0;font-size:13px">'
            . '<thead><tr style="background:#f1f5f9">'
            . '<th style="padding:6px 8px;border:1px solid #cbd5e1;text-align:center">QUANTITY</th>'
            . '<th style="padding:6px 8px;border:1px solid #cbd5e1;text-align:left">ARTICLES / ITEM</th>'
            . '<th style="padding:6px 8px;border:1px solid #cbd5e1;text-align:right">UNIT PRICE</th>'
            . '<th style="padding:6px 8px;border:1px solid #cbd5e1;text-align:right">AMOUNT</th>'
            . '</tr></thead>'
            . "<tbody>{$itemsRowsHtml}</tbody>"
            . '<tfoot>'
            . '<tr style="background:#f8fafc"><td colspan="3" style="padding:6px 8px;border:1px solid #cbd5e1;text-align:right"><strong>TOTAL AMOUNT (REFUNDED)</strong></td><td style="padding:6px 8px;border:1px solid #cbd5e1;text-align:right"><strong>' . $formattedTotal . '</strong></td></tr>'
            . '</tfoot></table>'
            . $gcashNoticeHtml
            . '<p><a href="' . $safeUrl . '" style="background:#1F3864;color:#fff;padding:10px 16px;text-decoration:none;border-radius:4px;display:inline-block">View Transactions</a></p>'
            . '<p style="font-size:11px;color:#94a3b8;margin-top:16px">Smart-Stock Hardware Sales Receipt Refund Notice &middot; ' . e($sentAt) . '</p>'
            . '</div>';

        $this->textBody = "SMART-STOCK HARDWARE - SALES RECEIPT (REFUNDED)\n"
            . "No. {$receiptNo}\n\n"
            . "Hello {$toName},\n\n"
            . "Sale receipt {$receiptNo} has been refunded and its items have been returned to inventory.\n"
            . "- Date: {$sentAt}\n"
            . "- Cashier: {$cashierName}\n"
            . "- Payment: {$methodLabel}\n"
            . "- Refunded By: {$refundedBy}\n"
            . $reasonText . "\n"
            . "Articles / Items:\n{$itemsText}\n"
            . "TOTAL AMOUNT (REFUNDED): {$formattedTotal}\n"
            . $gcashNoticeText . "\n"
            . "View Transactions: {$transactionsUrl}\n";
    }

    public function build(): self
    {
        return $this
            ->from($this->fromEmail, $this->fromName)
            ->subject($this->mailSubject)
            ->html($this->htmlBody)
            ->withSymfonyMessage(function ($message): void {
                $message->text($this->textBody);
            });
    }
}
