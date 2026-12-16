import { useRef, useState } from 'react';
import { Link, Navigate, useNavigate } from 'react-router-dom';
import MessageDialog from '../components/MessageDialog.jsx';
import ThemeToggle from '../components/ThemeToggle.jsx';
import { homeFor } from '../lib/api.js';
import { useAuth } from '../auth/AuthContext.jsx';

export default function Login() {
    const { user, login, signedInElsewhere, continueSignedInElsewhere } = useAuth();
    const navigate = useNavigate();

    const [username, setUsername] = useState('');
    const [password, setPassword] = useState('');
    const [showPassword, setShowPassword] = useState(false);
    const [submitting, setSubmitting] = useState(false);
    const [limitNotice, setLimitNotice] = useState(null);
    const usernameInputRef = useRef(null);
    const passwordInputRef = useRef(null);
    const noticeOpenRef = useRef(false);

    const MAX_LOGIN_CHARS = 30;
    const EMOJI_REGEX = /\p{Extended_Pictographic}|\uFE0F|\u200D/u;
    const EMOJI_STRIP_REGEX = /\p{Extended_Pictographic}|\uFE0F|\u200D/gu;
    const USERNAME_DISALLOWED_REGEX = /[^A-Za-z0-9]/g;

    function openNotice(notice) {
        noticeOpenRef.current = true;
        setLimitNotice(notice);
    }

    function showEmojiNotice(fieldLabel, targetRef) {
        openNotice({
            tone: 'info',
            title: 'Emojis are not allowed',
            description: `${fieldLabel} cannot contain emojis.`,
            refocusRef: targetRef,
        });
    }

    function handleEmojiGuard(fieldLabel, text, targetRef) {
        if (typeof text === 'string' && EMOJI_REGEX.test(text)) {
            showEmojiNotice(fieldLabel, targetRef);
            return true;
        }
        return false;
    }

    function handleFieldChange(fieldLabel, setter, rawValue, targetRef, isUsernameField = false) {
        if (EMOJI_REGEX.test(rawValue)) {
            const cleaned = rawValue.replace(EMOJI_STRIP_REGEX, '').slice(0, MAX_LOGIN_CHARS);
            setter(isUsernameField ? cleaned.replace(USERNAME_DISALLOWED_REGEX, '') : cleaned);
            showEmojiNotice(fieldLabel, targetRef);
            return;
        }
        if (isUsernameField && USERNAME_DISALLOWED_REGEX.test(rawValue)) {
            setter(rawValue.replace(USERNAME_DISALLOWED_REGEX, '').slice(0, MAX_LOGIN_CHARS));
            return;
        }
        if (rawValue.length > MAX_LOGIN_CHARS) {
            setter(rawValue.slice(0, MAX_LOGIN_CHARS));
            openNotice({
                tone: 'warning',
                title: 'Character limit reached',
                description: `${fieldLabel} cannot exceed ${MAX_LOGIN_CHARS} characters. Only the first ${MAX_LOGIN_CHARS} characters were kept.`,
                refocusRef: targetRef,
            });
            return;
        }
        setter(rawValue);
    }

    function closeLimitNotice() {
        const refocusRef = limitNotice?.refocusRef;
        const shouldSelect = Boolean(limitNotice?.select);
        noticeOpenRef.current = false;
        setLimitNotice(null);
        if (refocusRef?.current) {
            window.setTimeout(() => {
                refocusRef.current?.focus();
                if (shouldSelect) {
                    refocusRef.current?.select();
                }
            }, 0);
        }
    }

    if (user) {
        return <Navigate to={user.password_setup_pending ? '/complete-account-setup' : homeFor(user)} replace />;
    }

    async function handleSubmit(event) {
        event.preventDefault();

        if (!username.trim()) {
            openNotice({
                tone: 'info',
                title: 'Username required',
                description: 'Please enter your username to sign in.',
                refocusRef: usernameInputRef,
            });
            return;
        }

        if (!password) {
            openNotice({
                tone: 'info',
                title: 'Password required',
                description: 'Please enter your password to sign in.',
                refocusRef: passwordInputRef,
            });
            return;
        }

        setSubmitting(true);

        try {
            const signedIn = await login(username.trim(), password);
            navigate(signedIn.password_setup_pending ? '/complete-account-setup' : homeFor(signedIn), { replace: true });
        } catch (err) {
            setPassword('');
            if (err.status === 429) {
                const payload = err.payload || {};
                const retryAfter = typeof payload.retry_after === 'number' ? payload.retry_after : null;
                if (payload.locked) {
                    const lockMinutes = payload.lockout_minutes || 5;
                    const lockDurationLabel = lockMinutes >= 60 ? '1 hour' : (lockMinutes === 1 ? '1 minute' : `${lockMinutes} minutes`);
                    let waitLabel = lockDurationLabel;
                    if (retryAfter !== null && retryAfter < 3600) {
                        const waitMinutes = Math.max(1, Math.ceil(retryAfter / 60));
                        waitLabel = waitMinutes === 1 ? '1 minute' : `${waitMinutes} minutes`;
                    }
                    openNotice({
                        tone: 'danger',
                        title: 'Account locked',
                        description: payload.just_locked
                            ? `Too many failed attempts. Check your email or wait ${lockDurationLabel}.`
                            : `Account locked. Try again in ${waitLabel}.`,
                        highlight: {
                            tone: 'danger',
                            text: payload.just_locked ? `Locked for ${lockDurationLabel}.` : `${waitLabel} remaining.`,
                        },
                        refocusRef: passwordInputRef,
                    });
                } else {
                    const waitMinutes = retryAfter ? Math.max(1, Math.ceil(retryAfter / 60)) : 3;
                    const waitLabel = waitMinutes === 1 ? '1 minute' : `${waitMinutes} minutes`;
                    openNotice({
                        tone: 'warning',
                        title: 'Too many attempts',
                        description: `Please wait ${waitLabel} before trying again.`,
                        refocusRef: passwordInputRef,
                    });
                }
            } else if (err.status === 401) {
                const payload = err.payload || {};
                const showWarning = Boolean(payload.show_attempt_warning);
                const remaining = typeof payload.remaining_attempts === 'number' ? payload.remaining_attempts : null;
                const lockMinutes = payload.lockout_minutes || 5;
                const lockBadge = lockMinutes >= 60 ? '1-hour' : `${lockMinutes}-minute`;

                let highlight = null;
                if (showWarning && remaining !== null && remaining > 0) {
                    const attemptLabel = remaining === 1 ? 'attempt' : 'attempts';
                    highlight = {
                        tone: remaining === 1 ? 'danger' : 'warning',
                        text: `${remaining} ${attemptLabel} left before ${lockBadge} lock.`,
                    };
                }

                openNotice({
                    tone: remaining === 1 && showWarning ? 'danger' : 'warning',
                    title: 'Sign-in failed',
                    description: 'Incorrect username or password.',
                    highlight,
                    refocusRef: passwordInputRef,
                });
            } else {
                openNotice({
                    tone: 'warning',
                    title: 'Sign-in failed',
                    description: err.message || 'Unable to sign in. Please try again.',
                    refocusRef: usernameInputRef,
                });
            }
        } finally {
            setSubmitting(false);
        }
    }

    return (
        <div className="auth-shell">
            <div className="auth-box">
                {/* Left column — brand / copy */}
                <aside className="auth-aside">
                    <Link to="/" className="brand brand-inline">
                        <span className="brand-mark">SS</span>
                        <span className="brand-text">
                            <strong>Smart-Stock</strong>
                            <small>Intelligent Inventory</small>
                        </span>
                    </Link>

                    <div className="auth-aside-copy">
                        <h2>Stock made simple.</h2>
                        <p>
                            Sign in to receive deliveries, run the counter, or review what the store needs next.
                        </p>
                    </div>

                    <ul className="auth-points">
                        <li>Admin and cashier see the right surface for their role</li>
                        <li>Live stock levels, no spreadsheet sync</li>
                        <li>Forecast suggestions built from real sales</li>
                    </ul>
                </aside>

                {/* Right column — form */}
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
                        <h1>Sign in</h1>
                        <p>Use the username assigned by the store admin.</p>
                    </header>

                    <form onSubmit={handleSubmit} className="form" noValidate>
                        <label className="field">
                            <span>Username</span>
                            <div className="input-prefix-wrap has-icon">
                                <span className="input-prefix input-prefix-icon" aria-hidden="true">
                                    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                                        <circle cx="12" cy="8" r="4" />
                                        <path d="M4 21a8 8 0 0 1 16 0" />
                                    </svg>
                                </span>
                                <input
                                    type="text"
                                    ref={usernameInputRef}
                                    name="username"
                                    autoComplete="username"
                                    autoFocus
                                    value={username}
                                    onBeforeInput={(event) => handleEmojiGuard('Username', event.data, usernameInputRef)}
                                    onPaste={(event) => handleEmojiGuard('Username', event.clipboardData?.getData('text/plain') ?? '', usernameInputRef)}
                                    onChange={(event) => handleFieldChange('Username', setUsername, event.target.value, usernameInputRef, true)}
                                    placeholder="e.g. testadmin"
                                    required
                                />
                            </div>
                        </label>

                        <label className="field">
                            <span>Password</span>
                            <div className="input-with-action">
                                <input
                                    type={showPassword ? 'text' : 'password'}
                                    ref={passwordInputRef}
                                    name="password"
                                    autoComplete="current-password"
                                    value={password}
                                    onBeforeInput={(event) => handleEmojiGuard('Password', event.data, passwordInputRef)}
                                    onPaste={(event) => handleEmojiGuard('Password', event.clipboardData?.getData('text/plain') ?? '', passwordInputRef)}
                                    onChange={(event) => handleFieldChange('Password', setPassword, event.target.value, passwordInputRef)}
                                    placeholder="••••••••"
                                    required
                                />
                                <button
                                    type="button"
                                    className="input-action"
                                    onClick={() => setShowPassword((visible) => !visible)}
                                >
                                    {showPassword ? 'Hide' : 'Show'}
                                </button>
                            </div>
                        </label>

                        <div style={{ display: 'flex', justifyContent: 'flex-end', marginTop: '-6px' }}>
                            <Link to="/forgot-password" style={{ fontSize: '13px', fontWeight: 500 }}>
                                Forgot password?
                            </Link>
                        </div>

                        <button type="submit" className="btn btn-primary btn-block btn-lg" disabled={submitting}>
                            {submitting ? 'Signing in…' : 'Sign in'}
                        </button>
                    </form>

                    <p className="auth-footnote">
                        Accounts are created by an admin. No self-registration.
                    </p>
                </main>
            </div>

            {limitNotice && (
                <MessageDialog
                    tone={limitNotice.tone}
                    title={limitNotice.title}
                    description={limitNotice.description}
                    highlight={limitNotice.highlight}
                    closeLabel="OK"
                    onClose={closeLimitNotice}
                />
            )}

            {signedInElsewhere && (
                <MessageDialog
                    tone="info"
                    title="Already signed in"
                    description={`You are already signed in as ${signedInElsewhere.name || signedInElsewhere.username} (${signedInElsewhere.role === 'admin' ? 'Admin' : 'Cashier'}) in another tab. Continue to your workspace instead of signing in again.`}
                    closeLabel={signedInElsewhere.role === 'admin' ? 'Continue to dashboard' : 'Continue to POS Checkout'}
                    onClose={() => {
                        const activeUser = continueSignedInElsewhere();
                        navigate(homeFor(activeUser), { replace: true });
                    }}
                />
            )}
        </div>
    );
}
