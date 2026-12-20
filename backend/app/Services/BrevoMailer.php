<?php

namespace App\Services;

use App\Mail\AccountCreatedMail;
use App\Mail\AccountLockedMail;
use App\Mail\AccountStatusChangedMail;
use App\Mail\AccountVerificationCodeMail;
use App\Mail\LowStockAlertMail;
use App\Mail\PasswordChangedMail;
use App\Mail\PasswordResetMail;
use App\Mail\SaleInvoiceMail;
use App\Mail\SuspiciousLoginAlertMail;
use App\Mail\TransactionRefundMail;
use App\Models\User;
use Illuminate\Mail\Mailable;
use Illuminate\Support\Facades\Cache;
use Illuminate\Support\Facades\Http;
use Illuminate\Support\Facades\Log;
use Illuminate\Support\Facades\Mail;

/**
 * SS-120 / D3 — Brevo transactional email for password resets.
 *
 * Two delivery paths, both using credentials from the git-ignored key folder:
 *
 *  1. PRIMARY — Brevo REST "SMTP API": POST https://api.brevo.com/v3/smtp/email
 *     with BREVO_API_KEY (xkeysib-...). No outbound SMTP port needed on Render.
 *  2. FALLBACK — Brevo SMTP relay: smtp-relay.brevo.com:587 TLS with
 *     MAIL_USERNAME (xxxxx@smtp-brevo.com) + MAIL_PASSWORD (xsmtpsib-...).
 *
 * If neither is configured, isConfigured() is false and the app keeps the
 * documented BRD fallback (token shown in the JSON response for local demos).
 *
 * The token is included ONLY in the emailed link. It is never logged, never
 * returned in an API response, and is stored hashed in the database.
 */
class BrevoMailer
{
    private const API_ENDPOINT = 'https://api.brevo.com/v3/smtp/email';

    /**
     * Domains treated as placeholder / non-deliverable so Brevo is not spammed
     * with fake or local-only addresses.
     */
    private const INVALID_DOMAINS = [
        'example.com',
        'example.org',
        'example.net',
        'test.com',
        'localhost',
        'invalid',
        'smartstock.local',
    ];

    /**
     * Validate that a recipient email is non-empty, syntactically valid, and
     * not using a placeholder/local test domain.
     *
     * @return array{valid:bool, email:string, reason:?string}
     */
    public static function validateRecipientEmail(?string $email): array
    {
        $trimmed = trim((string) ($email ?? ''));
        if ($trimmed === '') {
            return [
                'valid' => false,
                'email' => '',
                'reason' => 'No email address is registered for this account.',
            ];
        }

        if (filter_var($trimmed, FILTER_VALIDATE_EMAIL) === false) {
            return [
                'valid' => false,
                'email' => $trimmed,
                'reason' => "The email address \"{$trimmed}\" is not a valid email format.",
            ];
        }

        $atPos = strrpos($trimmed, '@');
        $domain = $atPos !== false ? strtolower(substr($trimmed, $atPos + 1)) : '';
        if ($domain === '' || ! str_contains($domain, '.')) {
            return [
                'valid' => false,
                'email' => $trimmed,
                'reason' => "The email address \"{$trimmed}\" does not have a valid domain.",
            ];
        }

        $tld = substr($domain, (int) strrpos($domain, '.') + 1);
        if (strlen($tld) < 2) {
            return [
                'valid' => false,
                'email' => $trimmed,
                'reason' => "The email address \"{$trimmed}\" has an invalid domain extension.",
            ];
        }

        if (
            in_array($domain, self::INVALID_DOMAINS, true)
            || str_ends_with($domain, '.local')
            || str_ends_with($domain, '.invalid')
            || str_ends_with($domain, '.test')
            || str_ends_with($domain, '.example')
        ) {
            return [
                'valid' => false,
                'email' => $trimmed,
                'reason' => "The email address \"{$trimmed}\" uses a placeholder or non-deliverable domain.",
            ];
        }

        return [
            'valid' => true,
            'email' => $trimmed,
            'reason' => null,
        ];
    }

