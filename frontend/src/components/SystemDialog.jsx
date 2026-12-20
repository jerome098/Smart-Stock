import { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import Modal from './Modal.jsx';
import InfoTip from './InfoTip.jsx';
import ConfirmDialog from './ConfirmDialog.jsx';
import MessageDialog from './MessageDialog.jsx';
import { get, post, put, validationMessages } from '../lib/api.js';
import { useAuth } from '../auth/AuthContext.jsx';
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

/**
 * Unified System Settings modal (vertical-tab / split-pane settings dialog).
 *
 * Left navigation rail with a vertical separator line switches between:
 *  - Account: edit the currently signed-in user's details & password
 *  - Restore Backup (Admin only): password-confirmed JSON backup restore
 *  - Import Seed Dataset (Admin only): password-confirmed bundled dataset import
 *
 * Portaled to <body> so the overlay escapes the topbar's stacking context.
 */
export default function SystemDialog({ onClose, onSaved, onCleared }) {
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

    // SS-292 / SS-299: Admin-only Selective Data Clearing state
    const [clearStep, setClearStep] = useState(1); // 1 = select areas, 2 = review + acknowledge + password
    const [clearAvailableAreas, setClearAvailableAreas] = useState([]);
    const [clearAreasLoading, setClearAreasLoading] = useState(false);
    const [clearSelectedAreas, setClearSelectedAreas] = useState([]);
    const [clearPreview, setClearPreview] = useState(null);
    const [clearPreviewLoading, setClearPreviewLoading] = useState(false);
    const [clearAcknowledged, setClearAcknowledged] = useState(false);
    const [clearPasswordModalOpen, setClearPasswordModalOpen] = useState(false);
    const [clearPassword, setClearPassword] = useState('');
    const [showClearPassword, setShowClearPassword] = useState(false);
    const [clearVerifying, setClearVerifying] = useState(false);
    const [clearExecuting, setClearExecuting] = useState(false);
    const [clearError, setClearError] = useState(null);
    const [clearConfirm, setClearConfirm] = useState(false);

    const busy = saving || savingPassword || sendingPwCode || verifyingPwCode || restoreVerifying || datasetVerifying || datasetImporting || restoring || clearPreviewLoading || clearVerifying || clearExecuting;

    useEffect(() => {
        if (activeTab !== 'restore') {
            setRestoreStep(1);
            setRestoreError(null);
        }
        if (activeTab !== 'import-dataset') {
            setDatasetStep(1);
            setDatasetError(null);
        }
        if (activeTab !== 'selective-clear') {
            setClearStep(1);
            setClearPreview(null);
            setClearAcknowledged(false);
            setClearPasswordModalOpen(false);
            setClearPassword('');
            setClearError(null);
        } else if (isAdmin && clearAvailableAreas.length === 0 && !clearAreasLoading) {
            setClearAreasLoading(true);
            get('/api/system/selective-clear/areas')
                .then((res) => setClearAvailableAreas(res?.areas ?? []))
                .catch((err) => setClearError(err.message ?? 'Could not load data areas.'))
                .finally(() => setClearAreasLoading(false));
        }
    }, [activeTab, isAdmin]);

    function toggleClearArea(key) {
        setClearSelectedAreas((prev) => (
            prev.includes(key) ? prev.filter((item) => item !== key) : [...prev, key]
        ));
        setClearError(null);
    }

    async function handleClearPreviewNext() {
        setClearError(null);
        if (clearSelectedAreas.length === 0) {
            setClearError('Please select at least one operational data area.');
            return;
        }
        setClearPreviewLoading(true);
        try {
            const preview = await post('/api/system/selective-clear/preview', {
                areas: clearSelectedAreas,
            });
            setClearPreview(preview);
            setClearAcknowledged(false);
            setClearPassword('');
            setClearStep(2);
        } catch (err) {
            setClearError(validationMessages(err)[0] ?? err.message ?? 'Could not preview selected data areas.');
        } finally {
            setClearPreviewLoading(false);
        }
    }

    function handleClearOpenPasswordModal(event) {
        event.preventDefault();
        setClearError(null);
        if (!clearPreview?.can_proceed) {
            setClearError(clearPreview?.dependency_warnings?.[0] ?? 'Resolve dependency warnings before proceeding.');
            return;
        }
        if (!clearAcknowledged) {
            setClearError('Please acknowledge the review and dependency warnings before proceeding.');
            return;
        }
        setClearPassword('');
        setShowClearPassword(false);
        setClearPasswordModalOpen(true);
    }

    async function handleClearVerifyPassword(event) {
        event.preventDefault();
        setClearError(null);
        if (!clearPassword.trim()) {
            setClearError('Please enter your current Admin password.');
            return;
        }
        setClearVerifying(true);
        try {
            await post('/api/system/verify-password', { password: clearPassword });
            setClearPasswordModalOpen(false);
            setClearConfirm(true);
        } catch (err) {
            setClearError(validationMessages(err)[0] ?? err.message ?? 'The password you entered is incorrect.');
        } finally {
            setClearVerifying(false);
        }
    }

    async function handleSelectiveClearExecute() {
        setClearExecuting(true);
        setClearError(null);
        try {
            const response = await post('/api/system/selective-clear', {
                areas: clearSelectedAreas,
                review_acknowledged: true,
                final_confirmed: true,
                password: clearPassword,
            });
            onClose();
            onSaved?.(response?.message ?? 'Selected operational data cleared successfully.');
            window.dispatchEvent(new CustomEvent('smartstock:data-restored', {
                detail: { type: 'selective-clear', areas: clearSelectedAreas },
            }));
        } catch (err) {
            setClearError(validationMessages(err)[0] ?? err.message ?? 'Could not clear selected data.');
        } finally {
            setClearExecuting(false);
        }
    }

    async function handleDatasetPasswordNext(event) {
        event.preventDefault();
        setDatasetError(null);

        if (!datasetPassword.trim()) {
            setDatasetError('Please enter your current password to confirm.');
            return;
        }

        setDatasetVerifying(true);
        try {
            await post('/api/system/verify-password', { password: datasetPassword });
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
            await post('/api/system/verify-password', { password: restorePassword });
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
        if (!restoreFile.name.toLowerCase().endsWith('.json')) {
            setRestoreError('Backup file must be a .json file.');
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

    return createPortal(
        <>
            <Modal
                bare
                noClose
                ariaLabel="Settings"
                className="modal-system-settings"
                loading={busy || sendingPwCode || verifyingPwCode || savingPassword}
                onClose={() => {
                    if (!busy) onClose?.();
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

                        {isAdmin && (
                            <button
                                type="button"
                                role="tab"
                                aria-selected={activeTab === 'selective-clear'}
                                className={`settings-tab${activeTab === 'selective-clear' ? ' is-active' : ''}`}
                                disabled={busy}
                                onClick={() => setActiveTab('selective-clear')}
                            >
                                <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                                    <path d="M3 6h18" />
                                    <path d="M8 6V4h8v2" />
                                    <path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6" />
                                </svg>
                                <span>Selective Data Clearing</span>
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

                    {activeTab === 'selective-clear' && isAdmin && (
                        <div className="settings-pane" role="tabpanel" aria-label="Selective Data Clearing">
                            <header className="settings-pane-head">
                                <h3>Selective Data Clearing</h3>
                                <p>
                                    Choose specific operational data areas to clear. Protected accounts, roles, system configuration, and audit history are never affected.
                                </p>
                            </header>

                            {clearStep === 1 && (
                                <div className="form">
                                    {clearAreasLoading ? (
                                        <p className="muted">Loading operational data areas…</p>
                                    ) : (
                                        <div
                                            className="settings-choice-list"
                                            style={{
                                                display: 'grid',
                                                gridTemplateColumns: 'repeat(auto-fit, minmax(230px, 1fr))',
                                                gap: 8,
                                                maxHeight: '48vh',
                                                overflowY: 'auto',
                                                paddingRight: 4,
                                            }}
                                        >
                                            {clearAvailableAreas.map((area) => {
                                                const checked = clearSelectedAreas.includes(area.key);
                                                return (
                                                    <label
                                                        key={area.key}
                                                        className={`settings-choice-card${checked ? ' is-selected' : ''}`}
                                                        style={{ display: 'flex', alignItems: 'flex-start', gap: 8, padding: '9px 10px', border: '1px solid var(--border, #e2e8f0)', borderRadius: 8, cursor: 'pointer' }}
                                                    >
                                                        <input
                                                            type="checkbox"
                                                            checked={checked}
                                                            onChange={() => toggleClearArea(area.key)}
                                                        />
                                                        <div>
                                                            <div style={{ fontWeight: 600, fontSize: 13 }}>{area.label}</div>
                                                            <div className="muted" style={{ fontSize: 11.5, lineHeight: 1.35 }}>{area.description}</div>
                                                        </div>
                                                    </label>
                                                );
                                            })}
                                        </div>
                                    )}

                                    <div className="modal-actions modal-actions-end">
                                        <button type="button" className="btn btn-ghost" onClick={onClose} disabled={clearPreviewLoading}>
                                            Cancel
                                        </button>
                                        <button
                                            type="button"
                                            className="btn btn-primary"
                                            disabled={clearPreviewLoading || clearSelectedAreas.length === 0}
                                            onClick={handleClearPreviewNext}
                                        >
                                            {clearPreviewLoading ? 'Checking…' : 'Review Selection'}
                                        </button>
                                    </div>
                                </div>
                            )}

                            {clearStep === 2 && clearPreview && (
                                <form className="form" onSubmit={handleClearOpenPasswordModal}>
                                    <div className="table-shell sample-preview-shell">
                                        <div className="table-wrap">
                                            <table className="table sample-preview-table">
                                                <thead>
                                                    <tr>
                                                        <th>Selected Data Area</th>
                                                        <th>Estimated Records</th>
                                                    </tr>
                                                </thead>
                                                <tbody>
                                                    {(clearPreview.areas ?? []).map((area) => (
                                                        <tr key={area.key}>
                                                            <td>
                                                                <strong>{area.label}</strong>
                                                                <div className="muted" style={{ fontSize: 12 }}>{area.description}</div>
                                                            </td>
                                                            <td><strong>{area.estimated_count}</strong></td>
                                                        </tr>
                                                    ))}
                                                    <tr>
                                                        <td><strong>Total Affected Records</strong></td>
                                                        <td><strong>{clearPreview.total_estimated_count ?? 0}</strong></td>
                                                    </tr>
                                                </tbody>
                                            </table>
                                        </div>
                                    </div>

                                    {Array.isArray(clearPreview.dependency_warnings) && clearPreview.dependency_warnings.length > 0 && (
                                        <div className="settings-danger-box">
                                            <span className="settings-danger-icon" aria-hidden="true">
                                                <svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                                                    <path d="M10.29 3.86 1.82 18a2 2 0 0 0 1.71 3h16.94a2 2 0 0 0 1.71-3L13.71 3.86a2 2 0 0 0-3.42 0Z M12 9v4 M12 17h.01" />
                                                </svg>
                                            </span>
                                            <div>
                                                {clearPreview.dependency_warnings.map((w, i) => (
                                                    <p key={i} style={{ margin: i > 0 ? '6px 0 0' : 0 }}>{w}</p>
                                                ))}
                                            </div>
                                        </div>
                                    )}

                                    <label style={{ display: 'flex', alignItems: 'flex-start', gap: 8, cursor: 'pointer' }}>
                                        <input
                                            type="checkbox"
                                            checked={clearAcknowledged}
                                            disabled={!clearPreview.can_proceed || clearExecuting}
                                            onChange={(e) => {
                                                setClearAcknowledged(e.target.checked);
                                                setClearError(null);
                                            }}
                                        />
                                        <span>
                                            I have reviewed the selected data areas, estimated record counts, and dependency warnings, and understand that cleared records cannot be recovered.
                                        </span>
                                    </label>

                                    <div className="modal-actions modal-actions-end">
                                        <button
                                            type="button"
                                            className="btn btn-ghost"
                                            onClick={() => {
                                                setClearStep(1);
                                                setClearError(null);
                                            }}
                                            disabled={clearExecuting}
                                        >
                                            Back
                                        </button>
                                        <button type="button" className="btn btn-ghost" onClick={onClose} disabled={clearExecuting}>
                                            Cancel
                                        </button>
                                        <button
                                            type="submit"
                                            className="btn btn-danger"
                                            disabled={!clearPreview.can_proceed || !clearAcknowledged || clearExecuting}
                                        >
                                            Proceed
                                        </button>
                                    </div>
                                </form>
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
            {clearPasswordModalOpen && (
                <Modal
                    title="Verify Admin Password"
                    subtitle="Re-enter your current Admin password before proceeding to final confirmation."
                    loading={clearVerifying}
                    onClose={() => {
                        if (!clearVerifying) {
                            setClearPasswordModalOpen(false);
                            setClearError(null);
                        }
                    }}
                >
                    <form className="form" onSubmit={handleClearVerifyPassword}>
                        <label className="field">
                            <span className="field-label">Enter your password <span className="text-danger">*</span></span>
                            <div className="input-with-action">
                                <input
                                    type={showClearPassword ? 'text' : 'password'}
                                    data-allow-special="true"
                                    required
                                    autoFocus
                                    disabled={clearVerifying}
                                    value={clearPassword}
                                    onChange={(e) => {
                                        setClearPassword(e.target.value);
                                        setClearError(null);
                                    }}
                                />
                                <button
                                    type="button"
                                    className="input-action"
                                    onClick={() => setShowClearPassword((v) => !v)}
                                    disabled={clearVerifying}
                                >
                                    {showClearPassword ? 'Hide' : 'Show'}
                                </button>
                            </div>
                        </label>
                        <div className="modal-actions modal-actions-end">
                            <button
                                type="button"
                                className="btn btn-ghost"
                                disabled={clearVerifying}
                                onClick={() => {
                                    setClearPasswordModalOpen(false);
                                    setClearError(null);
                                }}
                            >
                                Cancel
                            </button>
                            <button
                                type="submit"
                                className="btn btn-primary"
                                disabled={clearVerifying || !clearPassword.trim()}
                            >
                                {clearVerifying ? 'Verifying…' : 'Confirm'}
                            </button>
                        </div>
                    </form>
                </Modal>
            )}
            {clearConfirm && (
                <ConfirmDialog
                    tone="danger"
                    title="Confirm Selective Data Clearing?"
                    description={`You are about to permanently clear ${clearPreview?.total_estimated_count ?? 0} record(s) across: ${(clearPreview?.areas ?? []).map((a) => a.label).join(', ')}. Protected accounts, roles, system configuration, and audit history will remain intact.`}
                    confirmLabel="Clear Selected Data"
                    cancelLabel="Cancel"
                    loading={clearExecuting}
                    onCancel={() => setClearConfirm(false)}
                    onConfirm={async () => {
                        await handleSelectiveClearExecute();
                        setClearConfirm(false);
                    }}
                />
            )}
            {(accountError || restoreError || datasetError || clearError) && (
                <MessageDialog
                    tone="danger"
                    title="Action failed"
                    description={accountError || restoreError || datasetError || clearError}
                    onClose={() => {
                        setAccountError(null);
                        setRestoreError(null);
                        setDatasetError(null);
                        setClearError(null);
                    }}
                />
            )}
        </>,
        document.body,
    );
}
