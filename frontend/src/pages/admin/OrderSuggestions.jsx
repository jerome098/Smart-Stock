import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { usePageLoadbar } from '../../components/PageLoadbar.jsx';
import Modal, { MODAL_INFO_ICON } from '../../components/Modal.jsx';
import InfoTip from '../../components/InfoTip.jsx';
import ConfirmDialog from '../../components/ConfirmDialog.jsx';
import MessageDialog from '../../components/MessageDialog.jsx';
import SampleDataModal from '../../components/SampleDataModal.jsx';
import DevOnly from '../../components/DevOnly.jsx';
import Alert, { Toast } from '../../components/Feedback.jsx';
import { exportFile, del, get, post, validationMessages } from '../../lib/api.js';
import { formatPeso } from '../../lib/format.js';
import { clearConnectedNav, notifyConnectedNav } from '../../lib/navBadges.js';

const TABS = [
    {
        key: 'active',
        label: 'Active',
        title: 'Active Order Suggestions',
        description: 'Items currently due for restocking based on sales demand.',
    },
    {
        key: 'ordered',
        label: 'Ordered',
        title: 'Ordered Suggestions',
        description: 'Restock suggestions already marked as ordered.',
    },
    {
        key: 'dismissed',
        label: 'Dismissed',
        title: 'Dismissed Suggestions',
        description: 'Restock suggestions reviewed and dismissed by an admin.',
    },
];

const PER_PAGE = 6;

// Urgency ranking matches the backend / Jira SS-35 levels (critical first).
const URGENCY_RANK = { critical: 0, low: 1 };

// Column → row-field accessors for the client-side table sort.
const SORT_FIELDS = {
    name: (s) => s.name,
    sku: (s) => s.sku,
    stock: (s) => Number(s.current_stock ?? 0),
    avg_daily: (s) => Number(s.avg_daily ?? 0),
    reorder_point: (s) => Number(s.reorder_point ?? 0),
    suggested_qty: (s) => Number(s.suggested_qty ?? 0),
    est_cost: (s) => Number(s.est_cost ?? 0),
    urgency: (s) => URGENCY_RANK[s.urgency] ?? 99,
    reason: (s) => s.reason ?? '',
};

function urgencyClass(urgency) {
    if (urgency === 'critical') return 'pill-danger';
    return 'pill-warn';
}

function highlight(text, needle) {
    if (!needle) return text;
    const str = String(text ?? '');
    const idx = str.toLowerCase().indexOf(needle.toLowerCase());
    if (idx === -1) return text;
    return (
        <>
            {str.slice(0, idx)}
            <mark className="search-highlight">{str.slice(idx, idx + needle.length)}</mark>
            {str.slice(idx + needle.length)}
        </>
    );
}

// ── Recent Activity helpers ──────────────────────────────────────────────────

const ACTIVITY_TONE = {
    suggestion_ordered:   'ok',
    suggestion_dismissed: 'warn',
};

const ACTIVITY_VERB = {
    suggestion_ordered:   'Marked as ordered',
    suggestion_dismissed: 'Dismissed suggestion for',
};

const ACTIVITY_ICONS = {
    suggestion_ordered: (
        <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
            <path d="M20 6 9 17l-5-5" />
        </svg>
    ),
    suggestion_dismissed: (
        <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
            <circle cx="12" cy="12" r="9" />
            <path d="M8 12h8" />
        </svg>
    ),
    default: (
        <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
            <circle cx="12" cy="12" r="9" />
            <path d="M12 8h.01M11 12h1v4h1" />
        </svg>
    ),
};

function activitySummary(item) {
    const verb = ACTIVITY_VERB[item.action];
    if (verb && item.subject_name) return `${verb} ${item.subject_name}`;
    const full = String(item.description ?? '');
    const colon = full.indexOf(':');
    return colon > 0 ? full.slice(0, colon) : full;
}

function activityChanges(item) {
    const explicit = item?.meta?.changes;
    if (Array.isArray(explicit) && explicit.length > 0) {
        return explicit.map((c) => c.text ?? String(c));
    }
    const meta = item?.meta ?? {};
    const lines = [];
    if (meta.sku)           lines.push(`SKU ${meta.sku}`);
    if (meta.suggested_qty) lines.push(`Suggested qty ${meta.suggested_qty}`);
    if (meta.urgency)       lines.push(`Urgency ${meta.urgency}`);
    return lines;
}

import { useConfirm } from '../../components/ConfirmProvider.jsx';