    /**
     * @return array{valid:array<int, array{email:string, name:string}>, skipped:array<int, array{email:string, name:string, reason:string}>}
     */
    public static function validAdminRecipients(): array
    {
        $admins = User::query()
            ->where('role', 'admin')
            ->where('is_active', true)
            ->get(['name', 'email']);

        $valid = [];
        $skipped = [];
        $seen = [];

        foreach ($admins as $admin) {
            $check = self::validateRecipientEmail($admin->email);
            if (! $check['valid']) {
                $skipped[] = [
                    'email' => $check['email'],
                    'name' => (string) $admin->name,
                    'reason' => (string) $check['reason'],
                ];
                continue;
            }
            $lower = strtolower($check['email']);
            if (isset($seen[$lower])) {
                continue;
            }
            $seen[$lower] = true;
            $valid[] = [
                'email' => $check['email'],
                'name' => (string) $admin->name,
            ];
        }

        return ['valid' => $valid, 'skipped' => $skipped];
    }

    private static function claimCooldown(string $key, int $seconds): bool
    {
        if ($seconds <= 0) {
            return true;
        }

        return Cache::add('brevo_cooldown:' . $key, true, $seconds);
    }

    private static function frontendBaseUrl(): string
    {
        return rtrim((string) (config('app.frontend_url') ?: config('app.url')), '/');
    }

    public static function isConfigured(): bool
    {
        return filled(config('services.brevo.key')) || self::smtpConfigured();
    }

    public static function deliveryMode(): string
    {
        if (filled(config('services.brevo.key'))) {
            return 'Brevo API (xkeysib)';
        }

        if (self::smtpConfigured()) {
            return 'Brevo SMTP relay (xsmtpsib)';
        }

        return 'Local demo (no Brevo credentials)';
    }

    private static function smtpConfigured(): bool
    {
        return config('mail.default') === 'smtp'
            && filled(config('services.brevo.login'))
            && filled(config('services.brevo.password'));
    }

    /**
     * Send a password-reset link. Returns true on success; failures are
     * reported to the log and returned as false so the caller can respond
     * without leaking the token.
     */
    public static function sendPasswordReset(
        string $toEmail,
        string $toName,
        string $resetUrl,
        int $minutes
    ): bool {
        if (! self::isConfigured()) {
            return false;
        }

        $mail = new PasswordResetMail(
            $toName,
            $resetUrl,
            $minutes,
            (string) config('services.brevo.from_email'),
            (string) config('services.brevo.from_name')
        );

        return self::deliver(
            $toEmail,
            $toName,
            'Smart-Stock password reset link',
            $mail->fromEmail,
            $mail->fromName,
            $mail->htmlBody,
            $mail->textBody,
            $mail,
            'password-reset'
        );
    }

    /**
     * Send a welcome email when an administrator creates a new user account,
     * including the auto-generated default password so the user can sign in
     * and change it anytime.
     */
    public static function sendAccountCreated(
        string $toEmail,
        string $toName,
        string $username,
        string $role,
        string $loginUrl,
        ?string $defaultPassword = null
    ): bool {
        if (! self::isConfigured()) {
            return false;
        }

        $mail = new AccountCreatedMail(
            $toName,
            $username,
            $role,
            $loginUrl,
            (string) config('services.brevo.from_email'),
            (string) config('services.brevo.from_name'),
            $defaultPassword
        );

        return self::deliver(
            $toEmail,
            $toName,
            'Your Smart-Stock account is ready',
            $mail->fromEmail,
            $mail->fromName,
            $mail->htmlBody,
            $mail->textBody,
            $mail,
            'account-created'
        );
    }

    /**
     * Send a 6-digit verification code for self-service email or password changes.
     */
    public static function sendVerificationCode(
        string $toEmail,
        string $toName,
        string $code,
        string $purpose,
        int $minutes = 10
    ): bool {
        if (! self::isConfigured()) {
            return false;
        }

        $mail = new AccountVerificationCodeMail(
            $toName,
            $code,
            $purpose,
            $minutes,
            (string) config('services.brevo.from_email'),
            (string) config('services.brevo.from_name')
        );

        return self::deliver(
            $toEmail,
            $toName,
            $mail->mailSubject,
            $mail->fromEmail,
            $mail->fromName,
            $mail->htmlBody,
            $mail->textBody,
            $mail,
            $purpose === 'email_change' ? 'email-change-code' : 'password-change-code'
        );
    }

