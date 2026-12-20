import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import * as XLSX from 'xlsx';
import { usePageLoadbar } from '../../components/PageLoadbar.jsx';
import Modal, { MODAL_INFO_ICON } from '../../components/Modal.jsx';
import InfoTip from '../../components/InfoTip.jsx';
import ConfirmDialog from '../../components/ConfirmDialog.jsx';
import Alert, { Toast } from '../../components/Feedback.jsx';
import SuccessDialog from '../../components/SuccessDialog.jsx';
import MessageDialog from '../../components/MessageDialog.jsx';
import SampleDataModal from '../../components/SampleDataModal.jsx';
import DevOnly from '../../components/DevOnly.jsx';
import { del, get, post, put, validationMessages } from '../../lib/api.js';
import { formatDate } from '../../lib/format.js';

const PER_PAGE = 6;

// Recent Activity: action → colour tone + short verb, mirroring Products.
const ACTIVITY_TONE = {
    backup_created: 'ok',
    backup_downloaded: 'ok',
    backup_deleted: 'danger',
};

const ACTIVITY_VERB = {
    backup_created: 'Created backup',
    backup_downloaded: 'Downloaded backup',
    backup_deleted: 'Deleted backup',
};

const ACTIVITY_ICONS = {
    backup_created: (
        <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
            <ellipse cx="12" cy="5" rx="8" ry="3" />
            <path d="M4 5v14c0 1.7 3.6 3 8 3s8-1.3 8-3V5" />
            <path d="M4 12c0 1.7 3.6 3 8 3s8-1.3 8-3" />
        </svg>
    ),
    backup_downloaded: (
        <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
            <path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4" />
            <path d="M7 10l5 5 5-5" />
            <path d="M12 15V3" />
        </svg>
    ),
    backup_deleted: (
        <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
            <path d="M3 6h18" />
            <path d="M8 6V4a1 1 0 0 1 1-1h6a1 1 0 0 1 1 1v2" />
            <path d="M19 6l-1 14a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2L5 6" />
            <path d="M10 11v6M14 11v6" />
        </svg>
    ),
    default: (
        <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
            <circle cx="12" cy="12" r="9" />
            <path d="M12 8h.01M11 12h1v4h1" />
        </svg>
    ),
};

function stripJsonExt(name) {
    return String(name ?? '').replace(/\.json\b/gi, '');
}

const BACKUP_CODE_CHARS = 'abcdefghjkmnpqrstuvwxyz23456789';

function stableFiveCharCode(seed) {
    let hash = 2166136261;
    const str = String(seed || '');
    for (let i = 0; i < str.length; i += 1) {
        hash ^= str.charCodeAt(i);
        hash = Math.imul(hash, 16777619);
    }
    let out = '';
    let n = hash >>> 0;
    for (let i = 0; i < 5; i += 1) {
        out += BACKUP_CODE_CHARS[n % BACKUP_CODE_CHARS.length];
        n = Math.floor(n / BACKUP_CODE_CHARS.length) || ((hash >>> (i + 3)) + i * 7);
    }
    return out;
}

function formatBackupDisplayName(name) {
    const clean = stripJsonExt(name).replace(/\.xlsx$/i, '');
    const match = clean.match(/^smart-stock-backup-(?:(stock-inventory|products|categories|suppliers|transactions|order-suggestions|users|audit-logs)-)?(\d{4})(\d{2})(\d{2})-(\d{6})(?:-([A-Z0-9]{5}))?$/i);
    if (!match) return clean;
    const [, mod, y, m, d, , existingCode] = match;
    const code = (existingCode || stableFiveCharCode(clean)).toLowerCase();
    return mod
        ? `smart-stock-backup-${mod.toLowerCase()}-${y}-${m}-${d}-${code}`
        : `smart-stock-backup-${y}-${m}-${d}-${code}`;
}

function downloadDumpAsExcel(dump, baseName) {
    const tables = dump?.tables ?? {};
    const workbook = XLSX.utils.book_new();
    const tableNames = Object.keys(tables);

    if (tableNames.length === 0) {
        const sheet = XLSX.utils.json_to_sheet([{ Notice: 'No records in this backup.' }]);
        XLSX.utils.book_append_sheet(workbook, sheet, 'Backup');
    } else {
        tableNames.forEach((tableName) => {
            const rows = Array.isArray(tables[tableName]) ? tables[tableName] : [];
            const sheetRows = rows.length > 0 ? rows : [{ Info: `No records in ${tableName}` }];
            const sheet = XLSX.utils.json_to_sheet(sheetRows);
            XLSX.utils.book_append_sheet(workbook, sheet, tableName.slice(0, 31) || 'Sheet');
        });
    }

    const fileName = `${formatBackupDisplayName(baseName || 'smart-stock-backup')}.xlsx`;
    XLSX.writeFile(workbook, fileName);
}

// One-line row summary, e.g. "Created backup smart-stock-backup-...".
function activitySummary(item) {
    const verb = ACTIVITY_VERB[item.action];
    if (verb && item.subject_name) {
        return `${verb} ${stripJsonExt(item.subject_name)}`;
    }
    return stripJsonExt(item.description ?? 'Backup activity');
}

