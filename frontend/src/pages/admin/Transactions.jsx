import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { usePageLoadbar } from '../../components/PageLoadbar.jsx';
import ConfirmDialog from '../../components/ConfirmDialog.jsx';
import MessageDialog from '../../components/MessageDialog.jsx';
import SampleDataModal from '../../components/SampleDataModal.jsx';
import DevOnly from '../../components/DevOnly.jsx';
import Alert, { Toast } from '../../components/Feedback.jsx';
import Modal from '../../components/Modal.jsx';
import { del, exportFile, get, post, validationMessages } from '../../lib/api.js';
import { formatPeso } from '../../lib/format.js';
import { notifyConnectedNav } from '../../lib/navBadges.js';
import { useConfirm } from '../../components/ConfirmProvider.jsx';

const PER_PAGE = 6;

const TABS = [
    {
        key: 'completed',
        label: 'Transaction List',
        title: 'Transaction List',
        description: 'Overview of every completed sale and the items on each receipt.',
        emptyTitle: 'No transactions yet',
        emptySub: 'Complete a sale to populate this list.',
    },
    {
        key: 'refunded',
        label: 'Refunded',
        title: 'Refunded List',
        description: 'Overview of refunded sales (items returned to stock or moved to Defect Items).',
        emptyTitle: 'No refunded transactions yet',
        emptySub: 'Refunded sales will appear here.',
    },
    {
        key: 'all',
        label: 'All',
        title: 'All Transactions',
        description: 'Complete list of completed and refunded sales records.',
        emptyTitle: 'No transactions yet',
        emptySub: 'Complete a sale to populate this list.',
    },
];

// Recent Activity rows shown per page (matches the other admin pages).
const ACTIVITY_PER_PAGE = 3;

// Column → row-field accessors for the client-side table sort.
const SORT_FIELDS = {
    receipt: (sale) => sale.receipt_no,
    channel: (sale) => (sale.channel === 'admin' ? 'Admin POS' : 'Cashier POS'),
    cashier: (sale) => sale.cashier_name,
    items: (sale) => sale.items_count,
    total: (sale) => sale.total_amount,
    status: (sale) => (sale.is_refunded ? 'Refunded' : 'Completed'),
    date: (sale) => sale.date_raw,
};

// Highlight the search term inside a cell value — same helper as Products.
function highlight(text, needle) {
    if (!needle) return text;
    const idx = String(text).toLowerCase().indexOf(needle.toLowerCase());
    if (idx === -1) return text;
    return (
        <>
            {text.slice(0, idx)}
            <mark className="search-highlight">{text.slice(idx, idx + needle.length)}</mark>
            {text.slice(idx + needle.length)}
        </>
    );
}

// ── Recent Activity (export feed) ────────────────────────────────────────────
// Transactions owns the `transactions_exported` slice of the audit log: one
// row per "Export CSV" click, rendered exactly like the Products page feed.
// Sales themselves are NOT listed here — the table above is the sales record.

const TRANSACTION_ACTIVITY_ACTIONS = 'sale_refunded,transactions_exported';

// Recent Activity: action → colour tone + short verb, mirroring Products.
const ACTIVITY_TONE = {
    transactions_exported: 'ok',
    sale_refunded: 'danger',
};

const ACTIVITY_VERB = {
    transactions_exported: 'Exported transactions',
    sale_refunded: 'Refunded sale',
};

const ACTIVITY_ICONS = {
    transactions_exported: (
        <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
            <path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4" />
            <path d="M7 10l5 5 5-5" />
            <path d="M12 15V3" />
        </svg>
    ),
    sale_refunded: (
        <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
            <path d="M3 12a9 9 0 1 0 3-6.7L3 8" />
            <path d="M3 3v5h5" />
        </svg>
    ),
    default: (
        <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
            <circle cx="12" cy="12" r="9" />
            <path d="M12 8h.01M11 12h1v4h1" />
        </svg>
    ),
};

// One-line row summary, e.g. "Exported transactions (82)" or "Refunded sale SS-000049".
function activitySummary(item) {
    if (item.action === 'transactions_exported') {
        const rows = item?.meta?.rows;
        return rows != null ? `Exported transactions (${rows})` : 'Exported transactions';
    }

    const verb = ACTIVITY_VERB[item.action];
    if (verb && item.subject_name) {
        return `${verb} ${item.subject_name}`;
    }
    return String(item.description ?? 'Transaction activity');
}

const REFUND_WINDOW_MS = 72 * 60 * 60 * 1000;

function isSaleRefundable(sale) {
    if (!sale || sale.is_refunded) return false;
    if (sale.is_refundable === false) return false;
    if (sale.refund_expires_at) {
        const exp = new Date(sale.refund_expires_at).getTime();
        if (Number.isFinite(exp)) {
            return Date.now() <= exp;
        }
    }
    if (sale.date_raw) {
        const created = new Date(sale.date_raw).getTime();
        if (Number.isFinite(created)) {
            return Date.now() - created <= REFUND_WINDOW_MS;
        }
    }
    return Boolean(sale.is_refundable ?? true);
}

const REFUND_REASONS = [
    'Defective / damaged item',
    'Wrong item / size',
    'Customer changed mind',
    'Pricing / billing error',
];

// The "changes made" lines for the detail popup (refund details or export details).
function activityChanges(item) {
    const explicit = item?.meta?.changes;
    if (Array.isArray(explicit) && explicit.length > 0) {
        return explicit.map((change) => change.text ?? String(change));
    }

    const meta = item?.meta ?? {};
    const lines = [];
    if (item?.action === 'sale_refunded') {
        if (meta.receipt_no) lines.push(`Receipt ${meta.receipt_no}`);
        if (meta.payment_method) lines.push(`Paid via ${meta.payment_method === 'gcash' ? 'GCash' : 'Cash'}`);
        if (meta.refund_method) lines.push(`Refunded via ${meta.refund_method === 'gcash' ? 'GCash' : 'Cash'}`);
        if (meta.refund_reason) lines.push(`Reason ${meta.refund_reason}`);
        if (meta.total_amount != null) lines.push(`Refunded ${formatPeso(meta.total_amount)}`);
        return lines;
    }
    if (meta.filename) lines.push(`File ${meta.filename}`);
    if (meta.rows != null) lines.push(`${meta.rows} transactions exported`);
    lines.push('CSV file (Excel-compatible)');
    return lines;
}