export default function OrderSuggestions() {
    const { askConfirm } = useConfirm();
    const [status, setStatus] = useState('active');
    const [search, setSearch] = useState('');
    const [urgencyFilter, setUrgencyFilter] = useState('');
    const [categoryFilter, setCategoryFilter] = useState('');

    const [data, setData] = useState(null);
    const [loading, setLoading] = useState(true);
    usePageLoadbar(loading);
    const hasLoadedRef = useRef(false);

    const [busyId, setBusyId] = useState(null);
    const [forecasting, setForecasting] = useState(false);
    const [message, setMessage] = useState(null);
    const [error, setError] = useState(null);

    const [sortBy, setSortBy] = useState(null);
    const [sortDir, setSortDir] = useState(null);
    const [page, setPage] = useState(1);
    const [viewingSuggestion, setViewingSuggestion] = useState(null);
    const [actionConfirm, setActionConfirm] = useState(null);

    // Recent Activity
    const [activity, setActivity] = useState([]);
    const [activityDetail, setActivityDetail] = useState(null);
    const [activityPage, setActivityPage] = useState(1);
    const [clearConfirm, setClearConfirm] = useState(false);
    const [clearing, setClearing] = useState(false);
    const [clearError, setClearError] = useState(null);
    const [activityOptionsOpen, setActivityOptionsOpen] = useState(false);
    const activityOptionsRef = useRef(null);
    const [suggestionsOptionsOpen, setSuggestionsOptionsOpen] = useState(false);
    const suggestionsOptionsRef = useRef(null);
    const [seeding, setSeeding] = useState(false);
    const [seedModalOpen, setSeedModalOpen] = useState(false);
    const [seedError, setSeedError] = useState(null);
    const [deleteAllConfirm, setDeleteAllConfirm] = useState(false);
    const [deletingAll, setDeletingAll] = useState(false);
    const [deleteAllError, setDeleteAllError] = useState(null);
    const [emptyNotice, setEmptyNotice] = useState(null);
    const [exporting, setExporting] = useState(false);
    const [exportModalOpen, setExportModalOpen] = useState(false);
    const [exportStatus, setExportStatus] = useState('');
    const [exportUrgency, setExportUrgency] = useState('');
    const [exportRange, setExportRange] = useState('');
    const [exportFrom, setExportFrom] = useState('');
    const [exportTo, setExportTo] = useState('');
    const [exportModalError, setExportModalError] = useState(null);
    const ACTIVITY_PER_PAGE = 3;

    const load = useCallback(async (silent = false) => {
        if (!silent) setLoading(true);
        setError(null);

        try {
            const [suggestions, feed] = await Promise.all([
                get('/api/dashboard/order-suggestions', { status: 'all' }),
                get('/api/activity/recent', {
                    limit: 12,
                    actions: 'suggestion_ordered,suggestion_dismissed',
                }).catch(() => null),
            ]);
            setData(suggestions);
            setActivity(Array.isArray(feed) ? feed : []);
            hasLoadedRef.current = true;
        } catch (err) {
            setError(err.message);
        } finally {
            setLoading(false);
        }
    }, []);

    useEffect(() => {
        // Initial load paints the skeleton; tab changes update smoothly in place
        load(hasLoadedRef.current);
    }, [load]);

    const refresh = useCallback(() => load(true), [load]);

    // Options dropdowns (kebabs) on Order Suggestions and Recent Activity card
    // headers: close on outside click and Escape, matching the other admin pages.
    useEffect(() => {
        if (!activityOptionsOpen && !suggestionsOptionsOpen) {
            return;
        }

        const onDown = (event) => {
            if (activityOptionsRef.current && !activityOptionsRef.current.contains(event.target)) {
                setActivityOptionsOpen(false);
            }
            if (suggestionsOptionsRef.current && !suggestionsOptionsRef.current.contains(event.target)) {
                setSuggestionsOptionsOpen(false);
            }
        };

        const onKey = (event) => {
            if (event.key === 'Escape') {
                setActivityOptionsOpen(false);
                setSuggestionsOptionsOpen(false);
            }
        };

        document.addEventListener('mousedown', onDown);
        document.addEventListener('keydown', onKey);

        return () => {
            document.removeEventListener('mousedown', onDown);
            document.removeEventListener('keydown', onKey);
        };
    }, [activityOptionsOpen, suggestionsOptionsOpen]);

    function formatIsoDate(date) {
        const y = date.getFullYear();
        const m = String(date.getMonth() + 1).padStart(2, '0');
        const d = String(date.getDate()).padStart(2, '0');
        return `${y}-${m}-${d}`;
    }

    function openExportModal() {
        setExportStatus('');
        setExportUrgency('');
        setExportRange('');
        setExportFrom('');
        setExportTo('');
        setExportModalError(null);
        setExportModalOpen(true);
    }

    async function handleExport(event) {
        if (event) event.preventDefault();
        if (exporting) return;

        if (!exportStatus) {
            setExportModalError('Please choose which order suggestions to export.');
            return;
        }
        if (!exportUrgency) {
            setExportModalError('Please choose an urgency level to export.');
            return;
        }
        if (!exportRange) {
            setExportModalError('Please choose a data range to export.');
            return;
        }
        if (exportRange === 'custom') {
            if (!exportFrom || !exportTo) {
                setExportModalError('Please select both From and To dates.');
                return;
            }
            if (exportFrom > exportTo) {
                setExportModalError('From date cannot be later than To date.');
                return;
            }
        }

        const params = { status: exportStatus };
        if (exportUrgency !== 'all') {
            params.urgency = exportUrgency;
        }
        if (exportRange === '1d' || exportRange === '1w' || exportRange === '1m') {
            const today = new Date();
            const start = new Date(today);
            if (exportRange === '1d') start.setDate(today.getDate() - 1);
            if (exportRange === '1w') start.setDate(today.getDate() - 7);
            if (exportRange === '1m') start.setDate(today.getDate() - 30);
            params.date_from = formatIsoDate(start);
            params.date_to = formatIsoDate(today);
        } else if (exportRange === 'custom') {
            params.date_from = exportFrom;
            params.date_to = exportTo;
        }

        setExporting(true);
        setExportModalError(null);

        try {
            await exportFile('/api/dashboard/order-suggestions/export', params, 'smart-stock-order-suggestions.csv');
            setExportModalOpen(false);
            setMessage('Order suggestions exported successfully.');
        } catch (err) {
            setExportModalError(
                validationMessages(err)[0] ?? err.message ?? 'Could not export order suggestions.',
            );
        } finally {
            setExporting(false);
        }
    }

    async function handleClearActivity() {
        setClearing(true);
        setClearError(null);

        try {
            const response = await del(
                '/api/activity/recent?actions=suggestion_ordered,suggestion_dismissed',
            );

            setClearConfirm(false);
            setActivity([]);
            clearConnectedNav('suggestionAdded');
            setActivityPage(1);
            setMessage(response?.message ?? 'Activity list cleared.');
            await refresh();
        } catch (err) {
            setClearError(validationMessages(err)[0] ?? err.message ?? 'Could not clear the activity list.');
        } finally {
            setClearing(false);
        }
    }

    async function handleSeedSuggestions(indices) {
        if (seeding) return;
        setSeeding(true);
        setSeedError(null);

        try {
            const response = await post('/api/dashboard/order-suggestions/seed', { indices });
            setSeedModalOpen(false);
            setMessage(response?.message ?? 'Sample order suggestions added.');
            notifyConnectedNav('suggestionAdded', response?.created ?? indices.length);
            if ((response?.created_products ?? 0) > 0) {
                notifyConnectedNav('productAdded', response.created_products);
            }
            if ((response?.created_sales ?? 0) > 0) {
                notifyConnectedNav('saleCompleted', response.created_sales);
            }
            if ((response?.created_categories ?? 0) > 0) {
                notifyConnectedNav('categoriesSynced', response.created_categories);
            }
            if ((response?.created_suppliers ?? 0) > 0) {
                notifyConnectedNav('suppliersSynced', response.created_suppliers);
            }
            await refresh();
        } catch (err) {
            setSeedError(validationMessages(err)[0] ?? err.message ?? 'Could not add the sample suggestions.');
        } finally {
            setSeeding(false);
        }
    }

    async function handleDeleteAllConfirm() {
        if (deletingAll) return;
        setDeletingAll(true);
        setDeleteAllError(null);

        try {
            const response = await del('/api/dashboard/order-suggestions');
            setDeleteAllConfirm(false);
            const deleted = Number(response?.deleted) || 0;
            clearConnectedNav('suggestionAdded');
            if (deleted > 0) {
                notifyConnectedNav('suggestionAdded', -deleted);
            }
            setMessage(response?.message ?? 'All order suggestions deleted.');
            await refresh();
        } catch (err) {
            setDeleteAllError(validationMessages(err)[0] ?? err.message ?? 'Could not delete order suggestions.');
        } finally {
            setDeletingAll(false);
        }
    }

    async function act(suggestion, action) {
        setBusyId(suggestion.id);
        setMessage(null);
        setError(null);

        try {
            const response = await post(`/api/dashboard/order-suggestions/${suggestion.id}/${action}`);
            setMessage(response.message);
            notifyConnectedNav('suggestionAdded', -1);
            if (action === 'ordered') {
                notifyConnectedNav('suggestionOrdered', 1);
            }
            await refresh();
        } catch (err) {
            setError(validationMessages(err)[0] ?? err.message);
        } finally {
            setBusyId(null);
            setActionConfirm(null);
        }
    }

    const [forecastModalOpen, setForecastModalOpen] = useState(false);
    const [forecastStep, setForecastStep] = useState(null);
    const [forecastError, setForecastError] = useState(null);
    const [catalogCategories, setCatalogCategories] = useState([]);
    const [forecastForm, setForecastForm] = useState({
        mode: 'ai',
        cover_days: 30,
        window_days: 30,
        safety_days: 7,
        category: '',
        season: 'normal',
        context_note: '',
    });

    async function openForecastModal() {
        setForecastError(null);
        setForecastStep(null);
        setForecastModalOpen(true);
        try {
            const res = await get('/api/categories');
            const list = Array.isArray(res) ? res : (Array.isArray(res?.categories) ? res.categories : []);
            setCatalogCategories(list.map((c) => c.name).filter(Boolean).sort((a, b) => a.localeCompare(b)));
        } catch {
            // Non-blocking: fall back to categories already present in suggestions.
        }
    }

    async function runForecast(event) {
        if (event) event.preventDefault();
        setForecasting(true);
        setForecastError(null);
        setMessage(null);
        setError(null);

        const safetyDays = Math.max(1, Math.min(30, Number(forecastForm.safety_days) || 7));

        try {
            const response = await post('/api/dashboard/order-suggestions/run', {
                mode: forecastForm.mode,
                cover_days: Number(forecastForm.cover_days) || 30,
                window_days: Number(forecastForm.window_days) || 30,
                safety_days: safetyDays,
                category: forecastForm.category || null,
                season: forecastForm.season || 'normal',
                context_note: forecastForm.mode === 'ai' ? (forecastForm.context_note.trim() || null) : null,
            });
            const stats = response.stats ?? {};
            const activeProducts = Number(stats.active_products ?? 0);
            const created = Number(stats.created ?? 0);
            const updated = Number(stats.updated ?? 0);
            const preserved = Number(stats.preserved ?? 0);

            setForecastModalOpen(false);

            if (activeProducts === 0) {
                setEmptyNotice({
                    title: 'Nothing to forecast',
                    description: forecastForm.category
                        ? `There are no active products under "${forecastForm.category}" yet.`
                        : 'There are no active products in your inventory yet. Receive stock in Stock Inventory first before running a forecast.',
                });
            } else if (created === 0 && updated === 0 && preserved === 0) {
                setEmptyNotice({
                    title: 'No restock suggestions found',
                    description: 'All matching active products currently have sufficient stock for the selected forecast horizon.',
                });
            } else {
                setMessage(
                    response.message
                        ?? `Forecasts recomputed. ${created} created, ${updated} updated, ${preserved} preserved.`,
                );
                setStatus('active');
                if (created > 0) {
                    notifyConnectedNav('suggestionAdded', created);
                }
            }
            await load(true);
        } catch (err) {
            setForecastError(validationMessages(err)[0] ?? err.message ?? 'Could not run forecast.');
        } finally {
            setForecasting(false);
        }
    }

    const allSuggestions = data?.suggestions ?? [];
    const suggestions = useMemo(
        () => (status === 'all' ? allSuggestions : allSuggestions.filter((s) => s.status === status)),
        [allSuggestions, status],
    );

    const categories = useMemo(() => {
        const set = new Set();
        suggestions.forEach((s) => {
            if (s.category && s.category !== '—') {
                set.add(s.category);
            }
        });
        return Array.from(set).sort((a, b) => a.localeCompare(b));
    }, [suggestions]);

    const filteredSuggestions = useMemo(() => {
        const needle = search.trim().toLowerCase();

        return suggestions.filter((s) => {
            if (needle) {
                const matches = [s.name, s.sku]
                    .filter(Boolean)
                    .some((val) => String(val).toLowerCase().includes(needle));
                if (!matches) return false;
            }

            if (urgencyFilter && s.urgency !== urgencyFilter) {
                return false;
            }

            if (categoryFilter && s.category !== categoryFilter) {
                return false;
            }

            return true;
        });
    }, [suggestions, search, urgencyFilter, categoryFilter]);

    const hasActiveFilters = Boolean(search.trim() || urgencyFilter || categoryFilter || status !== 'active');

    const clearFilters = () => {
        setSearch('');
        setUrgencyFilter('');
        setCategoryFilter('');
        if (status !== 'active') {
            handleTabChange('active');
        }
    };

    /** Column sort: 1st click asc → 2nd desc → 3rd back to default order. */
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

    // Reset page to 1 whenever filters, sorting, or tab change
    useEffect(() => {
        setPage(1);
    }, [search, urgencyFilter, categoryFilter, sortBy, sortDir, status]);

    const sortedSuggestions = useMemo(() => {
        const key = SORT_FIELDS[sortBy];
        if (!sortBy || !key) {
            return filteredSuggestions;
        }

        const dir = sortDir === 'asc' ? 1 : -1;
        return [...filteredSuggestions].sort((a, b) => {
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
    }, [filteredSuggestions, sortBy, sortDir]);

    const lastPage = Math.max(1, Math.ceil(sortedSuggestions.length / PER_PAGE));
    const safePage = Math.min(page, lastPage);
    const pagedSuggestions = useMemo(
        () => sortedSuggestions.slice((safePage - 1) * PER_PAGE, safePage * PER_PAGE),
        [sortedSuggestions, safePage],
    );

    // Activity pagination
    const activityLastPage = Math.max(1, Math.ceil(activity.length / ACTIVITY_PER_PAGE));
    const activitySafePage = Math.min(activityPage, activityLastPage);
    const pagedActivity = useMemo(
        () => activity.slice((activitySafePage - 1) * ACTIVITY_PER_PAGE, activitySafePage * ACTIVITY_PER_PAGE),
        [activity, activitySafePage],
    );
    useEffect(() => { setActivityPage(1); }, [activity.length]);

    const handleTabChange = (key) => {
        if (key === status) return;
        setStatus(key);
    };

    return (
        <>
        <div className="page">
            {/* Permanent hero header — never unmounts, provides loadbar indicator */}
            <section className="page-hero">
                <header className="page-head">
                    <div>
                        <h2>Order Suggestions</h2>
                        <p>Manage demand-based restock suggestions.</p>
                    </div>
                </header>
            </section>

            {message && <Toast tone="success" onClose={() => setMessage(null)}>{message}</Toast>}
            {error && <Alert tone="error" onClose={() => setError(null)}>{error}</Alert>}

            {loading ? (
                /* Loading phase: paints skeletons mirroring real page layout */
                <div className="page-loading-phase" aria-busy="true" aria-live="polite">
                    {/* Export Suggestions panel skeleton */}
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
                            <div className="filter-grid">
                                {[0, 1, 2].map((i) => (
                                    <div key={i} className="field">
                                        <span className="skeleton skeleton-sm" />
                                        <span className="skeleton" style={{ height: 42 }} />
                                    </div>
                                ))}
                                <div className="field">
                                    <span className="sr-only">Clear filters</span>
                                    <span className="skeleton" style={{ height: 42 }} />
                                </div>
                            </div>
                        </div>
                    </section>

                    {/* Order Suggestions table skeleton */}
                    <section className="card padded">
                        <div className="filter-head">
                            <div>
                                <span className="skeleton skeleton-lg" style={{ marginBottom: 8 }} />
                                <span className="skeleton skeleton-line skeleton-sm" />
                            </div>
                            <span className="skeleton" style={{ width: 118, height: 38, borderRadius: 8 }} />
                        </div>
                        <div className="table-shell">
                            <table className="table" aria-hidden="true">
                                <thead>
                                    <tr>
                                        {[0, 1, 2, 3, 4, 5].map((i) => (
                                            <th key={i}>
                                                <span className="skeleton skeleton-line skeleton-sm" style={{ width: '70%' }} />
                                            </th>
                                        ))}
                                    </tr>
                                </thead>
                                <tbody>
                                    {[0, 1, 2, 3, 4, 5].map((r) => (
                                        <tr key={r}>
                                            {[0, 1, 2, 3, 4, 5].map((c) => (
                                                <td key={c}>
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
                        <div className="pagination" aria-hidden="true">
                            <span className="skeleton" style={{ width: 34, height: 34 }} />
                            <span className="skeleton" style={{ width: 20, height: 12 }} />
                            <span className="skeleton" style={{ width: 34, height: 34 }} />
                        </div>
                    </section>
                </div>
            ) : (
                <div className="page-body">
                    {/* Export Suggestions primary action panel */}
                    <section className="card panel panel-add">
                        <header className="panel-head">
                            <div>
                                <h3>Export Suggestions</h3>
                                <p className="muted">Download the current order suggestions as a CSV file.</p>
                            </div>
                            <button
                                type="button"
                                className="btn btn-primary"
                                onClick={openExportModal}
                            >
                                Export CSV
                            </button>
                        </header>
                    </section>

                    {/* Search & Filter Options — fully functional */}
                    <section className="card padded">
                        <div className="filter-head">
                            <div>
                                <h3>Search & Filter Options</h3>
                                <p className="muted">Narrow order suggestions by product name, SKU, category or urgency.</p>
                            </div>
                        </div>
                        <div className="filter-shell">
                            <div className="filter-grid">
                                <label className="field">
                                    <span>Search</span>
                                    <input
                                        type="search"
                                        placeholder="Search product name or SKU…"
                                        value={search}
                                        onChange={(e) => setSearch(e.target.value)}
                                    />
                                </label>
                                <label className="field">
                                    <span>Category</span>
                                    <select
                                        className="input"
                                        value={categoryFilter}
                                        onChange={(e) => setCategoryFilter(e.target.value)}
                                    >
                                        <option value="">All categories</option>
                                        {categories.map((cat) => (
                                            <option key={cat} value={cat}>{cat}</option>
                                        ))}
                                    </select>
                                </label>
                                <label className="field">
                                    <span>Status</span>
                                    <select
                                        className="input"
                                        value={status}
                                        onChange={(e) => handleTabChange(e.target.value)}
                                    >
                                        {TABS.map((tab) => (
                                            <option key={tab.key} value={tab.key}>{tab.label}</option>
                                        ))}
                                    </select>
                                </label>
                                <label className="field">
                                    <span>Urgency</span>
                                    <select
                                        className="input"
                                        value={urgencyFilter}
                                        onChange={(e) => setUrgencyFilter(e.target.value)}
                                    >
                                        <option value="">All urgencies</option>
                                        <option value="critical">Critical</option>
                                        <option value="low">Low</option>
                                    </select>
                                </label>
                                <div className="field">
                                    <span className="sr-only">Clear filters</span>
                                    <button
                                        type="button"
                                        className="btn btn-ghost"
                                        onClick={clearFilters}
                                        disabled={!hasActiveFilters}
                                    >
                                        Clear Filters
                                    </button>
                                </div>
                            </div>
                        </div>
                    </section>

                    {/* Order Suggestions Table */}
                    <section className="card padded">
                        <div className="filter-head">
                            <div>
                                <h3>{(TABS.find((t) => t.key === status) ?? TABS[0]).title}</h3>
                                <p className="muted">{(TABS.find((t) => t.key === status) ?? TABS[0]).description}</p>
                            </div>
                            <div className="head-actions">
                                <button
                                    type="button"
                                    className="btn btn-primary"
                                    onClick={openForecastModal}
                                    disabled={forecasting}
                                >
                                    {forecasting ? 'Computing…' : 'Run forecast'}
                                </button>
                                <div className="activity-options" ref={suggestionsOptionsRef}>
                                    <button
                                        type="button"
                                        className="icon-btn is-outlined"
                                        onClick={() => setSuggestionsOptionsOpen((open) => !open)}
                                        aria-haspopup="menu"
                                        aria-expanded={suggestionsOptionsOpen}
                                        aria-label="Order suggestion options"
                                    >
                                        <svg viewBox="0 0 24 24" width="16" height="16" fill="currentColor" stroke="none" aria-hidden="true">
                                            <circle cx="12" cy="5" r="1.7" />
                                            <circle cx="12" cy="12" r="1.7" />
                                            <circle cx="12" cy="19" r="1.7" />
                                        </svg>
                                    </button>
                                    {suggestionsOptionsOpen && (
                                        <div className="activity-options-panel" role="menu" aria-label="Order suggestion options">
                                            {status === 'active' && (
                                                <DevOnly>
                                                <button
                                                    type="button"
                                                    className="activity-options-item"
                                                    role="menuitem"
                                                    disabled={seeding || deletingAll}
                                                    onClick={() => {
                                                        setSuggestionsOptionsOpen(false);
                                                        setSeedError(null);
                                                        setSeedModalOpen(true);
                                                    }}
                                                >
                                                    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                                                        <path d="M9 12h6m-6 3.75h6M9 4.5h6M6.75 6.75h10.5a1.5 1.5 0 011.5 1.5v10.5a1.5 1.5 0 01-1.5 1.5H6.75a1.5 1.5 0 01-1.5-1.5V8.25a1.5 1.5 0 011.5-1.5z" />
                                                    </svg>
                                                    <span>Add sample data</span>
                                                </button>
                                                </DevOnly>
                                            )}
                                            <button
                                                type="button"
                                                className="activity-options-item activity-options-danger"
                                                role="menuitem"
                                                disabled={seeding || deletingAll}
                                                onClick={() => {
                                                    setSuggestionsOptionsOpen(false);

                                                    if (suggestions.length === 0) {
                                                        setEmptyNotice({
                                                            title: 'No suggestions to delete',
                                                            description: 'The order suggestions list is already empty. Run a forecast on the Active tab first.',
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
                                                <span>Delete all suggestions</span>
                                            </button>
                                        </div>
                                    )}
                                </div>
                            </div>
                        </div>

                        <div className="table-shell">
                            <div className="table-wrap">
                                <table className="table suggestions-table">
                                    <thead>
                                        <tr>
                                            <th className="sort-header" onClick={() => toggleSort('name')}>
                                                Product
                                                <span className={`sort-indicator${sortBy === 'name' ? ' is-active' : ''}`} aria-hidden="true">
                                                    {sortBy === 'name' && sortDir === 'desc' ? '▼' : '▲'}
                                                </span>
                                            </th>
                                            <th className="sort-header" onClick={() => toggleSort('sku')} title="Stock Keeping Unit">
                                                SKU
                                                <span className={`sort-indicator${sortBy === 'sku' ? ' is-active' : ''}`} aria-hidden="true">
                                                    {sortBy === 'sku' && sortDir === 'desc' ? '▼' : '▲'}
                                                </span>
                                                <span className="th-sub">Stock Keeping Unit</span>
                                            </th>
                                            <th className="sort-header" onClick={() => toggleSort('stock')}>
                                                Stock
                                                <span className={`sort-indicator${sortBy === 'stock' ? ' is-active' : ''}`} aria-hidden="true">
                                                    {sortBy === 'stock' && sortDir === 'desc' ? '▼' : '▲'}
                                                </span>
                                            </th>
                                            <th className="sort-header" onClick={() => toggleSort('suggested_qty')} title="Suggested order quantity">
                                                Suggested
                                                <span className={`sort-indicator${sortBy === 'suggested_qty' ? ' is-active' : ''}`} aria-hidden="true">
                                                    {sortBy === 'suggested_qty' && sortDir === 'desc' ? '▼' : '▲'}
                                                </span>
                                            </th>
                                            <th className="sort-header" onClick={() => toggleSort('urgency')}>
                                                Urgency
                                                <span className={`sort-indicator${sortBy === 'urgency' ? ' is-active' : ''}`} aria-hidden="true">
                                                    {sortBy === 'urgency' && sortDir === 'desc' ? '▼' : '▲'}
                                                </span>
                                            </th>
                                            {status === 'active' && <th>Actions</th>}
                                        </tr>
                                    </thead>
                                    <tbody>
                                        {pagedSuggestions.map((suggestion) => (
                                            <tr
                                                key={suggestion.id}
                                                className="row-clickable"
                                                onClick={() => setViewingSuggestion(suggestion)}
                                            >
                                                <td>
                                                    <strong>{highlight(suggestion.name, search)}</strong>
                                                </td>
                                                <td className="muted mono">
                                                    {highlight(suggestion.sku, search)}
                                                </td>
                                                <td className="num-cell">{suggestion.current_stock}</td>
                                                <td className="num-cell">
                                                    <strong>{suggestion.suggested_qty}</strong>
                                                </td>
                                                <td>
                                                    <span className={`pill ${urgencyClass(suggestion.urgency)}`}>
                                                        {suggestion.urgency}
                                                    </span>
                                                </td>
                                                {status === 'active' && (
                                                    <td
                                                        className="actions-cell"
                                                        onClick={(e) => e.stopPropagation()}
                                                    >
                                                        <button
                                                            type="button"
                                                            className="btn btn-primary btn-sm"
                                                            disabled={busyId === suggestion.id}
                                                            onClick={() => setActionConfirm({ suggestion, action: 'ordered' })}
                                                        >
                                                            Order
                                                        </button>
                                                        <button
                                                            type="button"
                                                            className="btn btn-danger btn-sm"
                                                            disabled={busyId === suggestion.id}
                                                            onClick={() => setActionConfirm({ suggestion, action: 'dismiss' })}
                                                        >
                                                            Dismiss
                                                        </button>
                                                    </td>
                                                )}
                                            </tr>
                                        ))}
                                    </tbody>
                                </table>

                                {sortedSuggestions.length === 0 && (
                                    <div className="table-empty table-empty-solid">
                                        <span className="table-empty-icon" aria-hidden="true">
                                            <svg viewBox="0 0 24 24" width="24" height="24" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round">
                                                <circle cx="11" cy="11" r="8" />
                                                <path d="M21 21l-4.35-4.35" />
                                                <path d="M11 8v6M8 11h6" />
                                            </svg>
                                        </span>
                                        <p className="table-empty-title">
                                            {hasActiveFilters ? 'No results found' : 'No order suggestions yet'}
                                        </p>
                                        <p className="table-empty-sub">
                                            {hasActiveFilters
                                                ? 'Try adjusting your search or filters.'
                                                : status === 'active'
                                                    ? 'Run a forecast to populate this list.'
                                                    : 'No suggestions with this status.'}
                                        </p>
                                    </div>
                                )}
                            </div>
                        </div>

                        {sortedSuggestions.length > 0 && (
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
                                <span className="page-detail">{Math.min(safePage * PER_PAGE, sortedSuggestions.length)} of {sortedSuggestions.length}</span>
                            </div>
                        )}
                    </section>

                    {/* Recent Activity List */}
                    <section className="card padded recent-activity">
                        <div className="filter-head">
                            <div>
                                <h3>Recent Activity List</h3>
                                <p className="muted">See recent order suggestion actions.</p>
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
                                                        description: 'The activity list is already empty. Mark a suggestion as ordered or dismiss one and its activity will show up here.',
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
                                        <path d="M9 12h6m-6 3.75h6M9 4.5h6M6.75 6.75h10.5a1.5 1.5 0 011.5 1.5v10.5a1.5 1.5 0 01-1.5 1.5H6.75a1.5 1.5 0 01-1.5-1.5V8.25a1.5 1.5 0 011.5-1.5z" />
                                    </svg>
                                </span>
                                <p className="table-empty-title">No suggestion activity yet</p>
                                <p className="table-empty-sub">Mark a suggestion as ordered or dismiss one and it will show up here.</p>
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
                </div>
            )}
        </div>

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
                            <dt>Suggestion</dt>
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

        {forecastModalOpen && (
            <Modal
                title={
                    forecastStep === 'ai'
                        ? 'AI Smart Trend Forecast'
                        : forecastStep === 'velocity'
                            ? 'Simple Sales Average'
                            : 'Run Restock Forecast'
                }
                titleIcon={MODAL_INFO_ICON}
                titleTip="Pick how you want the system to check your sales and suggest what items to order next."
                className="modal-forecast-unified"
                loading={forecasting}
                noClose
                onClose={() => !forecasting && setForecastModalOpen(false)}
            >
                {forecastStep === null ? (
                    <div className="backup-cards-wrap">
                        <div className="backup-mode-cards">
                            <button
                                type="button"
                                className="backup-choice-card"
                                onClick={() => {
                                    setForecastError(null);
                                    setForecastForm((f) => ({ ...f, mode: 'ai' }));
                                    setForecastStep('ai');
                                }}
                            >
                                <span className="backup-stat-icon" aria-hidden="true">
                                    <svg viewBox="0 0 24 24" width="28" height="28" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                                        <path d="M3 17l6-6 4 4 8-8" />
                                        <path d="M17 7h4v4" />
                                    </svg>
                                </span>
                                <strong className="backup-stat-title">AI Smart Trend Forecast</strong>
                                <span className="backup-stat-desc">
                                    Looks at your sales and busy seasons to suggest what to order early.
                                </span>
                                <span className="pill pill-info">Recommended</span>
                            </button>

                            <button
                                type="button"
                                className="backup-choice-card"
                                onClick={() => {
                                    setForecastError(null);
                                    setForecastForm((f) => ({ ...f, mode: 'velocity' }));
                                    setForecastStep('velocity');
                                }}
                            >
                                <span className="backup-stat-icon" aria-hidden="true">
                                    <svg viewBox="0 0 24 24" width="28" height="28" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                                        <line x1="18" y1="20" x2="18" y2="10" />
                                        <line x1="12" y1="20" x2="12" y2="4" />
                                        <line x1="6" y1="20" x2="6" y2="14" />
                                    </svg>
                                </span>
                                <strong className="backup-stat-title">Simple Sales Average</strong>
                                <span className="backup-stat-desc">
                                    Uses only your normal daily sales to suggest how many items to order.
                                </span>
                                <span className="pill pill-neutral">Standard</span>
                            </button>
                        </div>

                        <div className="modal-actions modal-actions-center">
                            <button
                                type="button"
                                className="btn btn-ghost"
                                onClick={() => setForecastModalOpen(false)}
                            >
                                Cancel
                            </button>
                        </div>
                    </div>
                ) : (
                    <form className="form backup-step-form" onSubmit={runForecast}>
                        <div className="backup-step-fields">
                            {forecastStep === 'ai' ? (
                                <>
                                    <div className="backup-field-row">
                                        <label className="field">
                                            <span className="field-label">
                                                Past sales
                                                <InfoTip text="Pick how many past days of sales the system will check to see which items sell fast." />
                                            </span>
                                            <select
                                                className="input"
                                                value={forecastForm.window_days}
                                                disabled={forecasting}
                                                onChange={(e) => setForecastForm((f) => ({ ...f, window_days: Number(e.target.value) }))}
                                            >
                                                <option value={14}>Last 14 days</option>
                                                <option value={30}>Last 30 days</option>
                                                <option value={60}>Last 60 days</option>
                                                <option value={90}>Last 90 days</option>
                                            </select>
                                        </label>
                                        <label className="field">
                                            <span className="field-label">
                                                Busy season
                                                <InfoTip text="Tell the system if more customers will buy soon, like in December or rainy days, so it can suggest more stock." />
                                            </span>
                                            <select
                                                className="input"
                                                value={forecastForm.season}
                                                disabled={forecasting}
                                                onChange={(e) => setForecastForm((f) => ({ ...f, season: e.target.value }))}
                                            >
                                                <option value="normal">Normal days</option>
                                                <option value="rainy">Rainy / Typhoon days</option>
                                                <option value="summer_construction">Summer / Building days</option>
                                                <option value="holiday_rush">December / Holiday rush</option>
                                            </select>
                                        </label>
                                    </div>

                                    <div className="backup-field-row">
                                        <label className="field">
                                            <span className="field-label">
                                                Product category
                                                <InfoTip text='Pick "All categories" to check all items, or pick one category only.' />
                                            </span>
                                            <select
                                                className="input"
                                                value={forecastForm.category}
                                                disabled={forecasting}
                                                onChange={(e) => setForecastForm((f) => ({ ...f, category: e.target.value }))}
                                            >
                                                <option value="">All categories</option>
                                                {(catalogCategories.length > 0 ? catalogCategories : categories).map((cat) => (
                                                    <option key={cat} value={cat}>{cat}</option>
                                                ))}
                                            </select>
                                        </label>
                                        <label className="field">
                                            <span className="field-label">
                                                Stock good for
                                                <InfoTip text="Pick how many days your new order should last. For example, Next 30 days means enough stock for 1 month." />
                                            </span>
                                            <select
                                                className="input"
                                                value={forecastForm.cover_days}
                                                disabled={forecasting}
                                                onChange={(e) => setForecastForm((f) => ({ ...f, cover_days: Number(e.target.value) }))}
                                            >
                                                <option value={14}>Next 14 days (2 weeks)</option>
                                                <option value={30}>Next 30 days (1 month)</option>
                                                <option value={60}>Next 60 days (2 months)</option>
                                            </select>
                                        </label>
                                    </div>

                                    <div className="backup-field-row">
                                        <label className="field">
                                            <span className="field-label">
                                                Waiting days for delivery
                                                <InfoTip text="How many days it takes for your supplier to deliver. If your stock will run out sooner than this, the item will be added to your order list." />
                                            </span>
                                            <input
                                                type="number"
                                                min={1}
                                                max={30}
                                                required
                                                disabled={forecasting}
                                                value={forecastForm.safety_days}
                                                onChange={(e) => setForecastForm((f) => ({ ...f, safety_days: e.target.value }))}
                                            />
                                        </label>
                                    </div>

                                    <label className="field">
                                        <span className="field-label">
                                            Note (optional)
                                            <InfoTip text="Optional short note about upcoming events or items you want to focus on." />
                                        </span>
                                        <input
                                            type="text"
                                            maxLength={200}
                                            disabled={forecasting}
                                            placeholder="e.g. December rush, order more paints"
                                            value={forecastForm.context_note}
                                            onChange={(e) => setForecastForm((f) => ({ ...f, context_note: e.target.value }))}
                                        />
                                    </label>
                                </>
                            ) : (
                                <>
                                    <div className="backup-field-row">
                                        <label className="field">
                                            <span className="field-label">
                                                Past sales
                                                <InfoTip text="Pick how many past days of sales the system will check to get your normal daily sales." />
                                            </span>
                                            <select
                                                className="input"
                                                value={forecastForm.window_days}
                                                disabled={forecasting}
                                                onChange={(e) => setForecastForm((f) => ({ ...f, window_days: Number(e.target.value) }))}
                                            >
                                                <option value={14}>Last 14 days</option>
                                                <option value={30}>Last 30 days</option>
                                                <option value={60}>Last 60 days</option>
                                                <option value={90}>Last 90 days</option>
                                            </select>
                                        </label>
                                        <label className="field">
                                            <span className="field-label">
                                                Stock good for
                                                <InfoTip text="Pick how many days your new order should last. For example, Next 30 days means enough stock for 1 month." />
                                            </span>
                                            <select
                                                className="input"
                                                value={forecastForm.cover_days}
                                                disabled={forecasting}
                                                onChange={(e) => setForecastForm((f) => ({ ...f, cover_days: Number(e.target.value) }))}
                                            >
                                                <option value={14}>Next 14 days (2 weeks)</option>
                                                <option value={30}>Next 30 days (1 month)</option>
                                                <option value={60}>Next 60 days (2 months)</option>
                                            </select>
                                        </label>
                                    </div>

                                    <div className="backup-field-row">
                                        <label className="field">
                                            <span className="field-label">
                                                Product category
                                                <InfoTip text='Pick "All categories" to check all items, or pick one category only.' />
                                            </span>
                                            <select
                                                className="input"
                                                value={forecastForm.category}
                                                disabled={forecasting}
                                                onChange={(e) => setForecastForm((f) => ({ ...f, category: e.target.value }))}
                                            >
                                                <option value="">All categories</option>
                                                {(catalogCategories.length > 0 ? catalogCategories : categories).map((cat) => (
                                                    <option key={cat} value={cat}>{cat}</option>
                                                ))}
                                            </select>
                                        </label>
                                        <label className="field">
                                            <span className="field-label">
                                                Waiting days for delivery
                                                <InfoTip text="How many days it takes for your supplier to deliver. If your stock will run out sooner than this, the item will be added to your order list." />
                                            </span>
                                            <input
                                                type="number"
                                                min={1}
                                                max={30}
                                                required
                                                disabled={forecasting}
                                                value={forecastForm.safety_days}
                                                onChange={(e) => setForecastForm((f) => ({ ...f, safety_days: e.target.value }))}
                                            />
                                        </label>
                                    </div>
                                </>
                            )}
                        </div>

                        <div className="modal-actions modal-actions-center">
                            <button
                                type="button"
                                className="btn btn-ghost"
                                disabled={forecasting}
                                onClick={() => {
                                    setForecastError(null);
                                    setForecastStep(null);
                                }}
                            >
                                Back
                            </button>
                            <button
                                type="submit"
                                className="btn btn-primary"
                                disabled={forecasting}
                            >
                                {forecasting ? 'Computing…' : 'Run forecast'}
                            </button>
                        </div>
                    </form>
                )}
            </Modal>
        )}

        {forecastError && (
            <MessageDialog
                tone="danger"
                title="Cannot run forecast"
                description={forecastError}
                onClose={() => setForecastError(null)}
            />
        )}

        {viewingSuggestion && (
            <Modal
                title={(
                    <span className="activity-detail-title">
                        <span className="activity-detail-infoicon" aria-hidden="true">
                            <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                                <circle cx="12" cy="12" r="9" />
                                <path d="M12 11v5M12 8h.01" />
                            </svg>
                        </span>
                        Order suggestion details
                    </span>
                )}
                className="modal-detail-wide"
                noClose
                onClose={() => setViewingSuggestion(null)}
            >
                <dl className="activity-detail-list detail-grid-2">
                    <div className="activity-detail-item">
                        <dt>Product</dt>
                        <dd><strong>{viewingSuggestion.name}</strong></dd>
                    </div>
                    <div className="activity-detail-item">
                        <dt>SKU</dt>
                        <dd className="mono">{viewingSuggestion.sku}</dd>
                    </div>
                    {viewingSuggestion.category && viewingSuggestion.category !== '—' && (
                        <div className="activity-detail-item">
                            <dt>Category</dt>
                            <dd>{viewingSuggestion.category}</dd>
                        </div>
                    )}
                    <div className="activity-detail-item">
                        <dt>Urgency</dt>
                        <dd>
                            <span className={`pill ${urgencyClass(viewingSuggestion.urgency)}`}>
                                {viewingSuggestion.urgency}
                            </span>
                        </dd>
                    </div>
                    <div className="activity-detail-item">
                        <dt>Status</dt>
                        <dd>
                            <span className={`pill ${viewingSuggestion.status === 'ordered' ? 'pill-ok' : viewingSuggestion.status === 'dismissed' ? 'pill-danger' : 'pill-info'}`}>
                                {viewingSuggestion.status}
                            </span>
                        </dd>
                    </div>
                    <div className="activity-detail-item">
                        <dt>Current Stock</dt>
                        <dd>{viewingSuggestion.current_stock}</dd>
                    </div>
                    <div className="activity-detail-item">
                        <dt>Avg Daily Sales</dt>
                        <dd>{viewingSuggestion.avg_daily} / day</dd>
                    </div>
                    <div className="activity-detail-item">
                        <dt>Reorder Point</dt>
                        <dd>{viewingSuggestion.reorder_point}</dd>
                    </div>
                    <div className="activity-detail-item">
                        <dt>Suggested Order Qty</dt>
                        <dd><strong>{viewingSuggestion.suggested_qty}</strong></dd>
                    </div>
                    {viewingSuggestion.unit_price !== null && viewingSuggestion.unit_price !== undefined && (
                        <div className="activity-detail-item">
                            <dt>Unit Price</dt>
                            <dd>{formatPeso(viewingSuggestion.unit_price)}</dd>
                        </div>
                    )}
                    <div className="activity-detail-item">
                        <dt>Est. Cost</dt>
                        <dd>
                            <strong>
                                {viewingSuggestion.est_cost !== null ? formatPeso(viewingSuggestion.est_cost) : '—'}
                            </strong>
                        </dd>
                    </div>
                    {viewingSuggestion.days_until_out !== null && viewingSuggestion.days_until_out !== undefined && (
                        <div className="activity-detail-item">
                            <dt>Days Until Out</dt>
                            <dd>{viewingSuggestion.days_until_out} day{viewingSuggestion.days_until_out === 1 ? '' : 's'}</dd>
                        </div>
                    )}
                    {viewingSuggestion.generated_at && (
                        <div className="activity-detail-item">
                            <dt>Generated</dt>
                            <dd>{viewingSuggestion.generated_at}</dd>
                        </div>
                    )}
                    {viewingSuggestion.actioned_at && (
                        <div className="activity-detail-item">
                            <dt>Actioned</dt>
                            <dd>{viewingSuggestion.actioned_at}</dd>
                        </div>
                    )}
                    <div className="activity-detail-item detail-grid-full">
                        <dt>Reason</dt>
                        <dd>{viewingSuggestion.reason ?? '—'}</dd>
                    </div>
                </dl>
                <div className="modal-actions modal-actions-center">
                    <button type="button" className="btn btn-ghost" onClick={() => setViewingSuggestion(null)}>
                        Close
                    </button>
                </div>
            </Modal>
        )}

        {exportModalOpen && (
            <Modal
                title="Export Order Suggestions"
                titleIcon={(
                    <span className="modal-title-icon" aria-hidden="true">
                        <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                            <path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4" />
                            <polyline points="7 10 12 15 17 10" />
                            <line x1="12" y1="15" x2="12" y2="3" />
                        </svg>
                    </span>
                )}
                className="modal-user-form"
                noClose
                loading={exporting}
                onClose={() => {
                    if (!exporting) {
                        setExportModalOpen(false);
                        setExportModalError(null);
                    }
                }}
            >
                <form className="form" onSubmit={handleExport} noValidate>
                    <div className="field">
                        <label htmlFor="sug-export-status">Suggestions to export</label>
                        <select
                            id="sug-export-status"
                            className="input"
                            value={exportStatus}
                            disabled={exporting}
                            onChange={(event) => {
                                setExportStatus(event.target.value);
                                setExportModalError(null);
                            }}
                        >
                            <option value="" disabled hidden>Select suggestions to export</option>
                            <option value="active">Active</option>
                            <option value="ordered">Ordered</option>
                            <option value="dismissed">Dismissed</option>
                            <option value="all">All suggestions (All tab)</option>
                        </select>
                    </div>

                    <div className="field">
                        <label htmlFor="sug-export-urgency">Urgency</label>
                        <select
                            id="sug-export-urgency"
                            className="input"
                            value={exportUrgency}
                            disabled={exporting}
                            onChange={(event) => {
                                setExportUrgency(event.target.value);
                                setExportModalError(null);
                            }}
                        >
                            <option value="" disabled hidden>Select urgency</option>
                            <option value="critical">Critical</option>
                            <option value="low">Low</option>
                            <option value="all">All urgencies</option>
                        </select>
                    </div>

                    <div className="field">
                        <label htmlFor="sug-export-range">Data range</label>
                        <select
                            id="sug-export-range"
                            className="input"
                            value={exportRange}
                            disabled={exporting}
                            onChange={(event) => {
                                setExportRange(event.target.value);
                                setExportModalError(null);
                            }}
                        >
                            <option value="" disabled hidden>Select data range</option>
                            <option value="1d">Per 1 day (Last 24 hours)</option>
                            <option value="1w">Per 1 week (Last 7 days)</option>
                            <option value="1m">Per 1 month (Last 30 days)</option>
                            <option value="all">All data (No date limit)</option>
                            <option value="custom">Custom date range</option>
                        </select>
                    </div>

                    {exportRange === 'custom' && (
                        <>
                            <div className="field">
                                <label htmlFor="sug-export-from">From date</label>
                                <input
                                    id="sug-export-from"
                                    type="date"
                                    value={exportFrom}
                                    disabled={exporting}
                                    onChange={(event) => {
                                        setExportFrom(event.target.value);
                                        setExportModalError(null);
                                    }}
                                />
                            </div>
                            <div className="field">
                                <label htmlFor="sug-export-to">To date</label>
                                <input
                                    id="sug-export-to"
                                    type="date"
                                    value={exportTo}
                                    disabled={exporting}
                                    onChange={(event) => {
                                        setExportTo(event.target.value);
                                        setExportModalError(null);
                                    }}
                                />
                            </div>
                        </>
                    )}

                    {exportModalError && <Alert tone="error">{exportModalError}</Alert>}

                    <div className="modal-actions modal-actions-end">
                        <button
                            type="button"
                            className="btn btn-ghost"
                            disabled={exporting}
                            onClick={() => {
                                setExportModalOpen(false);
                                setExportModalError(null);
                            }}
                        >
                            Cancel
                        </button>
                        <button type="submit" className="btn btn-primary" disabled={exporting}>
                            {exporting ? 'Exporting…' : 'Export CSV'}
                        </button>
                    </div>
                </form>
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

        {actionConfirm && (
            <ConfirmDialog
                tone={actionConfirm.action === 'dismiss' ? 'danger' : 'info'}
                title={actionConfirm.action === 'dismiss' ? 'Dismiss this suggestion?' : 'Mark as ordered?'}
                description={actionConfirm.action === 'dismiss'
                    ? `Dismiss the restock suggestion for ${actionConfirm.suggestion.product_name ?? actionConfirm.suggestion.name ?? 'this product'}? It will move to the Dismissed tab.`
                    : `Confirm that you already ordered stock for ${actionConfirm.suggestion.product_name ?? actionConfirm.suggestion.name ?? 'this product'}? It will move to the Ordered tab.`}
                confirmLabel={actionConfirm.action === 'dismiss' ? 'Dismiss' : 'Ordered'}
                loadingLabel="Saving…"
                loading={busyId === actionConfirm.suggestion.id}
                onConfirm={() => act(actionConfirm.suggestion, actionConfirm.action)}
                onCancel={() => {
                    if (busyId === null) setActionConfirm(null);
                }}
            />
        )}

        {deleteAllConfirm && (
            <ConfirmDialog
                tone="danger"
                title="Delete all suggestions?"
                description={`This permanently deletes all ${suggestions.length} order suggestion(s). Products and sales history are not affected. This action cannot be undone.`}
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
                description="This permanently deletes the order suggestion activity history from the activity log. This action cannot be undone."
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
            catalogKey="orderSuggestions"
            loading={seeding}
            error={seedError}
            onConfirm={handleSeedSuggestions}
            onCancel={() => {
                if (!seeding) {
                    setSeedModalOpen(false);
                    setSeedError(null);
                }
            }}
        />
        </>
    );
}