    /**
     * Tier 1 (#1): Send low-stock / out-of-stock alert (on-threshold with 6h
     * anti-spam cooldown per product+severity, or daily scheduled digest).
     *
     * @param  array<int, array{id?:int, name:string, sku:string, current_stock:int, reorder_threshold:int, severity:string}>  $items
     * @return array{sent_count:int, skipped_count:int, throttled_count:int, notice:?string}
     */
    public static function sendLowStockAlert(array $items, bool $isDigest = false): array
    {
        if (empty($items)) {
            return ['sent_count' => 0, 'skipped_count' => 0, 'throttled_count' => 0, 'notice' => null];
        }

        $filtered = [];
        $throttled = 0;
        foreach ($items as $item) {
            if (! $isDigest && isset($item['id'])) {
                $sev = ($item['severity'] ?? 'low') === 'critical' ? 'critical' : 'low';
                // 6-hour per-product+severity cooldown prevents repeated sales from spamming admins.
                if (! self::claimCooldown("low_stock:{$item['id']}:{$sev}", 21600)) {
                    $throttled++;
                    continue;
                }
            }
            $filtered[] = $item;
        }

        if (empty($filtered)) {
            return ['sent_count' => 0, 'skipped_count' => 0, 'throttled_count' => $throttled, 'notice' => null];
        }

        $recipients = self::validAdminRecipients();
        if (empty($recipients['valid'])) {
            return [
                'sent_count' => 0,
                'skipped_count' => count($recipients['skipped']),
                'throttled_count' => $throttled,
                'notice' => 'Low-stock email alert was skipped because no active Store Admin has a valid email address.',
            ];
        }

        if (! self::isConfigured()) {
            return [
                'sent_count' => 0,
                'skipped_count' => count($recipients['skipped']),
                'throttled_count' => $throttled,
                'notice' => 'Email delivery is not configured on this server.',
            ];
        }

        $hasCritical = count(array_filter($filtered, fn (array $i): bool => ($i['severity'] ?? '') === 'critical')) > 0;
        $inventoryUrl = self::frontendBaseUrl() . '/stock-in?tab=' . ($hasCritical ? 'out' : 'low');
        $sent = 0;

        foreach ($recipients['valid'] as $admin) {
            $mail = new LowStockAlertMail(
                $admin['name'],
                $filtered,
                $inventoryUrl,
                $isDigest,
                (string) config('services.brevo.from_email'),
                (string) config('services.brevo.from_name')
            );

            if (self::deliver(
                $admin['email'],
                $admin['name'],
                $mail->mailSubject,
                $mail->fromEmail,
                $mail->fromName,
                $mail->htmlBody,
                $mail->textBody,
                $mail,
                $isDigest ? 'low-stock-digest' : 'low-stock-alert'
            )) {
                $sent++;
            }
        }

        return [
            'sent_count' => $sent,
            'skipped_count' => count($recipients['skipped']),
            'throttled_count' => $throttled,
            'notice' => null,
        ];
    }

    /**
     * Tier 1 (#3): Send a security confirmation email when a password is changed
     * or reset by an administrator.
     *
     * @return array{sent:bool, skipped:bool, notice:?string}
     */
    public static function sendPasswordChanged(
        ?string $toEmail,
        string $toName,
        string $username,
        string $sourceLabel,
        ?string $actorName = null
    ): array {
        $check = self::validateRecipientEmail($toEmail);
        if (! $check['valid']) {
            return [
                'sent' => false,
                'skipped' => true,
                'notice' => "Email notification skipped: {$check['reason']}",
            ];
        }

        if (! self::isConfigured()) {
            return [
                'sent' => false,
                'skipped' => true,
                'notice' => 'Email notification skipped because Brevo email delivery is not configured.',
            ];
        }

        $loginUrl = self::frontendBaseUrl() . '/login?theme=light';
        $mail = new PasswordChangedMail(
            $toName,
            $username,
            $sourceLabel,
            $actorName,
            $loginUrl,
            (string) config('services.brevo.from_email'),
            (string) config('services.brevo.from_name')
        );

        $ok = self::deliver(
            $check['email'],
            $toName,
            $mail->mailSubject,
            $mail->fromEmail,
            $mail->fromName,
            $mail->htmlBody,
            $mail->textBody,
            $mail,
            'password-changed'
        );

        return [
            'sent' => $ok,
            'skipped' => false,
            'notice' => $ok ? null : "Could not deliver password security email to {$check['email']}.",
        ];
    }

