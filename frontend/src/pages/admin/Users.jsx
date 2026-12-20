import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { usePageLoadbar } from '../../components/PageLoadbar.jsx';
import Modal, { MODAL_INFO_ICON } from '../../components/Modal.jsx';
import ConfirmDialog from '../../components/ConfirmDialog.jsx';
import InfoTip from '../../components/InfoTip.jsx';
import Tooltip from '../../components/Tooltip.jsx';
import Alert, { Toast } from '../../components/Feedback.jsx';
import MessageDialog from '../../components/MessageDialog.jsx';
import {
    CapacityCleanupModal,
    CapacityMenuButton,
    CapacityThresholdDialog,
    CAPACITY_LIMIT,
    getCapacityLevel,
    isCapacityLimitError,
} from '../../components/CapacityGuard.jsx';
import SampleDataModal from '../../components/SampleDataModal.jsx';
import DevOnly from '../../components/DevOnly.jsx';
import { del, get, post, put, validationMessages } from '../../lib/api.js';
import { notifyConnectedNav } from '../../lib/navBadges.js';
import { evaluatePasswordRequirements } from '../../lib/passwordStrength.js';

const EMPTY_CREATE = { name: '', username: '', email: '', role: 'cashier', password: '', password_confirmation: '' };
const PER_PAGE = 6;

function generateStrongPassword() {
    const upper = 'ABCDEFGHJKLMNPQRSTUVWXYZ';
    const lower = 'abcdefghjkmnpqrstuvwxyz';
    const digits = '23456789';
    const special = '!@#$%^&*-_';
    const all = upper + lower + digits + special;
    const pick = (pool) => {
        const buf = new Uint32Array(1);
        window.crypto.getRandomValues(buf);
        return pool[buf[0] % pool.length];
    };
    const chars = [pick(upper), pick(lower), pick(digits), pick(special)];
    while (chars.length < 12) {
        chars.push(pick(all));
    }
    for (let i = chars.length - 1; i > 0; i -= 1) {
        const buf = new Uint32Array(1);
        window.crypto.getRandomValues(buf);
        const j = buf[0] % (i + 1);
        [chars[i], chars[j]] = [chars[j], chars[i]];
    }
    return chars.join('');
}

function maskGeneratedPassword(password) {
    if (!password) return '';
    return `${password.slice(0, 4)}${'•'.repeat(Math.max(8, password.length - 4))}`;
}

function userStatus(user) {
    if (user.password_setup_pending) return 'Pending';
    return user.is_active ? 'Active' : 'Deactivated';
}

// Recent Activity: action → colour tone + short verb, mirroring Products.
const ACTIVITY_TONE = {
    user_created: 'ok',
    user_updated: 'info',
    user_deactivated: 'danger',
    user_reactivated: 'ok',
    user_password_reset: 'warn',
};

const ACTIVITY_VERB = {
    user_created: 'Created account for',
    user_updated: 'Updated account for',
    user_deactivated: 'Deactivated',
    user_reactivated: 'Reactivated',
    user_password_reset: 'Reset password for',
};

const ACTIVITY_ICONS = {
    user_created: (
        <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
            <circle cx="9" cy="8" r="4" />
            <path d="M2 21a7 7 0 0 1 14 0" />
            <path d="M19 8v6M16 11h6" />
        </svg>
    ),
    user_updated: (
        <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
            <path d="M12 20h9" />
            <path d="M16.5 3.5a2.12 2.12 0 0 1 3 3L7 19l-4 1 1-4Z" />
        </svg>
    ),
    user_deactivated: (
        <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
            <circle cx="12" cy="12" r="9" />
            <path d="M8 12h8" />
        </svg>
    ),
    user_reactivated: (
        <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
            <path d="M20 6 9 17l-5-5" />
        </svg>
    ),
    user_password_reset: (
        <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
            <circle cx="7.5" cy="15.5" r="4.5" />
            <path d="M10.7 12.3 21 2" />
            <path d="m17 6 3 3" />
        </svg>
    ),
    default: (
        <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
            <circle cx="12" cy="12" r="9" />
            <path d="M12 8h.01M11 12h1v4h1" />
        </svg>
    ),
};

// One-line row summary, e.g. "Created account for Juan Dela Cruz".
function activitySummary(item) {
    const verb = ACTIVITY_VERB[item.action];
    if (verb && item.subject_name) {
        return `${verb} ${item.subject_name}`;
    }
    const full = String(item.description ?? '');
    const colon = full.indexOf(':');
    return colon > 0 ? full.slice(0, colon) : full;
}

// The "changes made" lines for the detail popup.
function activityChanges(item) {
    const explicit = item?.meta?.changes;
    if (Array.isArray(explicit) && explicit.length > 0) {
        return explicit.map((change) => change.text ?? String(change));
    }

    const meta = item?.meta ?? {};
    const lines = [];

    switch (item?.action) {
        case 'user_created':
            if (meta.username) lines.push(`Username ${meta.username}`);
            if (meta.role) lines.push(`Role ${meta.role}`);
            lines.push('Status Pending (awaiting password setup)');
            break;
        case 'user_deactivated':
            lines.push('Status Active to Inactive');
            lines.push('Cannot sign in until reactivated');
            break;
        case 'user_reactivated':
            lines.push('Status Inactive to Active');
            lines.push('Can sign in again');
            break;
        case 'user_password_reset':
            lines.push('Password reset by Admin');
            break;
        default:
            break;
    }

    return lines;
}

import { useConfirm } from '../../components/ConfirmProvider.jsx';

