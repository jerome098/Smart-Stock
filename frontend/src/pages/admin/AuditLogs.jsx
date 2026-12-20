import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import * as XLSX from 'xlsx';
import { usePageLoadbar } from '../../components/PageLoadbar.jsx';
import Modal, { MODAL_INFO_ICON } from '../../components/Modal.jsx';
import InfoTip from '../../components/InfoTip.jsx';
import { Toast } from '../../components/Feedback.jsx';
import { get, put, validationMessages } from '../../lib/api.js';

const PER_PAGE = 6;

const ADMIN_GROUPS = [
    { key: 'all', label: 'All Events', defaultModule: '' },
    { key: 'auth', label: 'Account Access', defaultModule: 'auth' },
    { key: 'dashboard', label: 'Dashboard Events', defaultModule: 'dashboard' },
];

const CASHIER_GROUPS = [
    { key: 'all', label: 'All Events', defaultModule: '' },
    { key: 'auth', label: 'Account Access', defaultModule: 'auth' },
    { key: 'dashboard', label: 'POS & Account', defaultModule: 'dashboard' },
];

const AUTH_INNER_TABS = [
    { value: 'auth', label: 'All Access' },
    { value: 'auth_login', label: 'Sign In' },
    { value: 'auth_login_failed', label: 'Failed Attempts' },
    { value: 'auth_logout', label: 'Sign Out' },
    { value: 'reset', label: 'Password Reset' },
];

const ADMIN_DASHBOARD_TABS = [
    { value: 'dashboard', label: 'All Dashboard' },
    { value: 'stock', label: 'Stock Inventory' },
    { value: 'product', label: 'Products' },
    { value: 'transaction', label: 'POS & Sales' },
    { value: 'category', label: 'Categories' },
    { value: 'supplier', label: 'Suppliers' },
    { value: 'suggestion', label: 'Order Suggestions' },
    { value: 'user', label: 'Users & Account' },
    { value: 'backup', label: 'Backups & System' },
];

const CASHIER_DASHBOARD_TABS = [
    { value: 'dashboard', label: 'All POS & Account' },
    { value: 'transaction', label: 'POS & Sales' },
    { value: 'user', label: 'Users & Account' },
];

const SORT_FIELDS = {
    timestamp: (item) => new Date(item.created_at || 0).getTime(),
    user: (item) => item.user_name ?? '',
    action: (item) => cleanDisplayText(item.description || item.action_label),
    module: (item) => item.module ?? '',
};

/** Hide the `.json` extension on backup filenames in display text (downloads stay `.json`). */
function cleanDisplayText(text) {
    return String(text ?? '').replace(/\.json\b/gi, '');
}

function highlight(text, needle) {
    const str = String(text ?? '');
    if (!needle) return str;
    const escaped = needle.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const parts = str.split(new RegExp(`(${escaped})`, 'ig'));
    if (parts.length === 1) return str;
    return parts.map((part, idx) =>
        idx % 2 === 1 ? <mark key={idx} className="search-highlight">{part}</mark> : part
    );
}

function isoDateOffset(daysAgo = 0) {
    const d = new Date();
    d.setDate(d.getDate() - daysAgo);
    const y = d.getFullYear();
    const m = String(d.getMonth() + 1).padStart(2, '0');
    const day = String(d.getDate()).padStart(2, '0');
    return `${y}-${m}-${day}`;
}

function activityChanges(item) {
    const explicit = item?.meta?.changes;
    if (Array.isArray(explicit) && explicit.length > 0) {
        return explicit.map((c) => cleanDisplayText(c.text ?? String(c)));
    }
    return [];
}