    /**
     * Tier 1 (#4): Send an account deactivated / reactivated notice after
     * validating the recipient email and applying a 60s anti-spam cooldown.
     *
     * @return array{sent:bool, skipped:bool, throttled:bool, notice:?string}
     */
    public static function sendAccountStatusChanged(
        ?string $toEmail,
        string $toName,
        string $username,
        bool $isActive,
        ?string $actorName = null,
        ?int $userId = null
    ): array {
        $check = self::validateRecipientEmail($toEmail);
        if (! $check['valid']) {
            return [
                'sent' => false,
                'skipped' => true,
                'throttled' => false,
                'notice' => "Email notification skipped: {$check['reason']}",
            ];
        }

        $statusKey = $isActive ? 'active' : 'inactive';
        if ($userId !== null && ! self::claimCooldown("account_status:{$userId}:{$statusKey}", 60)) {
            return [
                'sent' => false,
                'skipped' => true,
                'throttled' => true,
                'notice' => 'A recent account status email was already sent to this user; duplicate email skipped to prevent spam.',
            ];
        }

        if (! self::isConfigured()) {
            return [
                'sent' => false,
                'skipped' => true,
                'throttled' => false,
                'notice' => 'Email notification skipped because Brevo email delivery is not configured.',
            ];
        }

        $loginUrl = self::frontendBaseUrl() . '/login?theme=light';
        $mail = new AccountStatusChangedMail(
            $toName,
            $username,
            $isActive,
            $actorName,
            $loginUrl,
            (string) config('services.brevo.from_email'),
            (string) config('services.brevo.from_name')
        );

        $ok = self::deliver(
            $check['email'],
            $toName,
            $mail->mailSubject,
            $mail->fromEmail,
            $mail->fromName,
            $mail->htmlBody,
            $mail->textBody,
            $mail,
            $isActive ? 'account-reactivated' : 'account-deactivated'
        );

        return [
            'sent' => $ok,
            'skipped' => false,
            'throttled' => false,
            'notice' => $ok ? null : "Could not deliver account status email to {$check['email']}.",
        ];
    }

    /**
     * Tier 2 (#5): Send a transaction refund notification (Cash or GCash) to
     * valid active Store Admins (and the original cashier if valid & distinct).
     *
     * @param  array<int, array{name:string, quantity:int, unit_price:float, line_total:float}>  $items
     * @return array{sent_count:int, skipped_count:int, notice:?string}
     */
    public static function sendTransactionRefund(
        string $receiptNo,
        string $paymentMethod,
        float $totalAmount,
        string $refundedBy,
        string $cashierName,
        ?string $cashierEmail,
        ?string $reason,
        array $items
    ): array {
        $adminPool = self::validAdminRecipients();
        $targets = $adminPool['valid'];
        $skipped = $adminPool['skipped'];
        $seen = array_fill_keys(array_map(fn (array $r): string => strtolower($r['email']), $targets), true);

        if ($cashierEmail !== null && trim($cashierEmail) !== '') {
            $cashierCheck = self::validateRecipientEmail($cashierEmail);
            if ($cashierCheck['valid']) {
                $lower = strtolower($cashierCheck['email']);
                if (! isset($seen[$lower])) {
                    $seen[$lower] = true;
                    $targets[] = ['email' => $cashierCheck['email'], 'name' => $cashierName];
                }
            } else {
                $skipped[] = [
                    'email' => $cashierCheck['email'],
                    'name' => $cashierName,
                    'reason' => (string) $cashierCheck['reason'],
                ];
            }
        }

        if (empty($targets)) {
            return [
                'sent_count' => 0,
                'skipped_count' => count($skipped),
                'notice' => 'Refund email notification skipped because no recipient has a valid email address.',
            ];
        }

        if (! self::isConfigured()) {
            return [
                'sent_count' => 0,
                'skipped_count' => count($skipped),
                'notice' => 'Refund email notification skipped because Brevo email delivery is not configured.',
            ];
        }

        $transactionsUrl = self::frontendBaseUrl() . '/transactions';
        $sent = 0;

        foreach ($targets as $recipient) {
            $mail = new TransactionRefundMail(
                $recipient['name'],
                $receiptNo,
                $paymentMethod,
                $totalAmount,
                $refundedBy,
                $cashierName,
                $reason,
                $items,
                $transactionsUrl,
                (string) config('services.brevo.from_email'),
                (string) config('services.brevo.from_name')
            );

            if (self::deliver(
                $recipient['email'],
                $recipient['name'],
                $mail->mailSubject,
                $mail->fromEmail,
                $mail->fromName,
                $mail->htmlBody,
                $mail->textBody,
                $mail,
                'transaction-refund'
            )) {
                $sent++;
            }
        }

        $notice = null;
        if (count($skipped) > 0 && $sent > 0) {
            $notice = 'Refund email sent, though some recipient email addresses were skipped as invalid.';
        } elseif ($sent === 0) {
            $notice = 'Could not deliver refund email notification right now.';
        }

        return [
            'sent_count' => $sent,
            'skipped_count' => count($skipped),
            'notice' => $notice,
        ];
    }

