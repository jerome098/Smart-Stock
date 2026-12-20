import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { usePageLoadbar } from '../../components/PageLoadbar.jsx';
import Modal, { MODAL_INFO_ICON } from '../../components/Modal.jsx';
import ConfirmDialog from '../../components/ConfirmDialog.jsx';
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
import InfoTip from '../../components/InfoTip.jsx';
import Tooltip from '../../components/Tooltip.jsx';
import Alert, { FieldError, Toast } from '../../components/Feedback.jsx';
import { del, get, post, put, validationMessages } from '../../lib/api.js';
import { loadSavedPlaceholder, savePlaceholder } from '../../lib/placeholderStore.js';
import { formatDate } from '../../lib/format.js';
import { notifyConnectedNav } from '../../lib/navBadges.js';

const CATEGORY_PLACEHOLDER_POOL = [
    { name: 'e.g. Fasteners', description: 'e.g. Nails, screws, bolts, anchors, and washers' },
    { name: 'e.g. Hand Tools', description: 'e.g. Hammers, screwdrivers, pliers, and measuring tapes' },
    { name: 'e.g. Power Tools', description: 'e.g. Cordless drills, angle grinders, and circular saws' },
    { name: 'e.g. Plumbing', description: 'e.g. PVC pipes, elbows, valves, and thread sealants' },
    { name: 'e.g. Electrical', description: 'e.g. THHN wires, breakers, switches, and outlets' },
    { name: 'e.g. Paints & Coatings', description: 'e.g. Latex paints, primers, rollers, and paint brushes' },
    { name: 'e.g. Building Materials', description: 'e.g. Cement, plywood, lumber, and steel bars' },
];

function normalizeCatPlaceholder(value) {
    return String(value ?? '')
        .replace(/^e\.g\.\s*/i, '')
        .replace(/[^a-z0-9\s]/gi, ' ')
        .replace(/\s+/g, ' ')
        .trim()
        .toLowerCase();
}

function isCatPlaceholderTaken(sampleName, existingNames = []) {
    const clean = normalizeCatPlaceholder(sampleName);
    if (!clean) return false;
    return existingNames.some((n) => {
        const existing = normalizeCatPlaceholder(n);
        if (!existing) return false;
        return existing === clean
            || (existing.length >= 3 && clean.includes(existing))
            || (clean.length >= 3 && existing.includes(clean));
    });
}

function pickRandomCategoryPlaceholder(excludeName = '', existingNames = []) {
    const lower = normalizeCatPlaceholder(excludeName);
    const candidates = CATEGORY_PLACEHOLDER_POOL.filter((item) => {
        const clean = normalizeCatPlaceholder(item.name);
        return clean !== lower && !isCatPlaceholderTaken(item.name, existingNames);
    });
    const list = candidates.length > 0 ? candidates : CATEGORY_PLACEHOLDER_POOL;
    return list[Math.floor(Math.random() * list.length)];
}

const EMPTY = {
    category_choice: '',
    category_other: '',
    selected_descriptions: [],
    description_other_checked: false,
    description_other: '',
    custom_description_checked: false,
    custom_description: '',
    custom_descriptions: [{ checked: true, text: '' }],
};

const CATEGORY_PRESETS = [
    {
        name: 'Hand Tools',
        descriptions: [
            'Hammers',
            'Screwdrivers',
            'Wrenches',
            'Pliers',
            'Measuring tapes',
            'Hand saws',
            'Chisels',
        ],
    },
    {
        name: 'Building Materials',
        descriptions: [
            'Cement',
            'Lumber',
            'Plywood',
            'Aggregates',
            'Hollow blocks',
            'Steel bars',
            'Roofing sheets',
        ],
    },
    {
        name: 'Paints & Coatings',
        descriptions: [
            'Latex paints',
            'Enamel paints',
            'Primers',
            'Wood stains',
            'Paint brushes',
            'Paint rollers',
            'Thinners',
        ],
    },
    {
        name: 'Plumbing',
        descriptions: [
            'PVC pipes',
            'Pipe fittings',
            'Faucets',
            'Valves',
            'Solvent cement',
            'Teflon tape',
            'Drainage traps',
        ],
    },
    {
        name: 'Electrical',
        descriptions: [
            'THHN wires',
            'Conduits',
            'Switches',
            'Outlets',
            'Circuit breakers',
            'Electrical tape',
            'Extension cords',
        ],
    },
    {
        name: 'Fasteners',
        descriptions: [
            'Nails',
            'Screws',
            'Bolts',
            'Nuts',
            'Washers',
            'Wall anchors',
            'Rivets',
        ],
    },
    {
        name: 'Power Tools',
        descriptions: [
            'Cordless drills',
            'Angle grinders',
            'Circular saws',
            'Jigsaws',
            'Sanders',
            'Planers',
            'Drill bits',
        ],
    },
    {
        name: 'Adhesives & Sealants',
        descriptions: [
            'Silicone sealants',
            'Wood glue',
            'Epoxy',
            'Contact cement',
            'Waterproofing',
            'Masking tape',
            'Duct tape',
        ],
    },
    {
        name: 'Safety & PPE',
        descriptions: [
            'Hard hats',
            'Work gloves',
            'Safety goggles',
            'Dust masks',
            'Reflective vests',
            'Safety boots',
            'Ear protection',
        ],
    },
    {
        name: 'Lighting & Fixtures',
        descriptions: [
            'LED bulbs',
            'Tube lights',
            'Ceiling lights',
            'Floodlights',
            'Emergency lights',
            'Lamp holders',
            'Ballasts',
        ],
    },
    {
        name: 'Locks & Security',
        descriptions: [
            'Padlocks',
            'Door knobs',
            'Deadbolts',
            'Hinges',
            'Barrel bolts',
            'Cabinet locks',
            'Door closers',
        ],
    },
    {
        name: 'Garden & Outdoor',
        descriptions: [
            'Garden hoses',
            'Shovels',
            'Rakes',
            'Pruning shears',
            'Wheelbarrows',
            'Watering cans',
            'Plant pots',
        ],
    },
];
const PER_PAGE = 6;
const ACTIVITY_PER_PAGE = 3;