export default function Transactions({ scope = 'admin' }) {
    const { askConfirm } = useConfirm();
    const isCashier = scope === 'cashier';
    const [filters, setFilters] = useState({ search: '', status: '', channel: '', date_from: '', date_to: '' });
    const [searchInput, setSearchInput] = useState('');
    const [page, setPage] = useState(1);
    const [sortBy, setSortBy] = useState(null);
    const [sortDir, setSortDir] = useState(null);
    const [data, setData] = useState(null);
    const [loading, setLoading] = useState(true);
    const hasLoadedRef = useRef(false);
    usePageLoadbar(loading);
    const [error, setError] = useState(null);
    const [viewing, setViewing] = useState(null);

    // Recent Activity List (sales feed) state.
    const [activity, setActivity] = useState([]);
    const [activityDetail, setActivityDetail] = useState(null);
    const [activityPage, setActivityPage] = useState(1);
    const [activityOptionsOpen, setActivityOptionsOpen] = useState(false);
    const activityOptionsRef = useRef(null);
    const [txnOptionsOpen, setTxnOptionsOpen] = useState(false);
    const txnOptionsRef = useRef(null);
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
    const [exporting, setExporting] = useState(false);
    const [exportModalOpen, setExportModalOpen] = useState(false);
    const [exportChannel, setExportChannel] = useState('');
    const [exportCashier, setExportCashier] = useState('');
    const [exportRange, setExportRange] = useState('');
    const [exportFrom, setExportFrom] = useState('');
    const [exportTo, setExportTo] = useState('');
    const [exportModalError, setExportModalError] = useState(null);
    const [toast, setToast] = useState(null);
    const [refundTarget, setRefundTarget] = useState(null);
    const [refundMethod, setRefundMethod] = useState('cash');
    const [refundReasonType, setRefundReasonType] = useState('');
    const [refundCustomReason, setRefundCustomReason] = useState('');
    const [refundReasonOpen, setRefundReasonOpen] = useState(false);
    const [refundReasonIndex, setRefundReasonIndex] = useState(-1);
    const [refunding, setRefunding] = useState(false);
    const [refundError, setRefundError] = useState(null);

    // Guards against out-of-order responses: only the newest request may write
    // state, otherwise a slow earlier keystroke can overwrite fresh results.
    const requestId = useRef(0);

    const allRows = useMemo(() => data?.data ?? [], [data]);
    const needle = searchInput.trim();

    // Instant client-side search & filter over all transactions.
    const filteredRows = useMemo(() => {
        const lower = needle.toLowerCase();
        const receiptMatch = lower.match(/^(?:ss-?)?0*(\d+)$/i);
        const receiptId = receiptMatch ? Number(receiptMatch[1]) : null;

        return allRows.filter((sale) => {
            if (filters.status === 'completed' && sale.is_refunded) {
                return false;
            }
            if (filters.status === 'refunded' && !sale.is_refunded) {
                return false;
            }
            if (filters.channel && sale.channel !== filters.channel) {
                return false;
            }
            if (filters.date_from) {
                const saleDate = String(sale.date_raw ?? '').slice(0, 10);
                if (saleDate < filters.date_from) return false;
            }
            if (filters.date_to) {
                const saleDate = String(sale.date_raw ?? '').slice(0, 10);
                if (saleDate > filters.date_to) return false;
            }
            if (lower) {
                const matchesReceipt =
                    String(sale.receipt_no ?? '').toLowerCase().includes(lower)
                    || (receiptId !== null && Number(sale.sale_id) === receiptId);
                const matchesCashier = String(sale.cashier_name ?? '').toLowerCase().includes(lower);
                const matchesItem = Array.isArray(sale.items) && sale.items.some(
                    (it) =>
                        String(it.product_name ?? '').toLowerCase().includes(lower)
                        || String(it.sku ?? '').toLowerCase().includes(lower),
                );
                if (!matchesReceipt && !matchesCashier && !matchesItem) {
                    return false;
                }
            }
            return true;
        });
    }, [allRows, needle, filters.status, filters.channel, filters.date_from, filters.date_to]);

    // Client-side column sort over all filtered rows (mirrors Products.jsx).
    const sortedRows = useMemo(() => {
        const field = sortBy ? SORT_FIELDS[sortBy] : null;

        if (!field) {
            return filteredRows;
        }

        const dir = sortDir === 'asc' ? 1 : -1;
        return [...filteredRows].sort((a, b) => {
            let av = field(a);
            let bv = field(b);

            // Numeric comparison for items and total
            if (sortBy === 'items' || sortBy === 'total') {
                return (Number(av ?? 0) - Number(bv ?? 0)) * dir;
            }

            // Date comparison for the transaction date
            if (sortBy === 'date') {
                return (new Date(av ?? 0).getTime() - new Date(bv ?? 0).getTime()) * dir;
            }

            // String comparison for receipt, type and cashier
            av = String(av ?? '').toLowerCase();
            bv = String(bv ?? '').toLowerCase();
            if (av < bv) return -1 * dir;
            if (av > bv) return 1 * dir;
            return 0;
        });
    }, [filteredRows, sortBy, sortDir]);

    const lastPage = Math.max(1, Math.ceil(sortedRows.length / PER_PAGE));
    const safePage = Math.min(page, lastPage);
    const pagedRows = useMemo(
        () => sortedRows.slice((safePage - 1) * PER_PAGE, safePage * PER_PAGE),
        [sortedRows, safePage],
    );

    // Recent Activity pagination (3 rows per page, matching Products).
    const activityLastPage = Math.max(1, Math.ceil(activity.length / ACTIVITY_PER_PAGE));
    const activitySafePage = Math.min(activityPage, activityLastPage);
    const pagedActivity = useMemo(
        () => activity.slice((activitySafePage - 1) * ACTIVITY_PER_PAGE, activitySafePage * ACTIVITY_PER_PAGE),
        [activity, activitySafePage],
    );

    // Keep the activity page in range when the feed shrinks.
    useEffect(() => {
        setActivityPage(1);
    }, [activity.length]);

    const load = useCallback(async (silent = false) => {
        const id = ++requestId.current;
        if (!silent) {
            setLoading(true);
        }
        setError(null);

        try {
            const txnEndpoint = isCashier ? '/api/cashier/transactions' : '/api/dashboard/transactions';
            const feedEndpoint = isCashier ? '/api/cashier/activity/recent' : '/api/activity/recent';
            const [response, feed] = await Promise.all([
                get(txnEndpoint, { all: 1 }),
                // Transactions owns its page-scoped actions (refunds and CSV exports);
                // a feed failure must never blank the table.
                get(feedEndpoint, {
                    limit: 12,
                    actions: TRANSACTION_ACTIVITY_ACTIONS,
                }).catch(() => null),
            ]);

            if (id !== requestId.current) return;
            setData(response);
            setActivity(Array.isArray(feed) ? feed : []);
            hasLoadedRef.current = true;
        } catch (err) {
            if (id !== requestId.current) return;
            setError(err.message);
        } finally {
            if (id === requestId.current) setLoading(false);
        }
    }, [isCashier]);

    const refresh = useCallback(() => load(true), [load]);

    useEffect(() => {
        load(hasLoadedRef.current);
    }, [load]);

    // Options dropdowns (kebabs) on Transaction List and Recent Activity card
    // headers: close on outside click and Escape, matching the other admin pages.
    useEffect(() => {
        if (!activityOptionsOpen && !txnOptionsOpen) {
            return undefined;
        }

        const onDown = (event) => {
            if (activityOptionsRef.current && !activityOptionsRef.current.contains(event.target)) {
                setActivityOptionsOpen(false);
            }
            if (txnOptionsRef.current && !txnOptionsRef.current.contains(event.target)) {
                setTxnOptionsOpen(false);
            }
        };

        const onKey = (event) => {
            if (event.key === 'Escape') {
                setActivityOptionsOpen(false);
                setTxnOptionsOpen(false);
            }
        };

        document.addEventListener('mousedown', onDown);
        document.addEventListener('keydown', onKey);

        return () => {
            document.removeEventListener('mousedown', onDown);
            document.removeEventListener('keydown', onKey);
        };
    }, [activityOptionsOpen, txnOptionsOpen]);

    function openRefundModal(sale) {
        if (!isSaleRefundable(sale)) {
            setRefundError('Refund period has expired. Refunds are only valid within 3 days (72 hours) of purchase.');
            return;
        }
        setRefundTarget(sale);
        setRefundMethod(sale.payment_method === 'gcash' ? 'gcash' : 'cash');
        setRefundReasonType('');
        setRefundCustomReason('');
        setRefundError(null);
    }

    function closeRefundModal() {
        if (refunding) return;
        setRefundTarget(null);
        setRefundReasonType('');
        setRefundCustomReason('');
        setRefundError(null);
    }

    // Validate the refund form first, then ask for a final confirmation.
    function requestRefund(event) {
        if (event) event.preventDefault();
        if (!refundTarget || refunding) return;

        const resolvedReason = refundCustomReason.trim();

        if (!refundMethod) {
            setRefundError('Please select a refund mode of payment.');
            return;
        }
        if (!resolvedReason) {
            setRefundError('Please enter a reason for this refund.');
            return;
        }

        const methodLabel = refundMethod === 'gcash' ? 'GCash' : 'Cash';
        askConfirm({
            tone: 'danger',
            title: `Refund ${refundTarget.receipt_no}?`,
            description: `${formatPeso(refundTarget.total_amount)} will be refunded via ${methodLabel}. Reason: ${resolvedReason}. This cannot be undone.`,
            confirmLabel: 'Yes, refund',
            loadingLabel: 'Refunding…',
        }, handleRefundConfirm);
    }

    // Refund (cash or GCash): items go back to stock, so the sidebar tabs where
    // they reappear (Stock Inventory, Products, POS Checkout) get a badge.
    async function handleRefundConfirm(event) {
        if (event) event.preventDefault();
        if (!refundTarget || refunding) return;

        const resolvedReason = refundCustomReason.trim();

        if (!refundMethod) {
            setRefundError('Please select a refund mode of payment.');
            return;
        }
        if (!resolvedReason) {
            setRefundError('Please enter a reason for this refund.');
            return;
        }

        setRefunding(true);
        setRefundError(null);
        try {
            const response = await post(`/api/dashboard/transactions/${refundTarget.sale_id}/refund`, {
                refund_method: refundMethod,
                refund_reason: resolvedReason,
            });
            notifyConnectedNav('saleRefunded', response?.returned_lines ?? refundTarget.lines_count ?? 1);
            setToast({ tone: 'success', text: response?.message ?? 'Transaction refunded.' });
            if (response?.email_notice) {
                setEmptyNotice({
                    title: 'Email notification notice',
                    description: response.email_notice,
                });
            }
            setRefundTarget(null);
            setRefundReasonType('');
            setRefundCustomReason('');
            setViewing(null);
            await refresh();
        } catch (err) {
            setRefundError(validationMessages(err)[0] ?? err.message ?? 'Could not refund this transaction.');
        } finally {
            setRefunding(false);
        }
    }

    function formatIsoDate(date) {
        const y = date.getFullYear();
        const m = String(date.getMonth() + 1).padStart(2, '0');
        const d = String(date.getDate()).padStart(2, '0');
        return `${y}-${m}-${d}`;
    }

    function openExportModal() {
        setExportChannel('');
        setExportCashier('');
        setExportRange('');
        setExportFrom('');
        setExportTo('');
        setExportModalError(null);
        setExportModalOpen(true);
    }

    // Export CSV with real feedback (same convention as Products export):
    // modal lets the user pick transaction type, cashier, and date range,
    // followed by a success toast and silent refresh of Recent Activity.
    async function handleExport(event) {
        if (event) event.preventDefault();
        if (exporting) return;

        if (!isCashier && !exportChannel) {
            setExportModalError('Please choose a transaction type to export.');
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

        const params = {};
        if (!isCashier && exportChannel && exportChannel !== 'all') {
            params.channel = exportChannel;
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
            const exportEndpoint = isCashier ? '/api/cashier/transactions/export' : '/api/dashboard/transactions/export';
            const feedEndpoint = isCashier ? '/api/cashier/activity/recent' : '/api/activity/recent';
            await exportFile(exportEndpoint, params);
            setExportModalOpen(false);
            setToast({ tone: 'success', text: 'Transactions exported successfully.' });

            // Silent feed refresh — never flips the page-level loading flag.
            const feed = await get(feedEndpoint, {
                limit: 12,
                actions: TRANSACTION_ACTIVITY_ACTIONS,
            }).catch(() => null);

            if (Array.isArray(feed)) {
                setActivity(feed);
                setActivityPage(1);
            }
        } catch (err) {
            setExportModalError(
                validationMessages(err)[0] ?? err.message ?? 'Could not export transactions.'
            );
        } finally {
            setExporting(false);
        }
    }

    async function handleClearActivity() {
        setClearing(true);
        setClearError(null);

        try {
            const response = await del(`/api/activity/recent?actions=${TRANSACTION_ACTIVITY_ACTIONS}`);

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

    async function handleSeedTransactions(indices) {
        if (seeding) return;
        setSeeding(true);
        setSeedError(null);

        try {
            const response = await post('/api/dashboard/transactions/seed', { indices });
            setSeedModalOpen(false);
            setToast({ tone: 'success', text: response?.message ?? 'Sample transactions added.' });
            notifyConnectedNav('transactionAdded', response?.created ?? indices.length);
            await refresh();
        } catch (err) {
            setSeedError(validationMessages(err)[0] ?? err.message ?? 'Could not add the sample transactions.');
        } finally {
            setSeeding(false);
        }
    }

    async function handleDeleteAllConfirm() {
        if (deletingAll) return;
        setDeletingAll(true);
        setDeleteAllError(null);

        try {
            const response = await del('/api/dashboard/transactions');
            setDeleteAllConfirm(false);
            setToast({ tone: 'success', text: response?.message ?? 'All transactions deleted.' });
            await refresh();
        } catch (err) {
            setDeleteAllError(validationMessages(err)[0] ?? err.message ?? 'Could not delete transactions.');
        } finally {
            setDeletingAll(false);
        }
    }

    // Reset to page 1 when search, filters, or sort change.
    useEffect(() => {
        setPage(1);
    }, [searchInput, filters.status, filters.channel, filters.date_from, filters.date_to, sortBy, sortDir]);

    function setFilter(name, value) {
        setFilters((current) => ({ ...current, [name]: value }));
        setPage(1);
    }

    function clearFilters() {
        setSearchInput('');
        setFilters({ search: '', status: '', channel: '', date_from: '', date_to: '' });
        setPage(1);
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

    function sortArrow(field) {
        if (sortBy !== field) return '';
        return sortDir === 'asc' ? ' ▲' : ' ▼';
    }

    return (
        <div className="page">
            <section className="page-hero">
                <header className="page-head">
                    <div>
                        <h2>Transactions</h2>
                        <p>Review completed sales and their cashiers.</p>
                    </div>
                </header>
            </section>

            {loading ? (
                /* Loading phase: the hero above stays put (its loadbar is the
                   progress UI) while these sections paint skeletons mirroring
                   the real page — no spinners anywhere. */
                <div className="page-loading-phase" aria-busy="true" aria-live="polite">
                    {/* Export Sales Records panel */}
                    <section className="card panel panel-add">
                        <div className="panel-head">
                            <div>
                                <span className="skeleton skeleton-lg" style={{ marginBottom: 8 }} />
                                <span className="skeleton skeleton-line skeleton-sm" />
                            </div>
                            <span className="skeleton" style={{ width: 118, height: 38, borderRadius: 8 }} />
                        </div>
                    </section>

                    {/* Search & Filter Options */}
                    <section className="card padded">
                        <div className="filter-head">
                            <div>
                                <span className="skeleton skeleton-lg" style={{ marginBottom: 8 }} />
                                <span className="skeleton skeleton-line skeleton-sm" />
                            </div>
                        </div>
                        <div className="filter-shell">
                            <div className="filter-grid">
                                {[0, 1, 2, 3].map((i) => (
                                    <div key={i} className="field">
                                        <span className="skeleton skeleton-sm" />
                                        <span className="skeleton" style={{ height: 40 }} />
                                    </div>
                                ))}
                                <div className="field">
                                    <span className="sr-only">Clear filters</span>
                                    <span className="skeleton" style={{ height: 40 }} />
                                </div>
                            </div>
                        </div>
                    </section>

                    {/* Transaction List table + pagination */}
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
                                        {[0, 1, 2, 3, 4, 5, 6, 7].map((i) => (
                                            <th key={i} className={i === 3 || i === 4 || i === 7 ? 'text-right' : undefined}>
                                                <span className="skeleton skeleton-line skeleton-sm" style={{ width: '70%' }} />
                                            </th>
                                        ))}
                                    </tr>
                                </thead>
                                <tbody>
                                    {[0, 1, 2, 3, 4, 5].map((r) => (
                                        <tr key={r}>
                                            {[0, 1, 2, 3, 4, 5, 6, 7].map((c) => (
                                                <td key={c} className={c === 3 || c === 4 || c === 7 ? 'text-right' : undefined}>
                                                    <span className="skeleton skeleton-line" style={{ width: c === 7 ? '62%' : '85%' }} />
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
                            <span className="skeleton" style={{ width: 38, height: 38, borderRadius: 9 }} />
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
                <div className="panel-head">
                    <div>
                        <h3>Export Sales Records</h3>
                        <p className="muted">Download the current transaction history as a CSV file.</p>
                    </div>
                    <button
                        type="button"
                        className="btn btn-primary"
                        onClick={openExportModal}
                        disabled={exporting}
                    >
                        Export CSV
                    </button>
                </div>
            </section>

            <section className="card padded">
                <div className="filter-head">
                    <div>
                        <h3>Search &amp; Filter Options</h3>
                        <p className="muted">Narrow transactions by receipt, product, status, or date.</p>
                    </div>
                </div>
                <div className="filter-shell">
                    <div className="filter-grid">
                        <label className="field">
                            <span>Search</span>
                            <input
                                type="search"
                                placeholder={isCashier ? 'Receipt or product…' : 'Receipt, cashier, product…'}
                                value={searchInput}
                                onChange={(event) => setSearchInput(event.target.value)}
                            />
                        </label>
                        <label className="field">
                            <span>Status</span>
                            <select
                                className="input"
                                value={filters.status}
                                onChange={(event) => setFilter('status', event.target.value)}
                            >
                                <option value="">All transactions</option>
                                <option value="completed">Completed</option>
                                <option value="refunded">Refunded</option>
                            </select>
                        </label>
                        {!isCashier && (
                            <label className="field">
                                <span>Transaction Type</span>
                                <select
                                    className="input"
                                    value={filters.channel}
                                    onChange={(event) => setFilter('channel', event.target.value)}
                                >
                                    <option value="">All types</option>
                                    <option value="admin">Admin POS</option>
                                    <option value="cashier">Cashier POS</option>
                                </select>
                            </label>
                        )}
                        <label className="field">
                            <span>Date</span>
                            <input
                                type="date"
                                value={filters.date_from}
                                onChange={(event) => setFilters((current) => ({ ...current, date_from: event.target.value, date_to: event.target.value }))}
                            />
                        </label>
                        <div className="field">
                            <span className="sr-only">Clear filters</span>
                            <button
                                type="button"
                                className="btn btn-ghost"
                                onClick={clearFilters}
                                disabled={!searchInput && !filters.status && !filters.channel && !filters.date_from && !filters.date_to}
                            >
                                Clear Filters
                            </button>
                        </div>
                    </div>
                </div>
            </section>

            {error && <Alert tone="error">{error}</Alert>}
            {toast && <Toast tone={toast.tone} onClose={() => setToast(null)}>{toast.text}</Toast>}

            <section className="card padded">
                <div className="filter-head">
                    <div>
                        <h3>Transaction List</h3>
                        <p className="muted">Completed and refunded sales recorded through the POS.</p>
                    </div>
                    {!isCashier && (
                        <div className="activity-options" ref={txnOptionsRef}>
                        <button
                            type="button"
                            className="icon-btn is-outlined"
                            onClick={() => setTxnOptionsOpen((open) => !open)}
                            aria-haspopup="menu"
                            aria-expanded={txnOptionsOpen}
                            aria-label="Transaction list options"
                        >
                            <svg viewBox="0 0 24 24" width="16" height="16" fill="currentColor" stroke="none" aria-hidden="true">
                                <circle cx="12" cy="5" r="1.7" />
                                <circle cx="12" cy="12" r="1.7" />
                                <circle cx="12" cy="19" r="1.7" />
                            </svg>
                        </button>
                        {txnOptionsOpen && (
                            <div className="activity-options-panel" role="menu" aria-label="Transaction list options">
                                <DevOnly>
                                <button
                                    type="button"
                                    className="activity-options-item"
                                    role="menuitem"
                                    disabled={seeding || deletingAll}
                                    onClick={() => {
                                        setTxnOptionsOpen(false);
                                        setSeedError(null);
                                        setSeedModalOpen(true);
                                    }}
                                >
                                    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                                        <path d="M6 3h12a1 1 0 0 1 1 1v17l-3-2-2 2-2-2-2 2-2-2-3 2V4a1 1 0 0 1 1-1z" />
                                        <path d="M9 8h6" />
                                        <path d="M9 12h6" />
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
                                        setTxnOptionsOpen(false);

                                        if (allRows.length === 0) {
                                            setEmptyNotice({
                                                title: 'No transactions to delete',
                                                description: 'The transaction list is already empty. Complete a sale first.',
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
                                    <span>Delete all transactions</span>
                                </button>
                            </div>
                        )}
                        </div>
                    )}
                </div>

                <div className="table-shell">
                    {!loading && !error && (
                        <div className="table-wrap">
                            <table className="table">
                                <thead>
                                    <tr>
                                        <th
                                            className="sort-header"
                                            onClick={() => toggleSort('receipt')}
                                        >
                                            Receipt
                                            <span className={`sort-indicator${sortBy === 'receipt' ? ' is-active' : ''}`} aria-hidden="true">
                                                {sortBy === 'receipt' && sortDir === 'desc' ? '▼' : '▲'}
                                            </span>
                                        </th>
                                        <th
                                            className="sort-header"
                                            onClick={() => toggleSort('channel')}
                                        >
                                            Type
                                            <span className={`sort-indicator${sortBy === 'channel' ? ' is-active' : ''}`} aria-hidden="true">
                                                {sortBy === 'channel' && sortDir === 'desc' ? '▼' : '▲'}
                                            </span>
                                        </th>
                                        <th
                                            className="sort-header"
                                            onClick={() => toggleSort('cashier')}
                                        >
                                            Name
                                            <span className={`sort-indicator${sortBy === 'cashier' ? ' is-active' : ''}`} aria-hidden="true">
                                                {sortBy === 'cashier' && sortDir === 'desc' ? '▼' : '▲'}
                                            </span>
                                        </th>
                                        <th
                                            className="sort-header text-right"
                                            onClick={() => toggleSort('items')}
                                        >
                                            Items
                                            <span className={`sort-indicator${sortBy === 'items' ? ' is-active' : ''}`} aria-hidden="true">
                                                {sortBy === 'items' && sortDir === 'desc' ? '▼' : '▲'}
                                            </span>
                                        </th>
                                        <th
                                            className="sort-header text-right"
                                            onClick={() => toggleSort('total')}
                                        >
                                            Total
                                            <span className={`sort-indicator${sortBy === 'total' ? ' is-active' : ''}`} aria-hidden="true">
                                                {sortBy === 'total' && sortDir === 'desc' ? '▼' : '▲'}
                                            </span>
                                        </th>
                                        <th
                                            className="sort-header"
                                            onClick={() => toggleSort('status')}
                                        >
                                            Status
                                            <span className={`sort-indicator${sortBy === 'status' ? ' is-active' : ''}`} aria-hidden="true">
                                                {sortBy === 'status' && sortDir === 'desc' ? '▼' : '▲'}
                                            </span>
                                        </th>
                                        <th
                                            className="sort-header txn-date"
                                            onClick={() => toggleSort('date')}
                                        >
                                            Date
                                            <span className={`sort-indicator${sortBy === 'date' ? ' is-active' : ''}`} aria-hidden="true">
                                                {sortBy === 'date' && sortDir === 'desc' ? '▼' : '▲'}
                                            </span>
                                        </th>
                                        {!isCashier && <th className="text-right">Actions</th>}
                                    </tr>
                                </thead>
                                <tbody>
                                    {pagedRows.map((sale) => (
                                        <tr
                                            key={sale.sale_id}
                                            className="row-clickable"
                                            onClick={() => setViewing(sale)}
                                        >
                                            <td className="mono">{highlight(sale.receipt_no, needle)}</td>
                                            <td>
                                                <span className={`pill ${sale.channel === 'admin' ? 'pill-info' : 'pill-neutral'}`}>
                                                    {sale.channel === 'admin' ? 'Admin POS' : 'Cashier POS'}
                                                </span>
                                            </td>
                                            <td>{highlight(sale.cashier_name, needle)}</td>
                                            <td className="text-right">{sale.items_count}</td>
                                            <td className="text-right">
                                                <strong>{formatPeso(sale.total_amount)}</strong>
                                            </td>
                                            <td>
                                                <span className={`pill ${sale.is_refunded ? 'pill-danger' : 'pill-ok'}`}>
                                                    {sale.is_refunded ? 'Refunded' : 'Completed'}
                                                </span>
                                            </td>
                                            <td className="muted txn-date">{sale.date_relative}</td>
                                            {!isCashier && (
                                                <td className="text-right actions-cell" onClick={(e) => e.stopPropagation()}>
                                                    {sale.is_refunded ? (
                                                        <button
                                                            type="button"
                                                            className="btn btn-danger btn-sm"
                                                            disabled
                                                        >
                                                            Refunded
                                                        </button>
                                                    ) : isSaleRefundable(sale) ? (
                                                        <button
                                                            type="button"
                                                            className="btn btn-danger btn-sm"
                                                            onClick={() => openRefundModal(sale)}
                                                        >
                                                            Refund
                                                        </button>
                                                    ) : (
                                                        <button
                                                            type="button"
                                                            className="btn btn-ghost btn-sm muted"
                                                            title="Refunds are only valid within 3 days (72 hours) of purchase."
                                                            onClick={() => openRefundModal(sale)}
                                                        >
                                                            Refund Expired
                                                        </button>
                                                    )}
                                                </td>
                                            )}
                                        </tr>
                                    ))}
                                </tbody>
                            </table>

                            {sortedRows.length === 0 && (
                                <div className="table-empty table-empty-solid">
                                    <span className="table-empty-icon" aria-hidden="true">
                                        <svg viewBox="0 0 24 24" width="24" height="24" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round">
                                            <circle cx="11" cy="11" r="8" />
                                            <path d="M21 21l-4.35-4.35" />
                                            <path d="M11 8v6M8 11h6" />
                                        </svg>
                                    </span>
                                    <p className="table-empty-title">
                                        {needle || filters.status || filters.channel || filters.date_from || filters.date_to
                                            ? 'No results found'
                                            : 'No transactions yet'}
                                    </p>
                                    <p className="table-empty-sub">
                                        {needle || filters.status || filters.channel || filters.date_from || filters.date_to
                                            ? 'Try adjusting your search or filters.'
                                            : 'Completed and refunded sales will appear here.'}
                                    </p>
                                </div>
                            )}
                        </div>
                    )}
                </div>

                {!loading && !error && sortedRows.length > 0 && (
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
                        <span className="page-detail">{Math.min(safePage * PER_PAGE, sortedRows.length)} of {sortedRows.length}</span>
                    </div>
                )}
            </section>

            {/* Recent Activity List — Transactions page feed (refunds & CSV exports) */}
            <section className="card padded recent-activity">
                <div className="filter-head">
                    <div>
                        <h3>Recent Activity List</h3>
                        <p className="muted">
                            {isCashier
                                ? 'See the transaction exports you made recently.'
                                : 'See the transaction refunds and exports you made recently.'}
                        </p>
                    </div>
                    {!isCashier && (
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
                                                description: 'The activity list is already empty. Refund or export transactions and its activity will show up here.',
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
                    )}
                </div>

                {activity.length === 0 ? (
                    <div className="table-empty">
                        <span className="table-empty-icon" aria-hidden="true">
                            <svg viewBox="0 0 24 24" width="24" height="24" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round">
                                <path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4" />
                                <path d="M7 10l5 5 5-5" />
                                <path d="M12 15V3" />
                            </svg>
                        </span>
                        <p className="table-empty-title">No transaction activity yet</p>
                        <p className="table-empty-sub">Refund a sale or export transactions as CSV and it will show up here.</p>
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

            {exportModalOpen && (
                <Modal
                    title="Export Sales Records"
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
                        {!isCashier && (
                            <div className="field">
                                <label htmlFor="txn-export-channel">Transaction type</label>
                                <select
                                    id="txn-export-channel"
                                    className="input"
                                    value={exportChannel}
                                    disabled={exporting}
                                    onChange={(event) => {
                                        setExportChannel(event.target.value);
                                        setExportModalError(null);
                                    }}
                                >
                                    <option value="" disabled hidden>Select transaction type</option>
                                    <option value="admin">Admin POS</option>
                                    <option value="cashier">Cashier POS</option>
                                    <option value="all">All types</option>
                                </select>
                            </div>
                        )}

                        <div className="field">
                            <label htmlFor="txn-export-range">Data range</label>
                            <select
                                id="txn-export-range"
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
                                    <label htmlFor="txn-export-from">From date</label>
                                    <input
                                        id="txn-export-from"
                                        type="date"
                                        value={exportFrom}
                                        disabled={exporting}
                                        onChange={(event) => {
                                            setExportFrom(event.target.value);
                                            setExportModalError(null);
                                        }}
                                        required
                                    />
                                </div>
                                <div className="field">
                                    <label htmlFor="txn-export-to">To date</label>
                                    <input
                                        id="txn-export-to"
                                        type="date"
                                        value={exportTo}
                                        disabled={exporting}
                                        onChange={(event) => {
                                            setExportTo(event.target.value);
                                            setExportModalError(null);
                                        }}
                                        required
                                    />
                                </div>
                            </>
                        )}

                        <div className="modal-actions modal-actions-center">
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
                                {exporting ? 'Exporting…' : 'Export Excel'}
                            </button>
                        </div>
                    </form>
                </Modal>
            )}

            {viewing && (
                <Modal
                    title={(
                        <span className="activity-detail-title">
                            <span className="activity-detail-infoicon" aria-hidden="true">
                                <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                                    <circle cx="12" cy="12" r="9" />
                                    <path d="M12 11v5M12 8h.01" />
                                </svg>
                            </span>
                            Transaction details
                        </span>
                    )}
                    className="modal-activity"
                    ariaLabel="Transaction details"
                    noClose
                    onClose={() => setViewing(null)}
                >
                    <dl className="activity-detail-list">
                        <div className="activity-detail-item">
                            <dt>Receipt</dt>
                            <dd className="mono">{viewing.receipt_no}</dd>
                        </div>
                        <div className="activity-detail-item">
                            <dt>Type</dt>
                            <dd>
                                <span className={`pill ${viewing.channel === 'admin' ? 'pill-info' : 'pill-neutral'}`}>
                                    {viewing.channel === 'admin' ? 'Admin POS' : 'Cashier POS'}
                                </span>
                            </dd>
                        </div>
                        <div className="activity-detail-item">
                            <dt>Payment method</dt>
                            <dd>{viewing.payment_method === 'gcash' ? 'GCash' : 'Cash'}</dd>
                        </div>
                        <div className="activity-detail-item">
                            <dt>Status</dt>
                            <dd>
                                <span className={`pill ${viewing.is_refunded ? 'pill-danger' : 'pill-ok'}`}>
                                    {viewing.is_refunded ? 'Refunded' : 'Completed'}
                                </span>
                                {viewing.is_refunded && viewing.refunded_at ? ` ${viewing.refunded_at}` : ''}
                            </dd>
                        </div>
                        {!viewing.is_refunded && (
                            <div className="activity-detail-item">
                                <dt>Refund policy</dt>
                                <dd>
                                    {isSaleRefundable(viewing)
                                        ? 'Eligible (within 3-day / 72-hour policy)'
                                        : 'Expired (past 3-day / 72-hour refund policy)'}
                                </dd>
                            </div>
                        )}
                        {viewing.is_refunded && (
                            <>
                                <div className="activity-detail-item">
                                    <dt>Refunded via</dt>
                                    <dd>{(viewing.refund_method ?? viewing.payment_method) === 'gcash' ? 'GCash' : 'Cash'}</dd>
                                </div>
                                {viewing.refund_reason && (
                                    <div className="activity-detail-item">
                                        <dt>Reason</dt>
                                        <dd>{viewing.refund_reason}</dd>
                                    </div>
                                )}
                            </>
                        )}
                        <div className="activity-detail-item">
                            <dt>Name</dt>
                            <dd>{viewing.cashier_name}</dd>
                        </div>
                        <div className="activity-detail-item">
                            <dt>When</dt>
                            <dd>{viewing.date}</dd>
                        </div>
                        <div className="activity-detail-item">
                            <dt>Items</dt>
                            <dd>
                                <ul className="activity-detail-changes">
                                    {viewing.items.map((item, index) => (
                                        <li key={`${item.sku}-${index}`}>
                                            {highlight(item.product_name, needle)} ({formatPeso(item.unit_price)}) × {item.quantity} = {formatPeso(item.line_total ?? Number(item.unit_price) * Number(item.quantity))}
                                        </li>
                                    ))}
                                </ul>
                            </dd>
                        </div>
                        <div className="activity-detail-item">
                            <dt>Total</dt>
                            <dd><strong>{formatPeso(viewing.total_amount)}</strong></dd>
                        </div>
                        <div className="activity-detail-item">
                            <dt>Payment</dt>
                            <dd>{formatPeso(viewing.payment_amount)}</dd>
                        </div>
                        <div className="activity-detail-item">
                            <dt>Change</dt>
                            <dd>{formatPeso(viewing.change_amount)}</dd>
                        </div>
                    </dl>

                    <div className="modal-actions modal-actions-center">
                        <button type="button" className="btn btn-ghost" onClick={() => setViewing(null)}>Close</button>
                    </div>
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
                                <dt>{activityDetail.action === 'sale_refunded' ? 'Receipt' : 'File'}</dt>
                                <dd className="mono">{activityDetail.subject_name}</dd>
                            </div>
                        )}
                        {activityChanges(activityDetail).length > 0 && (
                            <div className="activity-detail-item">
                                <dt>{activityDetail.action === 'sale_refunded' ? 'Changes made' : 'Export made'}</dt>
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

            {refundTarget && (
                <Modal
                    title="Refund Transaction"
                    titleIcon={(
                        <span className="modal-title-icon" aria-hidden="true">
                            <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                                <path d="M3 12a9 9 0 1 0 3-6.7L3 8" />
                                <path d="M3 3v5h5" />
                            </svg>
                        </span>
                    )}
                    className="modal-adjust"
                    noClose
                    loading={refunding}
                    onClose={closeRefundModal}
                >
                    <form className="form" onSubmit={requestRefund} noValidate>
                        <div className="field-row">
                            <div className="field">
                                <span className="field-label">Receipt</span>
                                <div className="readonly-field mono">{refundTarget.receipt_no}</div>
                            </div>
                            <div className="field">
                                <span className="field-label">Amount</span>
                                <div className="readonly-field">{formatPeso(refundTarget.total_amount)}</div>
                            </div>
                        </div>

                        <div className="field-row">
                            <div className="field">
                                <span className="field-label">Paid via</span>
                                <div className="readonly-field">
                                    {refundTarget.payment_method === 'gcash' ? 'GCash' : 'Cash'}
                                </div>
                            </div>
                            <label className="field">
                                <span className="field-label">
                                    Refund via <span className="text-danger">*</span>
                                </span>
                                <select
                                    className="input"
                                    value={refundMethod}
                                    disabled={refunding}
                                    onChange={(event) => {
                                        setRefundMethod(event.target.value);
                                        setRefundError(null);
                                    }}
                                >
                                    <option value="cash">Cash</option>
                                    <option value="gcash">GCash</option>
                                </select>
                            </label>
                        </div>

                        <div className="field">
                            <span className="field-label">
                                Reason <span className="text-danger">*</span>
                            </span>
                            {(() => {
                                const query = refundCustomReason.trim().toLowerCase();
                                const matches = query
                                    ? REFUND_REASONS.filter((r) => r.toLowerCase().includes(query))
                                    : [];
                                const showMenu = refundReasonOpen && matches.length > 0;
                                return (
                                    <div className="product-autocomplete-wrap">
                                        <input
                                            type="text"
                                            className="input"
                                            maxLength={255}
                                            autoComplete="off"
                                            placeholder="e.g. Defective or damaged item"
                                            autoFocus
                                            disabled={refunding}
                                            aria-expanded={showMenu}
                                            aria-autocomplete="list"
                                            value={refundCustomReason}
                                            onFocus={() => {
                                                if (refundCustomReason.trim()) {
                                                    setRefundReasonOpen(true);
                                                }
                                            }}
                                            onBlur={() => {
                                                setRefundReasonOpen(false);
                                                setRefundReasonIndex(-1);
                                            }}
                                            onKeyDown={(event) => {
                                                if (event.key === 'Escape' && showMenu) {
                                                    event.stopPropagation();
                                                    setRefundReasonOpen(false);
                                                    setRefundReasonIndex(-1);
                                                    return;
                                                }
                                                if (event.key === 'ArrowDown' && matches.length > 0) {
                                                    event.preventDefault();
                                                    setRefundReasonOpen(true);
                                                    setRefundReasonIndex((idx) => (idx + 1) % matches.length);
                                                    return;
                                                }
                                                if (event.key === 'ArrowUp' && matches.length > 0) {
                                                    event.preventDefault();
                                                    setRefundReasonOpen(true);
                                                    setRefundReasonIndex((idx) => (idx <= 0 ? matches.length - 1 : idx - 1));
                                                    return;
                                                }
                                                if (event.key === 'Enter' && showMenu && refundReasonIndex >= 0 && matches[refundReasonIndex]) {
                                                    event.preventDefault();
                                                    setRefundCustomReason(matches[refundReasonIndex]);
                                                    setRefundReasonOpen(false);
                                                    setRefundReasonIndex(-1);
                                                    setRefundError(null);
                                                }
                                            }}
                                            onChange={(event) => {
                                                const nextVal = event.target.value;
                                                setRefundCustomReason(nextVal);
                                                setRefundReasonOpen(Boolean(nextVal.trim()));
                                                setRefundReasonIndex(-1);
                                                setRefundError(null);
                                            }}
                                        />
                                        {showMenu && (
                                            <div className="product-autocomplete-menu" role="listbox" aria-label="Suggested refund reasons">
                                                {matches.map((reason, idx) => (
                                                    <button
                                                        key={reason}
                                                        type="button"
                                                        role="option"
                                                        aria-selected={refundReasonIndex === idx}
                                                        className={`product-autocomplete-item${refundReasonIndex === idx ? ' is-highlighted' : ''}`}
                                                        onMouseDown={(e) => e.preventDefault()}
                                                        onClick={() => {
                                                            setRefundCustomReason(reason);
                                                            setRefundReasonOpen(false);
                                                            setRefundReasonIndex(-1);
                                                            setRefundError(null);
                                                        }}
                                                    >
                                                        <span className="product-autocomplete-name">
                                                            {highlight(reason, refundCustomReason.trim())}
                                                        </span>
                                                    </button>
                                                ))}
                                            </div>
                                        )}
                                    </div>
                                );
                            })()}
                        </div>

                        <div className="modal-actions modal-actions-center">
                            <button
                                type="button"
                                className="btn btn-ghost"
                                disabled={refunding}
                                onClick={closeRefundModal}
                            >
                                Cancel
                            </button>
                            <button type="submit" className="btn btn-danger" disabled={refunding}>
                                {refunding ? 'Refunding…' : 'Refund'}
                            </button>
                        </div>
                    </form>
                </Modal>
            )}

            {deleteAllConfirm && (
                <ConfirmDialog
                    tone="danger"
                    title="Delete all transactions?"
                    description={`This permanently deletes all ${data?.total ?? sortedRows.length} transaction(s) and their line items. This action cannot be undone.`}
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
                    description="This permanently deletes the transaction activity history from the activity log. Sales records and exported CSV files are not affected. This action cannot be undone."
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
                catalogKey="transactions"
                loading={seeding}
                error={seedError}
                onConfirm={handleSeedTransactions}
                onCancel={() => {
                    if (!seeding) {
                        setSeedModalOpen(false);
                        setSeedError(null);
                    }
                }}
            />

            {exportModalError && (
                <MessageDialog
                    tone="danger"
                    title="Cannot export sales records"
                    description={exportModalError}
                    onClose={() => setExportModalError(null)}
                />
            )}

            {refundError && (
                <MessageDialog
                    tone="danger"
                    title="Cannot refund transaction"
                    description={refundError}
                    onClose={() => setRefundError(null)}
                />
            )}
        </div>
    );
}