    /**
     * Send the Sales Invoice email ONLY to the user who processed the checkout.
     */
    public static function sendSaleInvoice(
        User $actor,
        string $receiptNo,
        string $paymentMethod,
        float $totalAmount,
        float $paymentAmount,
        float $changeAmount,
        array $items
    ): bool {
        if (! self::isConfigured()) {
            return false;
        }

        $check = self::validateRecipientEmail($actor->email);
        if (! $check['valid']) {
            return false;
        }

        $mail = new SaleInvoiceMail(
            (string) ($actor->name ?? $actor->username ?? 'Staff'),
            $receiptNo,
            $paymentMethod,
            $totalAmount,
            $paymentAmount,
            $changeAmount,
            $items,
            (string) config('services.brevo.from_email'),
            (string) config('services.brevo.from_name')
        );

        return self::deliver(
            $check['email'],
            (string) ($actor->name ?? $actor->username ?? 'Staff'),
            $mail->mailSubject,
            $mail->fromEmail,
            $mail->fromName,
            $mail->htmlBody,
            $mail->textBody,
            $mail,
            'sale-invoice'
        );
    }

    /**
     * Tier 3 (#8): Send a suspicious / repeated failed login alert with a
     * 15-minute cooldown per identifier+IP so brute-force attacks never spam Brevo.
     *
     * @return array{sent_count:int, throttled:bool, notice:?string}
     */
    public static function sendSuspiciousLoginAlert(
        string $identifier,
        string $ipAddress,
        int $attemptCount,
        ?User $targetUser = null
    ): array {
        $cooldownKey = 'suspicious_login:' . sha1(strtolower(trim($identifier)) . '|' . $ipAddress);
        if (! self::claimCooldown($cooldownKey, 900)) {
            return ['sent_count' => 0, 'throttled' => true, 'notice' => null];
        }

        $adminPool = self::validAdminRecipients();
        $targets = $adminPool['valid'];
        $seen = array_fill_keys(array_map(fn (array $r): string => strtolower($r['email']), $targets), true);

        if ($targetUser) {
            $userCheck = self::validateRecipientEmail($targetUser->email);
            if ($userCheck['valid']) {
                $lower = strtolower($userCheck['email']);
                if (! isset($seen[$lower])) {
                    $seen[$lower] = true;
                    $targets[] = ['email' => $userCheck['email'], 'name' => (string) $targetUser->name];
                }
            }
        }

        if (empty($targets) || ! self::isConfigured()) {
            return ['sent_count' => 0, 'throttled' => false, 'notice' => null];
        }

        $auditUrl = self::frontendBaseUrl() . '/audit-logs';
        $sent = 0;

        foreach ($targets as $recipient) {
            $mail = new SuspiciousLoginAlertMail(
                $recipient['name'],
                $identifier,
                $ipAddress,
                $attemptCount,
                $auditUrl,
                (string) config('services.brevo.from_email'),
                (string) config('services.brevo.from_name')
            );

            if (self::deliver(
                $recipient['email'],
                $recipient['name'],
                $mail->mailSubject,
                $mail->fromEmail,
                $mail->fromName,
                $mail->htmlBody,
                $mail->textBody,
                $mail,
                'suspicious-login-alert'
            )) {
                $sent++;
            }
        }

        return ['sent_count' => $sent, 'throttled' => false, 'notice' => null];
    }

