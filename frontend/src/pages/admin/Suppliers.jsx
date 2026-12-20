import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { usePageLoadbar } from '../../components/PageLoadbar.jsx';
import Modal, { MODAL_INFO_ICON } from '../../components/Modal.jsx';
import ConfirmDialog from '../../components/ConfirmDialog.jsx';
import InfoTip from '../../components/InfoTip.jsx';
import Tooltip from '../../components/Tooltip.jsx';
import Alert, { FieldError, Toast } from '../../components/Feedback.jsx';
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
import { loadSavedPlaceholder, savePlaceholder } from '../../lib/placeholderStore.js';
import { formatDate } from '../../lib/format.js';
import { notifyConnectedNav } from '../../lib/navBadges.js';

const SUPPLIER_PLACEHOLDER_POOL = [
    { name: 'e.g. Metro Steel & Hardware Supply', email: 'e.g. sales@metrosteel.ph', contact_person: 'e.g. Juan Dela Cruz', phone: 'e.g. 0917 123 1234' },
    { name: 'e.g. Pacific Paint & Coatings Co.', email: 'e.g. orders@pacificpaint.ph', contact_person: 'e.g. Maria Santos', phone: 'e.g. 0918 445 8821' },
    { name: 'e.g. Luzon Electrical Distributors', email: 'e.g. inquiry@luzonelectric.ph', contact_person: 'e.g. Carlo Mendoza', phone: 'e.g. 0919 772 3104' },
    { name: 'e.g. Prime Plumbing & Pipe Corp.', email: 'e.g. supply@primepipe.ph', contact_person: 'e.g. Ana Reyes', phone: 'e.g. 0927 609 5518' },
    { name: 'e.g. Apex Power Tools Trading', email: 'e.g. trade@apextools.ph', contact_person: 'e.g. Mark Villanueva', phone: 'e.g. 0915 883 2490' },
];

const sanitizeContactPerson = (value) => String(value ?? '').replace(/[^A-Za-zÑñ ]/g, '').slice(0, 30);

const formatPhoneNumber = (value) => {
    const digits = String(value ?? '').replace(/\D/g, '').slice(0, 11);
    if (digits.length <= 4) return digits;
    if (digits.length <= 7) return `${digits.slice(0, 4)} ${digits.slice(4)}`;
    return `${digits.slice(0, 4)} ${digits.slice(4, 7)} ${digits.slice(7)}`;
};

const VALID_EMAIL_REGEX = /^[A-Za-z0-9._%+-]+@(?:[A-Za-z0-9-]+\.)+[A-Za-z]{2,}$/;
const isValidEmail = (value) => VALID_EMAIL_REGEX.test(value) && !value.includes('..');

const normalizeSupplierKey = (value) => String(value ?? '').toLowerCase().replace(/[^a-z0-9]/g, '');

const normalizeSupplierSingularKey = (value) => String(value ?? '')
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, ' ')
    .replace(/\b([a-z]{3,})s\b/g, '$1')
    .replace(/\s+/g, '');

function isWithinOneEdit(a, b) {
    if (Math.abs(a.length - b.length) > 1) return false;
    let i = 0;
    let j = 0;
    let edits = 0;
    while (i < a.length && j < b.length) {
        if (a[i] === b[j]) {
            i += 1;
            j += 1;
            continue;
        }
        edits += 1;
        if (edits > 1) return false;
        if (a.length > b.length) i += 1;
        else if (b.length > a.length) j += 1;
        else {
            i += 1;
            j += 1;
        }
    }
    if (i < a.length || j < b.length) edits += 1;
    return edits <= 1;
}

function findSimilarSupplier(name, suppliers, ignoreId = null) {
    const key = normalizeSupplierKey(name);
    const singularKey = normalizeSupplierSingularKey(name);
    if (!key) return null;

    return suppliers.find((s) => {
        if (ignoreId !== null && s.id === ignoreId) return false;
        const otherKey = normalizeSupplierKey(s.name);
        const otherSingular = normalizeSupplierSingularKey(s.name);
        if (key === otherKey || singularKey === otherSingular) return true;
        return key.length >= 4 && otherKey.length >= 4 && isWithinOneEdit(key, otherKey);
    }) ?? null;
}

function normalizeSupPlaceholder(value) {
    return String(value ?? '')
        .replace(/^e\.g\.\s*/i, '')
        .replace(/[^a-z0-9\s]/gi, ' ')
        .replace(/\s+/g, ' ')
        .trim()
        .toLowerCase();
}

function isSupPlaceholderTaken(sampleName, existingNames = []) {
    const clean = normalizeSupPlaceholder(sampleName);
    if (!clean) return false;
    return existingNames.some((n) => {
        const existing = normalizeSupPlaceholder(n);
        if (!existing) return false;
        return existing === clean
            || (existing.length >= 3 && clean.includes(existing))
            || (clean.length >= 3 && existing.includes(clean));
    });
}

function pickRandomSupplierPlaceholder(excludeName = '', existingNames = []) {
    const lower = normalizeSupPlaceholder(excludeName);
    const candidates = SUPPLIER_PLACEHOLDER_POOL.filter((item) => {
        const clean = normalizeSupPlaceholder(item.name);
        return clean !== lower && !isSupPlaceholderTaken(item.name, existingNames);
    });
    const list = candidates.length > 0 ? candidates : SUPPLIER_PLACEHOLDER_POOL;
    return list[Math.floor(Math.random() * list.length)];
}

const EMPTY = {
    name: '',
    email: '',
    contact_person: '',
    phone: '',
};