// The "changes made" lines for the detail popup.
function activityChanges(item) {
    const explicit = item?.meta?.changes;
    if (Array.isArray(explicit) && explicit.length > 0) {
        return explicit.map((change) => stripJsonExt(change.text ?? String(change)));
    }

    const meta = item?.meta ?? {};
    const lines = [];

    switch (item?.action) {
        case 'backup_created':
            if (meta.filename) lines.push(`File ${stripJsonExt(meta.filename)}`);
            if (meta.keep != null) lines.push(`Keep the newest ${meta.keep} backups`);
            lines.push('Stored in the database and on the server');
            break;
        case 'backup_downloaded':
            if (meta.filename) lines.push(`File ${stripJsonExt(meta.filename)}`);
            lines.push('JSON database dump');
            break;
        case 'backup_deleted':
            if (meta.filename) lines.push(`File ${stripJsonExt(meta.filename)}`);
            lines.push('Removed from the database and server storage');
            break;
        default:
            break;
    }

    return lines;
}

// Label for the detail-popup change list — matches the action performed.
function activityChangesLabel(action) {
    if (action === 'backup_created') return 'Back up made';
    if (action === 'backup_downloaded') return 'Download made';
    return 'Changes made';
}

export default function Backups() {
    const [data, setData] = useState(null);
    const [loading, setLoading] = useState(true);
    usePageLoadbar(loading);
    const [error, setError] = useState(null);
    const [success, setSuccess] = useState(null);
    const [downloading, setDownloading] = useState(null);
    const [downloadConfirm, setDownloadConfirm] = useState(null);
    const [downloadError, setDownloadError] = useState(null);
    const [deleting, setDeleting] = useState(null);
    const [deleteConfirm, setDeleteConfirm] = useState(null);
    const [deleteError, setDeleteError] = useState(null);
    const [sortBy, setSortBy] = useState(null);
    const [sortDir, setSortDir] = useState(null);
    const [page, setPage] = useState(1);

    // Recent Activity List state.
    const [activity, setActivity] = useState([]);
    const [activityDetail, setActivityDetail] = useState(null);
    const [activityPage, setActivityPage] = useState(1);
    const [activityOptionsOpen, setActivityOptionsOpen] = useState(false);
    const activityOptionsRef = useRef(null);

    // Backup Files kebab (seed sample data / delete all) state.
    const [filesOptionsOpen, setFilesOptionsOpen] = useState(false);
    const filesOptionsRef = useRef(null);
    const [seeding, setSeeding] = useState(false);
    const [seedModalOpen, setSeedModalOpen] = useState(false);
    const [seedError, setSeedError] = useState(null);
    const [deleteAllConfirm, setDeleteAllConfirm] = useState(false);
    const [deletingAll, setDeletingAll] = useState(false);
    const [deleteAllError, setDeleteAllError] = useState(null);

    // Info popup when a clear/delete-all action fires on an already-empty list.
    const [emptyNotice, setEmptyNotice] = useState(null);
    const [clearConfirm, setClearConfirm] = useState(false);
    const [clearing, setClearing] = useState(false);
    const [clearError, setClearError] = useState(null);
    const [toast, setToast] = useState(null);
    const ACTIVITY_PER_PAGE = 3;

    // Unified Backup modal (Step 1: 2 clickable stat cards -> Step 2: selected form + Back button).
    const [backupModalOpen, setBackupModalOpen] = useState(false);
    const [backupModeView, setBackupModeView] = useState(null); // null | 'automatic' | 'manual'
    const [backupModule, setBackupModule] = useState('all');
    const [backupRange, setBackupRange] = useState('all');
    const [backupFrom, setBackupFrom] = useState('');
    const [backupTo, setBackupTo] = useState('');
    const [runningBackup, setRunningBackup] = useState(false);
    const [savingSchedule, setSavingSchedule] = useState(false);
    const [backupModalError, setBackupModalError] = useState(null);
    const [scheduleDraft, setScheduleDraft] = useState({
        enabled: true,
        frequency: 'daily',
        interval_days: 1,
        time: '05:00',
        module: 'all',
    });

    function openBackupModal() {
        const cfg = data?.schedule_config;
        setScheduleDraft({
            enabled: cfg ? Boolean(cfg.enabled) : true,
            frequency: cfg?.frequency ?? 'daily',
            interval_days: Number(cfg?.interval_days ?? 1) || 1,
            time: cfg?.time ?? '05:00',
            module: cfg?.module ?? 'all',
        });
        setBackupModeView(null);
        setBackupModule('all');
        setBackupRange('all');
        setBackupFrom('');
        setBackupTo('');
        setBackupModalError(null);
        setBackupModalOpen(true);
    }

    async function handleRunManualBackup(event) {
        event.preventDefault();
        if (backupRange === 'custom') {
            if (!backupFrom || !backupTo) {
                setBackupModalError('Please choose both From date and To date for a custom backup range.');
                return;
            }
            if (backupTo < backupFrom) {
                setBackupModalError('To date must be on or after From date.');
                return;
            }
        }

        setRunningBackup(true);
        setBackupModalError(null);
        try {
            const payload = { range: backupRange, module: backupModule };
            if (backupRange === 'custom') {
                payload.from = backupFrom;
                payload.to = backupTo;
            }
            const res = await post('/api/backups/run', payload);
            setBackupModalOpen(false);
            setToast({ tone: 'success', text: res?.message || 'Backup created successfully.' });
            refresh();
        } catch (err) {
            setBackupModalError(validationMessages(err)[0] ?? err.message ?? 'Could not run backup right now.');
        } finally {
            setRunningBackup(false);
        }
    }

    async function handleSaveSchedule(event) {
        event.preventDefault();
        setSavingSchedule(true);
        setBackupModalError(null);
        try {
            const res = await put('/api/backups/schedule', {
                enabled: Boolean(scheduleDraft.enabled),
                frequency: scheduleDraft.frequency,
                interval_days: scheduleDraft.frequency === 'custom_days'
                    ? Math.max(1, Math.min(30, Number(scheduleDraft.interval_days) || 1))
                    : 1,
                time: scheduleDraft.time || '05:00',
                module: scheduleDraft.module || 'all',
            });
            window.dispatchEvent(new CustomEvent('smartstock:backup-schedule-updated'));
            setBackupModalOpen(false);
            setToast({ tone: 'success', text: res?.message || 'Automatic backup schedule updated.' });
            refresh();
        } catch (err) {
            setBackupModalError(validationMessages(err)[0] ?? err.message ?? 'Could not save backup schedule.');
        } finally {
            setSavingSchedule(false);
        }
    }

    const load = useCallback(async (silent = false) => {
        if (!silent) {
            setLoading(true);
        }
        setError(null);

        try {
            const [payload, feed] = await Promise.all([
                get('/api/backups'),
                // Backups page owns its slice of the audit feed.
                get('/api/activity/recent', {
                    limit: 12,
                    actions: 'backup_created,backup_deleted,backup_downloaded',
                }).catch(() => null),
            ]);

            setData(payload);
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
        const onScheduleUpdated = () => refresh();
        window.addEventListener('smartstock:backup-schedule-updated', onScheduleUpdated);
        return () => window.removeEventListener('smartstock:backup-schedule-updated', onScheduleUpdated);
    }, [refresh]);

    // While Automatic Backup is enabled, poll every 20s so a scheduled Manila
    // backup fires automatically as soon as the clock hits the configured time
    // without requiring a manual page reload.
    useEffect(() => {
        if (!data?.schedule_config?.enabled) return undefined;
        const id = window.setInterval(() => {
            get('/api/backups')
                .then((next) => {
                    if (next && Array.isArray(next.backups)) {
                        setData((prev) => {
                            const prevTop = prev?.backups?.[0]?.name;
                            const nextTop = next.backups?.[0]?.name;
                            if (prev && (prev.count !== next.count || prevTop !== nextTop)) {
                                refresh();
                            }
                            return next;
                        });
                    }
                })
                .catch(() => {});
        }, 20000);
        return () => window.clearInterval(id);
    }, [data?.schedule_config?.enabled, refresh]);

    // Options dropdowns (kebabs) on the Backup Files and Recent Activity card
    // headers: close on outside click and Escape, same behaviour as the other
    // admin pages.
    useEffect(() => {
        if (!activityOptionsOpen && !filesOptionsOpen) {
            return undefined;
        }

        const onDown = (event) => {
            if (activityOptionsRef.current && !activityOptionsRef.current.contains(event.target)) {
                setActivityOptionsOpen(false);
            }
            if (filesOptionsRef.current && !filesOptionsRef.current.contains(event.target)) {
                setFilesOptionsOpen(false);
            }
        };

        const onKey = (event) => {
            if (event.key === 'Escape') {
                setActivityOptionsOpen(false);
                setFilesOptionsOpen(false);
            }
        };

        document.addEventListener('mousedown', onDown);
        document.addEventListener('keydown', onKey);

        return () => {
            document.removeEventListener('mousedown', onDown);
            document.removeEventListener('keydown', onKey);
        };
    }, [activityOptionsOpen, filesOptionsOpen]);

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

    // Reset to the first page whenever the sort changes (mirrors Stock Inventory).
    useEffect(() => {
        setPage(1);
    }, [sortBy, sortDir]);

    const sortedBackups = useMemo(() => {
        const rows = data?.backups ?? [];
        if (!sortBy) {
            return rows;
        }

        const dir = sortDir === 'asc' ? 1 : -1;
        return [...rows].sort((a, b) => {
            // Numeric comparison for file size
            if (sortBy === 'size') {
                return (Number(a.size_bytes ?? 0) - Number(b.size_bytes ?? 0)) * dir;
            }

            // Date comparison for created date
            if (sortBy === 'created') {
                return (new Date(a.modified ?? 0).getTime() - new Date(b.modified ?? 0).getTime()) * dir;
            }

            // String comparison for file name and type
            const av = String(a[sortBy] ?? '').toLowerCase();
            const bv = String(b[sortBy] ?? '').toLowerCase();
            if (av < bv) return -1 * dir;
            if (av > bv) return 1 * dir;
            return 0;
        });
    }, [data, sortBy, sortDir]);

    const lastPage = Math.max(1, Math.ceil(sortedBackups.length / PER_PAGE));
    const safePage = Math.min(page, lastPage);
    const pagedBackups = useMemo(
        () => sortedBackups.slice((safePage - 1) * PER_PAGE, safePage * PER_PAGE),
        [sortedBackups, safePage]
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

    // Delete asks through the reusable ConfirmDialog (never the browser's
    // native confirm), mirroring the Clear-activity flow below.
    function openDeleteConfirm(file) {
        setSuccess(null);
        setDeleteError(null);
        setDeleteConfirm(file);
    }

    async function handleDeleteConfirm() {
        const file = deleteConfirm;
        setDeleting(file);
        setDeleteError(null);

        try {
            const response = await del(`/api/backups/${file}`);

            setDeleteConfirm(null);
            setToast({ tone: 'success', text: response?.message ?? 'Backup deleted successfully.' });
            await refresh();
        } catch (err) {
            setDeleteError(validationMessages(err)[0] ?? err.message ?? 'Could not delete the backup.');
        } finally {
            setDeleting(null);
        }
    }

    async function handleClearActivity() {
        setClearing(true);
        setClearError(null);

        try {
            const response = await del('/api/activity/recent?actions=backup_created,backup_deleted,backup_downloaded');

            setClearConfirm(false);
            setActivity([]);
            setActivityPage(1);
            setToast({ tone: 'success', text: response?.message ?? 'Activity list cleared.' });
        } catch (err) {
            setClearError(validationMessages(err)[0] ?? err.message ?? 'Could not clear the activity list.');
        } finally {
            setClearing(false);
        }
    }

    // Download asks through the ConfirmDialog first (same convention as the
    // Delete flow), then streams the file with a success toast + a silent
    // refresh of the Recent Activity feed so the download row appears
    // immediately — no page reload, no skeleton phase, no scroll jump.
    function openDownloadConfirm(file) {
        setDownloadError(null);
        setDownloadConfirm(file);
    }

    async function handleDownloadConfirm() {
        const file = downloadConfirm;
        setDownloading(file);
        setDownloadError(null);

        try {
            const dump = await get(`/api/backups/download/${file}`);
            downloadDumpAsExcel(dump, file);

            setDownloadConfirm(null);
            setToast({ tone: 'success', text: 'Backup downloaded as Excel (.xlsx).' });

            const feed = await get('/api/activity/recent', {
                limit: 12,
                actions: 'backup_created,backup_deleted,backup_downloaded',
            }).catch(() => null);

            if (Array.isArray(feed)) {
                setActivity(feed);
                setActivityPage(1);
            }
        } catch (err) {
            setDownloadError(validationMessages(err)[0] ?? err.message ?? 'Could not download the backup.');
        } finally {
            setDownloading(null);
        }
    }

    // Backup Files kebab action 1: add selected sample backup rows.
    async function handleSeed(indices) {
        if (seeding) return;
        setSeeding(true);
        setSeedError(null);

        try {
            const response = await post('/api/backups/seed', { indices });
            setSeedModalOpen(false);
            setToast({ tone: 'success', text: response?.message ?? 'Sample backups added.' });
            await refresh();
        } catch (err) {
            setSeedError(validationMessages(err)[0] ?? err.message ?? 'Could not add the sample backups.');
        } finally {
            setSeeding(false);
        }
    }

    // Backup Files kebab action 2: delete every backup in the list
    // (danger ConfirmDialog first).
    async function handleDeleteAllConfirm() {
        if (deletingAll) return;
        setDeletingAll(true);
        setDeleteAllError(null);

        try {
            const response = await del('/api/backups');

            setDeleteAllConfirm(false);
            setToast({ tone: 'success', text: response?.message ?? 'All backups deleted.' });
            await refresh();
        } catch (err) {
            setDeleteAllError(validationMessages(err)[0] ?? err.message ?? 'Could not delete the backups.');
        } finally {
            setDeletingAll(false);
        }
    }

    return (
        <div className="page">
            <section className="page-hero">
                <header className="page-head">
                    <div>
                        <h2>Backups</h2>
                        <p>Manage database backups stored on the server.</p>
                    </div>
                </header>
            </section>

            {error && <Alert tone="error" onClose={() => setError(null)}>{error}</Alert>}
            {toast && <Toast tone={toast.tone} onClose={() => setToast(null)}>{toast.text}</Toast>}

            {loading ? (
                /* Loading phase: the hero above stays put (its loadbar is the
                   progress UI) while these sections paint skeletons mirroring
                   the real page — no spinners anywhere. */
                <div className="page-loading-phase" aria-busy="true" aria-live="polite">
                    {/* Automatic Backup panel */}
                    <section className="card panel panel-add">
                        <div className="panel-head">
                            <div>
                                <span className="skeleton skeleton-lg" style={{ marginBottom: 8 }} />
                                <span className="skeleton skeleton-line skeleton-sm" />
                            </div>
                        </div>
                    </section>

                    {/* Backup Files table + pagination */}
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
                                        {[0, 1, 2, 3, 4].map((i) => (
                                            <th key={i} className={i >= 2 ? 'text-right' : undefined}>
                                                <span className="skeleton skeleton-line skeleton-sm" style={{ width: '70%' }} />
                                            </th>
                                        ))}
                                    </tr>
                                </thead>
                                <tbody>
                                    {[0, 1, 2, 3, 4, 5].map((r) => (
                                        <tr key={r}>
                                            {[0, 1, 2, 3, 4].map((c) => (
                                                <td key={c} className={c >= 2 ? 'text-right' : undefined}>
                                                    <span className="skeleton skeleton-line" style={{ width: c === 4 ? '62%' : '85%' }} />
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
                        <h3>Database Backup</h3>
                        <p className="muted">Run a manual backup or manage your automatic schedule.</p>
                    </div>
                    <button
                        type="button"
                        className="btn btn-primary"
                        onClick={openBackupModal}
                    >
                        Run Backup
                    </button>
                </header>
            </section>

            <section className="card padded">
                <div className="filter-head">
                    <div>
                        <h3>Backup Files</h3>
                        <p className="muted">Every database dump stored on the server, ordered by creation date.</p>
                    </div>
                    <div className="activity-options" ref={filesOptionsRef}>
                        <button
                            type="button"
                            className="icon-btn is-outlined"
                            onClick={() => setFilesOptionsOpen((open) => !open)}
                            aria-haspopup="menu"
                            aria-expanded={filesOptionsOpen}
                            aria-label="Backup options"
                        >
                            <svg viewBox="0 0 24 24" width="16" height="16" fill="currentColor" stroke="none" aria-hidden="true">
                                <circle cx="12" cy="5" r="1.7" />
                                <circle cx="12" cy="12" r="1.7" />
                                <circle cx="12" cy="19" r="1.7" />
                            </svg>
                        </button>
                        {filesOptionsOpen && (
                            <div className="activity-options-panel" role="menu" aria-label="Backup options">
                                <DevOnly>
                                <button
                                    type="button"
                                    className="activity-options-item"
                                    role="menuitem"
                                    disabled={seeding || deletingAll}
                                    onClick={() => {
                                        setFilesOptionsOpen(false);
                                        setSeedError(null);
                                        setSeedModalOpen(true);
                                    }}
                                >
                                    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                                        <ellipse cx="12" cy="5" rx="8" ry="3" />
                                        <path d="M4 5v14c0 1.7 3.6 3 8 3s8-1.3 8-3V5" />
                                        <path d="M12 12v7" />
                                        <path d="M9 16l3 3 3-3" />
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
                                        setFilesOptionsOpen(false);

                                        if (sortedBackups.length === 0) {
                                            setEmptyNotice({
                                                title: 'No backups to delete',
                                                description: 'The backup list is already empty. Run a backup first.',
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
                                    <span>Delete all backups</span>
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
                                        <th
                                            className="sort-header"
                                            onClick={() => toggleSort('name')}
                                        >
                                            File Name
                                            <span className={`sort-indicator${sortBy === 'name' ? ' is-active' : ''}`} aria-hidden="true">
                                                {sortBy === 'name' && sortDir === 'desc' ? '▼' : '▲'}
                                            </span>
                                        </th>
                                        <th
                                            className="sort-header"
                                            onClick={() => toggleSort('backup_type')}
                                        >
                                            Backup Type
                                            <span className={`sort-indicator${sortBy === 'backup_type' ? ' is-active' : ''}`} aria-hidden="true">
                                                {sortBy === 'backup_type' && sortDir === 'desc' ? '▼' : '▲'}
                                            </span>
                                        </th>
                                        <th
                                            className="sort-header"
                                            onClick={() => toggleSort('type')}
                                        >
                                            File Type
                                            <span className={`sort-indicator${sortBy === 'type' ? ' is-active' : ''}`} aria-hidden="true">
                                                {sortBy === 'type' && sortDir === 'desc' ? '▼' : '▲'}
                                            </span>
                                        </th>
                                        <th
                                            className="sort-header text-right"
                                            onClick={() => toggleSort('size')}
                                        >
                                            Size
                                            <span className={`sort-indicator${sortBy === 'size' ? ' is-active' : ''}`} aria-hidden="true">
                                                {sortBy === 'size' && sortDir === 'desc' ? '▼' : '▲'}
                                            </span>
                                        </th>
                                        <th
                                            className="sort-header"
                                            onClick={() => toggleSort('created')}
                                        >
                                            Created
                                            <span className={`sort-indicator${sortBy === 'created' ? ' is-active' : ''}`} aria-hidden="true">
                                                {sortBy === 'created' && sortDir === 'desc' ? '▼' : '▲'}
                                            </span>
                                        </th>
                                        <th className="text-right">Actions</th>
                                    </tr>
                                </thead>
                                <tbody>
                                    {pagedBackups.map((backup) => (
                                        <tr key={backup.name}>
                                            <td className="mono">{formatBackupDisplayName(backup.name)}</td>
                                            <td>
                                                <span className="pill pill-neutral">
                                                    {backup.backup_type || 'Full Backup'}
                                                </span>
                                            </td>
                                            <td>Excel</td>
                                            <td className="text-right">{backup.size_human}</td>
                                            <td className="muted">{backup.modified || formatDate(backup.modified)}</td>
                                            <td className="text-right actions-cell">
                                                <button
                                                    type="button"
                                                    className="btn btn-primary btn-sm"
                                                    onClick={() => openDownloadConfirm(backup.name)}
                                                >
                                                    Download
                                                </button>
                                                <button
                                                    type="button"
                                                    className="btn btn-danger btn-sm"
                                                    disabled={deleting === backup.name}
                                                    onClick={() => openDeleteConfirm(backup.name)}
                                                >
                                                    Delete
                                                </button>
                                            </td>
                                        </tr>
                                    ))}
                                </tbody>
                            </table>

                            {sortedBackups.length === 0 && (
                                <div className="table-empty table-empty-solid">
                                    <span className="table-empty-icon" aria-hidden="true">
                                        <svg viewBox="0 0 24 24" width="24" height="24" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round">
                                            <circle cx="11" cy="11" r="8" />
                                            <path d="M21 21l-4.35-4.35" />
                                            <path d="M11 8v6M8 11h6" />
                                        </svg>
                                    </span>
                                    <p className="table-empty-title">No backups yet</p>
                                    <p className="table-empty-sub">Run a backup to populate this list.</p>
                                </div>
                            )}
                        </div>
                    </div>
                )}

                {!loading && !error && sortedBackups.length > 0 && (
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
                        <span className="page-detail">{Math.min(safePage * PER_PAGE, sortedBackups.length)} of {sortedBackups.length}</span>
                    </div>
                )}
            </section>

            <section className="card padded recent-activity">
                <div className="filter-head">
                    <div>
                        <h3>Recent Activity List</h3>
                        <p className="muted">See the backup changes you made recently.</p>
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
                                                description: 'The activity list is already empty. Run, download or delete a backup and its activity will show up here.',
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
                                <ellipse cx="12" cy="5" rx="8" ry="3" />
                                <path d="M4 5v14c0 1.7 3.6 3 8 3s8-1.3 8-3V5" />
                                <path d="M4 12c0 1.7 3.6 3 8 3s8-1.3 8-3" />
                            </svg>
                        </span>
                        <p className="table-empty-title">No backup activity yet</p>
                        <p className="table-empty-sub">Run, download or delete a backup and it will show up here.</p>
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

            {backupModalOpen && (
                <Modal
                    title="Database Backup"
                    titleIcon={MODAL_INFO_ICON}
                    titleTip="Configure the automatic backup schedule or run an immediate manual backup."
                    className="modal-backup-unified"
                    loading={runningBackup || savingSchedule}
                    onClose={() => {
                        if (!runningBackup && !savingSchedule) {
                            setBackupModalOpen(false);
                        }
                    }}
                >
                    {backupModeView === null ? (
                        <div className="backup-cards-wrap">
                            <div className="backup-mode-cards">
                                <button
                                    type="button"
                                    className="backup-choice-card"
                                    onClick={() => {
                                        setBackupModalError(null);
                                        setBackupModeView('automatic');
                                    }}
                                >
                                    <span className="backup-stat-icon" aria-hidden="true">
                                        <svg viewBox="0 0 24 24" width="24" height="24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                                            <circle cx="12" cy="12" r="9" />
                                            <polyline points="12 7 12 12 15 15" />
                                        </svg>
                                    </span>
                                    <strong className="backup-stat-title">Automatic Backup</strong>
                                    <span className="backup-stat-desc">
                                        Schedule recurring full database backups.
                                    </span>
                                    <span className="pill pill-neutral">Auto</span>
                                </button>

                                <button
                                    type="button"
                                    className="backup-choice-card"
                                    onClick={() => {
                                        setBackupModalError(null);
                                        setBackupModeView('manual');
                                    }}
                                >
                                    <span className="backup-stat-icon" aria-hidden="true">
                                        <svg viewBox="0 0 24 24" width="24" height="24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                                            <ellipse cx="12" cy="5" rx="9" ry="3" />
                                            <path d="M3 5v14c0 1.66 4.03 3 9 3s9-1.34 9-3V5" />
                                            <path d="M3 12c0 1.66 4.03 3 9 3s9-1.34 9-3" />
                                        </svg>
                                    </span>
                                    <strong className="backup-stat-title">Manual Backup</strong>
                                    <span className="backup-stat-desc">
                                        Create an instant full or module backup.
                                    </span>
                                    <span className="pill pill-neutral">Manual</span>
                                </button>
                            </div>

                            <div className="modal-actions modal-actions-center">
                                <button
                                    type="button"
                                    className="btn btn-ghost"
                                    onClick={() => setBackupModalOpen(false)}
                                >
                                    Cancel
                                </button>
                            </div>
                        </div>
                    ) : backupModeView === 'automatic' ? (
                        <form className="form backup-step-form" onSubmit={handleSaveSchedule}>
                            <div className="backup-step-fields">
                                <div className="dev-switch-row">
                                    <div>
                                        <strong className="label-with-tip">
                                            Enable automatic backup
                                            <InfoTip text="Automatically create a full database backup on the schedule configured below." />
                                        </strong>
                                        <small>
                                            {scheduleDraft.enabled
                                                ? 'Scheduled automatic backups are turned on.'
                                                : 'Scheduled automatic backups are currently turned off.'}
                                        </small>
                                    </div>
                                    <button
                                        type="button"
                                        role="switch"
                                        aria-checked={scheduleDraft.enabled}
                                        aria-label="Toggle automatic backup"
                                        className={`dev-switch${scheduleDraft.enabled ? ' is-on' : ''}`}
                                        disabled={savingSchedule}
                                        onClick={() => setScheduleDraft((cur) => ({ ...cur, enabled: !cur.enabled }))}
                                    />
                                </div>

                                <div className="backup-field-row">
                                    <label className="field">
                                        <span className="field-label label-with-tip">
                                            Frequency <span className="text-danger">*</span>
                                            <InfoTip text="Choose how often the system automatically runs a backup." />
                                        </span>
                                        <select
                                            value={scheduleDraft.frequency}
                                            disabled={savingSchedule}
                                            onChange={(e) => setScheduleDraft((cur) => ({ ...cur, frequency: e.target.value }))}
                                        >
                                            <option value="daily">Daily</option>
                                            <option value="every_3_days">Every 3 days</option>
                                            <option value="weekly">Weekly</option>
                                            <option value="custom_days">Custom days</option>
                                        </select>
                                    </label>

                                    <label className="field">
                                        <span className="field-label label-with-tip">
                                            Backup time (Manila) <span className="text-danger">*</span>
                                            <InfoTip text="Time of day (Asia/Manila) when the automatic backup runs." />
                                        </span>
                                        <input
                                            type="time"
                                            value={scheduleDraft.time}
                                            disabled={savingSchedule}
                                            onChange={(e) => setScheduleDraft((cur) => ({ ...cur, time: e.target.value }))}
                                            required
                                        />
                                    </label>
                                </div>

                                <div className="backup-field-row">
                                    <label className="field">
                                        <span className="field-label label-with-tip">
                                            Backup type <span className="text-danger">*</span>
                                            <InfoTip text="Choose Full Backup for all tables, or select a specific module to back up automatically." />
                                        </span>
                                        <select
                                            value={scheduleDraft.module}
                                            disabled={savingSchedule}
                                            onChange={(e) => setScheduleDraft((cur) => ({ ...cur, module: e.target.value }))}
                                        >
                                            <option value="all">Full Backup</option>
                                            <option value="stock-inventory">Receive Stock</option>
                                            <option value="products">Products</option>
                                            <option value="categories">Categories</option>
                                            <option value="suppliers">Suppliers</option>
                                            <option value="transactions">Transactions</option>
                                            <option value="order-suggestions">Order Suggestions</option>
                                            <option value="users">Users</option>
                                            <option value="audit-logs">Audit Logs</option>
                                        </select>
                                    </label>

                                    {scheduleDraft.frequency === 'custom_days' && (
                                        <label className="field">
                                            <span className="field-label label-with-tip">
                                                Every (days) <span className="text-danger">*</span>
                                                <InfoTip text="Number of days between automatic backups (1 to 30)." />
                                            </span>
                                            <input
                                                type="number"
                                                min={1}
                                                max={30}
                                                value={scheduleDraft.interval_days}
                                                disabled={savingSchedule}
                                                onChange={(e) => setScheduleDraft((cur) => ({ ...cur, interval_days: e.target.value }))}
                                                required
                                            />
                                        </label>
                                    )}
                                </div>

                                {backupModalError && (
                                    <p className="text-danger" style={{ fontSize: '13px', margin: 0 }}>{backupModalError}</p>
                                )}
                            </div>

                            <div className="modal-actions modal-actions-center">
                                <button
                                    type="button"
                                    className="btn btn-ghost"
                                    disabled={savingSchedule}
                                    onClick={() => {
                                        setBackupModalError(null);
                                        setBackupModeView(null);
                                    }}
                                >
                                    Back
                                </button>
                                <button
                                    type="submit"
                                    className="btn btn-primary"
                                    disabled={savingSchedule}
                                >
                                    {savingSchedule ? 'Saving…' : 'Save Schedule'}
                                </button>
                            </div>
                        </form>
                    ) : (
                        <form className="form backup-step-form" onSubmit={handleRunManualBackup}>
                            <div className="backup-step-fields">
                                <div className="backup-field-row">
                                    <label className="field">
                                        <span className="field-label label-with-tip">
                                            Backup type <span className="text-danger">*</span>
                                            <InfoTip text="Choose Full Backup for all tables, or select a specific module to back up." />
                                        </span>
                                        <select
                                            value={backupModule}
                                            disabled={runningBackup}
                                            onChange={(e) => {
                                                setBackupModule(e.target.value);
                                                setBackupModalError(null);
                                            }}
                                        >
                                            <option value="all">Full Backup</option>
                                            <option value="stock-inventory">Receive Stock</option>
                                            <option value="products">Products</option>
                                            <option value="categories">Categories</option>
                                            <option value="suppliers">Suppliers</option>
                                            <option value="transactions">Transactions</option>
                                            <option value="order-suggestions">Order Suggestions</option>
                                            <option value="users">Users</option>
                                            <option value="audit-logs">Audit Logs</option>
                                        </select>
                                    </label>

                                    <label className="field">
                                        <span className="field-label label-with-tip">
                                            Data range <span className="text-danger">*</span>
                                            <InfoTip text="Select which date range of records to include in this manual backup." />
                                        </span>
                                        <select
                                            value={backupRange}
                                            disabled={runningBackup}
                                            onChange={(e) => {
                                                setBackupRange(e.target.value);
                                                setBackupModalError(null);
                                            }}
                                        >
                                            <option value="all">All data</option>
                                            <option value="1d">Last 1 day</option>
                                            <option value="1w">Last 1 week</option>
                                            <option value="1m">Last 1 month</option>
                                            <option value="custom">Custom date range</option>
                                        </select>
                                    </label>
                                </div>

                                {backupRange === 'custom' && (
                                    <div className="backup-custom-dates">
                                        <label className="field">
                                            <span className="field-label">From date <span className="text-danger">*</span></span>
                                            <input
                                                type="date"
                                                value={backupFrom}
                                                disabled={runningBackup}
                                                onChange={(e) => setBackupFrom(e.target.value)}
                                                required
                                            />
                                        </label>
                                        <label className="field">
                                            <span className="field-label">To date <span className="text-danger">*</span></span>
                                            <input
                                                type="date"
                                                value={backupTo}
                                                disabled={runningBackup}
                                                onChange={(e) => setBackupTo(e.target.value)}
                                                required
                                            />
                                        </label>
                                    </div>
                                )}

                                {backupModalError && (
                                    <p className="text-danger" style={{ fontSize: '13px', margin: 0 }}>{backupModalError}</p>
                                )}
                            </div>

                            <div className="modal-actions modal-actions-center">
                                <button
                                    type="button"
                                    className="btn btn-ghost"
                                    disabled={runningBackup}
                                    onClick={() => {
                                        setBackupModalError(null);
                                        setBackupModeView(null);
                                    }}
                                >
                                    Back
                                </button>
                                <button
                                    type="submit"
                                    className="btn btn-primary"
                                    disabled={runningBackup}
                                >
                                    {runningBackup ? 'Running…' : 'Run Backup Now'}
                                </button>
                            </div>
                        </form>
                    )}
                </Modal>
            )}

            {success && (
                <SuccessDialog
                    title={success.title}
                    description={success.description}
                    onClose={() => setSuccess(null)}
                />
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
                                <dt>Backup</dt>
                                <dd className="mono">{activityDetail.subject_name}</dd>
                            </div>
                        )}
                        {activityChanges(activityDetail).length > 0 && (
                            <div className="activity-detail-item">
                                <dt>{activityChangesLabel(activityDetail.action)}</dt>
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
                    title="Delete all backups?"
                    description={`This permanently deletes all ${sortedBackups.length} backups from the database and server storage. This action cannot be undone.`}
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

            {downloadConfirm && (
                <ConfirmDialog
                    tone="info"
                    title="Download backup as Excel?"
                    description={`Download "${formatBackupDisplayName(downloadConfirm)}.xlsx" to your device?`}
                    confirmLabel="Download"
                    loadingLabel="Downloading…"
                    loading={downloading != null}
                    error={downloadError}
                    onConfirm={handleDownloadConfirm}
                    onCancel={() => {
                        if (downloading == null) {
                            setDownloadConfirm(null);
                            setDownloadError(null);
                        }
                    }}
                />
            )}

            {deleteConfirm && (
                <ConfirmDialog
                    tone="danger"
                    title="Delete this backup?"
                    description={`This permanently deletes "${deleteConfirm}" from the database and server storage. This action cannot be undone.`}
                    confirmLabel="Delete"
                    loadingLabel="Deleting…"
                    loading={deleting != null}
                    error={deleteError}
                    onConfirm={handleDeleteConfirm}
                    onCancel={() => {
                        if (deleting == null) {
                            setDeleteConfirm(null);
                            setDeleteError(null);
                        }
                    }}
                />
            )}

            {clearConfirm && (
                <ConfirmDialog
                    tone="danger"
                    title="Clear activity list?"
                    description="This permanently deletes the backup activity history from the activity log. The backup files themselves are not affected. This action cannot be undone."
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
                catalogKey="backups"
                loading={seeding}
                error={seedError}
                onConfirm={handleSeed}
                onCancel={() => {
                    if (!seeding) {
                        setSeedModalOpen(false);
                        setSeedError(null);
                    }
                }}
            />
        </div>
    );
}
