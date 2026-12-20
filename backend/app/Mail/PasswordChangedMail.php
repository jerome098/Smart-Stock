<?php

namespace App\Mail;

use Illuminate\Bus\Queueable;
use Illuminate\Mail\Mailable;
use Illuminate\Queue\SerializesModels;

/**
 * Security confirmation email sent when a user's password is changed
 * (forgot password reset, self-service change, or admin reset).
 */
class PasswordChangedMail extends Mailable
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
        string $sourceLabel,
        ?string $actorName,
        string $loginUrl,
        string $fromEmail,
        string $fromName
    ) {
        $this->fromEmail = $fromEmail;
        $this->fromName = $fromName;
        $this->mailSubject = 'Smart-Stock Security Alert: Your password was changed';

        $safeName = e($toName);
        $safeUsername = e($username);
        $safeSource = e($sourceLabel);
        $safeUrl = e($loginUrl);
        $sentAt = now('Asia/Manila')->format('M d, Y g:i A');
        $actorHtml = $actorName ? '<li><strong>Updated By:</strong> ' . e($actorName) . '</li>' : '';
        $actorText = $actorName ? "- Updated By: {$actorName}\n" : '';

        $this->htmlBody = '<div style="font-family:Arial,sans-serif;max-width:600px">'
            . '<h2>Password Changed Confirmation</h2>'
            . "<p>Hello {$safeName},</p>"
            . '<p>This is a security notification confirming that the password for your Smart-Stock account has been updated.</p>'
            . '<ul>'
            . "<li><strong>Username:</strong> {$safeUsername}</li>"
            . "<li><strong>Method:</strong> {$safeSource}</li>"
            . $actorHtml
            . '<li><strong>Time:</strong> ' . e($sentAt) . '</li>'
            . '</ul>'
            . '<p style="background:#fef3c7;color:#92400e;padding:10px 12px;border-radius:6px;font-size:13px">'
            . 'If you did not authorize this change, please contact your Store Administrator immediately.'
            . '</p>'
            . '<p><a href="' . $safeUrl . '" style="background:#1F3864;color:#fff;padding:10px 16px;text-decoration:none;border-radius:4px;display:inline-block">Sign in to Smart-Stock</a></p>'
            . '<p style="font-size:11px;color:#94a3b8;margin-top:16px">Smart-Stock security alert &middot; ' . e($sentAt) . '</p>'
            . '</div>';

        $this->textBody = "Password Changed Confirmation\n\n"
            . "Hello {$toName},\n\n"
            . "This is a security notification confirming that the password for your Smart-Stock account has been updated.\n"
            . "- Username: {$username}\n"
            . "- Method: {$sourceLabel}\n"
            . $actorText
            . "- Time: {$sentAt}\n\n"
            . "If you did not authorize this change, please contact your Store Administrator immediately.\n"
            . "Sign in: {$loginUrl}\n";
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
