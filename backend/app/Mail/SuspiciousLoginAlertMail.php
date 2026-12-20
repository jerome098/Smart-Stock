<?php

namespace App\Mail;

use Illuminate\Bus\Queueable;
use Illuminate\Mail\Mailable;
use Illuminate\Queue\SerializesModels;

/**
 * Security alert sent when repeated failed login attempts trigger a suspicious
 * sign-in threshold or rate-limit lockout.
 */
class SuspiciousLoginAlertMail extends Mailable
{
    use Queueable;
    use SerializesModels;

    public string $mailSubject;
    public string $htmlBody;
    public string $textBody;
    public string $fromEmail;
    public string $fromName;

    public function __construct(
        string $toName,
        string $identifier,
        string $ipAddress,
        int $attemptCount,
        string $auditLogsUrl,
        string $fromEmail,
        string $fromName
    ) {
        $this->fromEmail = $fromEmail;
        $this->fromName = $fromName;
        $this->mailSubject = 'Smart-Stock Security Alert: Repeated Failed Sign-In Attempts';

        $safeName = e($toName);
        $safeId = e($identifier);
        $safeIp = e($ipAddress);
        $safeUrl = e($auditLogsUrl);
        $sentAt = now('Asia/Manila')->format('M d, Y g:i A');

        $this->htmlBody = '<div style="font-family:Arial,sans-serif;max-width:600px">'
            . '<h2 style="color:#b91c1c">Suspicious Sign-In Activity Detected</h2>'
            . "<p>Hello {$safeName},</p>"
            . '<p>Multiple consecutive failed sign-in attempts were detected on Smart-Stock within a 3-minute window.</p>'
            . '<ul>'
            . "<li><strong>Attempted Account:</strong> {$safeId}</li>"
            . "<li><strong>Failed Attempts:</strong> {$attemptCount}</li>"
            . "<li><strong>Source IP:</strong> {$safeIp}</li>"
            . '<li><strong>Time:</strong> ' . e($sentAt) . '</li>'
            . '</ul>'
            . '<p style="background:#fee2e2;color:#991b1b;padding:10px 12px;border-radius:6px;font-size:13px">'
            . 'If this was not you, review the Audit Logs and consider resetting the account password.'
            . '</p>'
            . '<p><a href="' . $safeUrl . '" style="background:#1F3864;color:#fff;padding:10px 16px;text-decoration:none;border-radius:4px;display:inline-block">Review Audit Logs</a></p>'
            . '<p style="font-size:11px;color:#94a3b8;margin-top:16px">Smart-Stock security alert &middot; ' . e($sentAt) . '</p>'
            . '</div>';

        $this->textBody = "Suspicious Sign-In Activity Detected\n\n"
            . "Hello {$toName},\n\n"
            . "Multiple consecutive failed sign-in attempts were detected on Smart-Stock within a 3-minute window.\n"
            . "- Attempted Account: {$identifier}\n"
            . "- Failed Attempts: {$attemptCount}\n"
            . "- Source IP: {$ipAddress}\n"
            . "- Time: {$sentAt}\n\n"
            . "If this was not you, review the Audit Logs and consider resetting the account password.\n"
            . "Review Audit Logs: {$auditLogsUrl}\n";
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