export default function AuditLogs({ scope = 'admin' }) {
    const isCashier = scope === 'cashier';
    const mainGroups = isCashier ? CASHIER_GROUPS : ADMIN_GROUPS;
    const [mainGroup, setMainGroup] = useState('all');
    const [logs, setLogs] = useState([]);
    const [total, setTotal] = useState(0);
    const [page, setPage] = useState(1);
    const [lastPage, setLastPage] = useState(1);
    const [loading, setLoading] = useState(true);
    usePageLoadbar(loading);
    const [error, setError] = useState(null);

    const [searchInput, setSearchInput] = useState('');
    const [search, setSearch] = useState('');
    const [moduleFilter, setModuleFilter] = useState('');
    const [dateFrom, setDateFrom] = useState('');
    const [dateTo, setDateTo] = useState('');
    const [sortBy, setSortBy] = useState(null);
    const [sortDir, setSortDir] = useState(null);
    const [detail, setDetail] = useState(null);
    const [exporting, setExporting] = useState(false);
    const [exportModalOpen, setExportModalOpen] = useState(false);
    const [exportRange, setExportRange] = useState('all');
    const [exportFrom, setExportFrom] = useState('');
    const [exportTo, setExportTo] = useState('');
    const [exportModalError, setExportModalError] = useState(null);
    const [toast, setToast] = useState(null);

    // Auto-delete (retention) policy state (Admin only)
    const [retention, setRetention] = useState({
        enabled: false,
        mode: 'days',
        retention_days: 90,
        delete_before_date: '',
        run_time: '01:30',
        module: 'all-pages',
        last_run_at: null,
        last_deleted_count: 0,
    });
    const [retentionPending, setRetentionPending] = useState(0);
    const [retentionOpen, setRetentionOpen] = useState(false);
    const [retentionModeView, setRetentionModeView] = useState(null); // null | 'automatic' | 'manual'
    const [manualDeleteDialog, setManualDeleteDialog] = useState(null); // null | { kind: 'empty' } | { kind: 'confirm', count: number }
    const [autoSaveConfirmOpen, setAutoSaveConfirmOpen] = useState(false);
    const [checkingManualDelete, setCheckingManualDelete] = useState(false);
    const [retentionDraft, setRetentionDraft] = useState({
        enabled: false,
        mode: 'days',
        retention_days: 90,
        delete_before_date: '',
        run_time: '01:30',
        module: 'all-pages',
    });
    const [retentionInitialDraft, setRetentionInitialDraft] = useState(null);
    const [savingRetention, setSavingRetention] = useState(false);
    const [retentionError, setRetentionError] = useState(null);

    const reqIdRef = useRef(0);
    const hasLoadedRef = useRef(false);

    // Debounce search input 250ms
    useEffect(() => {
        const timer = setTimeout(() => {
            setSearch(searchInput.trim());
            setPage(1);
        }, 250);
        return () => clearTimeout(timer);
    }, [searchInput]);

    const load = useCallback(async (silent = false) => {
        const reqId = ++reqIdRef.current;
        if (!silent) setLoading(true);
        setError(null);

        try {
            const endpoint = isCashier ? '/api/cashier/activity/logs' : '/api/activity/logs';
            const res = await get(endpoint, {
                page,
                per_page: PER_PAGE,
                search: search || undefined,
                module: moduleFilter || undefined,
                date_from: dateFrom || undefined,
                date_to: dateTo || undefined,
            });
            if (reqId !== reqIdRef.current) return;
            setLogs(Array.isArray(res?.logs) ? res.logs : []);
            setTotal(Number(res?.total ?? 0));
            setLastPage(Math.max(1, Number(res?.last_page ?? 1)));
        } catch (err) {
            if (reqId !== reqIdRef.current) return;
            setError(err.message ?? 'Could not load audit logs.');
        } finally {
            if (reqId === reqIdRef.current) {
                hasLoadedRef.current = true;
                setLoading(false);
            }
        }
    }, [isCashier, page, search, moduleFilter, dateFrom, dateTo]);

    const loadRetention = useCallback(async () => {
        if (isCashier) return;
        try {
            const res = await get('/api/activity/retention');
            if (res?.retention) {
                setRetention({
                    enabled: Boolean(res.retention.enabled),
                    mode: res.retention.mode ?? 'days',
                    retention_days: Number(res.retention.retention_days ?? 90),
                    delete_before_date: res.retention.delete_before_date ?? '',
                    run_time: res.retention.run_time ?? '01:30',
                    module: res.retention.module ?? 'all-pages',
                    last_run_at: res.retention.last_run_at ?? null,
                    last_deleted_count: Number(res.retention.last_deleted_count ?? 0),
                });
                setRetentionPending(Number(res.pending_count ?? 0));
                window.dispatchEvent(new CustomEvent('smartstock:audit-retention-updated', { detail: res.retention }));
            }
        } catch {
            // Non-blocking
        }
    }, [isCashier]);

    useEffect(() => {
        loadRetention();
    }, [loadRetention]);

function formatTime12h(hhmm) {
    const raw = String(hhmm || '01:30').trim();
    const parts = raw.split(':');
    const h24 = Number(parts[0]);
    const m = String(parts[1] ?? '00').padStart(2, '0');
    if (Number.isNaN(h24) || h24 < 0 || h24 > 23) return raw;
    const period = h24 >= 12 ? 'PM' : 'AM';
    const h12 = h24 % 12 === 0 ? 12 : h24 % 12;
    return `${h12}:${m} ${period}`;
}

function getManilaPlusHours(hours = 5) {
        const target = new Date(Date.now() + hours * 60 * 60 * 1000);
        const parts = new Intl.DateTimeFormat('en-CA', {
            timeZone: 'Asia/Manila',
            year: 'numeric',
            month: '2-digit',
            day: '2-digit',
            hour: '2-digit',
            minute: '2-digit',
            hour12: false,
        }).formatToParts(target);
        const pick = (type) => parts.find((p) => p.type === type)?.value ?? '00';
        const hour = pick('hour') === '24' ? '00' : pick('hour');
        return {
            date: `${pick('year')}-${pick('month')}-${pick('day')}`,
            time: `${hour}:${pick('minute')}`,
        };
    }

    function openRetentionModal() {
        const plus5 = getManilaPlusHours(5);
        setRetentionDraft({
            enabled: retention.enabled,
            mode: retention.mode,
            retention_days: retention.retention_days,
            delete_before_date: plus5.date,
            run_time: plus5.time,
            module: retention.module || 'all-pages',
        });
        setRetentionModeView(null);
        setManualDeleteDialog(null);
        setAutoSaveConfirmOpen(false);
        setRetentionError(null);
        setRetentionOpen(true);
    }

    function updateAutoDraft(updater) {
        setRetentionDraft((cur) => {
            const next = typeof updater === 'function' ? updater(cur) : { ...cur, ...updater };
            if (retentionInitialDraft && !retentionInitialDraft.enabled) {
                const fieldsChanged = (
                    next.mode !== retentionInitialDraft.mode
                    || Number(next.retention_days) !== Number(retentionInitialDraft.retention_days)
                    || (next.mode === 'date' && next.delete_before_date !== retentionInitialDraft.delete_before_date)
                    || next.run_time !== retentionInitialDraft.run_time
                    || next.module !== retentionInitialDraft.module
                );
                next.enabled = fieldsChanged;
            }
            return next;
        });
    }

    const hasAutoDeleteChanges = Boolean(
        retentionInitialDraft && (
            Boolean(retentionDraft.enabled) !== Boolean(retentionInitialDraft.enabled)
            || retentionDraft.mode !== retentionInitialDraft.mode
            || Number(retentionDraft.retention_days) !== Number(retentionInitialDraft.retention_days)
            || (retentionDraft.mode === 'date' && retentionDraft.delete_before_date !== retentionInitialDraft.delete_before_date)
            || retentionDraft.run_time !== retentionInitialDraft.run_time
            || retentionDraft.module !== retentionInitialDraft.module
        ),
    );

    async function handleSaveRetention(runNow = false) {
        setRetentionError(null);
        if (retentionDraft.mode === 'date' && !retentionDraft.delete_before_date) {
            setRetentionError('Please choose a cutoff date.');
            return;
        }
        setSavingRetention(true);
        try {
            const res = await put('/api/activity/retention', {
                enabled: retentionDraft.enabled,
                mode: retentionDraft.mode,
                retention_days: Number(retentionDraft.retention_days || 90),
                delete_before_date: retentionDraft.mode === 'date' ? retentionDraft.delete_before_date : null,
                run_time: runNow ? '23:59' : (retentionDraft.run_time || '01:30'),
                module: retentionDraft.module || 'all-pages',
                run_now: runNow,
            });
            if (res?.retention) {
                setRetention({
                    enabled: Boolean(res.retention.enabled),
                    mode: res.retention.mode ?? 'days',
                    retention_days: Number(res.retention.retention_days ?? 90),
                    delete_before_date: res.retention.delete_before_date ?? '',
                    run_time: res.retention.run_time ?? '01:30',
                    module: res.retention.module ?? 'all-pages',
                    last_run_at: res.retention.last_run_at ?? null,
                    last_deleted_count: Number(res.retention.last_deleted_count ?? 0),
                });
                setRetentionPending(Number(res.pending_count ?? 0));
                window.dispatchEvent(new CustomEvent('smartstock:audit-retention-updated', { detail: res.retention }));
            }
            setManualDeleteDialog(null);
            setAutoSaveConfirmOpen(false);
            setRetentionOpen(false);
            const prevEnabled = Boolean(retentionInitialDraft?.enabled ?? retention.enabled);
            const nextEnabled = Boolean(retentionDraft.enabled);
            let toastMsg = 'Auto-delete schedule updated';
            if (runNow) {
                toastMsg = 'Manual deletion completed';
            } else if (!prevEnabled && nextEnabled) {
                toastMsg = 'Auto-delete turned on';
            } else if (prevEnabled && !nextEnabled) {
                toastMsg = 'Auto-delete turned off';
            }
            setToast(toastMsg);
            if (runNow) {
                load(true);
            }
        } catch (err) {
            setRetentionError(validationMessages(err)[0] ?? err.message ?? 'Could not save auto-delete policy.');
        } finally {
            setSavingRetention(false);
        }
    }

    useEffect(() => {
        load(hasLoadedRef.current);
    }, [load]);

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

    const sortedLogs = useMemo(() => {
        const key = SORT_FIELDS[sortBy];
        if (!sortBy || !key) return logs;
        const dir = sortDir === 'asc' ? 1 : -1;
        return [...logs].sort((a, b) => {
            const av = key(a);
            const bv = key(b);
            if (typeof av === 'number' && typeof bv === 'number') {
                return (av - bv) * dir;
            }
            const as = String(av ?? '').toLowerCase();
            const bs = String(bv ?? '').toLowerCase();
            if (as < bs) return -1 * dir;
            if (as > bs) return 1 * dir;
            return 0;
        });
    }, [logs, sortBy, sortDir]);

    const innerTabs = mainGroup === 'auth'
        ? AUTH_INNER_TABS
        : mainGroup === 'dashboard'
            ? (isCashier ? CASHIER_DASHBOARD_TABS : ADMIN_DASHBOARD_TABS)
            : [];

    const hasActiveFilters = Boolean(searchInput.trim() || mainGroup !== 'all' || moduleFilter || dateFrom || dateTo);

    function selectMainGroup(group) {
        setMainGroup(group.key);
        setModuleFilter(group.defaultModule);
        setPage(1);
    }

    function clearFilters() {
        setSearchInput('');
        setSearch('');
        setMainGroup('all');
        setModuleFilter('');
        setDateFrom('');
        setDateTo('');
        setPage(1);
    }

    function openExportModal() {
        if (dateFrom || dateTo) {
            setExportRange('custom');
            setExportFrom(dateFrom);
            setExportTo(dateTo);
        } else {
            setExportRange('all');
            setExportFrom('');
            setExportTo('');
        }
        setExportModalError(null);
        setExportModalOpen(true);
    }

    function handleExportRangeChange(nextRange) {
        setExportRange(nextRange);
        setExportModalError(null);
        if (nextRange === '1d') {
            setExportFrom(isoDateOffset(1));
            setExportTo(isoDateOffset(0));
        } else if (nextRange === '1w') {
            setExportFrom(isoDateOffset(7));
            setExportTo(isoDateOffset(0));
        } else if (nextRange === '1m') {
            setExportFrom(isoDateOffset(30));
            setExportTo(isoDateOffset(0));
        } else if (nextRange === 'all') {
            setExportFrom('');
            setExportTo('');
        } else if (nextRange === 'custom') {
            if (!exportFrom) setExportFrom(isoDateOffset(7));
            if (!exportTo) setExportTo(isoDateOffset(0));
        }
    }

    async function handleExportExcel(event) {
        event?.preventDefault();
        if (exporting || loading) return;

        if (!exportRange) {
            setExportModalError('Please select a date range.');
            return;
        }
        if (exportRange === 'custom') {
            if (!exportFrom || !exportTo) {
                setExportModalError('Please select both From and To dates.');
                return;
            }
            if (exportFrom > exportTo) {
                setExportModalError('The "From" date cannot be later than the "To" date.');
                return;
            }
        }

        const resolvedFrom = exportRange === 'all' ? undefined : (exportFrom || undefined);
        const resolvedTo = exportRange === 'all' ? undefined : (exportTo || undefined);

        setExporting(true);
        setExportModalError(null);
        setError(null);

        try {
            const endpoint = isCashier ? '/api/cashier/activity/logs' : '/api/activity/logs';
            const res = await get(endpoint, {
                export: 1,
                search: search || undefined,
                module: moduleFilter || undefined,
                date_from: resolvedFrom,
                date_to: resolvedTo,
            });

            const list = Array.isArray(res?.logs) ? res.logs : [];
            if (list.length === 0) {
                setExportModalError('No audit entries match the selected range and filters.');
                return;
            }

            const rows = list.map((item) => {
                const details = activityChanges(item);
                return {
                    Timestamp: item.timestamp || item.created_at || '',
                    User: item.user_name || 'System',
                    Role: item.user_role || '',
                    'Target Module': item.module || '',
                    Action: cleanDisplayText(item.description || item.action_label || ''),
                    Details: details.join(' | '),
                };
            });

            const worksheet = XLSX.utils.json_to_sheet(rows);
            worksheet['!cols'] = [
                { wch: 22 },
                { wch: 22 },
                { wch: 12 },
                { wch: 18 },
                { wch: 42 },
                { wch: 48 },
            ];
            const workbook = XLSX.utils.book_new();
            XLSX.utils.book_append_sheet(workbook, worksheet, 'Audit Logs');
            const stamp = new Date().toISOString().slice(0, 10);
            const prefix = isCashier ? 'smart-stock-my-audit-logs' : 'smart-stock-audit-logs';
            XLSX.writeFile(workbook, `${prefix}-${stamp}.xlsx`);
            setExportModalOpen(false);
            setToast('Audit logs exported');
        } catch (err) {
            setExportModalError(err.message ?? 'Could not export audit logs.');
        } finally {
            setExporting(false);
        }
    }


    return (
        <div className="page">
            <section className="page-hero">
                <header className="page-head">
                    <div>
                        <h2>Audit Logs</h2>
                        <p style={{ maxWidth: 'none' }}>
                            {isCashier
                                ? 'Track your Cashier POS sales and transaction activities.'
                                : 'Track all system activities and changes across Smart-Stock.'}
                        </p>
                    </div>
                </header>
            </section>

            {toast && <Toast tone="success" onClose={() => setToast(null)}>{toast}</Toast>}

            {loading ? (
                <div className="page-loading-phase" aria-hidden="true">
                    <section className="card padded">
                        <div className="filter-head">
                            <div>
                                <span className="skeleton skeleton-lg" style={{ marginBottom: 8 }} />
                                <span className="skeleton skeleton-line skeleton-sm" />
                            </div>
                        </div>
                        <div className="filter-shell">
                            <div className="filter-grid">
                                {[0, 1, 2, 3, 4].map((i) => (
                                    <span key={i} className="skeleton" style={{ height: 42 }} />
                                ))}
                            </div>
                        </div>
                    </section>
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
                                            <th key={i}>
                                                <span className="skeleton skeleton-line skeleton-sm" style={{ width: '70%' }} />
                                            </th>
                                        ))}
                                    </tr>
                                </thead>
                                <tbody>
                                    {[0, 1, 2, 3, 4, 5].map((r) => (
                                        <tr key={r}>
                                            {[0, 1, 2, 3, 4].map((c) => (
                                                <td key={c}><span className="skeleton skeleton-line" style={{ width: '85%' }} /></td>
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
                </div>
            ) : error ? (
                <section className="card padded">
                    <div className="alert alert-error" role="alert"><span>{error}</span></div>
                </section>
            ) : (
                <div className="page-body">
                    <section className="card panel panel-add">
                        <div className="panel-head">
                            <div>
                                <h3>Export Audit Logs</h3>
                                <p className="muted">Download the currently filtered audit trail as an Excel report.</p>
                            </div>
                            <button
                                type="button"
                                className="btn btn-primary"
                                disabled={exporting}
                                onClick={openExportModal}
                            >
                                Export Excel
                            </button>
                        </div>
                    </section>

                    <section className="card padded">
                        <div className="filter-head">
                            <div>
                                <h3>Search &amp; Filter Options</h3>
                                <p className="muted">Filter audit entries by keyword or date range.</p>
                            </div>
                        </div>
                        <div className="filter-shell">
                            <div className="filter-grid filter-grid-2">
                                <label className="field">
                                    <span>Search</span>
                                    <input
                                        type="search"
                                        value={searchInput}
                                        onChange={(e) => setSearchInput(e.target.value)}
                                        placeholder="Action, user, or item..."
                                    />
                                </label>
                                <label className="field">
                                    <span>From date</span>
                                    <input
                                        type="date"
                                        value={dateFrom}
                                        onChange={(e) => {
                                            setDateFrom(e.target.value);
                                            setPage(1);
                                        }}
                                    />
                                </label>
                                <label className="field">
                                    <span>To date</span>
                                    <input
                                        type="date"
                                        value={dateTo}
                                        onChange={(e) => {
                                            setDateTo(e.target.value);
                                            setPage(1);
                                        }}
                                    />
                                </label>
                                <div className="field">
                                    <span className="sr-only">Reset filters</span>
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

                    <section className="card padded audit-switcher-card">
                        <div className="audit-main-switch" role="tablist" aria-label="Audit log event groups">
                            {mainGroups.map((group) => {
                                const active = mainGroup === group.key;
                                return (
                                    <button
                                        key={group.key}
                                        type="button"
                                        role="tab"
                                        aria-selected={active}
                                        className={`btn ${active ? 'btn-primary' : 'btn-ghost'} audit-group-btn`}
                                        onClick={() => selectMainGroup(group)}
                                    >
                                        {group.label}
                                    </button>
                                );
                            })}
                        </div>
                    </section>

                    {innerTabs.length > 0 && (
                        <section className="card tabs-card audit-inner-card">
                            <div className="mode-tabs audit-inner-tabs" role="tablist" aria-label="Audit log sub-categories">
                                {innerTabs.map((tab) => {
                                    const active = moduleFilter === tab.value;
                                    return (
                                        <button
                                            key={tab.value}
                                            type="button"
                                            role="tab"
                                            aria-selected={active}
                                            className={`mode-tab${active ? ' is-active' : ''}`}
                                            onClick={() => {
                                                setModuleFilter(tab.value);
                                                setPage(1);
                                            }}
                                        >
                                            {tab.label}
                                        </button>
                                    );
                                })}
                            </div>
                        </section>
                    )}

                    <section className="card padded">
                        <div className="filter-head">
                            <div>
                                <h3>System Audit Trail</h3>
                                <p className="muted">
                                    Every logged create, update, stock movement, and administrative action.
                                </p>
                            </div>
                            {!isCashier && (
                                <button
                                    type="button"
                                    className="icon-btn is-outlined capacity-menu-btn"
                                    onClick={openRetentionModal}
                                    aria-label="Audit Log Auto-Delete"
                                    title={retention.enabled
                                        ? `Auto-Delete Active (${retention.mode === 'date' && retention.delete_before_date ? `on or before ${retention.delete_before_date}` : `older than ${retention.retention_days} days`} at ${formatTime12h(retention.run_time || '01:30')})`
                                        : 'Audit Log Auto-Delete'}
                                >
                                    <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                                        <circle cx="12" cy="12" r="3" />
                                        <path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 1 1-4 0v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 1 1 0-4h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06a1.65 1.65 0 0 0 1.82.33H9a1.65 1.65 0 0 0 1-1.51V3a2 2 0 1 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 1 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1Z" />
                                    </svg>
                                    {retention.enabled && (
                                        <span className="audit-auto-dot" aria-hidden="true" />
                                    )}
                                </button>
                            )}
                        </div>
                        <div className="table-shell">
                            <div className="table-wrap">
                                <table className="table">
                                    <thead>
                                        <tr>
                                            <th className="sort-header" onClick={() => toggleSort('timestamp')}>
                                                Timestamp
                                                <span className={`sort-indicator${sortBy === 'timestamp' ? ' is-active' : ''}`} aria-hidden="true">
                                                    {sortBy === 'timestamp' && sortDir === 'desc' ? '▼' : '▲'}
                                                </span>
                                            </th>
                                            <th className="sort-header" onClick={() => toggleSort('user')}>
                                                <span className="sort-header-inner">
                                                    <span>User<br />Account</span>
                                                    <span className={`sort-indicator${sortBy === 'user' ? ' is-active' : ''}`} aria-hidden="true">
                                                        {sortBy === 'user' && sortDir === 'desc' ? '▼' : '▲'}
                                                    </span>
                                                </span>
                                            </th>
                                            <th className="sort-header" onClick={() => toggleSort('action')}>
                                                <span className="sort-header-inner">
                                                    <span>Action<br />Executed</span>
                                                    <span className={`sort-indicator${sortBy === 'action' ? ' is-active' : ''}`} aria-hidden="true">
                                                        {sortBy === 'action' && sortDir === 'desc' ? '▼' : '▲'}
                                                    </span>
                                                </span>
                                            </th>
                                            <th className="sort-header" onClick={() => toggleSort('module')}>
                                                <span className="sort-header-inner">
                                                    <span>Target<br />Module</span>
                                                    <span className={`sort-indicator${sortBy === 'module' ? ' is-active' : ''}`} aria-hidden="true">
                                                        {sortBy === 'module' && sortDir === 'desc' ? '▼' : '▲'}
                                                    </span>
                                                </span>
                                            </th>
                                            <th>Actions</th>
                                        </tr>
                                    </thead>
                                    <tbody>
                                        {sortedLogs.map((item) => (
                                            <tr key={item.id} className="row-clickable" onClick={() => setDetail(item)}>
                                                <td className="txn-date">{item.timestamp || item.created_at_human}</td>
                                                <td><strong>{highlight(item.user_name, search)}</strong></td>
                                                <td>{highlight(cleanDisplayText(item.description || item.action_label), search)}</td>
                                                <td><span className="pill pill-info">{highlight(item.module, search)}</span></td>
                                                <td className="actions-cell">
                                                    <button
                                                        type="button"
                                                        className="btn btn-ghost btn-sm"
                                                        onClick={(e) => {
                                                            e.stopPropagation();
                                                            setDetail(item);
                                                        }}
                                                    >
                                                        View
                                                    </button>
                                                </td>
                                            </tr>
                                        ))}
                                    </tbody>
                                </table>

                                {logs.length === 0 && (
                                    <div className="table-empty table-empty-solid">
                                        <span className="table-empty-icon" aria-hidden="true">
                                            <svg viewBox="0 0 24 24" width="24" height="24" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round">
                                                <circle cx="11" cy="11" r="8" />
                                                <path d="M21 21l-4.35-4.35" />
                                            </svg>
                                        </span>
                                        <p className="table-empty-title">
                                            {hasActiveFilters ? 'No matching audit entries' : 'No audit logs yet'}
                                        </p>
                                        <p className="table-empty-sub">
                                            {hasActiveFilters
                                                ? 'Try widening your date range or clearing the filters.'
                                                : 'System actions across products, stock, categories, suppliers, and accounts will appear here.'}
                                        </p>
                                    </div>
                                )}
                            </div>
                        </div>

                        {total > 0 && (
                            <div className="pagination">
                                <button
                                    type="button"
                                    className="btn btn-ghost btn-sm page-btn"
                                    disabled={page <= 1}
                                    onClick={() => setPage((p) => Math.max(1, p - 1))}
                                    aria-label="Previous page"
                                >
                                    <svg className="page-chevron" viewBox="0 0 24 24" width="16" height="16" aria-hidden="true">
                                        <path d="M15 18l-6-6 6-6" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" />
                                    </svg>
                                </button>
                                <span className="page-count">{page}</span>
                                <button
                                    type="button"
                                    className="btn btn-ghost btn-sm page-btn"
                                    disabled={page >= lastPage}
                                    onClick={() => setPage((p) => Math.min(lastPage, p + 1))}
                                    aria-label="Next page"
                                >
                                    <svg className="page-chevron" viewBox="0 0 24 24" width="16" height="16" aria-hidden="true">
                                        <path d="M9 18l6-6-6-6" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" />
                                    </svg>
                                </button>
                                <span className="page-detail">
                                    {Math.min(page * PER_PAGE, total)} of {total}
                                </span>
                            </div>
                        )}
                    </section>
                </div>
            )}

            {exportModalOpen && (
                <Modal
                    title="Export Audit Logs (Excel)"
                    description="Choose the date range to include in your Excel report."
                    loading={exporting}
                    onClose={() => { if (!exporting) setExportModalOpen(false); }}
                >
                    <form className="form" onSubmit={handleExportExcel} noValidate>
                        {exportModalError && (
                            <div className="alert alert-error" role="alert"><span>{exportModalError}</span></div>
                        )}
                        <div className="field">
                            <label htmlFor="audit-export-range">Date range</label>
                            <select
                                id="audit-export-range"
                                value={exportRange}
                                disabled={exporting}
                                onChange={(e) => handleExportRangeChange(e.target.value)}
                            >
                                <option value="all">All audit logs</option>
                                <option value="1d">Last 24 hours</option>
                                <option value="1w">Last 7 days</option>
                                <option value="1m">Last 30 days</option>
                                <option value="custom">Custom date range</option>
                            </select>
                        </div>

                        {exportRange === 'custom' && (
                            <div className="field-row">
                                <div className="field">
                                    <label htmlFor="audit-export-from">From date</label>
                                    <input
                                        id="audit-export-from"
                                        type="date"
                                        value={exportFrom}
                                        max={exportTo || undefined}
                                        disabled={exporting}
                                        onChange={(e) => {
                                            setExportFrom(e.target.value);
                                            setExportModalError(null);
                                        }}
                                    />
                                </div>
                                <div className="field">
                                    <label htmlFor="audit-export-to">To date</label>
                                    <input
                                        id="audit-export-to"
                                        type="date"
                                        value={exportTo}
                                        min={exportFrom || undefined}
                                        disabled={exporting}
                                        onChange={(e) => {
                                            setExportTo(e.target.value);
                                            setExportModalError(null);
                                        }}
                                    />
                                </div>
                            </div>
                        )}

                        <div className="modal-actions modal-actions-center">
                            <button
                                type="button"
                                className="btn btn-ghost"
                                disabled={exporting}
                                onClick={() => setExportModalOpen(false)}
                            >
                                Cancel
                            </button>
                            <button type="submit" className="btn btn-primary" disabled={exporting}>
                                {exporting ? 'Exporting…' : 'Download Excel'}
                            </button>
                        </div>
                    </form>
                </Modal>
            )}

            {retentionOpen && (
                <>
                <Modal
                    title="Audit Log Auto-Delete"
                    titleIcon={MODAL_INFO_ICON}
                    titleTip="Set up automatic deletion or delete old audit logs right now."
                    className="modal-backup-unified"
                    loading={savingRetention && !manualDeleteDialog && !autoSaveConfirmOpen}
                    onClose={() => !savingRetention && setRetentionOpen(false)}
                >
                    {retentionModeView === null ? (
                        <div className="backup-cards-wrap">
                            <div className="backup-mode-cards">
                                <button
                                    type="button"
                                    className="backup-choice-card"
                                    onClick={() => {
                                        const plus5 = getManilaPlusHours(5);
                                        const nextDraft = {
                                            enabled: retention.enabled,
                                            mode: retention.mode,
                                            retention_days: retention.retention_days,
                                            delete_before_date: plus5.date,
                                            run_time: plus5.time,
                                            module: retention.module || 'all-pages',
                                        };
                                        setRetentionError(null);
                                        setRetentionDraft(nextDraft);
                                        setRetentionInitialDraft(nextDraft);
                                        setRetentionModeView('automatic');
                                    }}
                                >
                                    <span className="backup-stat-icon" aria-hidden="true">
                                        <svg viewBox="0 0 24 24" width="24" height="24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                                            <circle cx="12" cy="12" r="9" />
                                            <polyline points="12 7 12 12 15 15" />
                                        </svg>
                                    </span>
                                    <strong className="backup-stat-title">Automatic Delete</strong>
                                    <span className="backup-stat-desc">
                                        {retention.enabled
                                            ? (retention.mode === 'date' && retention.delete_before_date
                                                ? `On or before ${retention.delete_before_date} at ${formatTime12h(retention.run_time || '01:30')}.`
                                                : `Older than ${retention.retention_days} days at ${formatTime12h(retention.run_time || '01:30')}.`)
                                            : 'Delete old audit logs automatically on a schedule.'}
                                    </span>
                                    <span className={`pill ${retention.enabled ? 'pill-ok' : 'pill-neutral'}`}>
                                        {retention.enabled ? 'Auto · Active' : 'Auto'}
                                    </span>
                                </button>

                                <button
                                    type="button"
                                    className="backup-choice-card"
                                    onClick={() => {
                                        setRetentionError(null);
                                        setRetentionDraft((cur) => ({
                                            ...cur,
                                            mode: 'date',
                                            delete_before_date: isoDateOffset(0),
                                        }));
                                        setRetentionModeView('manual');
                                    }}
                                >
                                    <span className="backup-stat-icon" aria-hidden="true">
                                        <svg viewBox="0 0 24 24" width="24" height="24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                                            <polyline points="3 6 5 6 21 6" />
                                            <path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6m3 0V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2" />
                                            <line x1="10" y1="11" x2="10" y2="17" />
                                            <line x1="14" y1="11" x2="14" y2="17" />
                                        </svg>
                                    </span>
                                    <strong className="backup-stat-title">Manual Delete</strong>
                                    <span className="backup-stat-desc">
                                        Delete old audit logs right now.
                                    </span>
                                    <span className="pill pill-neutral">Manual</span>
                                </button>
                            </div>

                            <div className="modal-actions modal-actions-center">
                                <button
                                    type="button"
                                    className="btn btn-ghost"
                                    onClick={() => setRetentionOpen(false)}
                                >
                                    Cancel
                                </button>
                            </div>
                        </div>
                    ) : retentionModeView === 'automatic' ? (
                        <form
                            className="form backup-step-form"
                            onSubmit={(e) => {
                                e.preventDefault();
                                setRetentionError(null);
                                if (retentionDraft.mode === 'date' && !retentionDraft.delete_before_date) {
                                    setRetentionError('Please choose a cutoff date.');
                                    return;
                                }
                                if (!hasAutoDeleteChanges) return;
                                setAutoSaveConfirmOpen(true);
                            }}
                        >
                            <div className="backup-step-fields">
                                <div className="dev-switch-row">
                                    <div>
                                        <strong className="label-with-tip">
                                            Enable auto-delete
                                            <InfoTip text="Turn this on to delete old audit logs automatically." />
                                        </strong>
                                        <small>
                                            {retentionDraft.enabled
                                                ? 'Auto-delete is turned on.'
                                                : 'Auto-delete is turned off.'}
                                        </small>
                                    </div>
                                    <button
                                        type="button"
                                        role="switch"
                                        aria-checked={retentionDraft.enabled}
                                        aria-label="Toggle Audit Log Auto-Delete"
                                        className={`dev-switch${retentionDraft.enabled ? ' is-on' : ''}`}
                                        onClick={() => {
                                            if (savingRetention || autoSaveConfirmOpen) return;
                                            setRetentionDraft((cur) => ({ ...cur, enabled: !cur.enabled }));
                                        }}
                                    />
                                </div>

                                <div className="backup-field-row">
                                    <label className="field">
                                        <span className="field-label label-with-tip">
                                            Delete by <span className="text-danger">*</span>
                                            <InfoTip text="Choose whether to delete logs by number of days or by a cutoff date." />
                                        </span>
                                        <select
                                            value={retentionDraft.mode}
                                            onChange={(e) => {
                                                if (savingRetention || autoSaveConfirmOpen) return;
                                                const nextMode = e.target.value;
                                                const plus5 = getManilaPlusHours(5);
                                                updateAutoDraft((cur) => ({
                                                    ...cur,
                                                    mode: nextMode,
                                                    delete_before_date: nextMode === 'date'
                                                        ? (retentionInitialDraft?.delete_before_date || plus5.date)
                                                        : cur.delete_before_date,
                                                }));
                                            }}
                                        >
                                            <option value="date">Exact Date (On or before)</option>
                                            <option value="days">Log Age (By days)</option>
                                        </select>
                                    </label>

                                    {retentionDraft.mode === 'days' ? (
                                        <label className="field">
                                            <span className="field-label label-with-tip">
                                                Older than <span className="text-danger">*</span>
                                                <InfoTip text="Audit logs older than this will be deleted automatically." />
                                            </span>
                                            <select
                                                value={String(retentionDraft.retention_days)}
                                                onChange={(e) => {
                                                    if (savingRetention || autoSaveConfirmOpen) return;
                                                    updateAutoDraft((cur) => ({ ...cur, retention_days: Number(e.target.value) }));
                                                }}
                                            >
                                                <option value="7">7 days</option>
                                                <option value="14">14 days</option>
                                                <option value="30">30 days</option>
                                                <option value="60">60 days</option>
                                                <option value="90">90 days</option>
                                                <option value="180">180 days</option>
                                                <option value="365">365 days (1 year)</option>
                                            </select>
                                        </label>
                                    ) : (
                                        <label className="field">
                                            <span className="field-label label-with-tip">
                                                On or before <span className="text-danger">*</span>
                                                <InfoTip text="Audit logs recorded on or before this date will be deleted." />
                                            </span>
                                            <input
                                                type="date"
                                                value={retentionDraft.delete_before_date}
                                                onChange={(e) => {
                                                    if (savingRetention || autoSaveConfirmOpen) return;
                                                    updateAutoDraft((cur) => ({ ...cur, delete_before_date: e.target.value }));
                                                }}
                                            />
                                        </label>
                                    )}
                                </div>

                                <div className="backup-field-row">
                                    <label className="field">
                                        <span className="field-label label-with-tip">
                                            Delete type <span className="text-danger">*</span>
                                            <InfoTip text="Choose All Audit Logs or select a specific page to delete logs from." />
                                        </span>
                                        <select
                                            value={retentionDraft.module}
                                            onChange={(e) => {
                                                if (savingRetention || autoSaveConfirmOpen) return;
                                                updateAutoDraft((cur) => ({ ...cur, module: e.target.value }));
                                            }}
                                        >
                                            <option value="all-pages">All Pages (Clear All Data)</option>
                                            <option value="all">All Audit Logs</option>
                                            <option value="stock-inventory">Receive Stock</option>
                                            <option value="products">Products</option>
                                            <option value="categories">Categories</option>
                                            <option value="suppliers">Suppliers</option>
                                            <option value="transactions">Transactions</option>
                                            <option value="order-suggestions">Order Suggestions</option>
                                            <option value="users">Users</option>
                                            <option value="backups">Backups</option>
                                        </select>
                                    </label>

                                    <label className="field">
                                        <span className="field-label label-with-tip">
                                            Time (Manila) <span className="text-danger">*</span>
                                            <InfoTip text="Manila time for scheduled auto-delete or cutoff time when using Exact Date." />
                                        </span>
                                        <input
                                            type="time"
                                            value={retentionDraft.run_time}
                                            onChange={(e) => {
                                                if (savingRetention || autoSaveConfirmOpen) return;
                                                updateAutoDraft((cur) => ({ ...cur, run_time: e.target.value }));
                                            }}
                                            required
                                        />
                                    </label>
                                </div>

                                {retentionError && (
                                    <p className="text-danger" style={{ fontSize: '13px', margin: 0 }}>{retentionError}</p>
                                )}
                            </div>

                            <div className="modal-actions modal-actions-center">
                                <button
                                    type="button"
                                    className="btn btn-ghost"
                                    onClick={() => {
                                        if (savingRetention || autoSaveConfirmOpen) return;
                                        setRetentionError(null);
                                        setRetentionModeView(null);
                                    }}
                                >
                                    Back
                                </button>
                                <button
                                    type="submit"
                                    className="btn btn-primary"
                                    disabled={!hasAutoDeleteChanges}
                                >
                                    Save
                                </button>
                            </div>
                        </form>
                    ) : (
                        <form
                            className="form backup-step-form"
                            onSubmit={async (e) => {
                                e.preventDefault();
                                if (checkingManualDelete || savingRetention) return;
                                setRetentionError(null);
                                if (retentionDraft.mode === 'date' && !retentionDraft.delete_before_date) {
                                    setRetentionError('Please choose a cutoff date.');
                                    return;
                                }
                                setCheckingManualDelete(true);
                                try {
                                    const preview = await get('/api/activity/retention', {
                                        preview: 1,
                                        mode: retentionDraft.mode,
                                        retention_days: Number(retentionDraft.retention_days || 90),
                                        delete_before_date: retentionDraft.mode === 'date' ? retentionDraft.delete_before_date : '',
                                        run_time: '23:59',
                                        module: retentionDraft.module || 'all-pages',
                                    });
                                    const matchCount = Number(preview?.pending_count ?? 0);
                                    if (matchCount <= 0) {
                                        setManualDeleteDialog({ kind: 'empty' });
                                    } else {
                                        setManualDeleteDialog({ kind: 'confirm', count: matchCount });
                                    }
                                } catch (err) {
                                    setRetentionError(validationMessages(err)[0] ?? err.message ?? 'Could not check matching records.');
                                } finally {
                                    setCheckingManualDelete(false);
                                }
                            }}
                        >
                            <div className="backup-step-fields">
                                <div className="backup-field-row">
                                    <label className="field">
                                        <span className="field-label label-with-tip">
                                            Delete by <span className="text-danger">*</span>
                                            <InfoTip text="Choose whether to delete logs by number of days or by a cutoff date." />
                                        </span>
                                        <select
                                            value={retentionDraft.mode}
                                            onChange={(e) => {
                                                const nextMode = e.target.value;
                                                setRetentionDraft((cur) => ({
                                                    ...cur,
                                                    mode: nextMode,
                                                    delete_before_date: nextMode === 'date' ? isoDateOffset(0) : cur.delete_before_date,
                                                }));
                                            }}
                                        >
                                            <option value="date">Exact Date (On or before)</option>
                                            <option value="days">Log Age (By days)</option>
                                        </select>
                                    </label>

                                    {retentionDraft.mode === 'days' ? (
                                        <label className="field">
                                            <span className="field-label label-with-tip">
                                                Older than <span className="text-danger">*</span>
                                                <InfoTip text="Audit logs older than this will be permanently deleted right now." />
                                            </span>
                                            <select
                                                value={String(retentionDraft.retention_days)}
                                                onChange={(e) => setRetentionDraft((cur) => ({ ...cur, retention_days: Number(e.target.value) }))}
                                            >
                                                <option value="7">7 days</option>
                                                <option value="14">14 days</option>
                                                <option value="30">30 days</option>
                                                <option value="60">60 days</option>
                                                <option value="90">90 days</option>
                                                <option value="180">180 days</option>
                                                <option value="365">365 days (1 year)</option>
                                            </select>
                                        </label>
                                    ) : (
                                        <label className="field">
                                            <span className="field-label label-with-tip">
                                                On or before <span className="text-danger">*</span>
                                                <InfoTip text="All audit logs recorded on or before this date will be permanently deleted right now." />
                                            </span>
                                            <input
                                                type="date"
                                                value={retentionDraft.delete_before_date}
                                                onChange={(e) => setRetentionDraft((cur) => ({ ...cur, delete_before_date: e.target.value }))}
                                            />
                                        </label>
                                    )}
                                </div>

                                <div className="backup-field-row">
                                    <label className="field">
                                        <span className="field-label label-with-tip">
                                            Delete type <span className="text-danger">*</span>
                                            <InfoTip text="Choose All Pages (Clear All Data), All Audit Logs, or select a specific page to delete records from." />
                                        </span>
                                        <select
                                            value={retentionDraft.module}
                                            onChange={(e) => setRetentionDraft((cur) => ({ ...cur, module: e.target.value }))}
                                        >
                                            <option value="all-pages">All Pages (Clear All Data)</option>
                                            <option value="all">All Audit Logs</option>
                                            <option value="stock-inventory">Receive Stock</option>
                                            <option value="products">Products</option>
                                            <option value="categories">Categories</option>
                                            <option value="suppliers">Suppliers</option>
                                            <option value="transactions">Transactions</option>
                                            <option value="order-suggestions">Order Suggestions</option>
                                            <option value="users">Users</option>
                                            <option value="backups">Backups</option>
                                        </select>
                                    </label>
                                </div>

                                {retentionError && (
                                    <p className="text-danger" style={{ fontSize: '13px', margin: 0 }}>{retentionError}</p>
                                )}
                            </div>

                            <div className="modal-actions modal-actions-center">
                                <button
                                    type="button"
                                    className="btn btn-ghost"
                                    onClick={() => {
                                        if (checkingManualDelete || savingRetention) return;
                                        setRetentionError(null);
                                        setRetentionModeView(null);
                                    }}
                                >
                                    Back
                                </button>
                                <button
                                    type="submit"
                                    className="btn btn-danger"
                                >
                                    Delete Now
                                </button>
                            </div>
                        </form>
                    )}
                </Modal>

                {autoSaveConfirmOpen && (
                    <div
                        className="capacity-stacked-backdrop"
                        role="dialog"
                        aria-modal="true"
                        aria-labelledby="audit-auto-save-title"
                        onClick={(e) => {
                            if (!savingRetention && e.target === e.currentTarget) {
                                setAutoSaveConfirmOpen(false);
                            }
                        }}
                    >
                        <div className="capacity-stacked-modal">
                            <span className="capacity-stacked-icon" aria-hidden="true">
                                <svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                                    <circle cx="12" cy="12" r="10" />
                                    <line x1="12" y1="16" x2="12" y2="12" />
                                    <line x1="12" y1="8" x2="12.01" y2="8" />
                                </svg>
                            </span>
                            <h4 id="audit-auto-save-title" className="capacity-stacked-title">
                                {retentionDraft.enabled ? 'Save auto-delete schedule?' : 'Turn off auto-delete?'}
                            </h4>
                            <p className="capacity-stacked-desc">
                                {retentionDraft.enabled
                                    ? (retentionDraft.mode === 'date'
                                        ? `Automatic delete will run on ${retentionDraft.delete_before_date} at ${formatTime12h(retentionDraft.run_time)} (Manila) and turn off after.`
                                        : `Automatic delete will delete records older than ${retentionDraft.retention_days} days at ${formatTime12h(retentionDraft.run_time)} (Manila) and turn off after.`)
                                    : 'Scheduled automatic delete will be turned off.'}
                            </p>
                            <div className="modal-actions modal-actions-center">
                                <button
                                    type="button"
                                    className="btn btn-ghost"
                                    disabled={savingRetention}
                                    onClick={() => setAutoSaveConfirmOpen(false)}
                                >
                                    Cancel
                                </button>
                                <button
                                    type="button"
                                    className="btn btn-primary"
                                    disabled={savingRetention}
                                    onClick={() => handleSaveRetention(false)}
                                >
                                    {savingRetention ? 'Saving…' : 'Confirm'}
                                </button>
                            </div>
                        </div>
                    </div>
                )}

                {manualDeleteDialog && (
                    <div
                        className="capacity-stacked-backdrop"
                        role="dialog"
                        aria-modal="true"
                        aria-labelledby="audit-manual-delete-title"
                        onClick={(e) => {
                            if (!savingRetention && e.target === e.currentTarget) {
                                setManualDeleteDialog(null);
                            }
                        }}
                    >
                        <div className="capacity-stacked-modal">
                            {manualDeleteDialog.kind === 'empty' ? (
                                <>
                                    <span className="capacity-stacked-icon" aria-hidden="true">
                                        <svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                                            <circle cx="12" cy="12" r="10" />
                                            <line x1="12" y1="16" x2="12" y2="12" />
                                            <line x1="12" y1="8" x2="12.01" y2="8" />
                                        </svg>
                                    </span>
                                    <h4 id="audit-manual-delete-title" className="capacity-stacked-title">
                                        No Records to Delete
                                    </h4>
                                    <p className="capacity-stacked-desc">
                                        There are no matching records to delete for your selected date and type.
                                    </p>
                                    <div className="modal-actions modal-actions-center">
                                        <button
                                            type="button"
                                            className="btn btn-primary"
                                            onClick={() => setManualDeleteDialog(null)}
                                        >
                                            OK
                                        </button>
                                    </div>
                                </>
                            ) : (
                                <>
                                    <span className="capacity-stacked-icon is-danger" aria-hidden="true">
                                        <svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                                            <polyline points="3 6 5 6 21 6" />
                                            <path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6m3 0V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2" />
                                            <line x1="10" y1="11" x2="10" y2="17" />
                                            <line x1="14" y1="11" x2="14" y2="17" />
                                        </svg>
                                    </span>
                                    <h4 id="audit-manual-delete-title" className="capacity-stacked-title">
                                        Are you sure?
                                    </h4>
                                    <p className="capacity-stacked-desc">
                                        {retentionDraft.module === 'all-pages'
                                            ? `This will permanently delete ${manualDeleteDialog.count} matching record(s) across all pages. Admin accounts stay safe.`
                                            : `This will permanently delete ${manualDeleteDialog.count} matching audit log(s). This cannot be undone.`}
                                    </p>
                                    <div className="modal-actions modal-actions-center">
                                        <button
                                            type="button"
                                            className="btn btn-ghost"
                                            disabled={savingRetention}
                                            onClick={() => setManualDeleteDialog(null)}
                                        >
                                            Cancel
                                        </button>
                                        <button
                                            type="button"
                                            className="btn btn-danger"
                                            disabled={savingRetention}
                                            onClick={() => handleSaveRetention(true)}
                                        >
                                            {savingRetention ? 'Deleting…' : 'Delete Now'}
                                        </button>
                                    </div>
                                </>
                            )}
                        </div>
                    </div>
                )}
                </>
            )}

            {detail && (
                <Modal
                    onClose={() => setDetail(null)}
                    noClose
                    title={
                        <span className="activity-detail-title">
                            <span className="activity-detail-infoicon" aria-hidden="true">
                                <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                                    <circle cx="12" cy="12" r="9" />
                                    <path d="M12 8h.01M11 12h1v4h1" />
                                </svg>
                            </span>
                            <span>Audit entry details</span>
                        </span>
                    }
                    className="modal-activity"
                >
                    <dl className="activity-detail-list">
                        <div className="activity-detail-item">
                            <dt>Action</dt>
                            <dd>{detail.action_label}</dd>
                        </div>
                        <div className="activity-detail-item">
                            <dt>Module</dt>
                            <dd><span className="pill pill-info">{detail.module}</span></dd>
                        </div>
                        <div className="activity-detail-item">
                            <dt>User</dt>
                            <dd>
                                {detail.user_name}
                                {detail.user_role && <span className="activity-role">{detail.user_role}</span>}
                            </dd>
                        </div>
                        <div className="activity-detail-item">
                            <dt>Timestamp</dt>
                            <dd>{detail.timestamp}</dd>
                        </div>
                        {detail.subject_name && (
                            <div className="activity-detail-item">
                                <dt>Target</dt>
                                <dd>{cleanDisplayText(detail.subject_name)}</dd>
                            </div>
                        )}
                        <div className="activity-detail-item">
                            <dt>Summary</dt>
                            <dd>{cleanDisplayText(detail.description)}</dd>
                        </div>
                        {activityChanges(detail).length > 0 && (
                            <div className="activity-detail-item">
                                <dt>Changes made</dt>
                                <dd>
                                    <ul className="activity-detail-changes">
                                        {activityChanges(detail).map((line, i) => (
                                            <li key={i}>{line}</li>
                                        ))}
                                    </ul>
                                </dd>
                            </div>
                        )}
                    </dl>
                    <div className="modal-actions modal-actions-center">
                        <button type="button" className="btn btn-ghost" onClick={() => setDetail(null)}>
                            Close
                        </button>
                    </div>
                </Modal>
            )}
        </div>
    );
}
