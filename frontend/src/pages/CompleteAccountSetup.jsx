import { useState } from 'react';
import { useNavigate } from 'react-router-dom';
import ThemeToggle from '../components/ThemeToggle.jsx';
import { useAuth } from '../auth/AuthContext.jsx';
import { homeFor, post, validationMessages } from '../lib/api.js';
import { evaluatePasswordRequirements } from '../lib/passwordStrength.js';

export default function CompleteAccountSetup() {
    const { user, refresh } = useAuth();
    const navigate = useNavigate();
    const [password, setPassword] = useState('');
    const [confirmation, setConfirmation] = useState('');
    const [showPassword, setShowPassword] = useState(false);
    const [showConfirmation, setShowConfirmation] = useState(false);
    const [error, setError] = useState(null);
    const [saving, setSaving] = useState(false);
    const { rules: passwordRules, isValid: passwordRequirementsMet } = evaluatePasswordRequirements(password);

    async function handleSubmit(event) {
        event.preventDefault();
        setError(null);

        if (!passwordRequirementsMet) {
            setError('Password does not meet all the requirements.');
            return;
        }
        if (password !== confirmation) {
            setError('Passwords do not match.');
            return;
        }

        setSaving(true);
        try {
            const response = await post('/api/account/complete-password-setup', {
                password,
                password_confirmation: confirmation,
            });
            await refresh();
            navigate(homeFor(response.user ?? user), { replace: true });
        } catch (requestError) {
            setError(validationMessages(requestError)[0] ?? requestError.message ?? 'Could not set your password.');
        } finally {
            setSaving(false);
        }
    }

    return (
        <div className="auth-shell">
            <div className="auth-box">
                <aside className="auth-aside">
                    <div className="brand brand-inline">
                        <span className="brand-mark">SS</span>
                        <span className="brand-text">
                            <strong>Smart-Stock</strong>
                            <small>Intelligent Inventory</small>
                        </span>
                    </div>
                    <div className="auth-aside-copy">
                        <h2>One last step.</h2>
                        <p>Your account stays pending until you choose a password only you know.</p>
                    </div>
                </aside>

                <main className="auth-main">
                    <div className="auth-theme-toggle">
                        <ThemeToggle />
                    </div>
                    <header className="auth-main-head">
                        <h1>Set your password</h1>
                        <p>{user?.email}</p>
                    </header>

                    <form onSubmit={handleSubmit} className="form">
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
                                    value={password}
                                    onChange={(event) => setPassword(event.target.value)}
                                />
                                <button
                                    type="button"
                                    className="input-action"
                                    onClick={() => setShowPassword((visible) => !visible)}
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
                            <span className="field-label">Confirm password</span>
                            <div className="input-with-action">
                                <input
                                    type={showConfirmation ? 'text' : 'password'}
                                    required
                                    minLength={8}
                                    maxLength={30}
                                    autoComplete="new-password"
                                    value={confirmation}
                                    onChange={(event) => setConfirmation(event.target.value)}
                                />
                                <button
                                    type="button"
                                    className="input-action"
                                    onClick={() => setShowConfirmation((visible) => !visible)}
                                >
                                    {showConfirmation ? 'Hide' : 'Show'}
                                </button>
                            </div>
                        </label>
                        {error && <p className="form-error" role="alert">{error}</p>}
                        <button
                            type="submit"
                            className="btn btn-primary btn-block btn-lg"
                            disabled={saving || !passwordRequirementsMet || password !== confirmation}
                        >
                            {saving ? 'Saving…' : 'Set password and activate account'}
                        </button>
                    </form>
                </main>
            </div>
        </div>
    );
}
