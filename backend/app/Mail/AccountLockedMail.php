<?php

namespace App\Mail;

use Illuminate\Bus\Queueable;
use Illuminate\Mail\Mailable;
use Illuminate\Queue\SerializesModels;

/**
 * Security alert sent when an account is temporarily locked for 1 hour after
 * repeated consecutive failed login attempts, including a password-reset link
 * so the account owner can unlock their account immediately.
 */
class AccountLockedMail extends Mailable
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
        string $resetUrl,
        int $lockMinutes,
        string $fromEmail,
        string $fromName
    ) {
        $this->fromEmail = $fromEmail;
        $this->fromName = $fromName;
        $durationLabel = $lockMinutes === 60 ? '1 hour' : "{$lockMinutes} minutes";
        $this->mailSubject = "Smart-Stock Security Alert: Account Locked for {$durationLabel}";

        $safeName = e($toName);
        $safeId = e($identifier);
        $safeIp = e($ipAddress);
        $safeUrl = e($resetUrl);
        $sentAt = now('Asia/Manila')->format('M d, Y g:i A');
        $unlockAt = now('Asia/Manila')->addMinutes($lockMinutes)->format('M d, Y g:i A');

        $this->htmlBody = '<div style="font-family:Arial,sans-serif;max-width:600px">'
            . '<h2 style="color:#b91c1c">Account Temporarily Locked</h2>'
            . "<p>Hello {$safeName},</p>"
            . "<p>Your Smart-Stock account has been temporarily locked for <strong>{$durationLabel}</strong> after <strong>{$attemptCount}</strong> consecutive failed sign-in attempts.</p>"
            . '<ul>'
            . "<li><strong>Account:</strong> {$safeId}</li>"
            . "<li><strong>Failed Attempts:</strong> {$attemptCount}</li>"
            . "<li><strong>Source IP:</strong> {$safeIp}</li>"
            . '<li><strong>Locked At:</strong> ' . e($sentAt) . '</li>'
            . '<li><strong>Automatic Unlock:</strong> ' . e($unlockAt) . '</li>'
            . '</ul>'
            . '<p style="background:#fee2e2;color:#991b1b;padding:10px 12px;border-radius:6px;font-size:13px">'
            . 'To unlock your account immediately, reset your password using the button below. If you do not reset your password, the ' . e($durationLabel) . ' lock will remain active until it expires automatically.'
            . '</p>'
            . '<p><a href="' . $safeUrl . '" style="background:#1F3864;color:#fff;padding:10px 16px;text-decoration:none;border-radius:4px;display:inline-block">Reset Password &amp; Unlock Account</a></p>'
            . '<p style="font-size:12px;color:#475569;word-break:break-all">Or copy and paste this link into your browser:<br>' . $safeUrl . '</p>'
            . '<p style="font-size:11px;color:#94a3b8;margin-top:16px">Smart-Stock security alert &middot; ' . e($sentAt) . '</p>'
            . '</div>';

        $this->textBody = "Account Temporarily Locked\n\n"
            . "Hello {$toName},\n\n"
            . "Your Smart-Stock account has been temporarily locked for {$durationLabel} after {$attemptCount} consecutive failed sign-in attempts.\n"
            . "- Account: {$identifier}\n"
            . "- Failed Attempts: {$attemptCount}\n"
            . "- Source IP: {$ipAddress}\n"
            . "- Locked At: {$sentAt}\n"
            . "- Automatic Unlock: {$unlockAt}\n\n"
            . "To unlock your account immediately, reset your password using this link:\n"
            . "{$resetUrl}\n\n"
            . "If you do not reset your password, the {$durationLabel} lock will remain active until it expires automatically.\n";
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
