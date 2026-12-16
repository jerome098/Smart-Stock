import { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import Modal from './Modal.jsx';
import InfoTip from './InfoTip.jsx';
import ConfirmDialog from './ConfirmDialog.jsx';
import MessageDialog from './MessageDialog.jsx';
import { post, put, validationMessages } from '../lib/api.js';
import { useAuth } from '../auth/AuthContext.jsx';
import { setDevMode, useDevMode } from '../lib/devMode.js';
import { evaluatePasswordRequirements } from '../lib/passwordStrength.js';

const sanitizeName = (value) => value.replace(/[^A-Za-zÑñ ]/g, '');

function maskEmail(email) {
    const raw = String(email ?? '').trim();
    const at = raw.indexOf('@');
    if (at <= 0) return '—';
    const local = raw.slice(0, at);
    const domain = raw.slice(at + 1);
    if (local.length <= 2) {
        return `${local[0] ?? '*'}*@${domain}`;
    }
    return `${local[0]}${'*'.repeat(Math.max(4, local.length - 2))}${local[local.length - 1]}@${domain}`;
}

const SYSTEM_DATA_PAGES = [
    { key: 'products', label: 'Stock Inventory & Products' },
    { key: 'categories', label: 'Categories' },
    { key: 'suppliers', label: 'Suppliers' },
    { key: 'transactions', label: 'Transactions' },
    { key: 'order_suggestions', label: 'Order Suggestions' },
    { key: 'users', label: 'Users' },
    { key: 'backups', label: 'Backups' },
    { key: 'audit_logs', label: 'Audit Logs' },
];

const ALL_DATA_PAGE_KEYS = SYSTEM_DATA_PAGES.map((p) => p.key);

const DATASET_SOURCES = [
    {
        key: 'catalog',
        label: 'Latest_Included_Not_Moving_Priced.xlsx',
        description: '269 hardware products (name, size, unit, price, stock quantity, native SKU, dataset code), 13 categories, and 1 default supplier.',
        details: [
            { label: 'Products', value: '269 hardware items (name, size, unit, price, quantity, native SKU, dataset code)' },
            { label: 'Categories', value: '13 hardware and paint categories' },
            { label: 'Supplier', value: '1 default hardware supply partner' },
        ],
    },
    {
        key: 'transactions',
        label: 'Paint_and_Hardware_Materials_Transcription-v8.xlsx',
        description: '323 sales receipts (681 line items over the last 33 days) and auto-computed Order Suggestions.',
        details: [
            { label: 'Transactions', value: '323 sales receipts (681 line items, last 33 days)' },
            { label: 'Order Suggestions', value: 'Auto-computed from 30-day sales history and current stock' },
        ],
    },
];

const ALL_DATASET_SOURCE_KEYS = DATASET_SOURCES.map((s) => s.key);

function DatasetChecklist({ selected, onChange, disabled, label }) {
    const selectAllRef = useRef(null);
    const allSelected = selected.length === DATASET_SOURCES.length;
    const someSelected = selected.length > 0 && !allSelected;

    useEffect(() => {
        if (selectAllRef.current) {
            selectAllRef.current.indeterminate = someSelected;
        }
    }, [someSelected]);

    function toggleAll() {
        onChange(allSelected ? [] : [...ALL_DATASET_SOURCE_KEYS]);
    }

    function toggleOne(key) {
        onChange(
            selected.includes(key)
                ? selected.filter((k) => k !== key)
                : [...selected, key],
        );
    }

    return (
        <div className="field">
            {label && <span className="field-label">{label}</span>}
            <div className="sample-select-toolbar">
                <label className="sample-select-all">
                    <input
                        ref={selectAllRef}
                        type="checkbox"
                        className="sample-checkbox"
                        checked={allSelected}
                        disabled={disabled}
                        onChange={toggleAll}
                    />
                    <span>Select all ({DATASET_SOURCES.length})</span>
                </label>
                <span className="muted sample-select-count">
                    {selected.length} of {DATASET_SOURCES.length} selected
                </span>
            </div>

            <div className="table-shell sample-preview-shell">
                <div className="table-wrap">
                    <table className="table sample-preview-table settings-page-checklist">
                        <tbody>
                            {DATASET_SOURCES.map((src) => {
                                const checked = selected.includes(src.key);
                                return (
                                    <tr
                                        key={src.key}
                                        className={`row-clickable${checked ? ' is-selected' : ''}`}
                                        onClick={() => {
                                            if (!disabled) toggleOne(src.key);
                                        }}
                                    >
                                        <td
                                            className="sample-check-col"
                                            onClick={(e) => e.stopPropagation()}
                                        >
                                            <input
                                                type="checkbox"
                                                className="sample-checkbox"
                                                checked={checked}
                                                disabled={disabled}
                                                aria-label={`Select ${src.label}`}
                                                onChange={() => toggleOne(src.key)}
                                            />
                                        </td>
                                        <td>
                                            <div style={{ display: 'flex', flexDirection: 'column', gap: '3px', padding: '2px 0' }}>
                                                <strong>{src.label}</strong>
                                                <span className="muted" style={{ fontSize: '0.82rem', lineHeight: 1.4 }}>
                                                    {src.description}
                                                </span>
                                            </div>
                                        </td>
                                    </tr>
                                );
                            })}
                        </tbody>
                    </table>
                </div>
            </div>
        </div>
    );
}

function PageChecklist({ selected, onChange, disabled, label }) {
    const selectAllRef = useRef(null);
    const allSelected = selected.length === SYSTEM_DATA_PAGES.length;
    const someSelected = selected.length > 0 && !allSelected;

    useEffect(() => {
        if (selectAllRef.current) {
            selectAllRef.current.indeterminate = someSelected;
        }
    }, [someSelected]);

    function toggleAll() {
        onChange(allSelected ? [] : [...ALL_DATA_PAGE_KEYS]);
    }

    function toggleOne(key) {
        onChange(
            selected.includes(key)
                ? selected.filter((k) => k !== key)
                : [...selected, key],
        );
    }

    return (
        <div className="field">
            {label && <span className="field-label">{label}</span>}
            <div className="sample-select-toolbar">
                <label className="sample-select-all">
                    <input
                        ref={selectAllRef}
                        type="checkbox"
                        className="sample-checkbox"
                        checked={allSelected}
                        disabled={disabled}
                        onChange={toggleAll}
                    />
                    <span>Select all ({SYSTEM_DATA_PAGES.length})</span>
                </label>
                <span className="muted sample-select-count">
                    {selected.length} of {SYSTEM_DATA_PAGES.length} selected
                </span>
            </div>

            <div className="table-shell sample-preview-shell">
                <div className="table-wrap">
                    <table className="table sample-preview-table settings-page-checklist">
                        <tbody>
                            {SYSTEM_DATA_PAGES.map((pageItem) => {
                                const checked = selected.includes(pageItem.key);
                                return (
                                    <tr
                                        key={pageItem.key}
                                        className={`row-clickable${checked ? ' is-selected' : ''}`}
                                        onClick={() => {
                                            if (!disabled) toggleOne(pageItem.key);
                                        }}
                                    >
                                        <td
                                            className="sample-check-col"
                                            onClick={(e) => e.stopPropagation()}
                                        >
                                            <input
                                                type="checkbox"
                                                className="sample-checkbox"
                                                checked={checked}
                                                disabled={disabled}
                                                aria-label={`Select ${pageItem.label}`}
                                                onChange={() => toggleOne(pageItem.key)}
                                            />
                                        </td>
                                        <td>{pageItem.label}</td>
                                    </tr>
                                );
                            })}
                        </tbody>
                    </table>
                </div>
            </div>
        </div>
    );
}

/**
 * Unified System Settings modal (vertical-tab / split-pane settings dialog).
 *
 * Left navigation rail with a vertical separator line switches between:
 *  - Account: edit the currently signed-in user's details & password
 *  - Clear All Data (Admin only): password-confirmed overall system data reset
 *
 * Portaled to <body> so the overlay escapes the topbar's stacking context.
 */
export default function SystemDialog({ onClose, onSaved, onCleared, onDevModeChanged }) {
    const { user, refresh } = useAuth();
    const isAdmin = user?.role === 'admin';

    const [activeTab, setActiveTab] = useState('account');

    // Account tab state (currently signed-in user only)
    const [form, setForm] = useState({
        name: user?.name ?? '',
        username: user?.username ?? '',
    });

    // Separate Facebook-style Change Password modal state
    const [passwordModalOpen, setPasswordModalOpen] = useState(false);
    const [passwordStep, setPasswordStep] = useState('email'); // 'email' | 'code' | 'fields'
    const [verifyEmailInput, setVerifyEmailInput] = useState('');
    const [passwordCode, setPasswordCode] = useState('');
    const [sendingPwCode, setSendingPwCode] = useState(false);
    const [verifyingPwCode, setVerifyingPwCode] = useState(false);
    const [pwDemoCode, setPwDemoCode] = useState(null);
    const [pwForm, setPwForm] = useState({
        password: '',
        password_confirmation: '',
    });
    const [savingPassword, setSavingPassword] = useState(false);

    const [saving, setSaving] = useState(false);
    const [accountError, setAccountError] = useState(null);
    const [showPassword, setShowPassword] = useState(false);
    const [showConfirm, setShowConfirm] = useState(false);

    // Clear All Data tab state (2-step wizard: 1 = verify password, 2 = select pages)
    const [clearStep, setClearStep] = useState(1);
    const [clearPages, setClearPages] = useState([...ALL_DATA_PAGE_KEYS]);
    const [clearPassword, setClearPassword] = useState('');
    const [showClearPassword, setShowClearPassword] = useState(false);
    const [clearVerifying, setClearVerifying] = useState(false);
    const [clearing, setClearing] = useState(false);
    const [clearError, setClearError] = useState(null);
    const [clearEmptyNotice, setClearEmptyNotice] = useState(null);

    // Restore Backup tab state (password-first wizard)
    const [restoreStep, setRestoreStep] = useState(1);
    const [restoreFile, setRestoreFile] = useState(null);
    const [restorePassword, setRestorePassword] = useState('');
    const [showRestorePassword, setShowRestorePassword] = useState(false);
    const [restoreVerifying, setRestoreVerifying] = useState(false);
    const [restoring, setRestoring] = useState(false);
    const [restoreError, setRestoreError] = useState(null);
    const [restoreConfirm, setRestoreConfirm] = useState(false);

    // Import Dataset tab state (3-step wizard: 1 = verify password, 2 = select files, 3 = preview & confirm)
    const [datasetStep, setDatasetStep] = useState(1);
    const [datasetSources, setDatasetSources] = useState([...ALL_DATASET_SOURCE_KEYS]);
    const [datasetPassword, setDatasetPassword] = useState('');
    const [showDatasetPassword, setShowDatasetPassword] = useState(false);
    const [datasetVerifying, setDatasetVerifying] = useState(false);
    const [datasetImporting, setDatasetImporting] = useState(false);
    const [datasetError, setDatasetError] = useState(null);
    const [datasetConfirm, setDatasetConfirm] = useState(false);

    // Dev Mode tab state (password-first wizard)
    const devMode = useDevMode();
    const [devStep, setDevStep] = useState(1);
    const [devPassword, setDevPassword] = useState('');
    const [showDevPassword, setShowDevPassword] = useState(false);
    const [devVerifying, setDevVerifying] = useState(false);
    const [devError, setDevError] = useState(null);
    const [seedPages, setSeedPages] = useState([...ALL_DATA_PAGE_KEYS]);
    const [seedingAll, setSeedingAll] = useState(false);
    const [seedError, setSeedError] = useState(null);

    const busy = saving || savingPassword || sendingPwCode || verifyingPwCode || clearing || clearVerifying || restoreVerifying || datasetVerifying || datasetImporting || devVerifying || seedingAll || restoring;

    useEffect(() => {
        if (activeTab !== 'clear-all') {
            setClearStep(1);
            setClearError(null);
        }
        if (activeTab !== 'restore') {
            setRestoreStep(1);
            setRestoreError(null);
        }
        if (activeTab !== 'import-dataset') {
            setDatasetStep(1);
            setDatasetError(null);
        }
        if (activeTab !== 'dev-mode') {
            setDevStep(1);
            setDevError(null);
            setSeedError(null);
        }
    }, [activeTab]);

    async function handleDatasetPasswordNext(event) {
        event.preventDefault();
        setDatasetError(null);

        if (!datasetPassword.trim()) {
            setDatasetError('Please enter your current password to confirm.');
            return;
        }

        setDatasetVerifying(true);
        try {
            await post('/api/system/dev-mode/verify', { password: datasetPassword });
            setDatasetStep(2);
        } catch (err) {
            setDatasetError(validationMessages(err)[0] ?? err.message ?? 'The password you entered is incorrect.');
        } finally {
            setDatasetVerifying(false);
        }
    }

    async function handleDatasetImportSubmit() {
        setDatasetError(null);

        if (datasetSources.length === 0) {
            setDatasetStep(2);
            setDatasetError('Please select at least one dataset file to import.');
            return;
        }

        if (!datasetPassword.trim()) {
            setDatasetStep(1);
            setDatasetError('Please enter your current password to confirm.');
            return;
        }

        setDatasetImporting(true);
        try {
            const response = await post('/api/system/import-dataset', {
                password: datasetPassword,
                sources: datasetSources,
            });
            onCleared?.(response?.message ?? 'Dataset imported successfully.');
        } catch (err) {
            setDatasetError(validationMessages(err)[0] ?? err.message ?? 'Could not import the dataset.');
        } finally {
            setDatasetImporting(false);
        }
    }

    async function handleRestorePasswordNext(event) {
        event.preventDefault();
        setRestoreError(null);

        if (!restorePassword.trim()) {
            setRestoreError('Please enter your current password to confirm.');
            return;
        }

        setRestoreVerifying(true);
        try {
            await post('/api/system/dev-mode/verify', { password: restorePassword });
            setRestoreStep(2);
        } catch (err) {
            setRestoreError(validationMessages(err)[0] ?? err.message ?? 'The password you entered is incorrect.');
        } finally {
            setRestoreVerifying(false);
        }
    }

    async function handleRestoreSubmit(event) {
        event.preventDefault();
        setRestoreError(null);

        if (!restoreFile) {
            setRestoreError('Please choose a backup file (.json) to restore.');
            return;
        }
        if (!restorePassword.trim()) {
            setRestoreStep(1);
            setRestoreError('Please enter your current password to confirm.');
            return;
        }

        setRestoring(true);
        try {
            const body = new FormData();
            body.append('backup', restoreFile);
            body.append('password', restorePassword);
            const response = await post('/api/system/restore-backup', body);
            onCleared?.(response?.message ?? 'Backup restored successfully.');
        } catch (err) {
            setRestoreError(validationMessages(err)[0] ?? err.message ?? 'Could not restore the backup.');
        } finally {
            setRestoring(false);
        }
    }

    async function handleDevPasswordNext(event) {
        event.preventDefault();
        setDevError(null);

        if (!devPassword.trim()) {
            setDevError('Please enter your current password to confirm.');
            return;
        }

        setDevVerifying(true);
        try {
            await post('/api/system/dev-mode/verify', { password: devPassword });
            if (!devMode) {
                setDevMode(true);
                onDevModeChanged?.('Dev Mode is ON. Sample data options are now visible.');
            }
            setDevStep(3);
        } catch (err) {
            setDevError(validationMessages(err)[0] ?? err.message ?? 'The password you entered is incorrect.');
        } finally {
            setDevVerifying(false);
        }
    }

    function handleDevToggle() {
        setDevError(null);
        setSeedError(null);
        if (devMode) {
            setDevMode(false);
            setDevStep(1);
            onDevModeChanged?.('Dev Mode is OFF. Sample data options are now hidden.');
            return;
        }
        // Turning ON goes to the password confirmation view first.
        setDevPassword('');
        setShowDevPassword(false);
        setDevStep(2);
    }

    const setField = (key) => (event) => {
        const value = key === 'name' ? sanitizeName(event.target.value) : event.target.value;
        setForm((current) => ({ ...current, [key]: value }));
        setAccountError(null);
    };

    const { rules: passwordRules, isValid: passwordRequirementsMet } = evaluatePasswordRequirements(pwForm.password);
    const hasConfirm = pwForm.password_confirmation.length > 0;
    const passwordsMatch = hasConfirm && pwForm.password === pwForm.password_confirmation;

    function openPasswordModal() {
        setPasswordStep('email');
        setVerifyEmailInput('');
        setPasswordCode('');
        setPwDemoCode(null);
        setShowPassword(false);
        setShowConfirm(false);
        setPwForm({ password: '', password_confirmation: '' });
        setAccountError(null);
        setPasswordModalOpen(true);
    }

    function closePasswordModal() {
        if (sendingPwCode || verifyingPwCode || savingPassword) return;
        setPasswordModalOpen(false);
        setPasswordStep('email');
        setVerifyEmailInput('');
        setPasswordCode('');
        setPwDemoCode(null);
        setPwForm({ password: '', password_confirmation: '' });
        setShowPassword(false);
        setShowConfirm(false);
        setAccountError(null);
    }

    async function handleSendPasswordCode(event) {
        event?.preventDefault?.();
        setAccountError(null);
        const trimmed = verifyEmailInput.trim();
        if (!trimmed) {
            setAccountError('Please enter your complete email address.');
            return;
        }
        setSendingPwCode(true);
        try {
            const res = await post('/api/account/password/send-code', { email: trimmed });
            setPasswordStep('code');
            setPwDemoCode(res?.demo_mode ? res.demo_code : null);
        } catch (err) {
            setAccountError(validationMessages(err)[0] ?? err.message ?? 'Could not send verification code.');
        } finally {
            setSendingPwCode(false);
        }
    }

    async function handleVerifyPasswordCode(event) {
        event?.preventDefault?.();
        setAccountError(null);
        const trimmed = passwordCode.trim();
        if (!trimmed) {
            setAccountError('Please enter the 6-digit verification code.');
            return;
        }
        setVerifyingPwCode(true);
        try {
            await post('/api/account/password/verify-code', { code: trimmed });
            setPasswordStep('fields');
            setPwDemoCode(null);
        } catch (err) {
            setAccountError(validationMessages(err)[0] ?? err.message ?? 'The verification code is invalid or expired.');
        } finally {
            setVerifyingPwCode(false);
        }
    }

    async function submitPasswordChange() {
        setSavingPassword(true);
        try {
            const response = await post('/api/account/password/change', {
                password: pwForm.password,
                password_confirmation: pwForm.password_confirmation,
            });
            setPasswordModalOpen(false);
            setPasswordStep('email');
            setPwForm({ password: '', password_confirmation: '' });
            onSaved?.(response?.message ?? 'Password changed successfully.');
        } catch (err) {
            setAccountError(validationMessages(err)[0] ?? err.message ?? 'Could not change password.');
        } finally {
            setSavingPassword(false);
        }
    }

    async function handlePasswordModalSubmit(event) {
        event.preventDefault();
        setAccountError(null);
        if (!passwordRequirementsMet) {
            setAccountError('Password does not meet all the requirements.');
            return;
        }
        if (pwForm.password !== pwForm.password_confirmation) {
            setAccountError('Passwords do not match.');
            return;
        }
        await submitPasswordChange();
    }

    async function handleAccountSubmit(event) {
        event.preventDefault();
        setAccountError(null);
        setSaving(true);
        try {
            const response = await put('/api/account', {
                name: form.name,
                username: form.username,
            });
            await refresh();
            window.dispatchEvent(new CustomEvent('smart-stock:account-updated'));
            onSaved?.(response?.message ?? 'Account updated successfully.');
        } catch (err) {
            setAccountError(validationMessages(err)[0] ?? err.message ?? 'Could not update the account.');
        } finally {
            setSaving(false);
        }
    }

    async function handleSeedAllSubmit() {
        setSeedError(null);
        if (seedPages.length === 0) {
            setSeedError('Please select at least one page to add sample data.');
            return;
        }

        setSeedingAll(true);
        try {
            const response = await post('/api/system/seed-all', { pages: seedPages });
            onCleared?.(response?.message ?? 'Sample data added successfully.');
        } catch (err) {
            setSeedError(validationMessages(err)[0] ?? err.message ?? 'Could not add sample data.');
        } finally {
            setSeedingAll(false);
        }
    }

    async function handleClearPasswordNext(event) {
        event.preventDefault();
        setClearError(null);

        if (!clearPassword.trim()) {
            setClearError('Please enter your current password to confirm.');
            return;
        }

        setClearVerifying(true);
        try {
            await post('/api/system/dev-mode/verify', { password: clearPassword });
            setClearStep(2);
        } catch (err) {
            setClearError(validationMessages(err)[0] ?? err.message ?? 'The password you entered is incorrect.');
        } finally {
            setClearVerifying(false);
        }
    }

    async function handleClearAllSubmit(event) {
        event.preventDefault();
        setClearError(null);

        if (clearPages.length === 0) {
            setClearError('Please select at least one page to clear.');
            return;
        }

        if (!clearPassword.trim()) {
            setClearStep(1);
            setClearError('Please enter your current password to confirm.');
            return;
        }

        setClearing(true);
        try {
            const response = await post('/api/system/clear-all', {
                password: clearPassword,
                pages: clearPages,
            });
            if (response?.nothing_to_clear) {
                setClearEmptyNotice({
                    title: 'No data to clear',
                    description: response?.message ?? 'There is no data to clear on the selected pages.',
                });
                return;
            }
            onCleared?.(response?.message ?? 'All system data has been cleared.');
        } catch (err) {
            setClearError(validationMessages(err)[0] ?? err.message ?? 'Could not clear system data.');
        } finally {
            setClearing(false);
        }
    }

    return createPortal(
        <>
            <Modal
                bare
                noClose
                ariaLabel="Settings"
                className="modal-system-settings"
                loading={busy || sendingPwCode || verifyingPwCode || savingPassword}
                onClose={() => {
                    if (!busy && !clearEmptyNotice) onClose?.();
                }}
            >
            <div className="settings-modal">
                {/* Left vertical tab navigation rail */}
                <aside className="settings-nav" aria-label="Settings sections">
                    <div className="settings-nav-head">
                        <span className="modal-title-icon" aria-hidden="true">
                            <svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                                <circle cx="12" cy="12" r="3" />
                                <path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 1 1-4 0v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 1 1 0-4h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06a1.65 1.65 0 0 0 1.82.33H9a1.65 1.65 0 0 0 1-1.51V3a2 2 0 1 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9c.26.604.852.997 1.51 1H21a2 2 0 1 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1Z" />
                            </svg>
                        </span>
                        <h3>Settings</h3>
                    </div>

                    <nav className="settings-tabs" role="tablist" aria-orientation="vertical">
                        <button
                            type="button"
                            role="tab"
                            aria-selected={activeTab === 'account'}
                            className={`settings-tab${activeTab === 'account' ? ' is-active' : ''}`}
                            disabled={busy}
                            onClick={() => setActiveTab('account')}
                        >
                            <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                                <circle cx="12" cy="8" r="4" />
                                <path d="M4 21a8 8 0 0 1 16 0" />
                            </svg>
                            <span>Account</span>
                        </button>

                        {isAdmin && (
                            <button
                                type="button"
                                role="tab"
                                aria-selected={activeTab === 'restore'}
                                className={`settings-tab${activeTab === 'restore' ? ' is-active' : ''}`}
                                disabled={busy}
                                onClick={() => setActiveTab('restore')}
                            >
                                <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                                    <path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4" />
                                    <path d="m17 8-5-5-5 5" />
                                    <path d="M12 3v12" />
                                </svg>
                                <span>Restore Backup</span>
                            </button>
                        )}

                        {isAdmin && (
                            <button
                                type="button"
                                role="tab"
                                aria-selected={activeTab === 'import-dataset'}
                                className={`settings-tab${activeTab === 'import-dataset' ? ' is-active' : ''}`}
                                disabled={busy}
                                onClick={() => setActiveTab('import-dataset')}
                            >
                                <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                                    <ellipse cx="12" cy="5" rx="9" ry="3" />
                                    <path d="M3 5v14a9 3 0 0 0 18 0V5" />
                                    <path d="M3 12a9 3 0 0 0 18 0" />
                                </svg>
                                <span>Import Seed Dataset</span>
                            </button>
                        )}

                    </nav>
                </aside>

                {/* Right active-tab content pane */}
                <div className="settings-content">
                    {activeTab === 'account' && (
                        <div className="settings-pane" role="tabpanel" aria-label="Account">
                            {!passwordModalOpen ? (
                                <>
                                    <header className="settings-pane-head">
                                        <h4>Account</h4>
                                        <p className="muted">Update the details of the account you are currently using.</p>
                                    </header>

                                    <form className="form" onSubmit={handleAccountSubmit}>
                                        <div className="field-row">
                                            <label className="field">
                                                <span className="field-label">Full name *</span>
                                                <div className="input-prefix-wrap has-icon">
                                                    <span className="input-prefix input-prefix-icon" aria-hidden="true">
                                                        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                                                            <circle cx="12" cy="8" r="4" />
                                                            <path d="M4 21a8 8 0 0 1 16 0" />
                                                        </svg>
                                                    </span>
                                                    <input
                                                        type="text"
                                                        required
                                                        maxLength={100}
                                                        placeholder="e.g. Juan Dela Cruz"
                                                        value={form.name}
                                                        onChange={setField('name')}
                                                        disabled={saving}
                                                    />
                                                </div>
                                            </label>
                                            <label className="field">
                                                <span className="field-label">Username *</span>
                                                <div className="input-prefix-wrap has-icon">
                                                    <span className="input-prefix input-prefix-icon" aria-hidden="true">
                                                        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                                                            <circle cx="12" cy="8" r="4" />
                                                            <path d="M4 21a8 8 0 0 1 16 0" />
                                                        </svg>
                                                    </span>
                                                    <input
                                                        type="text"
                                                        required
                                                        minLength={3}
                                                        maxLength={255}
                                                        pattern="[A-Za-z0-9]+"
                                                        title="Letters and numbers only"
                                                        value={form.username}
                                                        onChange={setField('username')}
                                                        disabled={saving}
                                                    />
                                                </div>
                                            </label>
                                        </div>

                                        <div className="field-row">
                                            <div className="field">
                                                <span className="field-label">Email</span>
                                                <div className="readonly-field">
                                                    {maskEmail(user?.email)}
                                                </div>
                                            </div>
                                            <div className="field">
                                                <span className="field-label">Role</span>
                                                <div className="readonly-field">
                                                    {user?.role === 'admin' ? 'Store Admin' : (user?.role ?? '—')}
                                                </div>
                                            </div>
                                        </div>

                                        <div className="account-section">
                                            <div className="account-section-title" style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' }}>
                                                <div style={{ display: 'flex', flexDirection: 'column', gap: '2px' }}>
                                                    <span>Password</span>
                                                    <small className="muted">Verify your email with a code to set a new password.</small>
                                                </div>
                                                <button
                                                    type="button"
                                                    className="btn btn-ghost"
                                                    disabled={saving}
                                                    onClick={openPasswordModal}
                                                >
                                                    Change password
                                                </button>
                                            </div>
                                        </div>

                                        <div className="modal-actions modal-actions-end">
                                            <button type="button" className="btn btn-ghost" onClick={onClose} disabled={saving}>
                                                Cancel
                                            </button>
                                            <button type="submit" className="btn btn-primary" disabled={saving}>
                                                {saving ? 'Saving…' : 'Save changes'}
                                            </button>
                                        </div>
                                    </form>
                                </>
                            ) : (
                                <>
                                    <header className="settings-pane-head">
                                        <h4>Change password</h4>
                                        <p className="muted">
                                            {passwordStep === 'email'
                                                ? 'Step 1 of 3 — Verify your account email to continue.'
                                                : passwordStep === 'code'
                                                    ? 'Step 2 of 3 — Enter the 6-digit verification code sent to your email.'
                                                    : 'Step 3 of 3 — Create a new password for your account.'}
                                        </p>
                                    </header>

                                    {passwordStep === 'email' && (
                                        <form className="form" onSubmit={handleSendPasswordCode}>
                                            <div className="field">
                                                <span className="field-label">Registered email</span>
                                                <div className="readonly-field">{maskEmail(user?.email)}</div>
                                            </div>
                                            <label className="field">
                                                <span className="field-label">Enter your complete email *</span>
                                                <input
                                                    type="email"
                                                    required
                                                    autoFocus
                                                    placeholder="Enter your complete email address"
                                                    value={verifyEmailInput}
                                                    onChange={(e) => {
                                                        setVerifyEmailInput(e.target.value);
                                                        setAccountError(null);
                                                    }}
                                                    disabled={sendingPwCode}
                                                />
                                            </label>
                                            <div className="modal-actions modal-actions-end">
                                                <button type="button" className="btn btn-ghost" onClick={closePasswordModal} disabled={sendingPwCode}>
                                                    Back
                                                </button>
                                                <button type="submit" className="btn btn-primary" disabled={sendingPwCode || !verifyEmailInput.trim()}>
                                                    {sendingPwCode ? 'Sending…' : 'Send code'}
                                                </button>
                                            </div>
                                        </form>
                                    )}

                                    {passwordStep === 'code' && (
                                        <form className="form" onSubmit={handleVerifyPasswordCode}>
                                            <label className="field">
                                                <span className="field-label">Verification code *</span>
                                                <input
                                                    type="text"
                                                    required
                                                    autoFocus
                                                    inputMode="numeric"
                                                    maxLength={6}
                                                    placeholder="Enter 6-digit code"
                                                    value={passwordCode}
                                                    onChange={(e) => {
                                                        setPasswordCode(e.target.value.replace(/\D/g, '').slice(0, 6));
                                                        setAccountError(null);
                                                    }}
                                                    disabled={verifyingPwCode || sendingPwCode}
                                                />
                                                {pwDemoCode && (
                                                    <small className="muted">
                                                        Demo mode (no email configured) — code: <strong>{pwDemoCode}</strong>
                                                    </small>
                                                )}
                                            </label>
                                            <div className="modal-actions modal-actions-end">
                                                <button
                                                    type="button"
                                                    className="btn btn-ghost"
                                                    onClick={() => {
                                                        setPasswordStep('email');
                                                        setPasswordCode('');
                                                        setPwDemoCode(null);
                                                        setAccountError(null);
                                                    }}
                                                    disabled={verifyingPwCode || sendingPwCode}
                                                >
                                                    Back
                                                </button>
                                                <button
                                                    type="button"
                                                    className="btn btn-ghost"
                                                    onClick={handleSendPasswordCode}
                                                    disabled={sendingPwCode || verifyingPwCode}
                                                >
                                                    {sendingPwCode ? 'Sending…' : 'Resend'}
                                                </button>
                                                <button type="submit" className="btn btn-primary" disabled={verifyingPwCode || passwordCode.length !== 6}>
                                                    {verifyingPwCode ? 'Verifying…' : 'Verify code'}
                                                </button>
                                            </div>
                                        </form>
                                    )}

                                    {passwordStep === 'fields' && (
                                        <form className="form" onSubmit={handlePasswordModalSubmit}>
                                            <label className="field">
                                                <span className="field-label">
                                                    New password *
                                                    <InfoTip text="At least 8 characters with uppercase, lowercase, a special symbol, and a number." />
                                                </span>
                                                <div className="input-with-action">
                                                    <input
                                                        type={showPassword ? 'text' : 'password'}
                                                        required
                                                        autoFocus
                                                        minLength={8}
                                                        maxLength={30}
                                                        autoComplete="new-password"
                                                        placeholder="******"
                                                        value={pwForm.password}
                                                        onChange={(e) => {
                                                            setPwForm((cur) => ({ ...cur, password: e.target.value }));
                                                            setAccountError(null);
                                                        }}
                                                        disabled={savingPassword}
                                                    />
                                                    <button
                                                        type="button"
                                                        className="input-action"
                                                        onClick={() => setShowPassword((visible) => !visible)}
                                                        disabled={savingPassword}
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
                                                <span className="field-label">
                                                    Confirm new password *
                                                    <InfoTip text="Re-enter the new password to confirm it." />
                                                </span>
                                                <div className="input-with-action">
                                                    <input
                                                        type={showConfirm ? 'text' : 'password'}
                                                        required
                                                        minLength={8}
                                                        maxLength={30}
                                                        autoComplete="new-password"
                                                        placeholder="******"
                                                        value={pwForm.password_confirmation}
                                                        onChange={(e) => {
                                                            setPwForm((cur) => ({ ...cur, password_confirmation: e.target.value }));
                                                            setAccountError(null);
                                                        }}
                                                        disabled={savingPassword}
                                                    />
                                                    <button
                                                        type="button"
                                                        className="input-action"
                                                        onClick={() => setShowConfirm((visible) => !visible)}
                                                        disabled={savingPassword}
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

                                            <div className="modal-actions modal-actions-end">
                                                <button type="button" className="btn btn-ghost" onClick={closePasswordModal} disabled={savingPassword}>
                                                    Back
                                                </button>
                                                <button type="submit" className="btn btn-primary" disabled={savingPassword}>
                                                    {savingPassword ? 'Updating…' : 'Update password'}
                                                </button>
                                            </div>
                                        </form>
                                    )}
                                </>
                            )}
                        </div>
                    )}

                    {isAdmin && activeTab === 'restore' && (
                        <div className="settings-pane" role="tabpanel" aria-label="Restore Backup">
                            <header className="settings-pane-head">
                                <h4>Restore Backup</h4>
                                <p className="muted">Import a backup file downloaded from the Backups page to restore your system data.</p>
                            </header>

                            {restoreStep === 1 ? (
                                <form className="form" onSubmit={handleRestorePasswordNext}>
                                    <label className="field">
                                        <span className="field-label">
                                            Enter your password to confirm <span className="text-danger">*</span>
                                        </span>
                                        <div className="input-with-action">
                                            <input
                                                type={showRestorePassword ? 'text' : 'password'}
                                                required
                                                autoComplete="current-password"
                                                placeholder="******"
                                                value={restorePassword}
                                                onChange={(event) => {
                                                    setRestorePassword(event.target.value);
                                                    setRestoreError(null);
                                                }}
                                                disabled={restoreVerifying}
                                            />
                                            <button
                                                type="button"
                                                className="input-action"
                                                onClick={() => setShowRestorePassword((visible) => !visible)}
                                                disabled={restoreVerifying}
                                            >
                                                {showRestorePassword ? 'Hide' : 'Show'}
                                            </button>
                                        </div>
                                    </label>

                                    <div className="settings-danger-box">
                                        <span className="settings-danger-icon" aria-hidden="true">
                                            <svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                                                <path d="M10.29 3.86 1.82 18a2 2 0 0 0 1.71 3h16.94a2 2 0 0 0 1.71-3L13.71 3.86a2 2 0 0 0-3.42 0Z M12 9v4 M12 17h.01" />
                                            </svg>
                                        </span>
                                        <p>
                                            Restoring replaces the current products, suppliers, stock records, sales and other users with the contents of the backup file. Your signed-in admin account (<strong>@{user?.username}</strong>) will stay intact. This action cannot be undone.
                                        </p>
                                    </div>

                                    <div className="modal-actions modal-actions-end">
                                        <button type="button" className="btn btn-ghost" onClick={onClose} disabled={restoreVerifying}>
                                            Cancel
                                        </button>
                                        <button type="submit" className="btn btn-primary" disabled={restoreVerifying || !restorePassword}>
                                            {restoreVerifying ? 'Verifying…' : 'Continue'}
                                        </button>
                                    </div>
                                </form>
                            ) : (
                                <form
                                    className="form"
                                    onSubmit={(event) => {
                                        event.preventDefault();
                                        setRestoreError(null);
                                        if (!restoreFile) {
                                            setRestoreError('Please choose a backup file (.json) to restore.');
                                            return;
                                        }
                                        setRestoreConfirm(true);
                                    }}
                                >
                                    <label className="field">
                                        <span className="field-label">
                                            Backup file (.json) <span className="text-danger">*</span>
                                        </span>
                                        <input
                                            type="file"
                                            accept=".json,application/json"
                                            onChange={(event) => {
                                                setRestoreFile(event.target.files?.[0] ?? null);
                                                setRestoreError(null);
                                            }}
                                            disabled={restoring}
                                        />
                                    </label>

                                    <div className="modal-actions modal-actions-end">
                                        <button
                                            type="button"
                                            className="btn btn-ghost"
                                            onClick={() => {
                                                setRestoreStep(1);
                                                setRestoreError(null);
                                            }}
                                            disabled={restoring}
                                        >
                                            Back
                                        </button>
                                        <button type="button" className="btn btn-ghost" onClick={onClose} disabled={restoring}>
                                            Cancel
                                        </button>
                                        <button type="submit" className="btn btn-primary" disabled={restoring || !restoreFile}>
                                            {restoring ? 'Restoring…' : 'Restore Backup'}
                                        </button>
                                    </div>
                                </form>
                            )}
                        </div>
                    )}

                    {isAdmin && activeTab === 'import-dataset' && (
                        <div className="settings-pane" role="tabpanel" aria-label="Import Seed Dataset">
                            <header className="settings-pane-head">
                                <h4>Import Seed Dataset</h4>
                                <p className="muted">Load the hardware store product catalog and sales history into Smart-Stock.</p>
                            </header>

                            {datasetStep === 1 && (
                                <form className="form" onSubmit={handleDatasetPasswordNext}>
                                    <label className="field">
                                        <span className="field-label">
                                            Enter your password to confirm <span className="text-danger">*</span>
                                        </span>
                                        <div className="input-with-action">
                                            <input
                                                type={showDatasetPassword ? 'text' : 'password'}
                                                required
                                                autoComplete="current-password"
                                                placeholder="******"
                                                value={datasetPassword}
                                                onChange={(event) => {
                                                    setDatasetPassword(event.target.value);
                                                    setDatasetError(null);
                                                }}
                                                disabled={datasetVerifying}
                                                autoFocus
                                            />
                                            <button
                                                type="button"
                                                className="input-action"
                                                onClick={() => setShowDatasetPassword((visible) => !visible)}
                                                disabled={datasetVerifying}
                                            >
                                                {showDatasetPassword ? 'Hide' : 'Show'}
                                            </button>
                                        </div>
                                    </label>

                                    <div className="settings-info-box">
                                        <span className="settings-info-icon" aria-hidden="true">
                                            <svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                                                <circle cx="12" cy="12" r="9" />
                                                <path d="M12 11v5M12 8h.01" />
                                            </svg>
                                        </span>
                                        <p>
                                            Confirm your admin password to select which dataset files to import. Your default admin account (<strong>@{user?.username}</strong>) and default cashier account will stay intact.
                                        </p>
                                    </div>

                                    <div className="modal-actions modal-actions-end">
                                        <button type="button" className="btn btn-ghost" onClick={onClose} disabled={datasetVerifying}>
                                            Cancel
                                        </button>
                                        <button type="submit" className="btn btn-primary" disabled={datasetVerifying || !datasetPassword}>
                                            {datasetVerifying ? 'Verifying…' : 'Continue'}
                                        </button>
                                    </div>
                                </form>
                            )}

                            {datasetStep === 2 && (
                                <div className="form">
                                    <DatasetChecklist
                                        label="Select dataset files to import"
                                        selected={datasetSources}
                                        onChange={(next) => {
                                            setDatasetSources(next);
                                            setDatasetError(null);
                                        }}
                                        disabled={datasetImporting}
                                    />

                                    <div className="modal-actions modal-actions-end">
                                        <button
                                            type="button"
                                            className="btn btn-ghost"
                                            onClick={() => {
                                                setDatasetStep(1);
                                                setDatasetError(null);
                                            }}
                                            disabled={datasetImporting}
                                        >
                                            Back
                                        </button>
                                        <button type="button" className="btn btn-ghost" onClick={onClose} disabled={datasetImporting}>
                                            Cancel
                                        </button>
                                        <button
                                            type="button"
                                            className="btn btn-primary"
                                            disabled={datasetImporting || datasetSources.length === 0}
                                            onClick={() => {
                                                setDatasetError(null);
                                                setDatasetStep(3);
                                            }}
                                        >
                                            Continue
                                        </button>
                                    </div>
                                </div>
                            )}

                            {datasetStep === 3 && (
                                <div className="form">
                                    {DATASET_SOURCES.filter((src) => datasetSources.includes(src.key)).map((src) => (
                                        <div key={src.key} className="field">
                                            <span className="field-label">{src.label}</span>
                                            <div className="table-shell sample-preview-shell">
                                                <div className="table-wrap">
                                                    <table className="table sample-preview-table settings-page-checklist">
                                                        <tbody>
                                                            {src.details.map((row) => (
                                                                <tr key={row.label}>
                                                                    <td><strong>{row.label}</strong></td>
                                                                    <td>{row.value}</td>
                                                                </tr>
                                                            ))}
                                                        </tbody>
                                                    </table>
                                                </div>
                                            </div>
                                        </div>
                                    ))}

                                    <div className="settings-danger-box">
                                        <span className="settings-danger-icon" aria-hidden="true">
                                            <svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                                                <path d="M10.29 3.86 1.82 18a2 2 0 0 0 1.71 3h16.94a2 2 0 0 0 1.71-3L13.71 3.86a2 2 0 0 0-3.42 0Z M12 9v4 M12 17h.01" />
                                            </svg>
                                        </span>
                                        <p>
                                            {datasetSources.includes('catalog') && datasetSources.includes('transactions')
                                                ? 'Current catalog and sales records will be replaced by the selected dataset files. Your default admin and cashier accounts will stay intact.'
                                                : datasetSources.includes('catalog')
                                                    ? 'Current catalog and sales records will be replaced by Latest_Included_Not_Moving_Priced.xlsx. Your default admin and cashier accounts will stay intact.'
                                                    : 'Current sales records and order suggestions will be replaced by Paint_and_Hardware_Materials_Transcription-v8.xlsx using your existing products. Your default admin and cashier accounts will stay intact.'}
                                        </p>
                                    </div>

                                    <div className="modal-actions modal-actions-end">
                                        <button
                                            type="button"
                                            className="btn btn-ghost"
                                            onClick={() => {
                                                setDatasetStep(2);
                                                setDatasetError(null);
                                            }}
                                            disabled={datasetImporting}
                                        >
                                            Back
                                        </button>
                                        <button type="button" className="btn btn-ghost" onClick={onClose} disabled={datasetImporting}>
                                            Cancel
                                        </button>
                                        <button
                                            type="button"
                                            className="btn btn-primary"
                                            disabled={datasetImporting}
                                            onClick={() => setDatasetConfirm(true)}
                                        >
                                            {datasetImporting ? 'Importing…' : 'Import Seed Dataset'}
                                        </button>
                                    </div>
                                </div>
                            )}
                        </div>
                    )}

                </div>
            </div>
        </Modal>
            {restoreConfirm && (
                <ConfirmDialog
                    tone="warning"
                    title="Restore this backup?"
                    description="Current products, suppliers, stock records and sales will be replaced by the backup. This cannot be undone."
                    confirmLabel="Restore"
                    cancelLabel="Cancel"
                    loading={restoring}
                    onCancel={() => setRestoreConfirm(false)}
                    onConfirm={async () => {
                        await handleRestoreSubmit({ preventDefault() {} });
                        setRestoreConfirm(false);
                    }}
                />
            )}
            {clearEmptyNotice && (
                <MessageDialog
                    tone="info"
                    title={clearEmptyNotice.title}
                    description={clearEmptyNotice.description}
                    onClose={() => setClearEmptyNotice(null)}
                />
            )}
            {datasetConfirm && (
                <ConfirmDialog
                    tone="warning"
                    title="Import hardware store dataset?"
                    description="Current products, categories, suppliers, and sales records will be replaced by the 269-product dataset and 323 transactions. Your default accounts will stay intact."
                    confirmLabel="Import"
                    cancelLabel="Cancel"
                    loading={datasetImporting}
                    onCancel={() => setDatasetConfirm(false)}
                    onConfirm={async () => {
                        await handleDatasetImportSubmit();
                        setDatasetConfirm(false);
                    }}
                />
            )}
            {(accountError || restoreError || datasetError) && (
                <MessageDialog
                    tone="danger"
                    title="Action failed"
                    description={accountError || restoreError || datasetError}
                    onClose={() => {
                        setAccountError(null);
                        setRestoreError(null);
                        setDatasetError(null);
                    }}
                />
            )}
        </>,
        document.body,
    );
}
