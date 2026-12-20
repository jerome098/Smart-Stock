<?php

namespace App\Mail;

use Illuminate\Bus\Queueable;
use Illuminate\Mail\Mailable;
use Illuminate\Queue\SerializesModels;

/**
 * Account status notification sent when an Admin deactivates or reactivates a user account.
 */
class AccountStatusChangedMail extends Mailable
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
        string $username,
        bool $isActive,
        ?string $actorName,
        string $loginUrl,
        string $fromEmail,
        string $fromName
    ) {
        $this->fromEmail = $fromEmail;
        $this->fromName = $fromName;
        $statusWord = $isActive ? 'Reactivated' : 'Deactivated';
        $this->mailSubject = "Smart-Stock Account {$statusWord}";

        $safeName = e($toName);
        $safeUsername = e($username);
        $safeUrl = e($loginUrl);
        $sentAt = now('Asia/Manila')->format('M d, Y g:i A');
        $actorHtml = $actorName ? '<li><strong>Updated By:</strong> ' . e($actorName) . '</li>' : '';
        $actorText = $actorName ? "- Updated By: {$actorName}\n" : '';

        $detailLine = $isActive
            ? 'Your Smart-Stock account has been reactivated. You may now sign in again.'
            : 'Your Smart-Stock account has been deactivated by an administrator. You will not be able to sign in until it is reactivated.';

        $ctaHtml = $isActive
            ? '<p><a href="' . $safeUrl . '" style="background:#1F3864;color:#fff;padding:10px 16px;text-decoration:none;border-radius:4px;display:inline-block">Sign in to Smart-Stock</a></p>'
            : '';

        $this->htmlBody = '<div style="font-family:Arial,sans-serif;max-width:600px">'
            . "<h2>Account {$statusWord}</h2>"
            . "<p>Hello {$safeName},</p>"
            . '<p>' . e($detailLine) . '</p>'
            . '<ul>'
            . "<li><strong>Username:</strong> {$safeUsername}</li>"
            . "<li><strong>New Status:</strong> {$statusWord}</li>"
            . $actorHtml
            . '<li><strong>Time:</strong> ' . e($sentAt) . '</li>'
            . '</ul>'
            . $ctaHtml
            . '<p style="font-size:12px;color:#555">If you have questions about this change, please contact your Store Administrator.</p>'
            . '<p style="font-size:11px;color:#94a3b8;margin-top:16px">Smart-Stock account notice &middot; ' . e($sentAt) . '</p>'
            . '</div>';

        $this->textBody = "Account {$statusWord}\n\n"
            . "Hello {$toName},\n\n"
            . "{$detailLine}\n"
            . "- Username: {$username}\n"
            . "- New Status: {$statusWord}\n"
            . $actorText
            . "- Time: {$sentAt}\n\n"
            . ($isActive ? "Sign in: {$loginUrl}\n\n" : '')
            . "If you have questions about this change, please contact your Store Administrator.\n";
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