    /**
     * Send an account-locked security email with an embedded password-reset
     * link directly to the affected user so they can unlock their account
     * immediately by resetting their password.
     *
     * @return array{sent:bool, skipped:bool, notice:?string}
     */
    public static function sendAccountLocked(
        string $toEmail,
        string $toName,
        string $identifier,
        string $ipAddress,
        int $attemptCount,
        string $resetUrl,
        int $lockMinutes = 60
    ): array {
        $check = self::validateRecipientEmail($toEmail);
        if (! $check['valid']) {
            return ['sent' => false, 'skipped' => true, 'notice' => $check['reason']];
        }

        if (! self::isConfigured()) {
            return ['sent' => false, 'skipped' => false, 'notice' => 'Brevo email delivery is not configured.'];
        }

        $mail = new AccountLockedMail(
            $toName,
            $identifier,
            $ipAddress,
            $attemptCount,
            $resetUrl,
            $lockMinutes,
            (string) config('services.brevo.from_email'),
            (string) config('services.brevo.from_name')
        );

        $ok = self::deliver(
            $check['email'],
            $toName,
            $mail->mailSubject,
            $mail->fromEmail,
            $mail->fromName,
            $mail->htmlBody,
            $mail->textBody,
            $mail,
            'account-locked'
        );

        return [
            'sent' => $ok,
            'skipped' => false,
            'notice' => $ok ? null : "Could not deliver account locked email to {$check['email']}.",
        ];
    }

    private static function deliver(
        string $toEmail,
        string $toName,
        string $subject,
        string $fromEmail,
        string $fromName,
        string $htmlBody,
        string $textBody,
        Mailable $mail,
        string $context
    ): bool {
        if (filled(config('services.brevo.key'))) {
            try {
                if (self::sendViaApi($toEmail, $toName, $subject, $fromEmail, $fromName, $htmlBody, $textBody, $context)) {
                    return true;
                }
            } catch (\Throwable $e) {
                Log::warning("Brevo API {$context} email failed: " . $e->getMessage());
            }

            if (! self::smtpConfigured()) {
                return false;
            }

            Log::info("Brevo API failed; falling back to Brevo SMTP relay for {$context} email.");
        }

        if (! self::smtpConfigured()) {
            return false;
        }

        try {
            Mail::to($toEmail)->send($mail);

            return true;
        } catch (\Throwable $e) {
            Log::warning("Brevo SMTP {$context} email failed: " . $e->getMessage());

            return false;
        }
    }

    private static function sendViaApi(
        string $toEmail,
        string $toName,
        string $subject,
        string $fromEmail,
        string $fromName,
        string $htmlBody,
        string $textBody,
        string $context
    ): bool {
        $response = Http::withHeaders([
            // Brevo expects the header name `api-key` (with a hyphen).
            // `apikey` returns 401 "authentication not found in headers".
            'api-key' => (string) config('services.brevo.key'),
            'accept' => 'application/json',
            'content-type' => 'application/json',
        ])->timeout(15)->post(self::API_ENDPOINT, [
            'sender' => ['name' => $fromName, 'email' => $fromEmail],
            'to' => [['name' => $toName, 'email' => $toEmail]],
            'subject' => $subject,
            'htmlContent' => $htmlBody,
            'textContent' => $textBody,
        ]);

        if ($response->successful()) {
            return true;
        }

        Log::warning("Brevo API {$context} email failed: " . $response->status() . ' ' . $response->body());

        return false;
    }
}