const SUPPLIER_PRESETS = [
    { name: 'Metro Hardware Trading', email: 'sales@metrohardware.ph', contact_person: 'Ramon Reyes', phone: '0917 555 0101' },
    { name: 'BuildRight Supply Corp.', email: 'orders@buildright.ph', contact_person: 'Elena Cruz', phone: '0918 555 0102' },
    { name: 'PrimeCoat & Electrical Co.', email: 'dispatch@primecoat.ph', contact_person: 'Marco Santos', phone: '0919 555 0103' },
    { name: 'FlowLine Plumbing Depot', email: 'supply@flowline.ph', contact_person: 'Liza Mendoza', phone: '0920 555 0104' },
    { name: 'VoltEdge Electrical Supplies', email: 'sales@voltedge.ph', contact_person: 'Carlos Villanueva', phone: '0921 555 0105' },
    { name: 'SteelGrip Fasteners Inc.', email: 'orders@steelgrip.ph', contact_person: 'Grace Bautista', phone: '0922 555 0106' },
    { name: 'Apex Power Tools Distribution', email: 'support@apexpowertools.ph', contact_person: 'Dennis Aquino', phone: '0923 555 0107' },
    { name: 'Pacific Paint & Coatings Co.', email: 'orders@pacificpaint.ph', contact_person: 'Maria Santos', phone: '0918 445 8821' },
    { name: 'Luzon Electrical Distributors', email: 'inquiry@luzonelectric.ph', contact_person: 'Carlo Mendoza', phone: '0919 772 3104' },
    { name: 'SolidBuild Lumber & Steel', email: 'sales@solidbuild.ph', contact_person: 'Paolo Navarro', phone: '0917 820 4412' },
];
const PER_PAGE = 6;

// Column → row-field accessors for the client-side table sort.
const SORT_FIELDS = {
    name: (supplier) => supplier.name,
    contact: (supplier) => supplier.contact_person,
    phone: (supplier) => supplier.phone,
    email: (supplier) => supplier.email,
    added: (supplier) => supplier.created_at,
};

// Highlight the search term inside a string — returns an array of plain/marked spans.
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

// Recent Activity: action → colour tone + short verb, mirroring Products.
const ACTIVITY_TONE = {
    supplier_created: 'ok',
    supplier_updated: 'info',
    supplier_removed: 'danger',
};

const ACTIVITY_VERB = {
    supplier_created: 'Added',
    supplier_updated: 'Updated',
    supplier_removed: 'Removed',
};

const ACTIVITY_ICONS = {
    supplier_created: (
        <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
            <path d="M21 11V7a2 2 0 0 0-2-2H5a2 2 0 0 0-2 2v10a2 2 0 0 0 2 2h7" />
            <path d="M3 9h18" />
            <path d="M18 14v7" />
            <path d="m15 18 3 3 3-3" />
        </svg>
    ),
    supplier_updated: (
        <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
            <path d="M12 20h9" />
            <path d="M16.5 3.5a2.12 2.12 0 0 1 3 3L7 19l-4 1 1-4Z" />
        </svg>
    ),
    supplier_removed: (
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

// One-line row summary, e.g. "Added Acme Hardware".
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
        case 'supplier_created':
            if (meta.contact_person) lines.push(`Contact ${meta.contact_person}`);
            if (meta.phone) lines.push(`Phone ${meta.phone}`);
            if (meta.email) lines.push(`Email ${meta.email}`);
            lines.push('Status Active');
            break;
        case 'supplier_removed':
            lines.push('Status Active to Removed');
            lines.push('Hidden from the Supplier List and Stock-In');
            break;
        default:
            break;
    }

    return lines;
}

import { useConfirm } from '../../components/ConfirmProvider.jsx';