const SORT_FIELDS = {
    name: (c) => c.name,
    description: (c) => c.description,
    products: (c) => Number(c.products_count ?? 0),
    updated: (c) => c.updated_at,
};

const ACTIVITY_TONE = {
    category_created: 'ok',
    category_updated: 'info',
    category_deleted: 'danger',
};

const ACTIVITY_VERB = {
    category_created: 'Added category',
    category_updated: 'Updated category',
    category_deleted: 'Deleted category',
};

const ACTIVITY_ICONS = {
    category_created: (
        <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
            <path d="M21 11V7a2 2 0 0 0-2-2H5a2 2 0 0 0-2 2v10a2 2 0 0 0 2 2h7" />
            <path d="M3 9h18" />
            <path d="M18 14v7" />
            <path d="m15 18 3 3 3-3" />
        </svg>
    ),
    category_updated: (
        <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
            <path d="M12 20h9" />
            <path d="M16.5 3.5a2.12 2.12 0 0 1 3 3L7 19l-4 1 1-4Z" />
        </svg>
    ),
    category_deleted: (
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
    if (verb && item.subject_name) {
        return `${verb} ${item.subject_name}`;
    }
    return String(item.description ?? 'Category activity');
}

function activityChanges(item) {
    const explicit = item?.meta?.changes;
    if (Array.isArray(explicit) && explicit.length > 0) {
        return explicit.map((change) => change.text ?? String(change));
    }
    return [];
}

import { useConfirm } from '../../components/ConfirmProvider.jsx';

export default function Categories() {
    const { confirmBefore } = useConfirm();
    const [categories, setCategories] = useState([]);
    const [loading, setLoading] = useState(true);
    usePageLoadbar(loading);
    const [error, setError] = useState(null);
    const [toast, setToast] = useState(null);

    const [showAdd, setShowAdd] = useState(false);
    const [capacityCleanupOpen, setCapacityCleanupOpen] = useState(false);
    const [capacityPrompt, setCapacityPrompt] = useState(null);
    const [form, setForm] = useState(EMPTY);
    const [catSuggestOpen, setCatSuggestOpen] = useState(false);
    const [saving, setSaving] = useState(false);
    const [formError, setFormError] = useState(null);
    const [fieldErrors, setFieldErrors] = useState([]);

    const [editCategory, setEditCategory] = useState(null);
    const [editForm, setEditForm] = useState(null);
    const [editing, setEditing] = useState(false);
    const [editError, setEditError] = useState(null);

    const [deleteTarget, setDeleteTarget] = useState(null);
    const [deletingId, setDeletingId] = useState(null);
    const [deleteError, setDeleteError] = useState(null);

    // Kebab menus
    const [optionsOpen, setOptionsOpen] = useState(false);
    const optionsRef = useRef(null);
    const [seeding, setSeeding] = useState(false);
    const [seedModalOpen, setSeedModalOpen] = useState(false);
    const [seedError, setSeedError] = useState(null);
    const [deleteAllConfirm, setDeleteAllConfirm] = useState(false);
    const [deletingAll, setDeletingAll] = useState(false);
    const [deleteAllError, setDeleteAllError] = useState(null);
    const [emptyNotice, setEmptyNotice] = useState(null);

    // Recent Activity
    const [activity, setActivity] = useState([]);
    const [activityDetail, setActivityDetail] = useState(null);
    const [activityPage, setActivityPage] = useState(1);
    const [activityOptionsOpen, setActivityOptionsOpen] = useState(false);
    const activityOptionsRef = useRef(null);
    const [clearConfirm, setClearConfirm] = useState(false);
    const [clearing, setClearing] = useState(false);
    const [clearError, setClearError] = useState(null);

    const [sortBy, setSortBy] = useState(null);
    const [sortDir, setSortDir] = useState(null);
    const [page, setPage] = useState(1);

    const load = useCallback(async (silent = false) => {
        if (!silent) {
            setLoading(true);
        }
        setError(null);

        try {
            const [res, feed] = await Promise.all([
                get('/api/categories'),
                get('/api/activity/recent', {
                    limit: 12,
                    actions: 'category_created,category_updated,category_deleted',
                }).catch(() => null),
            ]);

            setCategories(Array.isArray(res?.categories) ? res.categories : []);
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
        if (!optionsOpen && !activityOptionsOpen) {
            return;
        }

        const onDown = (event) => {
            if (optionsRef.current && !optionsRef.current.contains(event.target)) {
                setOptionsOpen(false);
            }
            if (activityOptionsRef.current && !activityOptionsRef.current.contains(event.target)) {
                setActivityOptionsOpen(false);
            }
        };

        const onKey = (event) => {
            if (event.key === 'Escape') {
                setOptionsOpen(false);
                setActivityOptionsOpen(false);
            }
        };

        document.addEventListener('mousedown', onDown);
        document.addEventListener('keydown', onKey);
        return () => {
            document.removeEventListener('mousedown', onDown);
            document.removeEventListener('keydown', onKey);
        };
    }, [optionsOpen, activityOptionsOpen]);

    const [search, setSearch] = useState('');
    const [usageFilter, setUsageFilter] = useState('');
    const [descFilter, setDescFilter] = useState('');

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

    const hasActiveFilters = Boolean(search.trim() || usageFilter || descFilter);

    function clearFilters() {
        setSearch('');
        setUsageFilter('');
        setDescFilter('');
    }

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

    useEffect(() => {
        setPage(1);
    }, [search, usageFilter, descFilter, sortBy, sortDir]);

    const filteredCategories = useMemo(() => {
        const needle = search.trim().toLowerCase();
        return categories.filter((category) => {
            if (needle) {
                const hay = `${category.name ?? ''} ${category.description ?? ''}`.toLowerCase();
                if (!hay.includes(needle)) return false;
            }
            const count = Number(category.products_count ?? 0);
            if (usageFilter === 'with_products' && count <= 0) return false;
            if (usageFilter === 'unused' && count > 0) return false;
            const hasDesc = Boolean(String(category.description ?? '').trim());
            if (descFilter === 'has_desc' && !hasDesc) return false;
            if (descFilter === 'no_desc' && hasDesc) return false;
            return true;
        });
    }, [categories, search, usageFilter, descFilter]);

    const sortedCategories = useMemo(() => {
        if (!sortBy) return filteredCategories;
        const key = SORT_FIELDS[sortBy];
        if (!key) return filteredCategories;
        const dir = sortDir === 'asc' ? 1 : -1;

        return [...filteredCategories].sort((a, b) => {
            if (sortBy === 'products') {
                return (key(a) - key(b)) * dir;
            }
            if (sortBy === 'updated') {
                return ((Date.parse(key(a) ?? '') || 0) - (Date.parse(key(b) ?? '') || 0)) * dir;
            }
            const av = String(key(a) ?? '').toLowerCase();
            const bv = String(key(b) ?? '').toLowerCase();
            if (av < bv) return -1 * dir;
            if (av > bv) return 1 * dir;
            return 0;
        });
    }, [filteredCategories, sortBy, sortDir]);

    const lastPage = Math.max(1, Math.ceil(sortedCategories.length / PER_PAGE));
    const safePage = Math.min(page, lastPage);
    const pagedCategories = useMemo(
        () => sortedCategories.slice((safePage - 1) * PER_PAGE, safePage * PER_PAGE),
        [sortedCategories, safePage],
    );

    const activityLastPage = Math.max(1, Math.ceil(activity.length / ACTIVITY_PER_PAGE));
    const activitySafePage = Math.min(activityPage, activityLastPage);
    const pagedActivity = useMemo(
        () => activity.slice((activitySafePage - 1) * ACTIVITY_PER_PAGE, activitySafePage * ACTIVITY_PER_PAGE),
        [activity, activitySafePage],
    );

    useEffect(() => {
        setActivityPage(1);
    }, [activity.length]);

    const [catPlaceholder, setCatPlaceholder] = useState(() =>
        loadSavedPlaceholder('smartstock.placeholder.category', CATEGORY_PLACEHOLDER_POOL[0]),
    );

    const rotateCatPlaceholder = useCallback((excludeName, extraExisting = []) => {
        const existingNames = [...categories.map((c) => c.name), ...extraExisting];
        const fallback = pickRandomCategoryPlaceholder(excludeName, existingNames);
        setCatPlaceholder(fallback);
        savePlaceholder('smartstock.placeholder.category', fallback);
        get('/api/inventory/placeholder-sample', { type: 'category', ...(excludeName ? { exclude: excludeName } : {}) })
            .then((res) => {
                if (res?.sample?.name && !isCatPlaceholderTaken(res.sample.name, existingNames)) {
                    setCatPlaceholder(res.sample);
                    savePlaceholder('smartstock.placeholder.category', res.sample);
                }
            })
            .catch(() => {});
    }, [categories]);

    useEffect(() => {
        if (categories.length === 0) return;
        const existingNames = categories.map((c) => c.name);
        if (isCatPlaceholderTaken(catPlaceholder.name, existingNames)) {
            const next = pickRandomCategoryPlaceholder(catPlaceholder.name, existingNames);
            setCatPlaceholder(next);
            savePlaceholder('smartstock.placeholder.category', next);
        }
    }, [categories, catPlaceholder.name]);

    const selectAllDescRef = useRef(null);

    const availablePresets = useMemo(() => {
        const existingNames = categories.map((c) => String(c?.name ?? '').trim()).filter(Boolean);
        return CATEGORY_PRESETS.filter((preset) => !isCatPlaceholderTaken(preset.name, existingNames));
    }, [categories]);

    const matchingPresets = useMemo(() => {
        const q = form.category_choice.trim().toLowerCase();
        if (!q) return [];
        return availablePresets.filter((preset) => preset.name.toLowerCase().includes(q));
    }, [availablePresets, form.category_choice]);

    const activePreset = useMemo(() => {
        const typed = form.category_choice.trim().toLowerCase();
        if (!typed) return null;
        return availablePresets.find((preset) => preset.name.toLowerCase() === typed) ?? null;
    }, [availablePresets, form.category_choice]);

    const presetDescriptions = (activePreset?.descriptions ?? []).slice(0, 5);
    const allDescSelected = presetDescriptions.length > 0
        && form.selected_descriptions.length === presetDescriptions.length;
    const someDescSelected = form.selected_descriptions.length > 0
        && form.selected_descriptions.length < presetDescriptions.length;

    useEffect(() => {
        if (selectAllDescRef.current) {
            selectAllDescRef.current.indeterminate = someDescSelected;
        }
    }, [someDescSelected]);

    function toggleAllDescriptions() {
        setForm((current) => ({
            ...current,
            selected_descriptions: allDescSelected ? [] : [...presetDescriptions],
        }));
    }

    function toggleOneDescription(label) {
        setForm((current) => {
            const exists = current.selected_descriptions.includes(label);
            return {
                ...current,
                selected_descriptions: exists
                    ? current.selected_descriptions.filter((item) => item !== label)
                    : [...current.selected_descriptions, label],
            };
        });
    }

    function closeAddModal() {
        if (saving) return;
        setShowAdd(false);
        setCatSuggestOpen(false);
        setForm(EMPTY);
        setFormError(null);
        setFieldErrors([]);
    }

    function resolveAddCategoryPayload() {
        const resolvedName = form.category_choice.trim();

        if (!resolvedName) {
            setFormError('Please enter a category name.');
            setFieldErrors([]);
            return null;
        }

        const duplicateAdd = categories.some(
            (cat) => String(cat?.name ?? '').trim().toLowerCase() === resolvedName.toLowerCase(),
        );
        if (duplicateAdd) {
            setFormError(`Category "${resolvedName}" already exists.`);
            setFieldErrors([]);
            return null;
        }

        let resolvedDescription = '';
        if (!activePreset) {
            const customParts = (form.custom_descriptions ?? [])
                .filter((row) => row.checked && row.text.trim())
                .map((row) => row.text.trim());
            resolvedDescription = customParts.length > 0 ? `${customParts.join(', ')}.` : '';
        } else {
            const parts = [...form.selected_descriptions];
            if (form.description_other_checked && form.description_other.trim()) {
                parts.push(form.description_other.trim());
            }
            resolvedDescription = parts.length > 0 ? `${parts.join(', ')}.` : '';
        }
        if (resolvedDescription.length > 255) {
            resolvedDescription = resolvedDescription.slice(0, 255).trim();
        }
        if (!resolvedDescription) {
            setFormError('Please enter or select a category description.');
            setFieldErrors([]);
            return null;
        }

        return { resolvedName, resolvedDescription };
    }

    function validateAddCategory() {
        return resolveAddCategoryPayload() !== null;
    }

    async function handleCreate(event) {
        event.preventDefault();
        if (saving) return;

        const payload = resolveAddCategoryPayload();
        if (!payload) return;
        const { resolvedName, resolvedDescription } = payload;

        setSaving(true);
        setFormError(null);
        setFieldErrors([]);

        try {
            const response = await post('/api/categories', {
                name: resolvedName,
                description: resolvedDescription || null,
            });
            setToast(response?.message ?? 'Category added successfully.');
            setForm(EMPTY);
            setShowAdd(false);
            rotateCatPlaceholder(catPlaceholder.name, [resolvedName]);
            notifyConnectedNav('categoryAdded', 1);
            if (response?.category?.id != null) {
                setCategories((prev) => [
                    response.category,
                    ...prev.filter((c) => c.id !== response.category.id),
                ]);
            }
            const nextCount = categories.length + 1;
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

    function openEdit(category) {
        setEditCategory(category);
        setEditForm({ name: category.name, description: category.description ?? '' });
        setEditError(null);
    }

    function validateEditCategory() {
        if (!editForm) return false;
        const trimmedName = editForm.name.trim();
        const trimmedDescription = editForm.description.trim();
        if (!trimmedName) {
            setEditError('Please enter a category name.');
            return false;
        }
        const duplicateEdit = categories.some(
            (cat) => cat.id !== editCategory?.id
                && String(cat?.name ?? '').trim().toLowerCase() === trimmedName.toLowerCase(),
        );
        if (duplicateEdit) {
            setEditError(`Category "${trimmedName}" already exists.`);
            return false;
        }
        if (!trimmedDescription) {
            setEditError('Please enter a category description.');
            return false;
        }
        return true;
    }

    async function handleEdit(event) {
        event.preventDefault();
        if (editing || !editCategory || !validateEditCategory()) return;

        const trimmedName = editForm.name.trim();
        const trimmedDescription = editForm.description.trim();

        setEditing(true);
        setEditError(null);

        try {
            const response = await put(`/api/categories/${editCategory.id}`, {
                name: trimmedName,
                description: trimmedDescription,
            });
            setToast(response?.message ?? 'Category updated successfully.');
            setEditCategory(null);
            await refresh();
        } catch (err) {
            setEditError(validationMessages(err)[0] ?? err.message ?? 'Could not update category.');
        } finally {
            setEditing(false);
        }
    }

    async function handleDeleteConfirm() {
        const target = deleteTarget;
        if (!target) return;
        setDeletingId(target.id);
        setDeleteError(null);

        try {
            const response = await del(`/api/categories/${target.id}`);
            setDeleteTarget(null);
            setToast(response?.message ?? 'Category deleted.');
            await refresh();
        } catch (err) {
            setDeleteError(validationMessages(err)[0] ?? err.message ?? 'Could not delete category.');
        } finally {
            setDeletingId(null);
        }
    }

    async function handleSeedCategories(indices) {
        if (seeding) return;
        setSeeding(true);
        setSeedError(null);

        try {
            const response = await post('/api/categories/seed', { indices });
            setSeedModalOpen(false);
            setToast(response?.message ?? 'Sample categories added.');
            notifyConnectedNav('categoryAdded', response?.created ?? indices.length);
            await refresh();
        } catch (err) {
            setSeedError(validationMessages(err)[0] ?? err.message ?? 'Could not add sample categories.');
        } finally {
            setSeeding(false);
        }
    }

    async function handleDeleteAllConfirm() {
        if (deletingAll) return;
        setDeletingAll(true);
        setDeleteAllError(null);

        try {
            const response = await del('/api/categories');
            setDeleteAllConfirm(false);
            setToast(response?.message ?? 'All unused categories deleted.');
            await refresh();
        } catch (err) {
            setDeleteAllError(validationMessages(err)[0] ?? err.message ?? 'Could not delete categories.');
        } finally {
            setDeletingAll(false);
        }
    }

    async function handleClearActivity() {
        setClearing(true);
        setClearError(null);

        try {
            const response = await del('/api/activity/recent?actions=category_created,category_updated,category_deleted');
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

    return (
        <div className="page">
            <section className="page-hero">
                <header className="page-head">
                    <div>
                        <h2>Categories</h2>
                        <p>Organize hardware products into standardized categories.</p>
                    </div>
                </header>
            </section>

            {error && <Alert tone="error" onClose={() => setError(null)}>{error}</Alert>}
            {toast && <Toast tone="success" onClose={() => setToast(null)}>{toast}</Toast>}

            {loading ? (
                <div className="page-loading-phase" aria-busy="true" aria-live="polite">
                    <section className="card panel panel-add">
                        <div className="panel-head">
                            <div>
                                <span className="skeleton skeleton-lg" style={{ marginBottom: 8 }} />
                                <span className="skeleton skeleton-line skeleton-sm" />
                            </div>
                            <span className="skeleton" style={{ width: 118, height: 38, borderRadius: 8 }} />
                        </div>
                    </section>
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
                    </section>
                </div>
            ) : (
            <>
            <section className="card panel panel-add">
                <header className="panel-head">
                    <div>
                        <h3>Add Category</h3>
                        <p className="muted">Create a hardware category for grouping products across the catalogue.</p>
                    </div>
                    <button
                        type="button"
                        className="btn btn-primary"
                        onClick={() => {
                            if (categories.length >= CAPACITY_LIMIT) {
                                setCapacityCleanupOpen(true);
                                return;
                            }
                            setFormError(null);
                            setFieldErrors([]);
                            setShowAdd(true);
                        }}
                    >
                        Add category
                    </button>
                </header>
            </section>

            <section className="card padded">
                <div className="filter-head">
                    <div>
                        <h3>Search &amp; Filter Options</h3>
                        <p className="muted">Narrow categories by name, description, product usage or description status.</p>
                    </div>
                </div>
                <div className="filter-shell">
                    <div className="filter-grid filter-grid-2">
                        <label className="field">
                            <span>Search</span>
                            <input
                                type="search"
                                placeholder="Search name or description…"
                                value={search}
                                onChange={(event) => setSearch(event.target.value)}
                            />
                        </label>
                        <label className="field">
                            <span>Products</span>
                            <select
                                className="input"
                                value={usageFilter}
                                onChange={(event) => setUsageFilter(event.target.value)}
                            >
                                <option value="">All categories</option>
                                <option value="with_products">With products</option>
                                <option value="unused">Unused (0 products)</option>
                            </select>
                        </label>
                        <label className="field">
                            <span>Description</span>
                            <select
                                className="input"
                                value={descFilter}
                                onChange={(event) => setDescFilter(event.target.value)}
                            >
                                <option value="">All descriptions</option>
                                <option value="has_desc">Has description</option>
                                <option value="no_desc">No description</option>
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
                        <h3>Category List</h3>
                        <p className="muted">All hardware categories with product counts and descriptions.</p>
                    </div>
                    <CapacityMenuButton
                        label="Categories"
                        count={categories.length}
                        onOpenCleanup={() => setCapacityCleanupOpen(true)}
                    />
                    <div className="activity-options" ref={optionsRef}>
                        <button
                            type="button"
                            className="icon-btn is-outlined"
                            onClick={() => setOptionsOpen((open) => !open)}
                            aria-haspopup="menu"
                            aria-expanded={optionsOpen}
                            aria-label="Category options"
                        >
                            <svg viewBox="0 0 24 24" width="16" height="16" fill="currentColor" stroke="none" aria-hidden="true">
                                <circle cx="12" cy="5" r="1.7" />
                                <circle cx="12" cy="12" r="1.7" />
                                <circle cx="12" cy="19" r="1.7" />
                            </svg>
                        </button>
                        {optionsOpen && (
                            <div className="activity-options-panel" role="menu" aria-label="Category options">
                                <DevOnly>
                                <button
                                    type="button"
                                    className="activity-options-item"
                                    role="menuitem"
                                    disabled={seeding || deletingAll}
                                    onClick={() => {
                                        setOptionsOpen(false);
                                        setSeedError(null);
                                        setSeedModalOpen(true);
                                    }}
                                >
                                    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                                        <path d="M4 6h16M4 12h16M4 18h10" />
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
                                        setOptionsOpen(false);
                                        if (sortedCategories.length === 0) {
                                            setEmptyNotice({
                                                title: 'No categories to delete',
                                                description: 'The category list is already empty. Add a category first.',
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
                                        <path d="M10 11v6M14 11v6" />
                                    </svg>
                                    <span>Delete all categories</span>
                                </button>
                            </div>
                        )}
                    </div>
                </div>

                <div className="table-shell">
                    <div className="table-wrap">
                        <table className="table">
                            <thead>
                                <tr>
                                    <th className="sort-header" onClick={() => toggleSort('name')}>
                                        Category
                                        <span className={`sort-indicator${sortBy === 'name' ? ' is-active' : ''}`} aria-hidden="true">
                                            {sortBy === 'name' && sortDir === 'desc' ? '▼' : '▲'}
                                        </span>
                                    </th>
                                    <th className="sort-header" onClick={() => toggleSort('description')}>
                                        Description
                                        <span className={`sort-indicator${sortBy === 'description' ? ' is-active' : ''}`} aria-hidden="true">
                                            {sortBy === 'description' && sortDir === 'desc' ? '▼' : '▲'}
                                        </span>
                                    </th>
                                    <th className="sort-header" onClick={() => toggleSort('products')}>
                                        Products
                                        <span className={`sort-indicator${sortBy === 'products' ? ' is-active' : ''}`} aria-hidden="true">
                                            {sortBy === 'products' && sortDir === 'desc' ? '▼' : '▲'}
                                        </span>
                                    </th>
                                    <th className="sort-header" onClick={() => toggleSort('updated')}>
                                        Updated
                                        <span className={`sort-indicator${sortBy === 'updated' ? ' is-active' : ''}`} aria-hidden="true">
                                            {sortBy === 'updated' && sortDir === 'desc' ? '▼' : '▲'}
                                        </span>
                                    </th>
                                    <th>Actions</th>
                                </tr>
                            </thead>
                            <tbody>
                                {pagedCategories.map((category) => (
                                    <tr key={category.id}>
                                        <td><strong>{highlight(category.name, search.trim())}</strong></td>
                                        <td className="muted">{category.description ? highlight(category.description, search.trim()) : '—'}</td>
                                        <td>
                                            <span className={`pill ${category.products_count > 0 ? 'pill-info' : 'pill-neutral'}`}>
                                                {category.products_count} {category.products_count === 1 ? 'item' : 'items'}
                                            </span>
                                        </td>
                                        <td className="muted">{formatDate(category.updated_at)}</td>
                                        <td className="actions-cell">
                                            <Tooltip
                                                label="Edit"
                                                className="btn btn-ghost btn-sm action-icon-btn"
                                                onClick={() => openEdit(category)}
                                            >
                                                <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                                                    <path d="M12 20h9" />
                                                    <path d="M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4Z" />
                                                </svg>
                                            </Tooltip>
                                            <Tooltip
                                                label="Delete"
                                                className="btn btn-ghost btn-sm btn-danger-text action-icon-btn"
                                                disabled={deletingId === category.id}
                                                onClick={() => {
                                                    setDeleteError(null);
                                                    setDeleteTarget(category);
                                                }}
                                            >
                                                <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                                                    <path d="M3 6h18" />
                                                    <path d="M8 6V4a1 1 0 0 1 1-1h6a1 1 0 0 1 1 1v2" />
                                                    <path d="M19 6l-1 14a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2L5 6" />
                                                    <path d="M10 11v6M14 11v6" />
                                                </svg>
                                            </Tooltip>
                                        </td>
                                    </tr>
                                ))}
                            </tbody>
                        </table>

                        {sortedCategories.length === 0 && (
                            <div className="table-empty table-empty-solid">
                                <span className="table-empty-icon" aria-hidden="true">
                                    <svg viewBox="0 0 24 24" width="24" height="24" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round">
                                        <circle cx="11" cy="11" r="8" />
                                        <path d="M21 21l-4.35-4.35" />
                                        <path d="M11 8v6M8 11h6" />
                                    </svg>
                                </span>
                                <p className="table-empty-title">
                                    {hasActiveFilters ? 'No matching categories' : 'No categories yet'}
                                </p>
                                <p className="table-empty-sub">
                                    {hasActiveFilters
                                        ? 'Try adjusting your search or filter selections.'
                                        : 'Add a category to populate this list.'}
                                </p>
                            </div>
                        )}
                    </div>
                </div>

                {sortedCategories.length > 0 && (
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
                        <span className="page-detail">{Math.min(safePage * PER_PAGE, sortedCategories.length)} of {sortedCategories.length}</span>
                    </div>
                )}
            </section>

            <section className="card padded recent-activity">
                <div className="filter-head">
                    <div>
                        <h3>Recent Activity List</h3>
                        <p className="muted">See the category changes you made recently.</p>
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
                                                description: 'The activity list is already empty. Add, edit or delete a category and its activity will show up here.',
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
                                        <path d="M10 11v6M14 11v6" />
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
                                <path d="M4 6h16M4 12h16M4 18h10" />
                            </svg>
                        </span>
                        <p className="table-empty-title">No category activity yet</p>
                        <p className="table-empty-sub">Add, edit or delete a category and it will show up here.</p>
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
                    title="Add category"
                    titleIcon={MODAL_INFO_ICON}
                    loading={saving}
                    onClose={closeAddModal}
                >
                    <form className="form" onSubmit={confirmBefore({ tone: 'info', title: 'Add this category?', description: 'The category will be added to the catalogue.', confirmLabel: 'Add category' }, handleCreate, validateAddCategory)} noValidate>
                        <div className="field">
                            <span className="field-label">
                                Category name
                                <InfoTip text="Type a category name. Matching non-duplicate suggestions will appear as you type." />
                                <span className="text-danger">*</span>
                            </span>
                            <div style={{ position: 'relative' }}>
                                <input
                                    type="text"
                                    className="input"
                                    data-allow-special="true"
                                    maxLength={100}
                                    placeholder={catPlaceholder.name || 'e.g. Power Tools'}
                                    autoFocus
                                    disabled={saving}
                                    value={form.category_choice}
                                    onFocus={() => setCatSuggestOpen(true)}
                                    onBlur={() => setTimeout(() => setCatSuggestOpen(false), 150)}
                                    onChange={(e) => {
                                        const val = e.target.value;
                                        setForm((c) => ({
                                            ...c,
                                            category_choice: val,
                                            category_other: '',
                                            selected_descriptions: [],
                                            description_other_checked: false,
                                            description_other: '',
                                        }));
                                        setCatSuggestOpen(true);
                                        setFormError(null);
                                    }}
                                />
                                {catSuggestOpen && matchingPresets.length > 0 && !activePreset && (
                                    <div
                                        style={{
                                            position: 'absolute',
                                            top: 'calc(100% + 4px)',
                                            left: 0,
                                            right: 0,
                                            zIndex: 30,
                                            background: 'var(--surface, #fff)',
                                            border: '1px solid var(--border, #e2e8f0)',
                                            borderRadius: 8,
                                            boxShadow: '0 8px 24px rgba(15, 23, 42, 0.12)',
                                            maxHeight: 180,
                                            overflowY: 'auto',
                                        }}
                                    >
                                        {matchingPresets.map((preset) => (
                                            <button
                                                key={preset.name}
                                                type="button"
                                                onMouseDown={(e) => {
                                                    e.preventDefault();
                                                    setForm((c) => ({
                                                        ...c,
                                                        category_choice: preset.name,
                                                        selected_descriptions: [],
                                                        description_other_checked: false,
                                                        description_other: '',
                                                    }));
                                                    setCatSuggestOpen(false);
                                                    setFormError(null);
                                                }}
                                                style={{
                                                    display: 'block',
                                                    width: '100%',
                                                    textAlign: 'left',
                                                    padding: '8px 12px',
                                                    border: 'none',
                                                    background: 'transparent',
                                                    cursor: 'pointer',
                                                    fontSize: 13.5,
                                                }}
                                            >
                                                {preset.name}
                                            </button>
                                        ))}
                                    </div>
                                )}
                            </div>
                        </div>

                        <div className="field">
                            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
                                <span className="field-label">
                                    Description
                                    <InfoTip text="Short note describing the items in this category." />
                                    <span className="text-danger">*</span>
                                </span>
                                {!activePreset && (
                                    <span className="muted" style={{ fontSize: 12 }}>
                                        {(form.custom_descriptions?.length ?? 0)} / 5
                                    </span>
                                )}
                            </div>

                            {!activePreset ? (
                                <div className="table-shell sample-preview-shell">
                                    <div className="table-wrap">
                                        <table className="table sample-preview-table">
                                            <tbody>
                                                {(form.custom_descriptions ?? []).map((row, idx) => (
                                                    <tr
                                                        key={idx}
                                                        className={`row-clickable${row.checked ? ' is-selected' : ''}`}
                                                        onClick={() => {
                                                            if (saving) return;
                                                            setForm((c) => ({
                                                                ...c,
                                                                custom_descriptions: c.custom_descriptions.map((item, i) => (
                                                                    i === idx ? { ...item, checked: !item.checked } : item
                                                                )),
                                                            }));
                                                        }}
                                                    >
                                                        <td
                                                            className="sample-check-col"
                                                            onClick={(e) => e.stopPropagation()}
                                                        >
                                                            <input
                                                                type="checkbox"
                                                                className="sample-checkbox"
                                                                checked={row.checked}
                                                                disabled={saving}
                                                                aria-label={`Enable description ${idx + 1}`}
                                                                onChange={(e) => setForm((c) => ({
                                                                    ...c,
                                                                    custom_descriptions: c.custom_descriptions.map((item, i) => (
                                                                        i === idx ? { ...item, checked: e.target.checked } : item
                                                                    )),
                                                                }))}
                                                            />
                                                        </td>
                                                        <td>
                                                            <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                                                                <input
                                                                    type="text"
                                                                    className="choice-item-input"
                                                                    style={{ flex: 1 }}
                                                                    maxLength={120}
                                                                    autoFocus={idx > 0 && idx === (form.custom_descriptions.length - 1)}
                                                                    disabled={saving || !row.checked}
                                                                    placeholder={idx === 0 ? (catPlaceholder.description || 'Please specify…') : 'Please specify…'}
                                                                    value={row.text}
                                                                    onClick={(e) => {
                                                                        if (row.checked) e.stopPropagation();
                                                                    }}
                                                                    onChange={(e) => setForm((c) => ({
                                                                        ...c,
                                                                        custom_descriptions: c.custom_descriptions.map((item, i) => (
                                                                            i === idx ? { ...item, checked: true, text: e.target.value } : item
                                                                        )),
                                                                    }))}
                                                                />
                                                                {(form.custom_descriptions?.length ?? 0) > 1 && (
                                                                    <span
                                                                        role="button"
                                                                        tabIndex={0}
                                                                        className="muted"
                                                                        aria-label={`Remove description ${idx + 1}`}
                                                                        style={{ cursor: 'pointer', padding: '0 4px', fontSize: 16, lineHeight: 1 }}
                                                                        onClick={(e) => {
                                                                            e.stopPropagation();
                                                                            if (saving) return;
                                                                            setForm((c) => ({
                                                                                ...c,
                                                                                custom_descriptions: c.custom_descriptions.filter((_, i) => i !== idx),
                                                                            }));
                                                                        }}
                                                                        onKeyDown={(e) => {
                                                                            if ((e.key === 'Enter' || e.key === ' ') && !saving) {
                                                                                e.preventDefault();
                                                                                e.stopPropagation();
                                                                                setForm((c) => ({
                                                                                    ...c,
                                                                                    custom_descriptions: c.custom_descriptions.filter((_, i) => i !== idx),
                                                                                }));
                                                                            }
                                                                        }}
                                                                    >
                                                                        &times;
                                                                    </span>
                                                                )}
                                                            </div>
                                                        </td>
                                                    </tr>
                                                ))}
                                                {(form.custom_descriptions?.length ?? 0) < 5 && (
                                                    <tr
                                                        className="row-clickable"
                                                        onClick={() => {
                                                            if (saving) return;
                                                            setForm((c) => {
                                                                if ((c.custom_descriptions?.length ?? 0) >= 5) return c;
                                                                return {
                                                                    ...c,
                                                                    custom_descriptions: [...(c.custom_descriptions ?? []), { checked: true, text: '' }],
                                                                };
                                                            });
                                                        }}
                                                    >
                                                        <td colSpan={2}>
                                                            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'center', height: 40 }}>
                                                                <span style={{ color: 'var(--primary)', fontWeight: 500, fontSize: 13.5 }}>
                                                                    + Add description
                                                                </span>
                                                            </div>
                                                        </td>
                                                    </tr>
                                                )}
                                            </tbody>
                                        </table>
                                    </div>
                                </div>
                            ) : (
                                <>
                                    <div className="sample-select-toolbar">
                                        <label className="sample-select-all">
                                            <input
                                                ref={selectAllDescRef}
                                                type="checkbox"
                                                className="sample-checkbox"
                                                checked={allDescSelected}
                                                disabled={saving || !activePreset}
                                                onChange={toggleAllDescriptions}
                                            />
                                            <span>Select all ({(activePreset ? presetDescriptions : CATEGORY_PRESETS[0].descriptions.slice(0, 5)).length})</span>
                                        </label>
                                        <span className="muted sample-select-count">
                                            {activePreset
                                                ? `${form.selected_descriptions.length} of ${presetDescriptions.length} selected`
                                                : 'Select a category above'}
                                        </span>
                                    </div>

                                    <div className="table-shell sample-preview-shell" style={{ maxHeight: 320, overflowY: 'auto' }}>
                                        <div className="table-wrap">
                                            <table className="table sample-preview-table">
                                                <tbody>
                                                    {(activePreset ? presetDescriptions : CATEGORY_PRESETS[0].descriptions.slice(0, 5)).map((item) => {
                                                        const checked = activePreset ? form.selected_descriptions.includes(item) : false;
                                                        return (
                                                            <tr
                                                                key={item}
                                                                className={activePreset ? `row-clickable${checked ? ' is-selected' : ''}` : undefined}
                                                                onClick={() => {
                                                                    if (activePreset && !saving) toggleOneDescription(item);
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
                                                                        disabled={saving || !activePreset}
                                                                        aria-label={`Select ${item}`}
                                                                        onChange={() => {
                                                                            if (activePreset) toggleOneDescription(item);
                                                                        }}
                                                                    />
                                                                </td>
                                                                <td className={!activePreset ? 'muted' : undefined}>{item}</td>
                                                            </tr>
                                                        );
                                                    })}
                                                    <tr
                                                        className={`row-clickable${form.description_other_checked ? ' is-selected' : ''}`}
                                                        onClick={() => {
                                                            if (!saving) {
                                                                setForm((c) => ({
                                                                    ...c,
                                                                    description_other_checked: !c.description_other_checked,
                                                                }));
                                                            }
                                                        }}
                                                    >
                                                        <td
                                                            className="sample-check-col"
                                                            onClick={(e) => e.stopPropagation()}
                                                        >
                                                            <input
                                                                type="checkbox"
                                                                className="sample-checkbox"
                                                                checked={form.description_other_checked}
                                                                disabled={saving}
                                                                aria-label="Other description"
                                                                onChange={(e) => setForm((c) => ({
                                                                    ...c,
                                                                    description_other_checked: e.target.checked,
                                                                }))}
                                                            />
                                                        </td>
                                                        <td>
                                                            <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                                                                <span>Other:</span>
                                                                <input
                                                                    type="text"
                                                                    className="choice-item-input"
                                                                    style={{ flex: 1 }}
                                                                    maxLength={120}
                                                                    disabled={saving || !form.description_other_checked}
                                                                    placeholder="Please specify…"
                                                                    value={form.description_other}
                                                                    onClick={(e) => {
                                                                        if (form.description_other_checked) e.stopPropagation();
                                                                    }}
                                                                    onChange={(e) => setForm((c) => ({
                                                                        ...c,
                                                                        description_other_checked: true,
                                                                        description_other: e.target.value,
                                                                    }))}
                                                                />
                                                            </div>
                                                        </td>
                                                    </tr>
                                                </tbody>
                                            </table>
                                        </div>
                                    </div>
                                </>
                            )}
                        </div>

                        <div className="modal-actions modal-actions-center">
                            <button type="button" className="btn btn-ghost" onClick={closeAddModal} disabled={saving}>Cancel</button>
                            <button type="submit" className="btn btn-primary" disabled={saving}>
                                {saving ? 'Saving…' : 'Save category'}
                            </button>
                        </div>
                    </form>
                </Modal>
            )}

            {editCategory && editForm && (
                <Modal
                    title="Edit Category"
                    titleIcon={MODAL_INFO_ICON}
                    className="modal-user-form"
                    loading={editing}
                    onClose={() => { if (!editing) setEditCategory(null); }}
                >
                    <form className="form" onSubmit={confirmBefore({ tone: 'warning', title: 'Save category changes?', description: 'The category details will be updated.', confirmLabel: 'Save changes' }, handleEdit, validateEditCategory)} noValidate>
                        <label className="field">
                            <span className="field-label">Category name <span className="text-danger">*</span></span>
                            <input
                                type="text"
                                required
                                maxLength={100}
                                value={editForm.name}
                                onChange={(e) => setEditForm((c) => ({ ...c, name: e.target.value }))}
                                autoFocus
                            />
                        </label>
                        <label className="field">
                            <span className="field-label">Description <span className="text-danger">*</span></span>
                            <input
                                type="text"
                                required
                                maxLength={255}
                                placeholder="e.g. Nails, screws, bolts"
                                value={editForm.description}
                                onChange={(e) => setEditForm((c) => ({ ...c, description: e.target.value }))}
                            />
                        </label>

                        <div className="modal-actions modal-actions-center">
                            <button type="button" className="btn btn-ghost" onClick={() => setEditCategory(null)} disabled={editing}>Cancel</button>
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
                                <dt>Category</dt>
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

            {deleteTarget && (
                <ConfirmDialog
                    tone="danger"
                    title={<>Delete <strong>{deleteTarget.name}</strong>?</>}
                    description="Categories assigned to existing products cannot be deleted until those products are moved to another category."
                    confirmLabel="Delete"
                    loadingLabel="Deleting…"
                    loading={deletingId === deleteTarget?.id}
                    error={deleteError}
                    onConfirm={handleDeleteConfirm}
                    onCancel={() => {
                        if (deletingId !== deleteTarget?.id) {
                            setDeleteTarget(null);
                            setDeleteError(null);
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
                    title="Delete all categories?"
                    description={`This deletes all unused categories from the ${sortedCategories.length} listed. Categories assigned to products are kept.`}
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
                    description="This permanently deletes the category activity history from the activity log. The categories themselves are not affected."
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
                catalogKey="categories"
                loading={seeding}
                error={seedError}
                onConfirm={handleSeedCategories}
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
                    title="Cannot add category"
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
                    title="Cannot update category"
                    description={editError}
                    onClose={() => setEditError(null)}
                />
            )}

            <CapacityThresholdDialog
                level={capacityPrompt?.level}
                label="Categories"
                count={capacityPrompt?.count ?? categories.length}
                onClose={() => setCapacityPrompt(null)}
                onOpenCleanup={() => setCapacityCleanupOpen(true)}
            />

            <CapacityCleanupModal
                open={capacityCleanupOpen}
                module="categories"
                label="Categories"
                count={categories.length}
                onClose={() => setCapacityCleanupOpen(false)}
                onCleaned={async () => {
                    await refresh();
                }}
            />
        </div>
    );
}