export default function Users() {
    const { confirmBefore } = useConfirm();
    const [users, setUsers] = useState([]);
    const [capacityCount, setCapacityCount] = useState(0);
    const [capacityCleanupOpen, setCapacityCleanupOpen] = useState(false);
    const [capacityPrompt, setCapacityPrompt] = useState(null);

    useEffect(() => {
        get('/api/system/capacity-status')
            .then((res) => {
                const curr = res?.modules?.users?.current;
                if (typeof curr === 'number') setCapacityCount(curr);
            })
            .catch(() => {});
    }, [users.length]);
    const [roles, setRoles] = useState(['admin', 'cashier']);
    const [me, setMe] = useState(null);
    const [loading, setLoading] = useState(true);
    usePageLoadbar(loading);
    const [error, setError] = useState(null);
    const [message, setMessage] = useState(null);
    const [busyId, setBusyId] = useState(null);
    const [deactivateUser, setDeactivateUser] = useState(null);
    const [deactivateError, setDeactivateError] = useState(null);
    const [activateUser, setActivateUser] = useState(null);
    const [activateError, setActivateError] = useState(null);

    // Recent Activity List state.
    const [activity, setActivity] = useState([]);
    const [activityDetail, setActivityDetail] = useState(null);
    const [activityPage, setActivityPage] = useState(1);
    const [activityOptionsOpen, setActivityOptionsOpen] = useState(false);
    const activityOptionsRef = useRef(null);
    const [usersOptionsOpen, setUsersOptionsOpen] = useState(false);
    const usersOptionsRef = useRef(null);
    const [seeding, setSeeding] = useState(false);
    const [seedModalOpen, setSeedModalOpen] = useState(false);
    const [seedError, setSeedError] = useState(null);
    const [deleteAllConfirm, setDeleteAllConfirm] = useState(false);
    const [deletingAll, setDeletingAll] = useState(false);
    const [deleteAllError, setDeleteAllError] = useState(null);
    const [emptyNotice, setEmptyNotice] = useState(null);
    const [clearConfirm, setClearConfirm] = useState(false);
    const [clearing, setClearing] = useState(false);
    const [clearError, setClearError] = useState(null);
    const [toast, setToast] = useState(null);
    const ACTIVITY_PER_PAGE = 3;

    const [addOpen, setAddOpen] = useState(false);
    const [viewingUser, setViewingUser] = useState(null);
    const [createForm, setCreateForm] = useState(EMPTY_CREATE);
    const [genAnimKey, setGenAnimKey] = useState(0);
    const [creating, setCreating] = useState(false);
    const [formError, setFormError] = useState(null);
    const [fieldErrors, setFieldErrors] = useState([]);
    const [showCreatePassword, setShowCreatePassword] = useState(false);
    const [showCreateConfirm, setShowCreateConfirm] = useState(false);
    const [createStrengthConfirm, setCreateStrengthConfirm] = useState(null);

    const [editUser, setEditUser] = useState(null);
    const [editForm, setEditForm] = useState(null);
    const [editing, setEditing] = useState(false);
    const [editError, setEditError] = useState(null);

    const [sortBy, setSortBy] = useState(null);
    const [sortDir, setSortDir] = useState(null);
    const [page, setPage] = useState(1);

    const load = useCallback(async (silent = false) => {
        if (!silent) {
            setLoading(true);
        }
        setError(null);

        try {
            const [list, session, feed] = await Promise.all([
                get('/api/users'),
                get('/api/auth/user'),
                // Users page owns its slice of the audit feed.
                get('/api/activity/recent', {
                    limit: 12,
                    actions: 'user_created,user_updated,user_deactivated,user_reactivated,user_password_reset',
                }).catch(() => null),
            ]);
            setUsers(list.users ?? []);
            setRoles(list.roles ?? ['admin', 'cashier']);
            setMe(session.user);
            setActivity(Array.isArray(feed) ? feed : []);
        } catch (err) {
            setError(err.message);
        } finally {
            setLoading(false);
        }
    }, []);

    const refresh = useCallback(() => load(true), [load]);

    useEffect(() => {
        load();
    }, [load]);

    useEffect(() => {
        const onAccountUpdated = () => load(true);
        window.addEventListener('smart-stock:account-updated', onAccountUpdated);
        return () => window.removeEventListener('smart-stock:account-updated', onAccountUpdated);
    }, [load]);

    // Options dropdown (kebab) on the Recent Activity card header: closes on
    // outside click and Escape, same behaviour as the other admin pages.
    useEffect(() => {
        if (!activityOptionsOpen && !usersOptionsOpen) {
            return;
        }

        const onDown = (event) => {
            if (activityOptionsRef.current && !activityOptionsRef.current.contains(event.target)) {
                setActivityOptionsOpen(false);
            }
            if (usersOptionsRef.current && !usersOptionsRef.current.contains(event.target)) {
                setUsersOptionsOpen(false);
            }
        };

        const onKey = (event) => {
            if (event.key === 'Escape') {
                setActivityOptionsOpen(false);
                setUsersOptionsOpen(false);
            }
        };

        document.addEventListener('mousedown', onDown);
        document.addEventListener('keydown', onKey);

        return () => {
            document.removeEventListener('mousedown', onDown);
            document.removeEventListener('keydown', onKey);
        };
    }, [activityOptionsOpen, usersOptionsOpen]);

    async function handleSeedUsers(indices) {
        if (seeding) return;
        setSeeding(true);
        setSeedError(null);

        try {
            const response = await post('/api/users/seed', { indices });
            setSeedModalOpen(false);
            setToast(response?.message ?? 'Sample users added.');
            notifyConnectedNav('userAdded', response?.created ?? indices.length);
            await refresh();
        } catch (err) {
            setSeedError(validationMessages(err)[0] ?? err.message ?? 'Could not add the sample users.');
        } finally {
            setSeeding(false);
        }
    }

    async function handleDeleteAllConfirm() {
        if (deletingAll) return;
        setDeletingAll(true);
        setDeleteAllError(null);

        try {
            const response = await del('/api/users');
            setDeleteAllConfirm(false);
            setToast(response?.message ?? 'All other users deleted.');
            await refresh();
        } catch (err) {
            setDeleteAllError(validationMessages(err)[0] ?? err.message ?? 'Could not delete users.');
        } finally {
            setDeletingAll(false);
        }
    }

    /** Column sort: 1st click asc → 2nd desc → 3rd back to the default order. */
    function toggleSort(field) {
        if (sortBy === field) {
            if (sortDir === 'asc') {
                setSortDir('desc');
            } else {
                setSortBy(null);
                setSortDir(null);
            }
        } else {
            setSortBy(field);
            setSortDir('asc');
        }
    }

    const [search, setSearch] = useState('');
    const [roleFilter, setRoleFilter] = useState('');
    const [statusFilter, setStatusFilter] = useState('');

    function highlight(text, needle) {
        if (!needle || !text) return text;
        const str = String(text);
        const idx = str.toLowerCase().indexOf(needle.toLowerCase());
        if (idx === -1) return str;
        return (
            <>
                {str.slice(0, idx)}
                <mark className="search-highlight">{str.slice(idx, idx + needle.length)}</mark>
                {str.slice(idx + needle.length)}
            </>
        );
    }

    const hasActiveFilters = Boolean(search.trim() || roleFilter || statusFilter);

    function clearFilters() {
        setSearch('');
        setRoleFilter('');
        setStatusFilter('');
    }

    // Reset pagination whenever search, filters or sorting change.
    useEffect(() => {
        setPage(1);
    }, [search, roleFilter, statusFilter, sortBy, sortDir]);

    const allOtherUsers = useMemo(
        () => me ? users.filter((user) => user.id !== me.id) : users,
        [users, me]
    );

    const filteredUsers = useMemo(() => {
        const needle = search.trim().toLowerCase();
        return allOtherUsers.filter((user) => {
            if (needle) {
                const hay = `${user.name ?? ''} ${user.username ?? ''} ${user.email ?? ''}`.toLowerCase();
                if (!hay.includes(needle)) return false;
            }
            if (roleFilter && user.role !== roleFilter) return false;
            if (statusFilter === 'active' && (!user.is_active || user.password_setup_pending)) return false;
            if (statusFilter === 'pending' && !user.password_setup_pending) return false;
            if (statusFilter === 'inactive' && (user.is_active || user.password_setup_pending)) return false;
            return true;
        });
    }, [allOtherUsers, search, roleFilter, statusFilter]);

    const sortedUsers = useMemo(() => {
        // The signed-in account ("Currently Using") is intentionally NOT part
        // of this table — it is maintained from the header account menu
        // instead. Everything here is another account, ordered by recent
        // activity (newest update first) until a column sort is applied.
        const rows = filteredUsers;

        const sortRows = (list) => {
            if (!sortBy) {
                return [...list].sort(
                    (a, b) => ((Date.parse(b.updated_at_iso ?? '') || 0) - (Date.parse(a.updated_at_iso ?? '') || 0)),
                );
            }

            const dir = sortDir === 'asc' ? 1 : -1;
            return [...list].sort((a, b) => {
                // Date comparison for the last update (ISO timestamp from the API)
                if (sortBy === 'updated') {
                    return ((Date.parse(a.updated_at_iso ?? '') || 0) - (Date.parse(b.updated_at_iso ?? '') || 0)) * dir;
                }

                // Sort by the status label shown in the table.
                if (sortBy === 'status') {
                    const av = userStatus(a);
                    const bv = userStatus(b);
                    if (av < bv) return -1 * dir;
                    if (av > bv) return 1 * dir;
                    return 0;
                }

                // String comparison for account, email and role
                const av = String(a[sortBy] ?? '').toLowerCase();
                const bv = String(b[sortBy] ?? '').toLowerCase();
                if (av < bv) return -1 * dir;
                if (av > bv) return 1 * dir;
                return 0;
            });
        };

        return sortRows(rows);
    }, [filteredUsers, sortBy, sortDir]);

    const lastPage = Math.max(1, Math.ceil(sortedUsers.length / PER_PAGE));
    const safePage = Math.min(page, lastPage);
    const pagedUsers = useMemo(
        () => sortedUsers.slice((safePage - 1) * PER_PAGE, safePage * PER_PAGE),
        [sortedUsers, safePage]
    );

    // Recent Activity pagination (3 rows per page, matching Products).
    const activityLastPage = Math.max(1, Math.ceil(activity.length / ACTIVITY_PER_PAGE));
    const activitySafePage = Math.min(activityPage, activityLastPage);
    const pagedActivity = useMemo(
        () => activity.slice((activitySafePage - 1) * ACTIVITY_PER_PAGE, activitySafePage * ACTIVITY_PER_PAGE),
        [activity, activitySafePage, ACTIVITY_PER_PAGE]
    );

    // Keep the activity page in range when the feed shrinks.
    useEffect(() => {
        setActivityPage(1);
    }, [activity.length]);

    function openCreateModal() {
        if (users.length >= CAPACITY_LIMIT) {
            setCapacityCleanupOpen(true);
            return;
        }
        setCreateForm(EMPTY_CREATE);
        setGenAnimKey(0);
        setFormError(null);
        setFieldErrors([]);
        setAddOpen(true);
    }

    function handleGeneratePassword() {
        const generated = generateStrongPassword();
        setCreateForm((current) => ({
            ...current,
            password: generated,
            password_confirmation: generated,
        }));
        setGenAnimKey((k) => k + 1);
        setFormError(null);
    }

    function closeCreateModal() {
        setAddOpen(false);
        setCreateForm(EMPTY_CREATE);
        setGenAnimKey(0);
        setShowCreatePassword(false);
        setShowCreateConfirm(false);
        setFormError(null);
        setFieldErrors([]);
        setCreateStrengthConfirm(null);
    }

    async function submitCreateAccount() {
        setCreateStrengthConfirm(null);
        setCreating(true);
        setFormError(null);
        setFieldErrors([]);

        try {
            const response = await post('/api/users', createForm);
            setMessage(response.message);
            closeCreateModal();
            notifyConnectedNav('userAdded', 1);
            if (response?.user?.id != null) {
                setUsers((prev) => [
                    response.user,
                    ...prev.filter((u) => u.id !== response.user.id),
                ]);
            }
            const nextCount = users.length + 1;
            setCapacityCount(nextCount);
            const lvl = getCapacityLevel(nextCount);
            if (lvl === 'full') {
                setCapacityCleanupOpen(true);
            } else if (lvl === 'notice' || lvl === 'warning') {
                setCapacityPrompt({ level: lvl, count: nextCount });
            }
            void refresh();
        } catch (err) {
            if (isCapacityLimitError(err)) {
                closeCreateModal();
                setCapacityCount(err?.payload?.current ?? CAPACITY_LIMIT);
                setCapacityCleanupOpen(true);
                return;
            }
            setFormError(err.message);
            setFieldErrors(validationMessages(err));
        } finally {
            setCreating(false);
        }
    }

    async function handleCreate(event) {
        event.preventDefault();
        setFormError(null);
        setFieldErrors([]);

        if (!createForm.password) {
            setFormError('Please click "Generate strong password" before creating the account.');
            return;
        }

        await submitCreateAccount();
    }

    function openEdit(user) {
        setEditUser(user);
        setEditForm({ name: user.name, username: user.username, email: user.email, role: user.role });
        setEditError(null);
    }

    async function handleEdit(event) {
        event.preventDefault();
        if (editing) return;
        setEditing(true);
        setEditError(null);

        try {
            const response = await put(`/api/users/${editUser.id}`, {
                name: editForm.name,
                username: editForm.username,
                role: editForm.role,
            });
            setMessage(response.message);
            setEditUser(null);
            await refresh();
        } catch (err) {
            setEditError(validationMessages(err)[0] ?? err.message);
        } finally {
            setEditing(false);
        }
    }

    // Activate asks through the ConfirmDialog too (tone="info"), mirroring
    // the Products page reactivate flow.
    async function handleActivateConfirm() {
        const target = activateUser;
        if (!target) return;

        setBusyId(target.id);
        setActivateError(null);

        try {
            const response = await post(`/api/users/${target.id}/activate`);

            setActivateUser(null);
            setMessage(response.message);
            if (response?.email_notice) {
                setEmptyNotice({
                    title: 'Email notification skipped',
                    description: response.email_notice,
                });
            }
            await refresh();
        } catch (err) {
            setActivateError(validationMessages(err)[0] ?? err.message ?? 'Could not activate the account.');
        } finally {
            setBusyId(null);
        }
    }

    // Deactivate asks through the reusable ConfirmDialog (never the browser's
    // native confirm), mirroring the Products page flow. Activate stays a
    // direct one-click action.
    async function handleDeactivateConfirm() {
        const target = deactivateUser;
        if (!target) return;

        setBusyId(target.id);
        setDeactivateError(null);

        try {
            const response = await post(`/api/users/${target.id}/deactivate`);

            setDeactivateUser(null);
            setMessage(response.message);
            if (response?.email_notice) {
                setEmptyNotice({
                    title: 'Email notification skipped',
                    description: response.email_notice,
                });
            }
            await refresh();
        } catch (err) {
            setDeactivateError(validationMessages(err)[0] ?? err.message ?? 'Could not deactivate the account.');
        } finally {
            setBusyId(null);
        }
    }

    async function handleClearActivity() {
        setClearing(true);
        setClearError(null);

        try {
            const response = await del(
                '/api/activity/recent?actions=user_created,user_updated,user_deactivated,user_reactivated,user_password_reset',
            );

            setClearConfirm(false);
            setActivity([]);
            setActivityPage(1);
            setToast(response?.message ?? 'Activity list cleared.');
        } catch (err) {
            setClearError(validationMessages(err)[0] ?? err.message ?? 'Could not clear the activity list.');
        } finally {
            setClearing(false);
        }
    }

    // Full names accept letters (incl. Ñ/ñ) and spaces only — mirrors the
    // backend rule so digits/symbols can't be typed in the first place.
    const sanitizeName = (value) => value.replace(/[^A-Za-zÑñ ]/g, '');

    const createSet = (name) => (event) => {
        const value = name === 'name' ? sanitizeName(event.target.value) : event.target.value;
        setCreateForm((current) => ({ ...current, [name]: value }));
    };
    const editSet = (name) => (event) => {
        const value = name === 'name' ? sanitizeName(event.target.value) : event.target.value;
        setEditForm((current) => ({ ...current, [name]: value }));
    };
    // Add-account validation feedback is shown in a nested dialog (not inline in
    // the form). Laravel returns a general message plus per-field messages, so
    // they are merged and de-duplicated before display.
    const createErrorOpen = Boolean(formError) || fieldErrors.length > 0;
    const createErrorMessages = useMemo(() => {
        const list = [...fieldErrors];
        if (formError) {
            list.push(formError);
        }
        return [...new Set(list)];
    }, [formError, fieldErrors]);

    const closeCreateError = () => {
        setFormError(null);
        setFieldErrors([]);
    };

    return (
        <div className="page">
            <section className="page-hero">
                <header className="page-head">
                    <div>
                        <h2>Users</h2>
                        <p>Manage user accounts, roles, and access.</p>
                    </div>
                </header>
            </section>

            {message && <Toast tone="success" onClose={() => setMessage(null)}>{message}</Toast>}
            {error && <Alert tone="error" onClose={() => setError(null)}>{error}</Alert>}
            {toast && <Toast tone="success" onClose={() => setToast(null)}>{toast}</Toast>}

            {loading ? (
                /* Loading phase: the hero above stays put (its loadbar is the
                   progress UI) while these sections paint skeletons mirroring
                   the real page — no spinners anywhere. */
                <div className="page-loading-phase" aria-busy="true" aria-live="polite">
                    {/* Add Account panel */}
                    <section className="card panel panel-add">
                        <div className="panel-head">
                            <div>
                                <span className="skeleton skeleton-lg" style={{ marginBottom: 8 }} />
                                <span className="skeleton skeleton-line skeleton-sm" />
                            </div>
                            <span className="skeleton" style={{ width: 118, height: 38, borderRadius: 8 }} />
                        </div>
                    </section>

                    {/* Search & Filter Options skeleton */}
                    <section className="card padded">
                        <div className="filter-head">
                            <div>
                                <span className="skeleton skeleton-lg" style={{ marginBottom: 8 }} />
                                <span className="skeleton skeleton-line skeleton-sm" />
                            </div>
                        </div>
                        <div className="filter-shell">
                            <div className="filter-grid filter-grid-2">
                                {[0, 1, 2].map((i) => (
                                    <div key={i} className="field">
                                        <span className="skeleton skeleton-sm" />
                                        <span className="skeleton" style={{ height: 42 }} />
                                    </div>
                                ))}
                                <div className="field">
                                    <span className="sr-only">Clear filters</span>
                                    <span className="skeleton" style={{ width: 108, height: 42 }} />
                                </div>
                            </div>
                        </div>
                    </section>

                    {/* User Accounts table + pagination */}
                    <section className="card padded">
                        <div className="filter-head">
                            <div>
                                <span className="skeleton skeleton-lg" style={{ marginBottom: 8 }} />
                                <span className="skeleton skeleton-line skeleton-sm" />
                            </div>
                        </div>
                        <div className="table-shell">
                            <table className="table" aria-hidden="true">
                                <thead>
                                    <tr>
                                        {[0, 1, 2, 3, 4, 5, 6].map((i) => (
                                            <th key={i} className={i === 6 ? 'text-right' : undefined}>
                                                <span className="skeleton skeleton-line skeleton-sm" style={{ width: '70%' }} />
                                            </th>
                                        ))}
                                    </tr>
                                </thead>
                                <tbody>
                                    {[0, 1, 2, 3, 4, 5].map((r) => (
                                        <tr key={r}>
                                            {[0, 1, 2, 3, 4, 5, 6].map((c) => (
                                                <td key={c} className={c === 6 ? 'text-right' : undefined}>
                                                    <span className="skeleton skeleton-line" style={{ width: c === 6 ? '62%' : '85%' }} />
                                                </td>
                                            ))}
                                        </tr>
                                    ))}
                                </tbody>
                            </table>
                        </div>
                        <div className="pagination" aria-hidden="true">
                            <span className="skeleton" style={{ width: 34, height: 34 }} />
                            <span className="skeleton" style={{ width: 20, height: 12 }} />
                            <span className="skeleton" style={{ width: 34, height: 34 }} />
                        </div>
                    </section>

                    {/* Recent Activity skeleton */}
                    <section className="card padded recent-activity">
                        <div className="filter-head">
                            <div>
                                <span className="skeleton skeleton-lg" style={{ marginBottom: 8 }} />
                                <span className="skeleton skeleton-line skeleton-sm" />
                            </div>
                        </div>
                        <div className="activity-shell">
                            <ul className="activity-list">
                                {[0, 1, 2].map((i) => (
                                    <li key={i}>
                                        <div className="activity-row" aria-hidden="true">
                                            <span className="skeleton" style={{ width: 32, height: 32, borderRadius: 9, flexShrink: 0 }} />
                                            <div className="activity-body">
                                                <span className="skeleton skeleton-line" style={{ width: '55%', marginBottom: 8 }} />
                                                <span className="skeleton skeleton-line skeleton-sm" style={{ width: '35%' }} />
                                            </div>
                                            <span className="skeleton skeleton-line" style={{ width: 90, height: 10, flexShrink: 0 }} />
                                        </div>
                                    </li>
                                ))}
                            </ul>
                        </div>
                    </section>
                </div>
            ) : (
            <>
            <section className="card panel panel-add">
                <header className="panel-head">
                    <div>
                        <h3>Add Account</h3>
                        <p className="muted">Create a new user account with a role and initial password.</p>
                    </div>
                    <button type="button" className="btn btn-primary" onClick={openCreateModal}>
                        Add account
                    </button>
                </header>
            </section>

            <section className="card padded">
                <div className="filter-head">
                    <div>
                        <h3>Search &amp; Filter Options</h3>
                        <p className="muted">Narrow user accounts by name, username, email, role or status.</p>
                    </div>
                </div>
                <div className="filter-shell">
                    <div className="filter-grid filter-grid-2">
                        <label className="field">
                            <span>Search</span>
                            <input
                                type="search"
                                placeholder="Search name, username or email…"
                                value={search}
                                onChange={(event) => setSearch(event.target.value)}
                            />
                        </label>
                        <label className="field">
                            <span>Role</span>
                            <select
                                className="input"
                                value={roleFilter}
                                onChange={(event) => setRoleFilter(event.target.value)}
                            >
                                <option value="">All roles</option>
                                <option value="admin">Store Admin</option>
                                <option value="cashier">Cashier</option>
                            </select>
                        </label>
                        <label className="field">
                            <span>Status</span>
                            <select
                                className="input"
                                value={statusFilter}
                                onChange={(event) => setStatusFilter(event.target.value)}
                            >
                                <option value="">All statuses</option>
                                <option value="active">Active</option>
                                <option value="pending">Pending setup</option>
                                <option value="inactive">Inactive</option>
                            </select>
                        </label>
                        <div className="field">
                            <span className="sr-only">Clear filters</span>
                            <button
                                type="button"
                                className="btn btn-ghost"
                                disabled={!hasActiveFilters}
                                onClick={clearFilters}
                            >
                                Clear Filters
                            </button>
                        </div>
                    </div>
                </div>
            </section>

            <section className="card padded">
                <div className="filter-head">
                    <div>
                        <h3>User Accounts</h3>
                        <p className="muted">Every other account with its role, status and last update.</p>
                    </div>
                    <CapacityMenuButton
                        label="Users"
                        count={users.length}
                        onOpenCleanup={() => setCapacityCleanupOpen(true)}
                    />
                    <div className="activity-options" ref={usersOptionsRef}>
                        <button
                            type="button"
                            className="icon-btn is-outlined"
                            onClick={() => setUsersOptionsOpen((open) => !open)}
                            aria-haspopup="menu"
                            aria-expanded={usersOptionsOpen}
                            aria-label="User account options"
                        >
                            <svg viewBox="0 0 24 24" width="16" height="16" fill="currentColor" stroke="none" aria-hidden="true">
                                <circle cx="12" cy="5" r="1.7" />
                                <circle cx="12" cy="12" r="1.7" />
                                <circle cx="12" cy="19" r="1.7" />
                            </svg>
                        </button>
                        {usersOptionsOpen && (
                            <div className="activity-options-panel" role="menu" aria-label="User account options">
                                <DevOnly>
                                <button
                                    type="button"
                                    className="activity-options-item"
                                    role="menuitem"
                                    disabled={seeding || deletingAll}
                                    onClick={() => {
                                        setUsersOptionsOpen(false);
                                        setSeedError(null);
                                        setSeedModalOpen(true);
                                    }}
                                >
                                    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                                        <path d="M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2" />
                                        <circle cx="9" cy="7" r="4" />
                                        <line x1="19" y1="8" x2="19" y2="14" />
                                        <line x1="22" y1="11" x2="16" y2="11" />
                                    </svg>
                                    <span>Add sample data</span>
                                </button>
                                </DevOnly>
                                <button
                                    type="button"
                                    className="activity-options-item activity-options-danger"
                                    role="menuitem"
                                    disabled={seeding || deletingAll}
                                    onClick={() => {
                                        setUsersOptionsOpen(false);

                                        if (allOtherUsers.length === 0) {
                                            setEmptyNotice({
                                                title: 'No users to delete',
                                                description: 'There are no other user accounts in the table. Create an account first.',
                                            });
                                            return;
                                        }

                                        setDeleteAllError(null);
                                        setDeleteAllConfirm(true);
                                    }}
                                >
                                    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                                        <path d="M3 6h18" />
                                        <path d="M8 6V4a1 1 0 0 1 1-1h6a1 1 0 0 1 1 1v2" />
                                        <path d="M19 6l-1 14a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2L5 6" />
                                        <path d="M10 11v6" />
                                        <path d="M14 11v6" />
                                    </svg>
                                    <span>Delete all users</span>
                                </button>
                            </div>
                        )}
                    </div>
                </div>
                {!loading && !error && (
                    <div className="table-shell">
                        <div className="table-wrap">
                            <table className="table">
                                <thead>
                                    <tr>
                                        <th className="sort-header" onClick={() => toggleSort('name')}>
                                            <span className="sort-header-inner">
                                                <span>Full<br />name</span>
                                                <span className={`sort-indicator${sortBy === 'name' ? ' is-active' : ''}`} aria-hidden="true">
                                                    {sortBy === 'name' && sortDir === 'desc' ? '▼' : '▲'}
                                                </span>
                                            </span>
                                        </th>
                                        <th className="sort-header" onClick={() => toggleSort('username')}>
                                            Username
                                            <span className={`sort-indicator${sortBy === 'username' ? ' is-active' : ''}`} aria-hidden="true">
                                                {sortBy === 'username' && sortDir === 'desc' ? '▼' : '▲'}
                                            </span>
                                        </th>
                                        <th className="sort-header" onClick={() => toggleSort('email')}>
                                            Email
                                            <span className={`sort-indicator${sortBy === 'email' ? ' is-active' : ''}`} aria-hidden="true">
                                                {sortBy === 'email' && sortDir === 'desc' ? '▼' : '▲'}
                                            </span>
                                        </th>
                                        <th className="sort-header" onClick={() => toggleSort('role')}>
                                            Role
                                            <span className={`sort-indicator${sortBy === 'role' ? ' is-active' : ''}`} aria-hidden="true">
                                                {sortBy === 'role' && sortDir === 'desc' ? '▼' : '▲'}
                                            </span>
                                        </th>
                                        <th className="sort-header" onClick={() => toggleSort('status')}>
                                            Status
                                            <span className={`sort-indicator${sortBy === 'status' ? ' is-active' : ''}`} aria-hidden="true">
                                                {sortBy === 'status' && sortDir === 'desc' ? '▼' : '▲'}
                                            </span>
                                        </th>
                                        <th className="sort-header" onClick={() => toggleSort('updated')}>
                                            Updated
                                            <span className={`sort-indicator${sortBy === 'updated' ? ' is-active' : ''}`} aria-hidden="true">
                                                {sortBy === 'updated' && sortDir === 'desc' ? '▼' : '▲'}
                                            </span>
                                        </th>
                                        <th className="text-right">Actions</th>
                                    </tr>
                                </thead>
                                <tbody>
                                    {pagedUsers.map((user) => {
                                        return (
                                            <tr
                                                key={user.id}
                                                className={`row-clickable${!user.is_active && !user.password_setup_pending ? ' row-inactive' : ''}`}
                                                onClick={() => setViewingUser(user)}
                                            >
                                                <td>
                                                    <strong>{highlight(user.name, search.trim())}</strong>
                                                </td>
                                                <td className="mono muted">{highlight(user.username, search.trim())}</td>
                                                <td>{highlight(user.email, search.trim())}</td>
                                                <td>
                                                    <span className={`pill ${user.role === 'admin' ? 'pill-danger' : 'pill-neutral'}`}>
                                                        {user.role}
                                                    </span>
                                                </td>
                                                <td>
                                                    <span className={`pill ${user.password_setup_pending ? 'pill-warn' : user.is_active ? 'pill-ok' : 'pill-danger'}`}>
                                                        {userStatus(user)}
                                                    </span>
                                                </td>
                                                <td className="muted">{user.updated_at}</td>
                                                <td className="text-right actions-cell" onClick={(e) => e.stopPropagation()}>
                                                    <Tooltip
                                                        label={user.is_active ? 'Edit' : 'Reactivate first'}
                                                        className="btn btn-ghost btn-sm action-icon-btn"
                                                        disabled={!user.is_active}
                                                        onClick={() => openEdit(user)}
                                                    >
                                                        <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                                                            <path d="M12 20h9" />
                                                            <path d="M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4Z" />
                                                        </svg>
                                                    </Tooltip>
                                                    {user.password_setup_pending ? (
                                                        <Tooltip
                                                            label="Waiting for the user to set a password"
                                                            className="btn btn-ghost btn-sm action-toggle action-icon-btn"
                                                            disabled
                                                        >
                                                            <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                                                                <circle cx="12" cy="12" r="9" />
                                                                <path d="M12 7v5l3 2" />
                                                            </svg>
                                                        </Tooltip>
                                                    ) : user.is_active ? (
                                                        <Tooltip
                                                            label="Deactivate"
                                                            className="btn btn-ghost btn-sm btn-danger-text action-toggle action-icon-btn"
                                                            disabled={busyId === user.id}
                                                            onClick={() => {
                                                                setDeactivateError(null);
                                                                setDeactivateUser(user);
                                                            }}
                                                        >
                                                            <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                                                                <circle cx="12" cy="12" r="9" />
                                                                <path d="m5.6 5.6 12.8 12.8" />
                                                            </svg>
                                                        </Tooltip>
                                                    ) : (
                                                        <Tooltip
                                                            label="Reactivate"
                                                            className="btn btn-ghost btn-sm btn-success-text action-toggle action-icon-btn"
                                                            disabled={busyId === user.id}
                                                            onClick={() => {
                                                                setActivateError(null);
                                                                setActivateUser(user);
                                                            }}
                                                        >
                                                            <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                                                                <circle cx="12" cy="12" r="9" />
                                                                <path d="m8.5 12 2.5 2.5 4.5-5" />
                                                            </svg>
                                                        </Tooltip>
                                                    )}
                                                </td>
                                            </tr>
                                        );
                                    })}
                                </tbody>
                            </table>

                            {sortedUsers.length === 0 && (
                                <div className="table-empty table-empty-solid">
                                    <span className="table-empty-icon" aria-hidden="true">
                                        <svg viewBox="0 0 24 24" width="24" height="24" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round">
                                            <circle cx="11" cy="11" r="8" />
                                            <path d="M21 21l-4.35-4.35" />
                                            <path d="M11 8v6M8 11h6" />
                                        </svg>
                                    </span>
                                    <p className="table-empty-title">
                                        {allOtherUsers.length === 0 ? 'No other accounts yet' : 'No matching accounts'}
                                    </p>
                                    <p className="table-empty-sub">
                                        {allOtherUsers.length === 0
                                            ? 'Create an account to populate this list.'
                                            : 'Try adjusting your search, role or status filter.'}
                                    </p>
                                </div>
                            )}
                        </div>
                    </div>
                )}

                {!loading && !error && sortedUsers.length > 0 && (
                    <div className="pagination">
                        <button
                            type="button"
                            className="btn btn-ghost btn-sm page-btn"
                            disabled={safePage <= 1}
                            onClick={() => setPage((p) => Math.max(1, p - 1))}
                            aria-label="Previous page"
                        >
                            <svg className="page-chevron" viewBox="0 0 24 24" width="16" height="16" aria-hidden="true">
                                <path d="M15 18l-6-6 6-6" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" />
                            </svg>
                        </button>
                        <span className="page-count">{safePage}</span>
                        <button
                            type="button"
                            className="btn btn-ghost btn-sm page-btn"
                            disabled={safePage >= lastPage}
                            onClick={() => setPage((p) => Math.min(lastPage, p + 1))}
                            aria-label="Next page"
                        >
                            <svg className="page-chevron" viewBox="0 0 24 24" width="16" height="16" aria-hidden="true">
                                <path d="M9 18l6-6-6-6" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" />
                            </svg>
                        </button>
                        <span className="page-detail">{Math.min(safePage * PER_PAGE, sortedUsers.length)} of {sortedUsers.length}</span>
                    </div>
                )}
            </section>

            <section className="card padded recent-activity">
                <div className="filter-head">
                    <div>
                        <h3>Recent Activity List</h3>
                        <p className="muted">See the account changes you made recently.</p>
                    </div>
                    <div className="activity-options" ref={activityOptionsRef}>
                        <button
                            type="button"
                            className="icon-btn is-outlined"
                            onClick={() => setActivityOptionsOpen((open) => !open)}
                            aria-haspopup="menu"
                            aria-expanded={activityOptionsOpen}
                            aria-label="Activity options"
                        >
                            <svg viewBox="0 0 24 24" width="16" height="16" fill="currentColor" stroke="none" aria-hidden="true">
                                <circle cx="12" cy="5" r="1.7" />
                                <circle cx="12" cy="12" r="1.7" />
                                <circle cx="12" cy="19" r="1.7" />
                            </svg>
                        </button>
                        {activityOptionsOpen && (
                            <div className="activity-options-panel" role="menu" aria-label="Activity options">
                                <button
                                    type="button"
                                    className="activity-options-item activity-options-danger"
                                    role="menuitem"
                                    onClick={() => {
                                        setActivityOptionsOpen(false);

                                        if (activity.length === 0) {
                                            setEmptyNotice({
                                                title: 'Nothing to clear',
                                                description: 'The activity list is already empty. Create, edit or deactivate an account and its activity will show up here.',
                                            });
                                            return;
                                        }

                                        setClearError(null);
                                        setClearConfirm(true);
                                    }}
                                >
                                    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                                        <path d="M3 6h18" />
                                        <path d="M8 6V4a1 1 0 0 1 1-1h6a1 1 0 0 1 1 1v2" />
                                        <path d="M19 6l-1 14a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2L5 6" />
                                        <path d="M10 11v6" />
                                        <path d="M14 11v6" />
                                    </svg>
                                    <span>Clear activity</span>
                                </button>
                            </div>
                        )}
                    </div>
                </div>

                {activity.length === 0 ? (
                    <div className="table-empty">
                        <span className="table-empty-icon" aria-hidden="true">
                            <svg viewBox="0 0 24 24" width="24" height="24" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round">
                                <circle cx="9" cy="8" r="4" />
                                <path d="M2 21a7 7 0 0 1 14 0" />
                                <path d="M17 11h5M19.5 8.5v5" />
                            </svg>
                        </span>
                        <p className="table-empty-title">No account activity yet</p>
                        <p className="table-empty-sub">Create, edit or deactivate an account and it will show up here.</p>
                    </div>
                ) : (
                    <>
                        <div className="activity-shell">
                            <ul className="activity-list">
                                {pagedActivity.map((item) => {
                                    const tone = ACTIVITY_TONE[item.action] ?? 'neutral';
                                    return (
                                        <li key={item.id}>
                                            <button
                                                type="button"
                                                className="activity-row"
                                                onClick={() => setActivityDetail(item)}
                                                aria-label={`View details: ${activitySummary(item)}`}
                                            >
                                                <span className={`activity-icon activity-icon-${tone}`} aria-hidden="true">
                                                    {ACTIVITY_ICONS[item.action] ?? ACTIVITY_ICONS.default}
                                                </span>
                                                <div className="activity-body">
                                                    <p className="activity-desc">{activitySummary(item)}</p>
                                                    <p className="activity-meta muted">
                                                        <span className="activity-user">{item.user_name}</span>
                                                        {item.user_role && <span className="activity-role">{item.user_role}</span>}
                                                    </p>
                                                </div>
                                                <time
                                                    className="activity-time muted"
                                                    dateTime={item.created_at ?? undefined}
                                                    title={item.created_at ? new Date(item.created_at).toLocaleString() : undefined}
                                                >
                                                    {item.created_at_human ?? ''}
                                                </time>
                                            </button>
                                        </li>
                                    );
                                })}
                            </ul>
                        </div>

                        {activity.length > ACTIVITY_PER_PAGE && (
                            <div className="pagination">
                                <button
                                    type="button"
                                    className="btn btn-ghost btn-sm page-btn"
                                    disabled={activitySafePage <= 1}
                                    onClick={() => setActivityPage((p) => Math.max(1, p - 1))}
                                    aria-label="Previous page"
                                >
                                    <svg className="page-chevron" viewBox="0 0 24 24" width="16" height="16" aria-hidden="true">
                                        <path d="M15 18l-6-6 6-6" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" />
                                    </svg>
                                </button>
                                <span className="page-count">{activitySafePage}</span>
                                <button
                                    type="button"
                                    className="btn btn-ghost btn-sm page-btn"
                                    disabled={activitySafePage >= activityLastPage}
                                    onClick={() => setActivityPage((p) => Math.min(activityLastPage, p + 1))}
                                    aria-label="Next page"
                                >
                                    <svg className="page-chevron" viewBox="0 0 24 24" width="16" height="16" aria-hidden="true">
                                        <path d="M9 18l6-6-6-6" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" />
                                    </svg>
                                </button>
                                <span className="page-detail">{Math.min(activitySafePage * ACTIVITY_PER_PAGE, activity.length)} of {activity.length}</span>
                            </div>
                        )}
                    </>
                )}
            </section>
            </>
            )}

            {viewingUser && (
                <Modal
                    title="User account details"
                    titleIcon={MODAL_INFO_ICON}
                    className="modal-detail-wide"
                    noClose
                    onClose={() => setViewingUser(null)}
                >
                    <dl className="activity-detail-list detail-grid-2">
                        <div className="activity-detail-item">
                            <dt>Full name</dt>
                            <dd><strong>{viewingUser.name}</strong></dd>
                        </div>
                        <div className="activity-detail-item">
                            <dt>Username</dt>
                            <dd className="mono">{viewingUser.username}</dd>
                        </div>
                        <div className="activity-detail-item">
                            <dt>Email</dt>
                            <dd>{viewingUser.email}</dd>
                        </div>
                        <div className="activity-detail-item">
                            <dt>Role</dt>
                            <dd>{viewingUser.role === 'admin' ? 'Store Admin' : 'Cashier'}</dd>
                        </div>
                        <div className="activity-detail-item">
                            <dt>Status</dt>
                            <dd>{userStatus(viewingUser)}</dd>
                        </div>
                        <div className="activity-detail-item">
                            <dt>Default password</dt>
                            <dd className="mono">
                                {viewingUser.default_password_hint || '••••••••••••'}
                            </dd>
                        </div>
                        <div className="activity-detail-item">
                            <dt>Created</dt>
                            <dd>
                                {viewingUser.created_at_formatted ?? viewingUser.created_at ?? '—'}
                                {viewingUser.created_at_formatted && viewingUser.created_at && (
                                    <span className="muted"> ({viewingUser.created_at})</span>
                                )}
                            </dd>
                        </div>
                        <div className="activity-detail-item">
                            <dt>Last updated</dt>
                            <dd>
                                {viewingUser.updated_at_formatted ?? viewingUser.updated_at ?? '—'}
                                {viewingUser.updated_at_formatted && viewingUser.updated_at && (
                                    <span className="muted"> ({viewingUser.updated_at})</span>
                                )}
                            </dd>
                        </div>
                    </dl>
                    <div className="modal-actions modal-actions-center">
                        <button type="button" className="btn btn-ghost" onClick={() => setViewingUser(null)}>
                            Close
                        </button>
                    </div>
                </Modal>
            )}

            {addOpen && (
                <Modal
                    title="Create account"
                    className="modal-user-create"
                    noClose
                    onClose={() => {
                        // Keep the form open while a nested dialog is up,
                        // otherwise one Escape press would close both dialogs.
                        if (!createErrorOpen && !createStrengthConfirm) {
                            closeCreateModal();
                        }
                    }}
                >
                    <form className="form" onSubmit={confirmBefore({ tone: 'info', title: 'Create this account?', description: 'A new user account will be created.', confirmLabel: 'Create account' }, handleCreate)}>
                        <div className="field-row">
                            <label className="field">
                                <span className="field-label">
                                    Full name
                                    <InfoTip text="Letters and spaces only. Shown in activity logs and across the app." />*
                                </span>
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
                                        value={createForm.name}
                                        onChange={createSet('name')}
                                        autoFocus
                                    />
                                </div>
                            </label>
                            <label className="field">
                                <span className="field-label">
                                    Username
                                    <InfoTip text="Used to sign in. Letters and numbers only, at least 3 characters." />*
                                </span>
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
                                        placeholder="e.g. jdelacruz123"
                                        value={createForm.username}
                                        onChange={createSet('username')}
                                    />
                                </div>
                            </label>
                        </div>
                        <div className="field-row">
                            <label className="field">
                                <span className="field-label">
                                    Email
                                    <InfoTip text="Use a unique Gmail address ending in @gmail.com." />*
                                </span>
                                <div className="input-prefix-wrap has-icon">
                                    <span className="input-prefix input-prefix-icon" aria-hidden="true">
                                        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                                            <rect x="2" y="4" width="20" height="16" rx="2" />
                                            <path d="m22 7-8.97 5.7a1.94 1.94 0 0 1-2.06 0L2 7" />
                                        </svg>
                                    </span>
                                    <input
                                        type="email"
                                        required
                                        maxLength={255}
                                        pattern="[^@\s]+@[Gg][Mm][Aa][Ii][Ll]\.com"
                                        title="Please use a Gmail address ending in @gmail.com."
                                        placeholder="e.g. jdelacruz123@gmail.com"
                                        value={createForm.email}
                                        onChange={createSet('email')}
                                    />
                                </div>
                            </label>
                            <label className="field">
                                <span className="field-label">
                                    Role
                                    <InfoTip text="Admin manages stock and accounts. Cashier can only sell at the POS." />*
                                </span>
                                <select className="input" value={createForm.role} onChange={createSet('role')}>
                                    {roles.map((role) => (
                                        <option key={role} value={role}>{role}</option>
                                    ))}
                                </select>
                            </label>
                        </div>
                        <div className="field field-password-fixed">
                            <span className="field-label">
                                Default password
                                <InfoTip text="Click 'Generate strong password' to create a 12-character password (8–30 chars with uppercase, lowercase, number, and special symbol). Only the first 4 characters are shown here; the full password is emailed to the user and can be changed anytime." />
                                <span className="text-danger">*</span>
                            </span>
                            <input
                                type="text"
                                readOnly
                                disabled
                                className="mono"
                                placeholder="••••••••••••"
                                value={maskGeneratedPassword(createForm.password)}
                            />
                            <div key={genAnimKey} className="pw-meter-row" aria-live="polite">
                                <div className="pw-meter" aria-hidden="true">
                                    {[0, 1, 2].map((idx) => (
                                        <span
                                            key={idx}
                                            className={`pw-meter-seg${createForm.password ? ' is-crawling' : ''}`}
                                            style={createForm.password ? { '--crawl-delay': `${idx * 200}ms` } : undefined}
                                        />
                                    ))}
                                </div>
                                {createForm.password && (() => {
                                    const { rules, isValid } = evaluatePasswordRequirements(createForm.password);
                                    const met = rules.filter((r) => r.met).length;
                                    const label = isValid ? 'Strong' : met >= 3 ? 'Fair' : 'Weak';
                                    const tone = isValid ? 'is-strong' : met >= 3 ? 'is-fair' : 'is-weak';
                                    return (
                                        <span className={`pw-meter-label ${tone} is-crawling-label`}>
                                            {label}
                                        </span>
                                    );
                                })()}
                            </div>
                            <button
                                type="button"
                                className="pw-gen-link"
                                style={{ alignSelf: 'flex-start' }}
                                disabled={creating}
                                onClick={handleGeneratePassword}
                            >
                                Generate strong password
                            </button>
                        </div>

                        <div className="modal-actions modal-actions-center">
                            <button type="button" className="btn btn-ghost" onClick={closeCreateModal}>Cancel</button>
                            <button type="submit" className="btn btn-primary" disabled={creating}>
                                {creating ? 'Creating…' : 'Create account'}
                            </button>
                        </div>
                    </form>
                </Modal>
            )}

            {addOpen && createErrorOpen && (
                <MessageDialog
                    tone="danger"
                    title="Couldn't create account"
                    description="Please fix the following and try again."
                    messages={createErrorMessages}
                    onClose={closeCreateError}
                />
            )}

            {editUser && editForm && (
                <Modal
                    title="Edit Account"
                    titleIcon={MODAL_INFO_ICON}
                    className="modal-user-form"
                    loading={editing}
                    onClose={() => {
                        if (!editing) {
                            setEditUser(null);
                        }
                    }}
                >
                    <form className="form" onSubmit={confirmBefore({ tone: 'warning', title: 'Save account changes?', description: 'The account details will be updated.', confirmLabel: 'Save changes' }, handleEdit)}>
                        <label className="field">
                            <span className="field-label">Full name *</span>
                            <div className="input-prefix-wrap has-icon">
                                <span className="input-prefix input-prefix-icon" aria-hidden="true">
                                    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                                        <circle cx="12" cy="8" r="4" />
                                        <path d="M4 21a8 8 0 0 1 16 0" />
                                    </svg>
                                </span>
                                <input type="text" required maxLength={100} value={editForm.name} onChange={editSet('name')} />
                            </div>
                        </label>
                        <div className="field-row">
                            <label className="field">
                                <span className="field-label">Username *</span>
                                <div className="input-prefix-wrap has-icon">
                                    <span className="input-prefix input-prefix-icon" aria-hidden="true">
                                        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                                            <circle cx="12" cy="8" r="4" />
                                            <path d="M4 21a8 8 0 0 1 16 0" />
                                        </svg>
                                    </span>
                                    <input type="text" required minLength={3} pattern="[A-Za-z0-9]+" value={editForm.username} onChange={editSet('username')} />
                                </div>
                            </label>
                            <label className="field">
                                <span className="field-label">Role *</span>
                                <select
                                    className="input"
                                    value={editForm.role}
                                    onChange={editSet('role')}
                                    disabled={me?.id === editUser.id}
                                    title={me?.id === editUser.id ? 'You cannot change your own role.' : undefined}
                                >
                                    {roles.map((role) => (
                                        <option key={role} value={role}>{role}</option>
                                    ))}
                                </select>
                            </label>
                        </div>
                        <label className="field">
                            <span className="field-label">Email *</span>
                            <div className="input-prefix-wrap has-icon">
                                <span className="input-prefix input-prefix-icon" aria-hidden="true">
                                    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                                        <rect x="2" y="4" width="20" height="16" rx="2" />
                                        <path d="m22 7-8.97 5.7a1.94 1.94 0 0 1-2.06 0L2 7" />
                                    </svg>
                                </span>
                                <input
                                    className="is-readonly"
                                    type="email"
                                    maxLength={255}
                                    value={editForm.email}
                                    readOnly
                                    title="Email addresses cannot be changed."
                                />
                            </div>
                        </label>

                        <div className="modal-actions">
                            <button type="button" className="btn btn-ghost" onClick={() => setEditUser(null)} disabled={editing}>Cancel</button>
                            <button type="submit" className="btn btn-primary" disabled={editing}>
                                {editing ? 'Saving…' : 'Save changes'}
                            </button>
                        </div>
                    </form>
                </Modal>
            )}

            {activityDetail && (
                <Modal
                    title={(
                        <span className="activity-detail-title">
                            <span className="activity-detail-infoicon" aria-hidden="true">
                                <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                                    <circle cx="12" cy="12" r="9" />
                                    <path d="M12 11v5M12 8h.01" />
                                </svg>
                            </span>
                            Activity details
                        </span>
                    )}
                    className="modal-activity"
                    noClose
                    onClose={() => setActivityDetail(null)}
                >
                    <dl className="activity-detail-list">
                        <div className="activity-detail-item">
                            <dt>Action</dt>
                            <dd>{ACTIVITY_VERB[activityDetail.action] ?? activityDetail.action}</dd>
                        </div>
                        <div className="activity-detail-item">
                            <dt>By</dt>
                            <dd>
                                {activityDetail.user_name}
                                {activityDetail.user_role && <span className="activity-role">{activityDetail.user_role}</span>}
                            </dd>
                        </div>
                        <div className="activity-detail-item">
                            <dt>When</dt>
                            <dd>
                                {activityDetail.created_at
                                    ? new Date(activityDetail.created_at).toLocaleString()
                                    : activityDetail.created_at_human}
                            </dd>
                        </div>
                        {activityDetail.subject_name && (
                            <div className="activity-detail-item">
                                <dt>Account</dt>
                                <dd>{activityDetail.subject_name}</dd>
                            </div>
                        )}
                        {activityChanges(activityDetail).length > 0 && (
                            <div className="activity-detail-item">
                                <dt>Changes made</dt>
                                <dd>
                                    <ul className="activity-detail-changes">
                                        {activityChanges(activityDetail).map((text, index) => (
                                            <li key={`${text}-${index}`}>{text}</li>
                                        ))}
                                    </ul>
                                </dd>
                            </div>
                        )}
                    </dl>

                    <div className="modal-actions modal-actions-center">
                        <button type="button" className="btn btn-ghost" onClick={() => setActivityDetail(null)}>Close</button>
                    </div>
                </Modal>
            )}

            {activateUser && (
                <ConfirmDialog
                    tone="info"
                    title={<>Reactivate <strong>{activateUser.name}</strong>?</>}
                    description="This reactivates the account so it can sign in again."
                    confirmLabel="Reactivate"
                    loadingLabel="Reactivating…"
                    loading={busyId === activateUser?.id}
                    error={activateError}
                    onConfirm={handleActivateConfirm}
                    onCancel={() => {
                        if (busyId !== activateUser?.id) {
                            setActivateUser(null);
                            setActivateError(null);
                        }
                    }}
                />
            )}

            {deactivateUser && (
                <ConfirmDialog
                    tone="danger"
                    title={<>Deactivate <strong>{deactivateUser.name}</strong>?</>}
                    description="This deactivates the account so it can no longer sign in. Its history is preserved and the account can be reactivated at any time."
                    confirmLabel="Deactivate"
                    loadingLabel="Deactivating…"
                    loading={busyId === deactivateUser?.id}
                    error={deactivateError}
                    onConfirm={handleDeactivateConfirm}
                    onCancel={() => {
                        if (busyId !== deactivateUser?.id) {
                            setDeactivateUser(null);
                            setDeactivateError(null);
                        }
                    }}
                />
            )}

            {emptyNotice && (
                <MessageDialog
                    tone="info"
                    title={emptyNotice.title}
                    description={emptyNotice.description}
                    onClose={() => setEmptyNotice(null)}
                />
            )}

            {deleteAllConfirm && (
                <ConfirmDialog
                    tone="danger"
                    title="Delete all users?"
                    description={`This permanently deletes all ${allOtherUsers.length} other user account(s). Your currently signed-in account and any accounts linked to transaction history are kept. This action cannot be undone.`}
                    confirmLabel="Delete all"
                    loadingLabel="Deleting…"
                    loading={deletingAll}
                    error={deleteAllError}
                    onConfirm={handleDeleteAllConfirm}
                    onCancel={() => {
                        if (!deletingAll) {
                            setDeleteAllConfirm(false);
                            setDeleteAllError(null);
                        }
                    }}
                />
            )}

            {clearConfirm && (
                <ConfirmDialog
                    tone="danger"
                    title="Clear activity list?"
                    description="This permanently deletes the account activity history from the activity log. The accounts themselves are not affected. This action cannot be undone."
                    confirmLabel="Clear"
                    loadingLabel="Clearing…"
                    loading={clearing}
                    error={clearError}
                    onConfirm={handleClearActivity}
                    onCancel={() => {
                        if (!clearing) {
                            setClearConfirm(false);
                            setClearError(null);
                        }
                    }}
                />
            )}

            <SampleDataModal
                open={seedModalOpen}
                catalogKey="users"
                loading={seeding}
                error={seedError}
                onConfirm={handleSeedUsers}
                onCancel={() => {
                    if (!seeding) {
                        setSeedModalOpen(false);
                        setSeedError(null);
                    }
                }}
            />

            {editError && (
                <MessageDialog
                    tone="danger"
                    title="Cannot update account"
                    description={editError}
                    onClose={() => setEditError(null)}
                />
            )}

            <CapacityThresholdDialog
                level={capacityPrompt?.level}
                label="Users"
                count={capacityPrompt?.count ?? users.length}
                onClose={() => setCapacityPrompt(null)}
                onOpenCleanup={() => setCapacityCleanupOpen(true)}
            />

            <CapacityCleanupModal
                open={capacityCleanupOpen}
                module="users"
                label="Users"
                count={users.length}
                listedCount={users.length}
                onClose={() => setCapacityCleanupOpen(false)}
                onCleaned={async (res) => {
                    if (res?.status?.current != null) {
                        setCapacityCount(res.status.current);
                    }
                    await refresh();
                }}
            />
        </div>
    );
}
