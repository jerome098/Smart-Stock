import { useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import MessageDialog from '../components/MessageDialog.jsx';
import ThemeToggle from '../components/ThemeToggle.jsx';
import { post, validationMessages } from '../lib/api.js';
import { evaluatePasswordRequirements } from '../lib/passwordStrength.js';

export default function ResetPassword() {
    const [params] = useSearchParams();
    const urlToken = (params.get('token') ?? '').trim();
    const hasUrlToken = urlToken.length > 0;
    const [password, setPassword] = useState('');
    const [confirm, setConfirm] = useState('');
    const [showPassword, setShowPassword] = useState(false);
    const [showConfirm, setShowConfirm] = useState(false);
    const [submitting, setSubmitting] = useState(false);
    const [error, setError] = useState(null);
    const { rules: passwordRules, isValid: passwordRequirementsMet } = evaluatePasswordRequirements(password);
    const hasConfirm = confirm.length > 0;
    const passwordsMatch = hasConfirm && password === confirm;

    async function submitReset() {
        setSubmitting(true);
        try {
            await post('/api/auth/reset-password', {
                token: urlToken,
                password,
                password_confirmation: confirm,
            });
            window.location.assign('/');
        } catch (err) {
            setError(validationMessages(err)[0] ?? err.message ?? 'Could not reset your password.');
        } finally {
            setSubmitting(false);
        }
    }

    async function handleSubmit(event) {
        event.preventDefault();
        setError(null);

        if (!passwordRequirementsMet) {
            setError('Password does not meet all the requirements.');
            return;
        }
        if (password !== confirm) {
            setError('Passwords do not match.');
            return;
        }

        await submitReset();
    }

    return (
        <div className="auth-shell">
            <div className="auth-box">
                <aside className="auth-aside">
                    <Link to="/" className="brand brand-inline">
                        <span className="brand-mark">SS</span>
                        <span className="brand-text">
                            <strong>Smart-Stock</strong>
                            <small>Intelligent Inventory</small>
                        </span>
                    </Link>

                    <div className="auth-aside-copy">
                        <h2>Set a new password.</h2>
                        <p>
                            Choose a password with at least 8 characters, uppercase and lowercase letters, a special symbol, and a number.
                        </p>
                    </div>

                    <ul className="auth-points">
                        <li>Reset links can only be used once</li>
                        <li>Expired tokens are automatically rejected</li>
                        <li>Sign in immediately once updated</li>
                    </ul>
                </aside>

                <main className="auth-main">
                    <div className="auth-main-topbar">
                        <Link to="/" className="brand brand-inline auth-mobile-brand" aria-label="Smart-Stock Home">
                            <span className="brand-mark">SS</span>
                            <span className="brand-text">
                                <strong>Smart-Stock</strong>
                                <small>Intelligent Inventory</small>
                            </span>
                        </Link>
                        <div className="auth-theme-toggle">
                            <ThemeToggle />
                        </div>
                    </div>
                    <header className="auth-main-head">
                        <h1>Reset Forgot Password</h1>
                        <p>
                            {hasUrlToken
                                ? 'Choose a new password for your account.'
                                : 'This reset link is missing or invalid.'}
                        </p>
                    </header>

                    {hasUrlToken ? (
                        <form onSubmit={handleSubmit} className="form" noValidate>
                            <label className="field">
                                <span className="field-label">New password</span>
                                <div className="input-with-action">
                                    <input
                                        type={showPassword ? 'text' : 'password'}
                                        required
                                        minLength={8}
                                        maxLength={30}
                                        autoComplete="new-password"
                                        autoFocus
                                        placeholder="******"
                                        value={password}
                                        onChange={(e) => setPassword(e.target.value)}
                                    />
                                    <button
                                        type="button"
                                        className="input-action"
                                        onClick={() => setShowPassword((v) => !v)}
                                    >
                                        {showPassword ? 'Hide' : 'Show'}
                                    </button>
                                </div>
                                <div className="pw-strength" aria-live="polite">
                                    <ul className="pw-rules">
                                        {passwordRules.map((rule) => (
                                            <li key={rule.key} className={`pw-rule${rule.met ? ' is-met' : ''}`}>
                                                <span className="pw-check-dot" aria-hidden="true">
                                                    {rule.met && (
                                                        <svg viewBox="0 0 12 12" fill="none">
                                                            <path d="M2.5 6.2 4.9 8.6 9.5 3.6" />
                                                        </svg>
                                                    )}
                                                </span>
                                                <span>{rule.label}</span>
                                            </li>
                                        ))}
                                    </ul>
                                </div>
                            </label>

                            <label className="field">
                                <span className="field-label">Confirm new password</span>
                                <div className="input-with-action">
                                    <input
                                        type={showConfirm ? 'text' : 'password'}
                                        required
                                        minLength={8}
                                        maxLength={30}
                                        autoComplete="new-password"
                                        placeholder="******"
                                        value={confirm}
                                        onChange={(e) => setConfirm(e.target.value)}
                                    />
                                    <button
                                        type="button"
                                        className="input-action"
                                        onClick={() => setShowConfirm((v) => !v)}
                                    >
                                        {showConfirm ? 'Hide' : 'Show'}
                                    </button>
                                </div>
                                <div
                                    className={`pw-match${
                                        passwordsMatch ? ' is-met' : hasConfirm ? ' is-mismatch' : ''
                                    }`}
                                    aria-live="polite"
                                >
                                    <span className="pw-check-dot" aria-hidden="true">
                                        {passwordsMatch && (
                                            <svg viewBox="0 0 12 12" fill="none">
                                                <path d="M2.5 6.2 4.9 8.6 9.5 3.6" />
                                            </svg>
                                        )}
                                        {hasConfirm && !passwordsMatch && (
                                            <svg viewBox="0 0 12 12" fill="none">
                                                <path d="M3.5 3.5 8.5 8.5M8.5 3.5 3.5 8.5" />
                                            </svg>
                                        )}
                                    </span>
                                    <span>
                                        {hasConfirm && !passwordsMatch
                                            ? 'Passwords do not match'
                                            : 'Passwords match'}
                                    </span>
                                </div>
                            </label>

                            <button
                                type="submit"
                                className="btn btn-primary btn-block btn-lg"
                                disabled={submitting || !passwordRequirementsMet || !passwordsMatch}
                            >
                                {submitting ? 'Updating…' : 'Update password'}
                            </button>
                        </form>
                    ) : (
                        <div className="form">
                            <p className="form-error" role="alert">This reset link is missing or invalid. Request a new one to continue.</p>
                            <Link to="/forgot-password" className="btn btn-primary btn-block btn-lg">
                                Request a new reset link
                            </Link>
                        </div>
                    )}

                    <p className="auth-footnote">
                        Remembered your password? <Link to="/login">Back to Sign in</Link>
                    </p>
                </main>
            </div>

            {error && (
                <MessageDialog
                    tone="warning"
                    title="Unable to reset password"
                    description={error}
                    closeLabel="OK"
                    onClose={() => setError(null)}
                />
            )}
        </div>
    );
}
