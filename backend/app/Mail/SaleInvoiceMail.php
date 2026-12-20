<?php

namespace App\Mail;

use Illuminate\Bus\Queueable;
use Illuminate\Mail\Mailable;
use Illuminate\Queue\SerializesModels;

/**
 * Sales Invoice email sent to the user who processed a POS checkout.
 */
class SaleInvoiceMail extends Mailable
{
    use Queueable;
    use SerializesModels;

    public string $mailSubject;
    public string $htmlBody;
    public string $textBody;
    public string $fromEmail;
    public string $fromName;

    /**
     * @param  array<int, array{name:string, unit?:string, quantity:int, unit_price:float, line_total:float}>  $items
     */
    public function __construct(
        string $authorizedRep,
        string $receiptNo,
        string $paymentMethod,
        float $totalAmount,
        float $paymentAmount,
        float $changeAmount,
        array $items,
        string $fromEmail,
        string $fromName
    ) {
        $this->fromEmail = $fromEmail;
        $this->fromName = $fromName;
        $methodLabel = strtolower($paymentMethod) === 'gcash' ? 'GCash (Online)' : 'Cash';
        $this->mailSubject = "Smart-Stock Sales Receipt: {$receiptNo}";

        $safeRep = e($authorizedRep);
        $safeReceipt = e($receiptNo);
        $formattedTotal = 'PHP ' . number_format($totalAmount, 2);
        $formattedPaid = 'PHP ' . number_format($paymentAmount, 2);
        $formattedChange = 'PHP ' . number_format($changeAmount, 2);
        $sentAt = now('Asia/Manila')->format('M d, Y, g:i A');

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

        $paymentRowsHtml = '<tr><td colspan="3" style="padding:6px 8px;border:1px solid #cbd5e1;text-align:right">Payment Received</td><td style="padding:6px 8px;border:1px solid #cbd5e1;text-align:right"><strong>' . $formattedPaid . '</strong></td></tr>'
            . '<tr><td colspan="3" style="padding:6px 8px;border:1px solid #cbd5e1;text-align:right">Change</td><td style="padding:6px 8px;border:1px solid #cbd5e1;text-align:right"><strong>' . $formattedChange . '</strong></td></tr>';

        $paymentText = "Payment Received: {$formattedPaid}\nChange: {$formattedChange}\n";

        $this->htmlBody = '<div style="font-family:Arial,sans-serif;max-width:620px;color:#0f172a;border:1px solid #cbd5e1;padding:18px;border-radius:6px">'
            . '<table style="width:100%;margin-bottom:6px"><tr>'
            . '<td><strong style="font-size:17px;letter-spacing:0.8px">SMART-STOCK HARDWARE</strong><br><span style="display:inline-block;margin-top:4px;padding:2px 8px;border:1px solid #475569;font-size:11px;font-weight:700;letter-spacing:0.8px">SALES RECEIPT</span></td>'
            . '<td style="text-align:right;vertical-align:top;font-weight:700;font-family:monospace">No. <span style="color:#dc2626">' . $safeReceipt . '</span></td>'
            . '</tr></table>'
            . '<hr style="border:none;border-top:2px solid #0f172a;margin:10px 0">'
            . '<p style="margin:4px 0"><strong>Date:</strong> ' . e($sentAt) . '</p>'
            . '<p style="margin:4px 0"><strong>Cashier:</strong> ' . $safeRep . ' &nbsp;|&nbsp; <strong>Payment:</strong> ' . e($methodLabel) . '</p>'
            . '<table style="width:100%;border-collapse:collapse;margin:12px 0;font-size:13px">'
            . '<thead><tr style="background:#f1f5f9">'
            . '<th style="padding:6px 8px;border:1px solid #cbd5e1;text-align:center">QUANTITY</th>'
            . '<th style="padding:6px 8px;border:1px solid #cbd5e1;text-align:left">ARTICLES / ITEM</th>'
            . '<th style="padding:6px 8px;border:1px solid #cbd5e1;text-align:right">UNIT PRICE</th>'
            . '<th style="padding:6px 8px;border:1px solid #cbd5e1;text-align:right">AMOUNT</th>'
            . '</tr></thead>'
            . "<tbody>{$itemsRowsHtml}</tbody>"
            . '<tfoot>'
            . '<tr style="background:#f8fafc"><td colspan="3" style="padding:6px 8px;border:1px solid #cbd5e1;text-align:right"><strong>TOTAL AMOUNT</strong></td><td style="padding:6px 8px;border:1px solid #cbd5e1;text-align:right"><strong>' . $formattedTotal . '</strong></td></tr>'
            . $paymentRowsHtml
            . '</tfoot></table>'
            . '<p style="text-align:center;font-style:italic;font-size:12px;color:#475569;margin-top:12px">Thank you for your purchase.</p>'
            . '</div>';

        $this->textBody = "SMART-STOCK HARDWARE - SALES RECEIPT\n"
            . "No. {$receiptNo}\n\n"
            . "Date: {$sentAt}\n"
            . "Cashier: {$authorizedRep}\n"
            . "Payment: {$methodLabel}\n\n"
            . "Articles / Items:\n{$itemsText}\n"
            . "TOTAL AMOUNT: {$formattedTotal}\n"
            . $paymentText
            . "\nThank you for your purchase.\n";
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