export default function Suppliers() {
    const { confirmBefore } = useConfirm();
    const [suppliers, setSuppliers] = useState([]);
    const [loading, setLoading] = useState(true);
    usePageLoadbar(loading);
    const [error, setError] = useState(null);
    const [toast, setToast] = useState(null);

    const [showAdd, setShowAdd] = useState(false);
    const [capacityCleanupOpen, setCapacityCleanupOpen] = useState(false);
    const [capacityPrompt, setCapacityPrompt] = useState(null);
    const [form, setForm] = useState(EMPTY);
    const [saving, setSaving] = useState(false);
    const [formError, setFormError] = useState(null);
    const [fieldErrors, setFieldErrors] = useState([]);

    const [editSupplier, setEditSupplier] = useState(null);
    const [editForm, setEditForm] = useState(null);
    const [editing, setEditing] = useState(false);
    const [editError, setEditError] = useState(null);

    const [removeSupplier, setRemoveSupplier] = useState(null);
    const [deletingId, setDeletingId] = useState(null);
    const [removeError, setRemoveError] = useState(null);

    const [activateSupplier, setActivateSupplier] = useState(null);
    const [activatingId, setActivatingId] = useState(null);
    const [activateError, setActivateError] = useState(null);

    // Supplier List kebab (seed sample data / delete all) state.
    const [suppliersOptionsOpen, setSuppliersOptionsOpen] = useState(false);
    const suppliersOptionsRef = useRef(null);
    const [seeding, setSeeding] = useState(false);
    const [seedModalOpen, setSeedModalOpen] = useState(false);
    const [seedError, setSeedError] = useState(null);
    const [deleteAllConfirm, setDeleteAllConfirm] = useState(false);
    const [deletingAll, setDeletingAll] = useState(false);
    const [deleteAllError, setDeleteAllError] = useState(null);
    const [emptyNotice, setEmptyNotice] = useState(null);

    // Recent Activity List state.
    const [activity, setActivity] = useState([]);
    const [activityDetail, setActivityDetail] = useState(null);
    const [activityPage, setActivityPage] = useState(1);
    const [activityOptionsOpen, setActivityOptionsOpen] = useState(false);
    const activityOptionsRef = useRef(null);
    const [clearConfirm, setClearConfirm] = useState(false);
    const [clearing, setClearing] = useState(false);
    const [clearError, setClearError] = useState(null);
    const ACTIVITY_PER_PAGE = 3;

    const [search, setSearch] = useState('');
    const [statusFilter, setStatusFilter] = useState('');
    const [emailFilter, setEmailFilter] = useState('');
    const [sortBy, setSortBy] = useState(null);
    const [sortDir, setSortDir] = useState(null);
    const [page, setPage] = useState(1);

    const load = useCallback(async (silent = false) => {
        if (!silent) {
            setLoading(true);
        }
        setError(null);

        try {
            const [rows, feed] = await Promise.all([
                get('/api/suppliers/active', { include_inactive: 1 }),
                // Suppliers page owns its slice of the audit feed.
                get('/api/activity/recent', {
                    limit: 12,
                    actions: 'supplier_created,supplier_updated,supplier_removed',
                }).catch(() => null),
            ]);

            setSuppliers(Array.isArray(rows) ? rows : []);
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

    // Options dropdowns (kebabs) on Supplier List and Recent Activity card
    // headers: close on outside click and Escape, matching Users and Backups.
    useEffect(() => {
        if (!activityOptionsOpen && !suppliersOptionsOpen) {
            return;
        }

        const onDown = (event) => {
            if (activityOptionsRef.current && !activityOptionsRef.current.contains(event.target)) {
                setActivityOptionsOpen(false);
            }
            if (suppliersOptionsRef.current && !suppliersOptionsRef.current.contains(event.target)) {
                setSuppliersOptionsOpen(false);
            }
        };

        const onKey = (event) => {
            if (event.key === 'Escape') {
                setActivityOptionsOpen(false);
                setSuppliersOptionsOpen(false);
            }
        };

        document.addEventListener('mousedown', onDown);
        document.addEventListener('keydown', onKey);

        return () => {
            document.removeEventListener('mousedown', onDown);
            document.removeEventListener('keydown', onKey);
        };
    }, [activityOptionsOpen, suppliersOptionsOpen]);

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

    const filteredSuppliers = useMemo(() => {
        const needle = search.trim().toLowerCase();
        return suppliers.filter((supplier) => {
            if (needle) {
                const hay = `${supplier.name ?? ''} ${supplier.contact_person ?? ''} ${supplier.phone ?? ''} ${supplier.email ?? ''}`.toLowerCase();
                if (!hay.includes(needle)) return false;
            }
            const isActive = supplier.is_active !== false && supplier.is_active !== 0;
            if (statusFilter === 'active' && !isActive) return false;
            if (statusFilter === 'deactivated' && isActive) return false;
            const hasEmail = Boolean(String(supplier.email ?? '').trim());
            if (emailFilter === 'has_email' && !hasEmail) return false;
            if (emailFilter === 'missing_email' && hasEmail) return false;
            return true;
        });
    }, [suppliers, search, statusFilter, emailFilter]);

    const hasActiveFilters = Boolean(search.trim() || statusFilter || emailFilter);

    function clearFilters() {
        setSearch('');
        setStatusFilter('');
        setEmailFilter('');
    }

    // Reset to the first page whenever the search, filters or sort change (mirrors Stock Inventory).
    useEffect(() => {
        setPage(1);
    }, [search, statusFilter, emailFilter, sortBy, sortDir]);

    const sortedSuppliers = useMemo(() => {
        if (!sortBy) {
            return filteredSuppliers;
        }

        const key = SORT_FIELDS[sortBy];
        if (!key) {
            return filteredSuppliers;
        }

        const dir = sortDir === 'asc' ? 1 : -1;
        return [...filteredSuppliers].sort((a, b) => {
            // Date comparison for the date added
            if (sortBy === 'added') {
                return ((Date.parse(key(a) ?? '') || 0) - (Date.parse(key(b) ?? '') || 0)) * dir;
            }

            // String comparison for name, contact person, phone and email
            const av = String(key(a) ?? '').toLowerCase();
            const bv = String(key(b) ?? '').toLowerCase();
            if (av < bv) return -1 * dir;
            if (av > bv) return 1 * dir;
            return 0;
        });
    }, [filteredSuppliers, sortBy, sortDir]);

    const lastPage = Math.max(1, Math.ceil(sortedSuppliers.length / PER_PAGE));
    const safePage = Math.min(page, lastPage);
    const pagedSuppliers = useMemo(
        () => sortedSuppliers.slice((safePage - 1) * PER_PAGE, safePage * PER_PAGE),
        [sortedSuppliers, safePage]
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

    const [supPlaceholder, setSupPlaceholder] = useState(() =>
        loadSavedPlaceholder('smartstock.placeholder.supplier', SUPPLIER_PLACEHOLDER_POOL[0]),
    );

    const rotateSupPlaceholder = useCallback((excludeName, extraExisting = []) => {
        const existingNames = [...suppliers.map((s) => s.name), ...extraExisting];
        const fallback = pickRandomSupplierPlaceholder(excludeName, existingNames);
        setSupPlaceholder(fallback);
        savePlaceholder('smartstock.placeholder.supplier', fallback);
        get('/api/inventory/placeholder-sample', { type: 'supplier', ...(excludeName ? { exclude: excludeName } : {}) })
            .then((res) => {
                if (res?.sample?.name && !isSupPlaceholderTaken(res.sample.name, existingNames)) {
                    setSupPlaceholder(res.sample);
                    savePlaceholder('smartstock.placeholder.supplier', res.sample);
                }
            })
            .catch(() => {});
    }, [suppliers]);

    useEffect(() => {
        if (suppliers.length === 0) return;
        const existingNames = suppliers.map((s) => s.name);
        if (isSupPlaceholderTaken(supPlaceholder.name, existingNames)) {
            const next = pickRandomSupplierPlaceholder(supPlaceholder.name, existingNames);
            setSupPlaceholder(next);
            savePlaceholder('smartstock.placeholder.supplier', next);
        }
    }, [suppliers, supPlaceholder.name]);

    function closeAddModal() {
        if (saving) return;
        setShowAdd(false);
        setForm(EMPTY);
        setFormError(null);
        setFieldErrors([]);
    }

    function handleSupplierChoiceChange(value) {
        setFormError(null);
        setFieldErrors([]);
        if (value === 'other') {
            setForm({
                supplier_choice: 'other',
                supplier_other: '',
                email: '',
                contact_person: '',
                phone: '',
            });
            return;
        }
        const preset = SUPPLIER_PRESETS.find((item) => item.name === value);
        if (preset) {
            setForm({
                supplier_choice: preset.name,
                supplier_other: '',
                email: preset.email,
                contact_person: preset.contact_person,
                phone: formatPhoneNumber(preset.phone),
            });
        } else {
            setForm({
                ...EMPTY,
                supplier_choice: value,
            });
        }
    }

    function validateAddSupplier() {
        const resolvedName = form.name.trim();

        if (!resolvedName) {
            setFormError('Please enter a supplier name.');
            setFieldErrors([]);
            return false;
        }

        const similar = findSimilarSupplier(resolvedName, suppliers);
        if (similar) {
            setFormError(`A similar supplier ("${similar.name}") already exists.`);
            setFieldErrors([]);
            return false;
        }

        const trimmedEmail = form.email.trim();
        const trimmedContact = form.contact_person.trim();
        const trimmedPhone = form.phone.trim();
        const phoneDigits = trimmedPhone.replace(/\D/g, '');

        if (trimmedEmail && !isValidEmail(trimmedEmail)) {
            setFormError('Please enter a valid email address (e.g. name@company.com).');
            setFieldErrors([]);
            return false;
        }
        if (!trimmedContact) {
            setFormError('Please enter a contact person.');
            setFieldErrors([]);
            return false;
        }
        if (!/^09\d{9}$/.test(phoneDigits)) {
            setFormError('Phone number must start with 09 and be 11 digits (e.g. 0917 123 1234).');
            setFieldErrors([]);
            return false;
        }

        return true;
    }

    async function handleSave(event) {
        event.preventDefault();
        if (saving || !validateAddSupplier()) return;

        const resolvedName = form.name.trim();
        const trimmedEmail = form.email.trim();
        const trimmedContact = form.contact_person.trim();
        const trimmedPhone = form.phone.trim();

        setSaving(true);
        setFormError(null);
        setFieldErrors([]);

        try {
            const response = await post('/api/suppliers', {
                name: resolvedName,
                contact_person: trimmedContact,
                phone: trimmedPhone,
                email: trimmedEmail || null,
            });

            setToast(response.message ?? 'Supplier added successfully.');
            setForm(EMPTY);
            setShowAdd(false);
            rotateSupPlaceholder(supPlaceholder.name, [resolvedName]);
            notifyConnectedNav('supplierAdded', 1);
            if (response?.supplier?.id != null) {
                setSuppliers((prev) => [
                    response.supplier,
                    ...prev.filter((s) => s.id !== response.supplier.id),
                ]);
            }
            const nextCount = suppliers.length + 1;
            const lvl = getCapacityLevel(nextCount);
            if (lvl === 'full') {
                setCapacityCleanupOpen(true);
            } else if (lvl === 'notice' || lvl === 'warning') {
                setCapacityPrompt({ level: lvl, count: nextCount });
            }
            void refresh();
        } catch (err) {
            if (isCapacityLimitError(err)) {
                setShowAdd(false);
                setCapacityCleanupOpen(true);
                return;
            }
            setFormError(err.message);
            setFieldErrors(validationMessages(err));
        } finally {
            setSaving(false);
        }
    }

    function openEdit(supplier) {
        setEditSupplier(supplier);
        setEditForm({
            name: supplier.name ?? '',
            contact_person: sanitizeContactPerson(supplier.contact_person ?? ''),
            phone: formatPhoneNumber(supplier.phone ?? ''),
            email: supplier.email ?? '',
        });
        setEditError(null);
    }

    function validateEditSupplier() {
        if (!editForm) return false;
        const trimmedName = editForm.name.trim();
        const trimmedContact = editForm.contact_person.trim();
        const trimmedPhone = editForm.phone.trim();
        const trimmedEmail = editForm.email.trim();

        if (!trimmedName) {
            setEditError('Please enter a supplier name.');
            return false;
        }
        const similar = findSimilarSupplier(trimmedName, suppliers, editSupplier?.id ?? null);
        if (similar) {
            setEditError(`A similar supplier ("${similar.name}") already exists.`);
            return false;
        }
        if (!trimmedContact) {
            setEditError('Please enter a contact person.');
            return false;
        }
        if (trimmedEmail && !isValidEmail(trimmedEmail)) {
            setEditError('Please enter a valid email address (e.g. name@company.com).');
            return false;
        }
        if (!/^09\d{9}$/.test(trimmedPhone.replace(/\D/g, ''))) {
            setEditError('Phone number must start with 09 and be 11 digits (e.g. 0917 123 1234).');
            return false;
        }

        return true;
    }

    async function handleEdit(event) {
        event.preventDefault();
        if (editing || !editSupplier || !validateEditSupplier()) return;

        const trimmedName = editForm.name.trim();
        const trimmedContact = editForm.contact_person.trim();
        const trimmedPhone = editForm.phone.trim();
        const trimmedEmail = editForm.email.trim();

        setEditing(true);
        setEditError(null);

        try {
            const response = await put(`/api/suppliers/${editSupplier.id}`, {
                ...editForm,
                name: trimmedName,
                contact_person: trimmedContact,
                phone: trimmedPhone,
                email: trimmedEmail || null,
            });
            setToast(response?.message ?? 'Supplier updated successfully.');
            setEditSupplier(null);
            await refresh();
        } catch (err) {
            setEditError(validationMessages(err)[0] ?? err.message ?? 'Could not update the supplier.');
        } finally {
            setEditing(false);
        }
    }

    async function handleRemoveConfirm() {
        const target = removeSupplier;
        if (!target) return;

        setDeletingId(target.id);
        setRemoveError(null);

        try {
            const response = await del(`/api/suppliers/${target.id}`);
            setRemoveSupplier(null);
            const affected = Number(response?.affected_products) || 0;
            if (affected > 0) {
                notifyConnectedNav('supplierRemoved', -affected);
            }
            setToast(response.message ?? 'Supplier removed.');
            await refresh();
        } catch (err) {
            setRemoveError(validationMessages(err)[0] ?? err.message ?? 'Could not remove the supplier.');
        } finally {
            setDeletingId(null);
        }
    }

    async function handleActivateConfirm() {
        const target = activateSupplier;
        if (!target) return;

        setActivatingId(target.id);
        setActivateError(null);

        try {
            const response = await post(`/api/suppliers/${target.id}/activate`);
            setActivateSupplier(null);
            setToast(response?.message ?? 'Supplier activated successfully.');
            await refresh();
        } catch (err) {
            setActivateError(validationMessages(err)[0] ?? err.message ?? 'Could not activate the supplier.');
        } finally {
            setActivatingId(null);
        }
    }

    async function handleSeedSuppliers(indices) {
        if (seeding) return;
        setSeeding(true);
        setSeedError(null);

        try {
            const response = await post('/api/suppliers/seed', { indices });
            setSeedModalOpen(false);
            setToast(response?.message ?? 'Sample suppliers added.');
            notifyConnectedNav('supplierAdded', response?.created ?? indices.length);
            await refresh();
        } catch (err) {
            setSeedError(validationMessages(err)[0] ?? err.message ?? 'Could not add the sample suppliers.');
        } finally {
            setSeeding(false);
        }
    }

    async function handleDeleteAllConfirm() {
        if (deletingAll) return;
        setDeletingAll(true);
        setDeleteAllError(null);

        try {
            const response = await del('/api/suppliers');
            setDeleteAllConfirm(false);
            const affected = Number(response?.affected_products) || 0;
            if (affected > 0) {
                notifyConnectedNav('supplierRemoved', -affected);
            }
            setToast(response?.message ?? 'All suppliers removed.');
            await refresh();
        } catch (err) {
            setDeleteAllError(validationMessages(err)[0] ?? err.message ?? 'Could not delete suppliers.');
        } finally {
            setDeletingAll(false);
        }
    }

    async function handleClearActivity() {
        setClearing(true);
        setClearError(null);

        try {
            const response = await del('/api/activity/recent?actions=supplier_created,supplier_updated,supplier_removed');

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

    const setField = (name) => (event) => setForm((current) => ({ ...current, [name]: event.target.value }));

    return (
        <div className="page">
            <section className="page-hero">
                <header className="page-head">
                    <div>
                        <h2>Suppliers</h2>
                        <p>Manage suppliers and their contact details.</p>
                    </div>
                </header>
            </section>

            {error && <Alert tone="error" onClose={() => setError(null)}>{error}</Alert>}
            {toast && <Toast tone="success" onClose={() => setToast(null)}>{toast}</Toast>}

            {loading ? (
                /* Loading phase: the hero above stays put (its loadbar is the
                   progress UI) while these sections paint skeletons mirroring
                   the real page — no spinners anywhere. */
                <div className="page-loading-phase" aria-busy="true" aria-live="polite">
                    {/* Add Supplier panel */}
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

                    {/* Supplier List table + pagination */}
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
                                        {[0, 1, 2, 3, 4, 5].map((i) => (
                                            <th key={i} className={i === 5 ? 'text-right' : undefined}>
                                                <span className="skeleton skeleton-line skeleton-sm" style={{ width: '70%' }} />
                                            </th>
                                        ))}
                                    </tr>
                                </thead>
                                <tbody>
                                    {[0, 1, 2, 3, 4, 5].map((r) => (
                                        <tr key={r}>
                                            {[0, 1, 2, 3, 4, 5].map((c) => (
                                                <td key={c} className={c === 5 ? 'text-right' : undefined}>
                                                    <span className="skeleton skeleton-line" style={{ width: c === 5 ? '62%' : '85%' }} />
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
                        <h3>Add Supplier</h3>
                        <p className="muted">Add a new supplier to the directory for use in Stock-In.</p>
                    </div>
                    <button
                        type="button"
                        className="btn btn-primary"
                        onClick={() => {
                            if (suppliers.length >= CAPACITY_LIMIT) {
                                setCapacityCleanupOpen(true);
                                return;
                            }
                            setFormError(null);
                            setFieldErrors([]);
                            setShowAdd(true);
                        }}
                    >
                        Add supplier
                    </button>
                </header>
            </section>

            <section className="card padded">
                <div className="filter-head">
                    <div>
                        <h3>Search &amp; Filter Options</h3>
                        <p className="muted">Narrow suppliers by name, status, or email availability.</p>
                    </div>
                </div>
                <div className="filter-shell">
                    <div className="filter-grid filter-grid-2">
                        <label className="field">
                            <span>Search</span>
                            <input
                                type="search"
                                placeholder="Search name, contact, phone or email…"
                                value={search}
                                onChange={(event) => setSearch(event.target.value)}
                            />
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
                                <option value="deactivated">Inactive</option>
                            </select>
                        </label>
                        <label className="field">
                            <span>Email</span>
                            <select
                                className="input"
                                value={emailFilter}
                                onChange={(event) => setEmailFilter(event.target.value)}
                            >
                                <option value="">All emails</option>
                                <option value="has_email">Has email</option>
                                <option value="missing_email">No email (Phone only)</option>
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
                        <h3>Supplier List</h3>
                        <p className="muted">Every active supplier with its contact details and date added.</p>
                    </div>
                    <CapacityMenuButton
                        label="Suppliers"
                        count={suppliers.length}
                        onOpenCleanup={() => setCapacityCleanupOpen(true)}
                    />
                    <div className="activity-options" ref={suppliersOptionsRef}>
                        <button
                            type="button"
                            className="icon-btn is-outlined"
                            onClick={() => setSuppliersOptionsOpen((open) => !open)}
                            aria-haspopup="menu"
                            aria-expanded={suppliersOptionsOpen}
                            aria-label="Supplier options"
                        >
                            <svg viewBox="0 0 24 24" width="16" height="16" fill="currentColor" stroke="none" aria-hidden="true">
                                <circle cx="12" cy="5" r="1.7" />
                                <circle cx="12" cy="12" r="1.7" />
                                <circle cx="12" cy="19" r="1.7" />
                            </svg>
                        </button>
                        {suppliersOptionsOpen && (
                            <div className="activity-options-panel" role="menu" aria-label="Supplier options">
                                <DevOnly>
                                <button
                                    type="button"
                                    className="activity-options-item"
                                    role="menuitem"
                                    disabled={seeding || deletingAll}
                                    onClick={() => {
                                        setSuppliersOptionsOpen(false);
                                        setSeedError(null);
                                        setSeedModalOpen(true);
                                    }}
                                >
                                    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                                        <path d="M3 7.5h11v9H3z" />
                                        <path d="M14 10.5h4l3 3v3h-7z" />
                                        <circle cx="7" cy="17.5" r="1.5" />
                                        <circle cx="17.5" cy="17.5" r="1.5" />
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
                                        setSuppliersOptionsOpen(false);

                                        if (suppliers.length === 0) {
                                            setEmptyNotice({
                                                title: 'No suppliers to delete',
                                                description: 'The supplier list is already empty. Add a supplier first.',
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
                                    <span>Delete all suppliers</span>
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
                                            Name
                                            <span className={`sort-indicator${sortBy === 'name' ? ' is-active' : ''}`} aria-hidden="true">
                                                {sortBy === 'name' && sortDir === 'desc' ? '▼' : '▲'}
                                            </span>
                                        </th>
                                        <th className="sort-header" onClick={() => toggleSort('contact')}>
                                            <span className="sort-header-inner">
                                                <span>Contact<br />person</span>
                                                <span className={`sort-indicator${sortBy === 'contact' ? ' is-active' : ''}`} aria-hidden="true">
                                                    {sortBy === 'contact' && sortDir === 'desc' ? '▼' : '▲'}
                                                </span>
                                            </span>
                                        </th>
                                        <th className="sort-header" onClick={() => toggleSort('phone')}>
                                            Phone
                                            <span className={`sort-indicator${sortBy === 'phone' ? ' is-active' : ''}`} aria-hidden="true">
                                                {sortBy === 'phone' && sortDir === 'desc' ? '▼' : '▲'}
                                            </span>
                                        </th>
                                        <th className="sort-header" onClick={() => toggleSort('email')}>
                                            Email
                                            <span className={`sort-indicator${sortBy === 'email' ? ' is-active' : ''}`} aria-hidden="true">
                                                {sortBy === 'email' && sortDir === 'desc' ? '▼' : '▲'}
                                            </span>
                                        </th>
                                        <th className="sort-header" onClick={() => toggleSort('added')}>
                                            Added
                                            <span className={`sort-indicator${sortBy === 'added' ? ' is-active' : ''}`} aria-hidden="true">
                                                {sortBy === 'added' && sortDir === 'desc' ? '▼' : '▲'}
                                            </span>
                                        </th>
                                        <th>Status</th>
                                        <th className="text-right">Actions</th>
                                    </tr>
                                </thead>
                                <tbody>
                                    {pagedSuppliers.map((supplier) => {
                                        const isActive = supplier.is_active !== false && supplier.is_active !== 0;
                                        return (
                                        <tr key={supplier.id} className={!isActive ? 'row-inactive' : undefined}>
                                            <td><strong>{highlight(supplier.name, search.trim())}</strong></td>
                                            <td>{supplier.contact_person ? highlight(supplier.contact_person, search.trim()) : '—'}</td>
                                            <td className="mono">{supplier.phone ? highlight(supplier.phone, search.trim()) : '—'}</td>
                                            <td>{supplier.email ? highlight(supplier.email, search.trim()) : '—'}</td>
                                            <td className="muted">{formatDate(supplier.created_at)}</td>
                                            <td>
                                                <span className={`pill ${isActive ? 'pill-ok' : 'pill-muted'}`}>
                                                    {isActive ? 'Active' : 'Deactivated'}
                                                </span>
                                            </td>
                                            <td className="text-right actions-cell">
                                                <Tooltip
                                                    label="Edit"
                                                    className="btn btn-ghost btn-sm action-icon-btn"
                                                    onClick={() => openEdit(supplier)}
                                                >
                                                    <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                                                        <path d="M12 20h9" />
                                                        <path d="M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4Z" />
                                                    </svg>
                                                </Tooltip>
                                                {isActive ? (
                                                <Tooltip
                                                    label="Deactivate"
                                                    className="btn btn-ghost btn-sm btn-danger-text action-icon-btn"
                                                    disabled={deletingId === supplier.id}
                                                    onClick={() => {
                                                        setRemoveError(null);
                                                        setRemoveSupplier(supplier);
                                                    }}
                                                >
                                                    <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                                                        <circle cx="12" cy="12" r="9" />
                                                        <line x1="5.6" y1="5.6" x2="18.4" y2="18.4" />
                                                    </svg>
                                                </Tooltip>
                                                ) : (
                                                <Tooltip
                                                    label="Activate"
                                                    className="btn btn-ghost btn-sm action-icon-btn"
                                                    disabled={activatingId === supplier.id}
                                                    onClick={() => {
                                                        setActivateError(null);
                                                        setActivateSupplier(supplier);
                                                    }}
                                                >
                                                    <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                                                        <circle cx="12" cy="12" r="9" />
                                                        <path d="m9 12 2 2 4-4" />
                                                    </svg>
                                                </Tooltip>
                                                )}
                                            </td>
                                        </tr>
                                        );
                                    })}
                                </tbody>
                            </table>

                            {sortedSuppliers.length === 0 && (
                                <div className="table-empty table-empty-solid">
                                    <span className="table-empty-icon" aria-hidden="true">
                                        <svg viewBox="0 0 24 24" width="24" height="24" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round">
                                            <circle cx="11" cy="11" r="8" />
                                            <path d="M21 21l-4.35-4.35" />
                                            <path d="M11 8v6M8 11h6" />
                                        </svg>
                                    </span>
                                    <p className="table-empty-title">
                                        {hasActiveFilters ? 'No matching suppliers' : 'No suppliers yet'}
                                    </p>
                                    <p className="table-empty-sub">
                                        {hasActiveFilters ? 'Try adjusting your search or filter selections.' : 'Add a supplier to populate this list.'}
                                    </p>
                                </div>
                            )}
                        </div>
                    </div>
                )}

                {!loading && !error && sortedSuppliers.length > 0 && (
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
                        <span className="page-detail">{Math.min(safePage * PER_PAGE, sortedSuppliers.length)} of {sortedSuppliers.length}</span>
                    </div>
                )}
            </section>

            <section className="card padded recent-activity">
                <div className="filter-head">
                    <div>
                        <h3>Recent Activity List</h3>
                        <p className="muted">See the supplier changes you made recently.</p>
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
                                                description: 'The activity list is already empty. Add or remove a supplier and its activity will show up here.',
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
                                <path d="M3 7.5h11v9H3z" />
                                <path d="M14 10.5h4l3 3v3h-7z" />
                                <circle cx="7" cy="17.5" r="1.5" />
                                <circle cx="17.5" cy="17.5" r="1.5" />
                            </svg>
                        </span>
                        <p className="table-empty-title">No supplier activity yet</p>
                        <p className="table-empty-sub">Add or remove a supplier and it will show up here.</p>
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

            {showAdd && (
                <Modal
                    title="Add supplier"
                    titleIcon={MODAL_INFO_ICON}
                    noClose
                    loading={saving}
                    onClose={closeAddModal}
                >
                    <form className="form" onSubmit={confirmBefore({ tone: 'info', title: 'Add this supplier?', description: 'The supplier will be added to the directory.', confirmLabel: 'Add supplier' }, handleSave, validateAddSupplier)} noValidate>
                        <div className="field">
                            <span className="field-label">
                                Supplier name
                                <InfoTip text="Enter the supplier's business name." />
                                <span className="text-danger">*</span>
                            </span>
                            <input
                                type="text"
                                required
                                data-allow-special="true"
                                className="input"
                                maxLength={255}
                                placeholder={supPlaceholder.name}
                                autoFocus
                                disabled={saving}
                                value={form.name}
                                onChange={setField('name')}
                            />
                        </div>

                        <div className="field">
                            <span className="field-label">
                                Contact details
                                <InfoTip text="Enter the supplier's email, contact person, and phone number." />
                            </span>

                                <div className="table-shell sample-preview-shell">
                                    <div className="table-wrap">
                                        <table className="table sample-preview-table">
                                            <tbody>
                                                <tr>
                                                    <td>
                                                        <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
                                                            <span className="muted" style={{ minWidth: 104, fontSize: 12.5, flexShrink: 0 }}>Email</span>
                                                            <input
                                                                type="email"
                                                                className="choice-item-input"
                                                                style={{ flex: 1 }}
                                                                maxLength={255}
                                                                disabled={saving}
                                                                placeholder={supPlaceholder.email}
                                                                value={form.email}
                                                                onChange={setField('email')}
                                                            />
                                                        </div>
                                                    </td>
                                                </tr>
                                                <tr>
                                                    <td>
                                                        <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
                                                            <span className="muted" style={{ minWidth: 104, fontSize: 12.5, flexShrink: 0 }}>Contact person <span className="text-danger">*</span></span>
                                                            <input
                                                                type="text"
                                                                required
                                                                className="choice-item-input"
                                                                style={{ flex: 1 }}
                                                                maxLength={30}
                                                                disabled={saving}
                                                                placeholder={supPlaceholder.contact_person}
                                                                value={form.contact_person}
                                                                onChange={(e) => {
                                                                    setForm((prev) => ({ ...prev, contact_person: sanitizeContactPerson(e.target.value) }));
                                                                    setFormError(null);
                                                                }}
                                                            />
                                                        </div>
                                                    </td>
                                                </tr>
                                                <tr>
                                                    <td>
                                                        <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
                                                            <span className="muted" style={{ minWidth: 104, fontSize: 12.5, flexShrink: 0 }}>Phone number <span className="text-danger">*</span></span>
                                                            <input
                                                                type="text"
                                                                required
                                                                inputMode="numeric"
                                                                data-allow-special="true"
                                                                className="choice-item-input"
                                                                style={{ flex: 1 }}
                                                                maxLength={13}
                                                                disabled={saving}
                                                                placeholder={supPlaceholder.phone}
                                                                value={form.phone}
                                                                onChange={(e) => {
                                                                    setForm((prev) => ({ ...prev, phone: formatPhoneNumber(e.target.value) }));
                                                                    setFormError(null);
                                                                }}
                                                            />
                                                        </div>
                                                    </td>
                                                </tr>
                                            </tbody>
                                        </table>
                                    </div>
                                </div>
                            </div>

                        <div className="modal-actions modal-actions-center">
                            <button type="button" className="btn btn-ghost" onClick={closeAddModal} disabled={saving}>
                                Cancel
                            </button>
                            <button type="submit" className="btn btn-primary" disabled={saving}>
                                {saving ? 'Saving…' : 'Save supplier'}
                            </button>
                        </div>
                    </form>
                </Modal>
            )}

            {editSupplier && editForm && (
                <Modal
                    title="Edit Supplier"
                    titleIcon={MODAL_INFO_ICON}
                    className="modal-user-create"
                    loading={editing}
                    onClose={() => { if (!editing) setEditSupplier(null); }}
                >
                    <form className="form" onSubmit={confirmBefore({ tone: 'warning', title: 'Save supplier changes?', description: 'The supplier details will be updated.', confirmLabel: 'Save changes' }, handleEdit, validateEditSupplier)} noValidate>
                        <div className="field-row">
                            <label className="field">
                                <span className="field-label">Supplier name <span className="text-danger">*</span></span>
                                <input
                                    type="text"
                                    required
                                    data-allow-special="true"
                                    maxLength={255}
                                    value={editForm.name}
                                    onChange={(e) => setEditForm((c) => ({ ...c, name: e.target.value }))}
                                    autoFocus
                                />
                            </label>
                            <label className="field">
                                <span className="field-label">Contact person <span className="text-danger">*</span></span>
                                <input
                                    type="text"
                                    required
                                    maxLength={30}
                                    value={editForm.contact_person}
                                    onChange={(e) => setEditForm((c) => ({ ...c, contact_person: sanitizeContactPerson(e.target.value) }))}
                                />
                            </label>
                        </div>
                        <div className="field-row">
                            <label className="field">
                                <span className="field-label">Email</span>
                                <input
                                    type="email"
                                    maxLength={255}
                                    value={editForm.email}
                                    onChange={(e) => setEditForm((c) => ({ ...c, email: e.target.value }))}
                                />
                            </label>
                            <label className="field">
                                <span className="field-label">Phone number <span className="text-danger">*</span></span>
                                <input
                                    type="text"
                                    required
                                    inputMode="numeric"
                                    data-allow-special="true"
                                    maxLength={13}
                                    value={editForm.phone}
                                    onChange={(e) => setEditForm((c) => ({ ...c, phone: formatPhoneNumber(e.target.value) }))}
                                />
                            </label>
                        </div>

                        <div className="modal-actions modal-actions-center">
                            <button type="button" className="btn btn-ghost" onClick={() => setEditSupplier(null)} disabled={editing}>
                                Cancel
                            </button>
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
                                <dt>Supplier</dt>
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

            {removeSupplier && (
                <ConfirmDialog
                    tone="danger"
                    title={<>Deactivate <strong>{removeSupplier.name}</strong>?</>}
                    description="This deactivates the supplier from the active Supplier List and Stock-In dropdown. Supplies from this supplier will be marked Inactive in inventory."
                    confirmLabel="Deactivate"
                    loadingLabel="Deactivating…"
                    loading={deletingId === removeSupplier?.id}
                    error={removeError}
                    onConfirm={handleRemoveConfirm}
                    onCancel={() => {
                        if (deletingId !== removeSupplier?.id) {
                            setRemoveSupplier(null);
                            setRemoveError(null);
                        }
                    }}
                />
            )}

            {activateSupplier && (
                <ConfirmDialog
                    tone="info"
                    title={<>Activate <strong>{activateSupplier.name}</strong>?</>}
                    description="This reactivates the supplier so it can be selected again in the Supplier List and Stock-In dropdown."
                    confirmLabel="Activate"
                    loadingLabel="Activating…"
                    loading={activatingId === activateSupplier?.id}
                    error={activateError}
                    onConfirm={handleActivateConfirm}
                    onCancel={() => {
                        if (activatingId !== activateSupplier?.id) {
                            setActivateSupplier(null);
                            setActivateError(null);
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
                    title="Delete all suppliers?"
                    description={`This removes all ${sortedSuppliers.length} active supplier(s) from the Supplier List and Stock-In dropdown. Past delivery records stay intact.`}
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
                    description="This permanently deletes the supplier activity history from the activity log. The suppliers themselves are not affected. This action cannot be undone."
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
                catalogKey="suppliers"
                loading={seeding}
                error={seedError}
                onConfirm={handleSeedSuppliers}
                onCancel={() => {
                    if (!seeding) {
                        setSeedModalOpen(false);
                        setSeedError(null);
                    }
                }}
            />

            {(formError || fieldErrors.length > 0) && (
                <MessageDialog
                    tone="danger"
                    title="Cannot add supplier"
                    messages={[...new Set([formError, ...fieldErrors].filter(Boolean))]}
                    onClose={() => {
                        setFormError(null);
                        setFieldErrors([]);
                    }}
                />
            )}
            {editError && (
                <MessageDialog
                    tone="danger"
                    title="Cannot update supplier"
                    description={editError}
                    onClose={() => setEditError(null)}
                />
            )}

            <CapacityThresholdDialog
                level={capacityPrompt?.level}
                label="Suppliers"
                count={capacityPrompt?.count ?? suppliers.length}
                onClose={() => setCapacityPrompt(null)}
                onOpenCleanup={() => setCapacityCleanupOpen(true)}
            />

            <CapacityCleanupModal
                open={capacityCleanupOpen}
                module="suppliers"
                label="Suppliers"
                count={suppliers.length}
                onClose={() => setCapacityCleanupOpen(false)}
                onCleaned={async () => {
                    await refresh();
                }}
            />
        </div>
    );
}
