<?php

namespace App\Mail;

use Illuminate\Bus\Queueable;
use Illuminate\Mail\Mailable;
use Illuminate\Queue\SerializesModels;

/**
 * Low-stock / out-of-stock alert email delivered via Brevo to Store Admins.
 * Supports both on-threshold single/batch alerts and scheduled daily digests.
 */
class LowStockAlertMail extends Mailable
{
    use Queueable;
    use SerializesModels;

    public string $mailSubject;
    public string $htmlBody;
    public string $textBody;
    public string $fromEmail;
    public string $fromName;

    /**
     * @param  array<int, array{name:string, sku:string, current_stock:int, reorder_threshold:int, severity:string}>  $items
     */
    public function __construct(
        string $toName,
        array $items,
        string $inventoryUrl,
        bool $isDigest,
        string $fromEmail,
        string $fromName
    ) {
        $this->fromEmail = $fromEmail;
        $this->fromName = $fromName;

        $criticalCount = count(array_filter($items, fn (array $i): bool => ($i['severity'] ?? '') === 'critical'));
        $lowCount = count($items) - $criticalCount;

        if ($isDigest) {
            $this->mailSubject = sprintf(
                'Smart-Stock Daily Low-Stock Digest (%d critical, %d low)',
                $criticalCount,
                $lowCount
            );
        } elseif (count($items) === 1) {
            $item = $items[0];
            $tag = ($item['severity'] ?? '') === 'critical' ? 'Out of Stock' : 'Low Stock';
            $this->mailSubject = "Smart-Stock {$tag} Alert: {$item['name']}";
        } else {
            $this->mailSubject = sprintf(
                'Smart-Stock Inventory Alert (%d item%s need restocking)',
                count($items),
                count($items) === 1 ? '' : 's'
            );
        }

        $safeName = e($toName);
        $safeUrl = e($inventoryUrl);
        $sentAt = now('Asia/Manila')->format('M d, Y g:i A');
        $heading = $isDigest ? 'Daily Low-Stock & Out-of-Stock Digest' : 'Inventory Stock Alert';
        $intro = $isDigest
            ? 'Here is today\'s summary of products that are out of stock or at/below their reorder threshold:'
            : 'The following product(s) just reached a critical or low stock level:';

        $rowsHtml = '';
        $rowsText = '';
        foreach ($items as $item) {
            $isCrit = ($item['severity'] ?? '') === 'critical';
            $badgeBg = $isCrit ? '#fee2e2' : '#fef3c7';
            $badgeFg = $isCrit ? '#991b1b' : '#92400e';
            $badgeLabel = $isCrit ? 'Out of Stock' : 'Low Stock';

            $rowsHtml .= '<tr>'
                . '<td style="padding:8px;border-bottom:1px solid #e2e8f0"><strong>' . e($item['name']) . '</strong><br><span style="font-size:12px;color:#64748b">' . e($item['sku']) . '</span></td>'
                . '<td style="padding:8px;border-bottom:1px solid #e2e8f0;text-align:center"><strong>' . (int) $item['current_stock'] . '</strong></td>'
                . '<td style="padding:8px;border-bottom:1px solid #e2e8f0;text-align:center">' . (int) $item['reorder_threshold'] . '</td>'
                . '<td style="padding:8px;border-bottom:1px solid #e2e8f0;text-align:center"><span style="background:' . $badgeBg . ';color:' . $badgeFg . ';padding:3px 8px;border-radius:999px;font-size:12px;font-weight:600">' . $badgeLabel . '</span></td>'
                . '</tr>';

            $rowsText .= sprintf(
                "- %s (%s): %d on hand (reorder at %d) [%s]\n",
                $item['name'],
                $item['sku'],
                (int) $item['current_stock'],
                (int) $item['reorder_threshold'],
                $badgeLabel
            );
        }

        $this->htmlBody = '<div style="font-family:Arial,sans-serif;max-width:640px">'
            . "<h2>{$heading}</h2>"
            . "<p>Hello {$safeName},</p>"
            . "<p>{$intro}</p>"
            . '<table style="width:100%;border-collapse:collapse;margin:14px 0;font-size:14px">'
            . '<thead><tr style="background:#f1f5f9;text-align:left">'
            . '<th style="padding:8px;border-bottom:2px solid #cbd5e1">Product</th>'
            . '<th style="padding:8px;border-bottom:2px solid #cbd5e1;text-align:center">On Hand</th>'
            . '<th style="padding:8px;border-bottom:2px solid #cbd5e1;text-align:center">Reorder At</th>'
            . '<th style="padding:8px;border-bottom:2px solid #cbd5e1;text-align:center">Status</th>'
            . '</tr></thead>'
            . "<tbody>{$rowsHtml}</tbody></table>"
            . '<p><a href="' . $safeUrl . '" style="background:#1F3864;color:#fff;padding:10px 16px;text-decoration:none;border-radius:4px;display:inline-block">Open Stock Inventory</a></p>'
            . '<p style="font-size:11px;color:#94a3b8;margin-top:16px">Smart-Stock inventory notification &middot; ' . e($sentAt) . '</p>'
            . '</div>';

        $this->textBody = "{$heading}\n\n"
            . "Hello {$toName},\n\n"
            . "{$intro}\n\n"
            . $rowsText . "\n"
            . "Open Stock Inventory: {$inventoryUrl}\n\n"
            . "Smart-Stock inventory notification ({$sentAt})\n";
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
