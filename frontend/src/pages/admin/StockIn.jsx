import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import { usePageLoadbar } from '../../components/PageLoadbar.jsx';
import { FieldError, Toast } from '../../components/Feedback.jsx';
import { get, post, put, del, validationMessages } from '../../lib/api.js';
import { loadSavedPlaceholder, savePlaceholder } from '../../lib/placeholderStore.js';
import { timeAgo } from '../../lib/format.js';
import { clearConnectedNav, notifyConnectedNav } from '../../lib/navBadges.js';
import { prefetchPriceHint } from '../../lib/priceHints.js';
import {
    buildClientSku,
    buildProductAutocomplete,
    checkLocalHardware,
    resolveBestStoreCategory,
} from '../../lib/hardwareCatalog.js';
import Modal from '../../components/Modal.jsx';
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
import Tooltip from '../../components/Tooltip.jsx';
import InfoTip from '../../components/InfoTip.jsx';

const RECEIVE_DRAFT_KEY = 'smartstock_receive_new_draft';

const ADJUST_REASONS = [
    { value: 'damaged', label: 'Damaged items' },
    { value: 'lost', label: 'Lost / missing' },
    { value: 'internal_transfer', label: 'Internal transfer' },
    { value: 'correction', label: 'Count correction' },
];

function highlight(text, needle) {
    if (!needle) return text;
    const idx = text.toLowerCase().indexOf(needle.toLowerCase());
    if (idx === -1) return text;
    return (
        <>
            {text.slice(0, idx)}
            <mark className="search-highlight">{text.slice(idx, idx + needle.length)}</mark>
            {text.slice(idx + needle.length)}
        </>
    );
}

const ACTIVITY_TONE = {
    product_created: 'ok',
    product_updated: 'info',
    product_deactivated: 'danger',
    product_reactivated: 'ok',
    stock_received: 'ok',
    stock_adjusted: 'warn',
    sale_completed: 'info',
};

const ACTIVITY_VERB = {
    product_created: 'Added',
    product_updated: 'Edited',
    product_deactivated: 'Deactivated',
    product_reactivated: 'Reactivated',
    stock_received: 'Received stock for',
    stock_adjusted: 'Adjusted',
    sale_completed: 'Completed sale #',
};

function activitySummary(item) {
    const verb = ACTIVITY_VERB[item.action];
    if (verb && item.subject_name) {
        return `${verb} ${item.subject_name}`;
    }
    const full = String(item.description ?? '');
    const colon = full.indexOf(':');
    return colon > 0 ? full.slice(0, colon) : full;
}

const peso = (value) => `₱${(Number(value) || 0).toFixed(2)}`;

function activityChanges(item) {
    const explicit = item?.meta?.changes;
    if (Array.isArray(explicit) && explicit.length > 0) {
        return explicit.map((change) => change.text ?? String(change));
    }
    const meta = item?.meta ?? {};
    const lines = [];
    switch (item?.action) {
        case 'product_created':
            if (meta.sku) lines.push(`SKU ${meta.sku}`);
            lines.push(`Category ${meta.category || 'Uncategorized'}`);
            if (meta.stock != null) lines.push(`Starting stock ${meta.stock}`);
            break;
        case 'product_deactivated':
            lines.push('Status Active to Deactivated');
            break;
        case 'product_reactivated':
            lines.push('Status Deactivated to Active');
            break;
        case 'stock_received':
            if (meta.stock_before != null && meta.stock_after != null) lines.push(`Stock ${meta.stock_before} to ${meta.stock_after}`);
            if (meta.quantity != null) lines.push(`Received ${meta.quantity} ${meta.unit ?? 'unit'}`);
            if (meta.piece_delta) lines.push(`Pieces ${meta.piece_delta > 0 ? '+' : ''}${meta.piece_delta}`);
            break;
        case 'stock_adjusted':
            if (meta.stock_before != null && meta.stock_after != null) lines.push(`Stock ${meta.stock_before} to ${meta.stock_after}`);
            if (meta.delta != null) lines.push(`Delta ${meta.delta > 0 ? '+' : ''}${meta.delta}`);
            if (meta.reason_label || meta.reason) lines.push(`Reason ${meta.reason_label ?? meta.reason}`);
            break;
        case 'sale_completed':
            if (meta.item_count != null) lines.push(`Items sold ${meta.item_count}`);
            if (meta.total_amount != null) lines.push(`Total ${peso(meta.total_amount)}`);
            break;
        default: break;
    }
    return lines;
}

const ACTIVITY_ICONS = {
    product_created: (<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="M21 11V7a2 2 0 0 0-2-2H5a2 2 0 0 0-2 2v10a2 2 0 0 0 2 2h7" /><path d="M3 9h18" /><path d="M18 14v7" /><path d="m15 18 3 3 3-3" /></svg>),
    product_updated: (<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="M12 20h9" /><path d="M16.5 3.5a2.12 2.12 0 0 1 3 3L7 19l-4 1 1-4Z" /></svg>),
    product_deactivated: (<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><circle cx="12" cy="12" r="9" /><path d="M8 12h8" /></svg>),
    product_reactivated: (<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="M20 6 9 17l-5-5" /></svg>),
    stock_received: (<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="M12 3v13" /><path d="M8 12l4 4 4-4" /><path d="M3 17v2a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2v-2" /></svg>),
    stock_adjusted: (<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="M12 4A8 8 0 0 1 20 12" /><path d="M21.72 9.79 20 12 18.28 9.79" /><path d="M18.93 16A8 8 0 0 1 8 18.93" /><path d="M9.05 21.53 8 18.93 10.77 18.54" /><path d="M5.07 16A8 8 0 0 1 8 5.07" /><path d="M5.23 4.68 8 5.07 6.95 7.67" /></svg>),
    sale_completed: (<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><circle cx="9" cy="21" r="1" /><circle cx="20" cy="21" r="1" /><path d="M1 1h4l2.68 13.39a2 2 0 0 0 2 1.61h9.72a2 2 0 0 0 2-1.61L23 6H6" /></svg>),
    default: (<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><circle cx="12" cy="12" r="9" /><path d="M12 8h.01M11 12h1v4h1" /></svg>),
};

const UNITS = [
    'piece', 'box', 'sack', 'bag', 'pack', 'set', 'roll', 'bundle',
    'kilogram', 'gram', 'liter', 'milliliter', 'meter', 'foot', 'gallon',
    'can', 'bottle', 'tube', 'sheet',
];

const RECEIVING_UNIT_OPTIONS = [
    { value: 'piece', label: 'piece(pc)', suffix: 'pc', sizePlaceholder: 'e.g. 1' },
    { value: 'inch', label: 'inch(in)', suffix: 'in', sizePlaceholder: 'e.g. 1' },
    { value: 'millimeter', label: 'millimeter(mm)', suffix: 'mm', sizePlaceholder: 'e.g. 50' },
    { value: 'centimeter', label: 'centimeter(cm)', suffix: 'cm', sizePlaceholder: 'e.g. 30' },
    { value: 'meter', label: 'meter(m)', suffix: 'm', sizePlaceholder: 'e.g. 3' },
    { value: 'foot', label: 'foot(ft)', suffix: 'ft', sizePlaceholder: 'e.g. 8' },
    { value: 'kilogram', label: 'kilogram(kg)', suffix: 'kg', sizePlaceholder: 'e.g. 40' },
    { value: 'gram', label: 'gram(g)', suffix: 'g', sizePlaceholder: 'e.g. 500' },
    { value: 'ounce', label: 'ounce(oz)', suffix: 'oz', sizePlaceholder: 'e.g. 16' },
    { value: 'liter', label: 'liter(L)', suffix: 'L', sizePlaceholder: 'e.g. 4' },
    { value: 'milliliter', label: 'milliliter(mL)', suffix: 'mL', sizePlaceholder: 'e.g. 500' },
    { value: 'gallon', label: 'gallon(gal)', suffix: 'gal', sizePlaceholder: 'e.g. 1' },
    { value: 'volt', label: 'volt(V)', suffix: 'V', sizePlaceholder: 'e.g. 18' },
    { value: 'watt', label: 'watt(W)', suffix: 'W', sizePlaceholder: 'e.g. 12' },
    { value: 'gauge', label: 'gauge(AWG)', suffix: 'AWG', sizePlaceholder: 'e.g. 12' },
    { value: 'box', label: 'box(bx)', suffix: 'bx', sizePlaceholder: 'e.g. 1' },
    { value: 'sack', label: 'sack(sck)', suffix: 'sck', sizePlaceholder: 'e.g. 40' },
    { value: 'bag', label: 'bag(bag)', suffix: 'bag', sizePlaceholder: 'e.g. 1' },
    { value: 'pack', label: 'pack(pk)', suffix: 'pk', sizePlaceholder: 'e.g. 1' },
    { value: 'set', label: 'set(set)', suffix: 'set', sizePlaceholder: 'e.g. 1' },
    { value: 'roll', label: 'roll(rl)', suffix: 'rl', sizePlaceholder: 'e.g. 1' },
    { value: 'bundle', label: 'bundle(bdl)', suffix: 'bdl', sizePlaceholder: 'e.g. 1' },
    { value: 'can', label: 'can(can)', suffix: 'can', sizePlaceholder: 'e.g. 1' },
    { value: 'bottle', label: 'bottle(btl)', suffix: 'btl', sizePlaceholder: 'e.g. 1' },
    { value: 'tube', label: 'tube(tb)', suffix: 'tb', sizePlaceholder: 'e.g. 1' },
    { value: 'sheet', label: 'sheet(sht)', suffix: 'sht', sizePlaceholder: 'e.g. 1' },
];

const UNIT_SUGGESTION_RULES = [
    {
        pattern: /\b(pako|nail|nails|turnilyo|screw|screws|bolt|bolts|nut|washer|rivet|staple)\b/i,
        defaultUnit: 'inch',
        units: ['inch', 'millimeter', 'kilogram', 'piece', 'box'],
        sizePlaceholder: 'e.g. 1',
    },
    {
        pattern: /\b(pipe|tubo|pvc|lumber|kahoy|plywood|rebar|bakal|conduit|hose|tali|rope)\b/i,
        defaultUnit: 'inch',
        units: ['inch', 'millimeter', 'meter', 'foot', 'piece'],
        sizePlaceholder: 'e.g. 2',
    },
    {
        pattern: /\b(wire|kawad|cable|thhn|cord)\b/i,
        defaultUnit: 'gauge',
        units: ['gauge', 'meter', 'roll', 'millimeter'],
        sizePlaceholder: 'e.g. 12',
    },
    {
        pattern: /\b(brush|brotsa|roller)\b/i,
        defaultUnit: 'inch',
        units: ['inch', 'piece', 'set'],
        sizePlaceholder: 'e.g. 2',
    },
    {
        pattern: /\b(paint|pintura|thinner|primer|varnish|enamel|latex|epoxy|glue|rugby|oil|sealant)\b/i,
        defaultUnit: 'liter',
        units: ['liter', 'gallon', 'milliliter', 'can', 'bottle'],
        sizePlaceholder: 'e.g. 4',
    },
    {
        pattern: /\b(cement|semento|sand|buhangin|gravel|graba|skim|putty|grout|masilya)\b/i,
        defaultUnit: 'kilogram',
        units: ['kilogram', 'sack', 'bag'],
        sizePlaceholder: 'e.g. 40',
    },
    {
        pattern: /\b(hammer|martilyo|mallet|wrench|pliers|screwdriver|chisel|saw|lagari)\b/i,
        defaultUnit: 'ounce',
        units: ['ounce', 'inch', 'piece', 'set'],
        sizePlaceholder: 'e.g. 16',
    },
    {
        pattern: /\b(bulb|led|lamp|ilaw|spotlight|floodlight)\b/i,
        defaultUnit: 'watt',
        units: ['watt', 'volt', 'piece', 'set'],
        sizePlaceholder: 'e.g. 12',
    },
    {
        pattern: /\b(drill|grinder|sander|battery|charger|breaker|outlet|switch)\b/i,
        defaultUnit: 'volt',
        units: ['volt', 'watt', 'piece', 'set'],
        sizePlaceholder: 'e.g. 18',
    },
    {
        pattern: /\b(padlock|kandado|lock|hinge|bisagra)\b/i,
        defaultUnit: 'millimeter',
        units: ['millimeter', 'inch', 'piece', 'set'],
        sizePlaceholder: 'e.g. 50',
    },
];

function matchUnitSuggestion(productName) {
    const text = String(productName ?? '').trim();
    if (!text) return null;
    return UNIT_SUGGESTION_RULES.find((rule) => rule.pattern.test(text)) ?? null;
}

const CATEGORY_SUGGESTION_RULES = [
    {
        pattern: /\b(pako|nail|nails|turnilyo|screw|screws|bolt|bolts|nut|nuts|washer|rivet|staple|anchor)\b/i,
        category: 'Fasteners',
    },
    {
        pattern: /\b(pipe|tubo|pvc|faucet|gripo|valve|elbow|coupling|hose|drain|teflon|plumbing)\b/i,
        category: 'Plumbing',
    },
    {
        pattern: /\b(wire|kawad|cable|thhn|cord|bulb|led|lamp|ilaw|spotlight|floodlight|breaker|outlet|switch|socket|fuse|conduit)\b/i,
        category: 'Electrical',
    },
    {
        pattern: /\b(paint|pintura|thinner|primer|varnish|enamel|latex|epoxy|glue|rugby|sealant|brush|brotsa|roller|lacquer)\b/i,
        category: 'Paints & Coatings',
    },
    {
        pattern: /\b(cement|semento|sand|buhangin|gravel|graba|lumber|kahoy|plywood|rebar|bakal|yero|hollow|block|skim|putty|grout|masilya|tile|tiles)\b/i,
        category: 'Building Materials',
    },
    {
        pattern: /\b(drill|grinder|sander|jigsaw|blower|welder|welding|compressor|impact|rotary|cordless)\b/i,
        category: 'Power Tools',
    },
    {
        pattern: /\b(hammer|martilyo|mallet|wrench|liyabe|pliers|plais|screwdriver|distornilyador|chisel|pait|saw|lagari|shovel|pala|crowbar|bareta|trowel|paleta|clamp|cutter|padlock|kandado|hinge|bisagra)\b/i,
        category: 'Hand Tools',
    },
];

function matchCategorySuggestion(productName, availableCategories = []) {
    const text = String(productName ?? '').trim();
    if (!text) return null;
    const rule = CATEGORY_SUGGESTION_RULES.find((r) => r.pattern.test(text));
    if (!rule) return null;
    const exact = availableCategories.find(
        (cat) => String(cat).trim().toLowerCase() === rule.category.toLowerCase(),
    );
    return exact ?? null;
}

const RECEIVE_PLACEHOLDER_POOL = [
    { name: 'e.g. Paint Brush', size: 'e.g. 2', quantity: 'e.g. 20', reorder: 'e.g. 10', sku: 'e.g. PAI-BRU-2in', note: 'e.g. Received — DR #1041' },
    { name: 'e.g. Claw Hammer', size: 'e.g. 16', quantity: 'e.g. 24', reorder: 'e.g. 12', sku: 'e.g. CLA-HAM-16oz', note: 'e.g. Supplier delivery — verified' },
    { name: 'e.g. PVC Pipe', size: 'e.g. 3', quantity: 'e.g. 30', reorder: 'e.g. 15', sku: 'e.g. PVC-PIP-3m', note: 'e.g. Batch checked — DR #1088' },
    { name: 'e.g. Common Wire Nails', size: 'e.g. 2', quantity: 'e.g. 50', reorder: 'e.g. 25', sku: 'e.g. COM-WIR-2in', note: 'e.g. Restock delivery' },
    { name: 'e.g. Latex Paint White', size: 'e.g. 4', quantity: 'e.g. 12', reorder: 'e.g. 6', sku: 'e.g. LAT-PAI-4L', note: 'e.g. Sealed cans — DR #1102' },
    { name: 'e.g. THHN Wire', size: 'e.g. 12', quantity: 'e.g. 100', reorder: 'e.g. 40', sku: 'e.g. THH-WIR-12AWG', note: 'e.g. Electrical supplier drop-off' },
    { name: 'e.g. Cordless Drill', size: 'e.g. 18', quantity: 'e.g. 8', reorder: 'e.g. 4', sku: 'e.g. COR-DRI-18V', note: 'e.g. Warranty sealed' },
    { name: 'e.g. Portland Cement', size: 'e.g. 40', quantity: 'e.g. 45', reorder: 'e.g. 20', sku: 'e.g. POR-CEM-40kg', note: 'e.g. Warehouse delivery' },
    { name: 'e.g. Teflon Tape', size: 'e.g. 1', quantity: 'e.g. 60', reorder: 'e.g. 20', sku: 'e.g. TEF-TAP-1in', note: 'e.g. Plumbing restock' },
    { name: 'e.g. Hacksaw Blade', size: 'e.g. 12', quantity: 'e.g. 40', reorder: 'e.g. 15', sku: 'e.g. HAC-BLA-12in', note: 'e.g. Box of blades — verified' },
];

function normalizePlaceholderName(value) {
    return String(value ?? '')
        .replace(/^e\.g\.\s*/i, '')
        .replace(/[^a-z0-9\s]/gi, ' ')
        .replace(/\s+/g, ' ')
        .trim()
        .toLowerCase();
}

function isPlaceholderTaken(sampleName, existingNames = []) {
    const clean = normalizePlaceholderName(sampleName);
    if (!clean) return false;
    return existingNames.some((raw) => {
        const existing = normalizePlaceholderName(raw);
        if (!existing) return false;
        return existing === clean
            || (existing.length >= 3 && clean.includes(existing))
            || (clean.length >= 3 && existing.includes(clean));
    });
}

function pickRandomPlaceholder(excludeName = '', existingNames = []) {
    const lower = normalizePlaceholderName(excludeName);
    const candidates = RECEIVE_PLACEHOLDER_POOL.filter((item) => {
        const clean = normalizePlaceholderName(item.name);
        return clean !== lower && !isPlaceholderTaken(item.name, existingNames);
    });
    const list = candidates.length > 0 ? candidates : RECEIVE_PLACEHOLDER_POOL;
    return list[Math.floor(Math.random() * list.length)];
}

function splitProductNameSize(fullName = '', receivingUnit = '') {
    const rawName = String(fullName ?? '').trim();
    const rawUnit = String(receivingUnit ?? '').trim();
    const matchedOpt = RECEIVING_UNIT_OPTIONS.find(
        (opt) => opt.value.toLowerCase() === rawUnit.toLowerCase()
            || opt.suffix.toLowerCase() === rawUnit.toLowerCase(),
    );

    const unitChoice = matchedOpt ? matchedOpt.value : (rawUnit ? 'other' : 'piece');
    const unitOther = matchedOpt ? '' : rawUnit;
    const primarySuffix = matchedOpt ? matchedOpt.suffix : rawUnit;

    const trySuffix = (suffix) => {
        if (!suffix) return null;
        const escaped = suffix.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
        const re = new RegExp(`^(.*?)\\s+(\\d+(?:\\s+\\d+\\/\\d+|\\/\\d+)?)\\s*${escaped}$`, 'i');
        const match = rawName.match(re);
        if (match && match[1].trim() !== '') {
            return { baseName: match[1].trim(), specValue: match[2].replace(/\s+/g, ' ').trim() };
        }
        return null;
    };

    const primary = trySuffix(primarySuffix);
    if (primary) {
        return { ...primary, unitChoice, unitOther };
    }

    for (const opt of RECEIVING_UNIT_OPTIONS) {
        const hit = trySuffix(opt.suffix);
        if (hit) {
            return { ...hit, unitChoice: opt.value, unitOther: '' };
        }
    }

    return {
        baseName: rawName,
        specValue: '',
        unitChoice,
        unitOther,
    };
}

const EMPTY_RECEIVE_FORM = {
    product_id: '',
    product_name: '',
    spec_value: '',
    unit_choice: 'piece',
    unit_other: '',
    sku: '',
    dataset_code: '',
    category: '',
    price: 0,
    current_stock: '',
    reorder_threshold: '',
    supplier_id: '',
    unit_of_measure: '',
    quantity_received: '',
    note_type: '',
    note: '',
};

function composeFullProductName(baseNameRaw, specValueRaw, unitChoice, unitOtherRaw) {
    const baseName = String(baseNameRaw ?? '').trim();
    if (!baseName) return '';
    const specDigits = String(specValueRaw ?? '').replace(/[^0-9/ ]/g, '').replace(/\s+/g, ' ').trim();
    const unitMeta = RECEIVING_UNIT_OPTIONS.find((opt) => opt.value === unitChoice);
    const unitSuffix = unitChoice === 'other'
        ? String(unitOtherRaw ?? '').trim()
        : (unitMeta?.suffix ?? '');
    const specSuffix = specDigits
        ? (unitSuffix === 'AWG' ? `${specDigits} ${unitSuffix}` : `${specDigits}${unitSuffix}`)
        : '';
    return specSuffix && !baseName.toLowerCase().endsWith(specSuffix.toLowerCase())
        ? `${baseName} ${specSuffix}`
        : baseName;
}

const EMPTY_ADD_STOCK_FORM = {
    product_id: '',
    product_name: '',
    current_stock: '',
    supplier_id: '',
    unit_of_measure: '',
    po_number: '',
    quantity_received: '',
    defect_quantity: '',
    note_type: '',
    note: '',
};

const EMPTY_ADD_FORM = {
    name: '',
    spec_value: '',
    sku: '',
    category: '',
    supplier_id: '',
    po_number: '',
    unit_choice: '',
    unit_other: '',
    quantity_received: '',
    defect_quantity: '',
    reorder_threshold: '',
    note_type: '',
    note: '',
};

const PRODUCTS_PER_PAGE = 6;

function generateRandomPoNumber() {
    const year = new Date().getFullYear();
    const rand = Math.floor(100 + Math.random() * 900);
    return `PO-${year}-${rand}`;
}

function formatPoNumberInput(raw, prev = '') {
    const isDeleting = String(raw).length < String(prev).length;
    const stripped = String(raw ?? '').toUpperCase().replace(/[^A-Z0-9]/g, '');
    if (!stripped) return '';
    const match = stripped.match(/^([A-Z]{1,4})(\d*)$/);
    if (match) {
        const [, prefix, digits] = match;
        if (!digits) return prefix;
        if (digits.length <= 4) {
            return `${prefix}-${digits}`;
        }
        return `${prefix}-${digits.slice(0, 4)}-${digits.slice(4, 10)}`;
    }
    if (/^\d+$/.test(stripped)) {
        if (stripped.length <= 4) return stripped;
        return `${stripped.slice(0, 4)}-${stripped.slice(4, 10)}`;
    }
    return isDeleting ? String(raw).toUpperCase() : String(raw).toUpperCase().replace(/[^A-Z0-9-]/g, '');
}

const STOCK_TABS = [
    {
        key: 'receive',
        label: 'Receive Stock',
        title: 'Stock Receiving',
        description: 'Active items ready for incoming stock deliveries.',
        emptyTitle: 'No active stock items yet',
        emptySub: 'Receive a new stock item to populate this list.',
    },
    {
        key: 'in',
        label: 'In Stock',
        title: 'In Stock Items',
        description: 'Active items currently above their reorder threshold.',
        emptyTitle: 'No in-stock items',
        emptySub: 'Active items with stock above their reorder threshold will appear here.',
    },
    {
        key: 'low',
        label: 'Low Stock',
        title: 'Low Stock Items',
        description: 'Active items at or below their reorder threshold.',
        emptyTitle: 'No low-stock items',
        emptySub: 'Items that drop to or below their reorder threshold will appear here.',
    },
    {
        key: 'out',
        label: 'Critical Stock',
        title: 'Critical Stock Items',
        description: 'Active items with zero stock on hand.',
        emptyTitle: 'No critical-stock items',
        emptySub: 'Active items that reach zero stock will appear here.',
    },
    {
        key: 'deactivated',
        label: 'Deactivated',
        title: 'Deactivated Items',
        description: 'Items manually deactivated from receiving and active catalogue.',
        emptyTitle: 'No deactivated items',
        emptySub: 'Deactivated items will appear here and can be reactivated anytime.',
    },
    {
        key: 'inactive_supplier',
        label: 'Inactive Supplier',
        title: 'Inactive Supplier Items',
        description: 'Items deactivated because their linked supplier was removed.',
        emptyTitle: 'No inactive-supplier items',
        emptySub: 'Items whose supplier was removed will appear here.',
    },
    {
        key: 'defect',
        label: 'Defect Items',
        title: 'Defect Items',
        description: 'Defective items sorted during receiving or deducted via stock adjustments.',
        emptyTitle: 'No defect items yet',
        emptySub: 'Defective items sorted on receive or deducted via stock adjustments will appear here.',
    },
    {
        key: 'defective_pos',
        label: 'Defective POs',
        title: 'Defective Purchase Orders',
        description: 'Track and resolve defective batches received during restocking.',
        emptyTitle: 'No defective POs yet',
        emptySub: 'Defective items received during restocking will automatically create a Defective PO here.',
    },
    {
        key: 'no_supplier',
        label: 'No Supplier',
        title: 'Items Without Supplier',
        description: 'Stock items not currently linked to any supplier.',
        emptyTitle: 'No items without a supplier',
        emptySub: 'Items with no assigned supplier will appear here.',
    },
    {
        key: 'all',
        label: 'All',
        title: 'All Stock Items',
        description: 'Complete overview of every stock item across all statuses.',
        emptyTitle: 'No products yet',
        emptySub: 'Receive a new product to populate this list.',
    },
];

const VALID_STOCK_TABS = new Set(STOCK_TABS.map((tab) => tab.key));

function stockStateKey(product) {
    if (product.is_defect) {
        return 'defect';
    }

    if (product.is_active === false || product.is_active === 0) {
        return 'inactive';
    }

    if (Number(product.current_stock) <= 0) {
        return 'out';
    }

    if (Number(product.current_stock) <= Number(product.reorder_threshold)) {
        return 'low';
    }

    return 'in';
}

function stockStatusPill(product) {
    if (product.is_defect) {
        return { label: 'Defect items', className: 'pill-danger', rank: 0 };
    }

    if (product.is_active === false || product.is_active === 0) {
        if (product.last_supplier_active === false) {
            return { label: 'Inactive supplier', className: 'pill-danger', rank: 1 };
        }
        return { label: 'Deactivated', className: 'pill-danger', rank: 2 };
    }

    if (Number(product.current_stock) <= 0) {
        return { label: 'Critical stock', className: 'pill-danger', rank: 3 };
    }

    if (Number(product.current_stock) <= Number(product.reorder_threshold)) {
        return { label: 'Low stock', className: 'pill-warn', rank: 4 };
    }

    return { label: 'In stock', className: 'pill-ok', rank: 5 };
}

import { useConfirm } from '../../components/ConfirmProvider.jsx';

export default function StockIn() {
    const { confirmBefore } = useConfirm();
    const navigate = useNavigate();
    const location = useLocation();
    const stockTableRef = useRef(null);
    const statGridRef = useRef(null);
    const [activeStat, setActiveStat] = useState(null);
    const [viewingStock, setViewingStock] = useState(null);
    const [stockTab, setStockTab] = useState('receive');
    const [highlightId, setHighlightId] = useState(null);
    const [highlightTrigger, setHighlightTrigger] = useState(0);
    const [products, setProducts] = useState([]);
    const [suppliers, setSuppliers] = useState([]);
    const [categoriesList, setCategoriesList] = useState([]);
    const [stats, setStats] = useState(null);
    // Drives the hero's load bar only; the sections below render as data arrives.
    const [loading, setLoading] = useState(true);
    usePageLoadbar(loading);

    const [toast, setToast] = useState(null);

    // Receive Stock — the per-row Receive button opens the modal with the
    // product pre-selected.
    const [receiveOpen, setReceiveOpen] = useState(false);
    const [receiveForm, setReceiveForm] = useState(EMPTY_RECEIVE_FORM);
    const [receiveSubmitting, setReceiveSubmitting] = useState(false);
    const [receiveError, setReceiveError] = useState(null);
    const [receiveFieldErrors, setReceiveFieldErrors] = useState({});

    // Compact Add Stock modal state (quantity + note only)
    const [addStockOpen, setAddStockOpen] = useState(false);
    const [addStockForm, setAddStockForm] = useState(EMPTY_ADD_STOCK_FORM);
    const [addStockSubmitting, setAddStockSubmitting] = useState(false);
    const [addStockError, setAddStockError] = useState(null);
    const [addStockFieldErrors, setAddStockFieldErrors] = useState([]);

    // Defective Purchase Orders (Restocking - Defective PO)
    const [defectivePos, setDefectivePos] = useState([]);
    const [resolvePo, setResolvePo] = useState(null);
    const [resolveStatus, setResolveStatus] = useState('replaced');
    const [resolveNote, setResolveNote] = useState('');
    const [resolvingPo, setResolvingPo] = useState(false);
    const [resolvePoError, setResolvePoError] = useState(null);

    // Receive New Stock (create + first stock-in) — modal via its panel
    // button. SKU + Category hints show up as ghost placeholders while the
    // product name is typed; they are never labelled in the UI.
    const [addOpen, setAddOpen] = useState(false);
    const [capacityCleanupOpen, setCapacityCleanupOpen] = useState(false);
    const [capacityPrompt, setCapacityPrompt] = useState(null);
    const [addForm, setAddForm] = useState(EMPTY_ADD_FORM);
    const [addSubmitting, setAddSubmitting] = useState(false);
    const [addAttempted, setAddAttempted] = useState(false);
    const [addError, setAddError] = useState(null);
    const [addFieldErrors, setAddFieldErrors] = useState({});
    const [suggestions, setSuggestions] = useState({});
    const [suggesting, setSuggesting] = useState(false);
    const suggestTimer = useRef(null);
    const lastSuggestedName = useRef('');
    const currentNameRef = useRef('');
    const reorderTouchedRef = useRef(false);
    const unitTouchedRef = useRef(false);
    const sizeTouchedRef = useRef(false);
    const skuTouchedRef = useRef(false);
    const categoryTouchedRef = useRef(false);
    const supplierTouchedRef = useRef(false);
    const draftRestoredRef = useRef(false);
    const autocompleteWrapRef = useRef(null);
    const [selectedExistingId, setSelectedExistingId] = useState(null);
    const [nameDropdownOpen, setNameDropdownOpen] = useState(false);
    const [activeSuggestIndex, setActiveSuggestIndex] = useState(-1);
    const pickedSuggestionRef = useRef('');
    const aiNameCacheRef = useRef(new Map());
    const aiNameTimerRef = useRef(null);
    const [aiNameSuggestions, setAiNameSuggestions] = useState([]);
    const [hardwareError, setHardwareError] = useState(null);
    const [showAllUnits, setShowAllUnits] = useState(false);
    const [showAllCategories, setShowAllCategories] = useState(false);
    const [draftSupplierName, setDraftSupplierName] = useState('');
    const [placeholderSample, setPlaceholderSample] = useState(() =>
        loadSavedPlaceholder('smartstock.placeholder.product', RECEIVE_PLACEHOLDER_POOL[0]),
    );

    const rotatePlaceholderSample = useCallback((excludeName, extraExisting = []) => {
        const existingNames = [...products.map((p) => p.name), ...extraExisting];
        const fallback = pickRandomPlaceholder(excludeName, existingNames);
        setPlaceholderSample(fallback);
        savePlaceholder('smartstock.placeholder.product', fallback);
        get('/api/inventory/placeholder-sample', excludeName ? { type: 'product', exclude: excludeName } : { type: 'product' })
            .then((res) => {
                if (res?.sample?.name && !isPlaceholderTaken(res.sample.name, existingNames)) {
                    setPlaceholderSample(res.sample);
                    savePlaceholder('smartstock.placeholder.product', res.sample);
                }
            })
            .catch(() => {});
    }, [products]);

    useEffect(() => {
        if (products.length === 0) return;
        const existingNames = products.map((p) => p.name);
        if (isPlaceholderTaken(placeholderSample.name, existingNames)) {
            const next = pickRandomPlaceholder(placeholderSample.name, existingNames);
            setPlaceholderSample(next);
            savePlaceholder('smartstock.placeholder.product', next);
        }
    }, [products, placeholderSample.name]);

    // Search & filter over the receiving table.
    const [search, setSearch] = useState('');
    const [categoryFilter, setCategoryFilter] = useState('');
    const [unitFilter, setUnitFilter] = useState('');
    const [levelFilter, setLevelFilter] = useState('');
    const [page, setPage] = useState(1);
    const [sortBy, setSortBy] = useState(null);
    const [sortDir, setSortDir] = useState(null);

    const [activity, setActivity] = useState([]);
    const [activityDetail, setActivityDetail] = useState(null);
    const [activityPage, setActivityPage] = useState(1);
    const [clearConfirm, setClearConfirm] = useState(false);
    const [clearing, setClearing] = useState(false);
    const [clearError, setClearError] = useState(null);
    const [activityOptionsOpen, setActivityOptionsOpen] = useState(false);
    const activityOptionsRef = useRef(null);
    const [stockOptionsOpen, setStockOptionsOpen] = useState(false);
    const stockOptionsRef = useRef(null);
    const [seeding, setSeeding] = useState(false);
    const [seedModalOpen, setSeedModalOpen] = useState(false);
    const [seedError, setSeedError] = useState(null);
    const [deleteAllConfirm, setDeleteAllConfirm] = useState(false);
    const [deletingAll, setDeletingAll] = useState(false);
    const [deleteAllError, setDeleteAllError] = useState(null);
    const [emptyNotice, setEmptyNotice] = useState(null);
    const [adjustProduct, setAdjustProduct] = useState(null);
    const [adjustForm, setAdjustForm] = useState({ delta: '', reason: 'correction', reason_note: '' });
    const [adjustSaving, setAdjustSaving] = useState(false);
    const [adjustError, setAdjustError] = useState(null);
    const [deactivateProduct, setDeactivateProduct] = useState(null);
    const [deactivateSaving, setDeactivateSaving] = useState(false);
    const [deactivateError, setDeactivateError] = useState(null);
    const [reactivateProduct, setReactivateProduct] = useState(null);
    const [reactivateSaving, setReactivateSaving] = useState(false);
    const [reactivateError, setReactivateError] = useState(null);
    const ACTIVITY_PER_PAGE = 3;

    // Options dropdowns (kebabs) on Stock Receiving and Recent Activity card
    // headers: close on outside click and Escape, matching the other admin pages.
    useEffect(() => {
        if (!activityOptionsOpen && !stockOptionsOpen) {
            return;
        }

        const onDown = (event) => {
            if (activityOptionsRef.current && !activityOptionsRef.current.contains(event.target)) {
                setActivityOptionsOpen(false);
            }
            if (stockOptionsRef.current && !stockOptionsRef.current.contains(event.target)) {
                setStockOptionsOpen(false);
            }
        };

        const onKey = (event) => {
            if (event.key === 'Escape') {
                setActivityOptionsOpen(false);
                setStockOptionsOpen(false);
            }
        };

        document.addEventListener('mousedown', onDown);
        document.addEventListener('keydown', onKey);

        return () => {
            document.removeEventListener('mousedown', onDown);
            document.removeEventListener('keydown', onKey);
        };
    }, [activityOptionsOpen, stockOptionsOpen]);

    const refresh = useCallback(async () => {
        const [productsRes, suppliersRes, categoriesRes, statsRes, feedRes, defectivePosRes] = await Promise.allSettled([
            get('/api/inventory/products'),
            get('/api/suppliers/active'),
            get('/api/categories'),
            get('/api/dashboard/stats'),
            get('/api/activity/recent', { limit: 12, actions: 'stock_received,stock_adjusted,product_deactivated,product_reactivated' }),
            get('/api/inventory/defective-pos'),
        ]);

        if (productsRes.status === 'fulfilled') {
            setProducts(Array.isArray(productsRes.value) ? productsRes.value : []);
        }
        if (suppliersRes.status === 'fulfilled') {
            setSuppliers(Array.isArray(suppliersRes.value) ? suppliersRes.value : []);
        }
        if (categoriesRes.status === 'fulfilled') {
            const rawCats = categoriesRes.value?.categories ?? categoriesRes.value;
            setCategoriesList(Array.isArray(rawCats) ? rawCats : []);
        }
        if (statsRes.status === 'fulfilled') {
            setStats(statsRes.value);
        }
        if (feedRes.status === 'fulfilled') {
            setActivity(Array.isArray(feedRes.value) ? feedRes.value : []);
        }
        if (defectivePosRes.status === 'fulfilled') {
            setDefectivePos(Array.isArray(defectivePosRes.value?.defective_pos) ? defectivePosRes.value.defective_pos : []);
        }

        setLoading(false);
    }, []);

    useEffect(() => {
        refresh();
    }, [refresh]);

    // Close product autocomplete dropdown on outside click.
    useEffect(() => {
        if (!nameDropdownOpen) return undefined;
        const onDown = (event) => {
            if (autocompleteWrapRef.current && !autocompleteWrapRef.current.contains(event.target)) {
                setNameDropdownOpen(false);
                setActiveSuggestIndex(-1);
            }
        };
        document.addEventListener('mousedown', onDown);
        return () => document.removeEventListener('mousedown', onDown);
    }, [nameDropdownOpen]);

    const categories = useMemo(
        () => [...new Set(products.map((product) => product.category).filter(Boolean))]
            .sort((a, b) => a.localeCompare(b)),
        [products]
    );

    const dropdownCategories = useMemo(() => {
        const set = new Set();
        categoriesList.forEach((cat) => {
            if (cat?.name) set.add(cat.name);
        });
        products.forEach((product) => {
            if (product?.category && product.category !== 'Uncategorized') set.add(product.category);
        });
        return [...set].sort((a, b) => a.localeCompare(b));
    }, [categoriesList, products]);

    const matchedExistingProduct = useMemo(() => {
        const nonDefect = products.filter((p) => !p.is_defect);
        if (selectedExistingId != null) {
            const byId = nonDefect.find((p) => String(p.id) === String(selectedExistingId));
            if (byId) return byId;
        }
        const composed = composeFullProductName(
            addForm.name,
            addForm.spec_value,
            addForm.unit_choice,
            addForm.unit_other,
        ).toLowerCase();
        const rawTrim = String(addForm.name ?? '').trim().toLowerCase();
        if (!composed && !rawTrim) return null;
        return nonDefect.find((p) => {
            const pLower = String(p.name ?? '').trim().toLowerCase();
            return pLower === composed || pLower === rawTrim;
        }) ?? null;
    }, [products, selectedExistingId, addForm.name, addForm.spec_value, addForm.unit_choice, addForm.unit_other]);

    useEffect(() => {
        if (!addOpen || !matchedExistingProduct) return;
        const p = matchedExistingProduct;
        const parsed = splitProductNameSize(p.name || '', p.receiving_unit || '');
        const existingSup = p.last_supplier_id && p.last_supplier_active !== false
            ? String(p.last_supplier_id)
            : '';

        setAddForm((current) => {
            const nextSpec = parsed.specValue || '';
            const nextUnit = parsed.unitChoice || 'piece';
            const nextUnitOther = parsed.unitOther || '';
            const nextSku = p.sku || '';
            const nextCategory = p.category && p.category !== 'Uncategorized' ? p.category : current.category;
            const nextSupplier = existingSup || current.supplier_id;

            if (
                current.spec_value === nextSpec
                && current.unit_choice === nextUnit
                && current.unit_other === nextUnitOther
                && current.sku === nextSku
                && current.category === nextCategory
                && current.supplier_id === nextSupplier
            ) {
                return current;
            }

            return {
                ...current,
                spec_value: nextSpec,
                unit_choice: nextUnit,
                unit_other: nextUnitOther,
                sku: nextSku,
                category: nextCategory,
                supplier_id: nextSupplier,
            };
        });
    }, [addOpen, matchedExistingProduct]);

    const autocompleteOptions = useMemo(() => {
        const localCatalog = buildProductAutocomplete(addForm.name, [], RECEIVING_UNIT_OPTIONS, 8);
        const seen = new Set(localCatalog.map((opt) => String(opt.label || '').trim().toLowerCase()));
        const merged = [...localCatalog];
        for (const item of aiNameSuggestions) {
            const label = String(item?.baseName || '').trim();
            const key = label.toLowerCase();
            if (!label || seen.has(key)) continue;
            seen.add(key);
            merged.push({
                source: 'catalog',
                label,
                item,
            });
            if (merged.length >= 8) break;
        }
        return merged;
    }, [addForm.name, aiNameSuggestions]);

    // Debounced + cached AI product-name autocomplete (independent of existing store stock).
    useEffect(() => {
        clearTimeout(aiNameTimerRef.current);
        const raw = addForm.name.trim();
        const norm = raw.toLowerCase();

        if (!addOpen || !nameDropdownOpen || raw.length < 3) {
            setAiNameSuggestions([]);
            return undefined;
        }
        if (pickedSuggestionRef.current && pickedSuggestionRef.current === norm) {
            return undefined;
        }
        if (checkLocalHardware(raw, []).status === 'invalid') {
            setAiNameSuggestions([]);
            return undefined;
        }

        const cached = aiNameCacheRef.current.get(norm);
        if (cached) {
            setAiNameSuggestions(cached);
            return undefined;
        }

        let cancelled = false;
        aiNameTimerRef.current = setTimeout(async () => {
            try {
                const res = await post('/api/inventory/suggest-names', { query: raw });
                const items = Array.isArray(res?.items) ? res.items : [];
                aiNameCacheRef.current.set(norm, items);
                if (!cancelled && pickedSuggestionRef.current !== norm) {
                    setAiNameSuggestions(items);
                }
            } catch {
                // Silent fallback to instant local hardware catalog.
            }
        }, 500);

        return () => {
            cancelled = true;
            clearTimeout(aiNameTimerRef.current);
        };
    }, [addOpen, nameDropdownOpen, addForm.name]);

    const pickDefaultSupplierId = useCallback((preferredCategory = '') => {
        if (suppliers.length === 1) {
            return String(suppliers[0].id);
        }
        if (preferredCategory && suppliers.length > 1) {
            const withCat = products.find(
                (p) => !p.is_defect
                    && p.category === preferredCategory
                    && p.last_supplier_id
                    && suppliers.some((s) => String(s.id) === String(p.last_supplier_id)),
            );
            if (withCat) {
                return String(withCat.last_supplier_id);
            }
        }
        return '';
    }, [suppliers, products]);

    // AI auto-fill + hardware equipment check for the Receive New Stock form.
    const runSuggest = useCallback(async (name, spec = '') => {
        const clean = name.trim();
        if (clean.length < 2) {
            return;
        }

        const key = `${clean}|${spec}`;
        setSuggesting(true);

        try {
            const response = await post('/api/inventory/suggest', {
                name: clean,
                spec: spec || undefined,
            });

            if (currentNameRef.current !== key) {
                return;
            }

            const s = response.suggestion || {};
            lastSuggestedName.current = key;

            if (s.is_hardware === false) {
                setHardwareError(
                    s.rejection_reason
                    || 'Invalid product name.',
                );
                setSuggestions({});
                setAddForm((current) => ({ ...current, sku: '' }));
                return;
            }

            setHardwareError(null);
            const resolvedCat = resolveBestStoreCategory(s.category || '', clean, dropdownCategories);
            setSuggestions({
                sku: s.sku || '',
                category: resolvedCat || s.category || '',
                receiving_unit: s.receiving_unit || '',
                spec_value: s.spec_value ?? '',
                reorder_threshold: s.reorder_threshold ?? '',
                po_number: generateRandomPoNumber(),
            });

            setAddForm((current) => {
                // Never overwrite an explicitly selected existing product's fields.
                if (selectedExistingId != null) {
                    return current;
                }
                const next = { ...current };
                if (!unitTouchedRef.current && s.receiving_unit && RECEIVING_UNIT_OPTIONS.some((u) => u.value === s.receiving_unit)) {
                    next.unit_choice = s.receiving_unit;
                }
                if (!sizeTouchedRef.current && s.spec_value !== undefined && s.spec_value !== '' && !current.spec_value) {
                    next.spec_value = String(s.spec_value);
                }
                if (!categoryTouchedRef.current && resolvedCat) {
                    next.category = resolvedCat;
                }
                if (!skuTouchedRef.current) {
                    const uMeta = RECEIVING_UNIT_OPTIONS.find((opt) => opt.value === next.unit_choice);
                    const uSuffix = next.unit_choice === 'other' ? String(next.unit_other ?? '').trim() : (uMeta?.suffix ?? '');
                    next.sku = buildClientSku(next.name, next.spec_value, uSuffix, products) || s.sku || '';
                }
                if (!reorderTouchedRef.current && String(current.quantity_received ?? '').trim() === '' && s.reorder_threshold != null) {
                    next.reorder_threshold = String(s.reorder_threshold);
                }
                return next;
            });
        } catch {
            if (currentNameRef.current === key) {
                setSuggestions({});
            }
        } finally {
            if (currentNameRef.current === key) {
                setSuggesting(false);
            }
        }
    }, [dropdownCategories, pickDefaultSupplierId, products, selectedExistingId]);

    useEffect(() => {
        const baseName = addForm.name.trim();
        const specDigits = String(addForm.spec_value ?? '').replace(/[^0-9/ ]/g, '').replace(/\s+/g, ' ').trim();
        const unitMeta = RECEIVING_UNIT_OPTIONS.find((opt) => opt.value === addForm.unit_choice);
        const unitSuffix = addForm.unit_choice === 'other'
            ? String(addForm.unit_other ?? '').trim()
            : (unitMeta?.suffix ?? '');
        const specSuffix = specDigits ? `${specDigits}${unitSuffix}` : '';
        const key = `${baseName}|${specSuffix}`;

        currentNameRef.current = key;

        if (!addOpen) {
            return undefined;
        }

        if (pickedSuggestionRef.current && pickedSuggestionRef.current === baseName.toLowerCase()) {
            clearTimeout(suggestTimer.current);
            setHardwareError(null);
            setSuggesting(false);
            lastSuggestedName.current = key;
            return undefined;
        }

        if (baseName.length < 2 || matchedExistingProduct) {
            clearTimeout(suggestTimer.current);
            if (matchedExistingProduct) {
                setHardwareError(null);
            } else {
                setSuggestions({});
                setHardwareError(null);
            }
            setSuggesting(false);
            lastSuggestedName.current = '';
            return undefined;
        }

        const localCheck = checkLocalHardware(baseName, products);
        if (localCheck.status === 'invalid') {
            clearTimeout(suggestTimer.current);
            setHardwareError(localCheck.message);
            setSuggestions({});
            setSuggesting(false);
            lastSuggestedName.current = key;
            return undefined;
        }

        if (key !== lastSuggestedName.current) {
            clearTimeout(suggestTimer.current);
            suggestTimer.current = setTimeout(() => runSuggest(baseName, specSuffix), 250);
        }

        return () => clearTimeout(suggestTimer.current);
    }, [addForm.name, addForm.spec_value, addForm.unit_choice, addForm.unit_other, addOpen, matchedExistingProduct, products, runSuggest]);

    const unitOptions = useMemo(
        () => [...new Set(products.map((product) => product.receiving_unit).filter(Boolean))]
            .sort((a, b) => a.localeCompare(b)),
        [products]
    );

    const activeTabMeta = STOCK_TABS.find((tab) => tab.key === stockTab) ?? STOCK_TABS[0];

    const tabProducts = useMemo(() => {
        switch (stockTab) {
            case 'receive':
                return products.filter((p) => Boolean(p.is_active) && !p.is_defect);
            case 'in':
                return products.filter((p) => stockStateKey(p) === 'in');
            case 'low':
                return products.filter((p) => stockStateKey(p) === 'low');
            case 'out':
                return products.filter((p) => stockStateKey(p) === 'out');
            case 'deactivated':
                return products.filter((p) => !p.is_active && !p.is_defect && p.last_supplier_active !== false);
            case 'no_supplier':
                return products.filter((p) => !p.is_defect && !p.last_supplier_id && !p.last_supplier_name);
            case 'inactive_supplier':
                return products.filter((p) => !p.is_active && !p.is_defect && p.last_supplier_active === false);
            case 'defect':
                return products.filter((p) => Boolean(p.is_defect));
            case 'all':
            default:
                return products;
        }
    }, [products, stockTab]);

    const filteredProducts = useMemo(() => {
        const q = search.trim().toLowerCase();

        return tabProducts.filter((product) => {
            const matchesSearch = !q
                || String(product.name ?? '').toLowerCase().includes(q)
                || String(product.sku ?? '').toLowerCase().includes(q)
                || String(product.category ?? '').toLowerCase().includes(q)
                || String(product.last_supplier_name ?? '').toLowerCase().includes(q)
                || String(product.last_stock_in_reference_id ?? '').toLowerCase().includes(q);
            const matchesCategory = !categoryFilter || product.category === categoryFilter;
            const matchesUnit = !unitFilter || product.receiving_unit === unitFilter;
            const matchesLevel = !levelFilter || stockStateKey(product) === levelFilter;

            return matchesSearch && matchesCategory && matchesUnit && matchesLevel;
        });
    }, [tabProducts, search, categoryFilter, unitFilter, levelFilter]);

    const hasActiveFilters = Boolean(search.trim() || categoryFilter || unitFilter || levelFilter);

    const clearFilters = () => {
        setSearch('');
        setCategoryFilter('');
        setUnitFilter('');
        setLevelFilter('');
    };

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

    // Reset to the first page whenever the filter or sort inputs change.
    useEffect(() => {
        setPage(1);
    }, [search, categoryFilter, unitFilter, levelFilter, sortBy, sortDir]);

    const sortedProducts = useMemo(() => {
        if (!sortBy) {
            return filteredProducts;
        }

        const dir = sortDir === 'asc' ? 1 : -1;
        return [...filteredProducts].sort((a, b) => {
            let av = a[sortBy];
            let bv = b[sortBy];

            // Numeric comparison for stock & reorder threshold
            if (sortBy === 'current_stock' || sortBy === 'reorder_threshold') {
                av = Number(av ?? 0);
                bv = Number(bv ?? 0);
                return (av - bv) * dir;
            }

            // Status comparison
            if (sortBy === 'status') {
                return (stockStatusPill(a).rank - stockStatusPill(b).rank) * dir;
            }

            // Date comparison for latest received (falls back to created date)
            if (sortBy === 'last_received_at') {
                av = new Date(a.last_received_at ?? a.created_at ?? 0).getTime();
                bv = new Date(b.last_received_at ?? b.created_at ?? 0).getTime();
                return (av - bv) * dir;
            }

            // String comparison for name, sku, category, receiving unit
            av = String(av ?? '').toLowerCase();
            bv = String(bv ?? '').toLowerCase();
            if (av < bv) return -1 * dir;
            if (av > bv) return 1 * dir;
            return 0;
        });
    }, [filteredProducts, sortBy, sortDir]);

    const lastPage = Math.max(1, Math.ceil(sortedProducts.length / PRODUCTS_PER_PAGE));
    const safePage = Math.min(page, lastPage);
    const pagedProducts = useMemo(
        () => sortedProducts.slice((safePage - 1) * PRODUCTS_PER_PAGE, safePage * PRODUCTS_PER_PAGE),
        [sortedProducts, safePage]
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

    // Deep-link from alert notifications (e.g. /stock-in?tab=low&product=12
    // or /stock-in?tab=out&product=15): jump straight to the exact tab and
    // highlight the target product row.
    useEffect(() => {
        const params = new URLSearchParams(location.search);
        const tabParam = params.get('tab') || location.state?.alertTab || '';
        const productParam = params.get('product') || location.state?.alertProductId || '';

        if (tabParam && VALID_STOCK_TABS.has(tabParam)) {
            setStockTab(tabParam);
            setActiveStat(tabParam === 'low' || tabParam === 'out' ? tabParam : null);
            setSearch('');
            setCategoryFilter('');
            setUnitFilter('');
            setLevelFilter('');
            setPage(1);
        }

        if (productParam) {
            const parsedId = Number(productParam);
            if (Number.isFinite(parsedId) && parsedId > 0) {
                setHighlightId(parsedId);
                setHighlightTrigger((n) => n + 1);
            }
        }
    }, [location.search, location.state?.alertNonce, location.state?.alertTab, location.state?.alertProductId]);

    // Locate the deep-linked product across pages, switch to its actual tab if
    // its stock status changed, scroll smoothly to its row, and flash-highlight.
    useEffect(() => {
        if (loading || highlightId == null) {
            return undefined;
        }

        const idx = sortedProducts.findIndex((p) => Number(p.id) === Number(highlightId));
        if (idx === -1) {
            if (hasActiveFilters) {
                clearFilters();
                return undefined;
            }
            const actual = products.find((p) => Number(p.id) === Number(highlightId));
            if (actual) {
                const actualKey = stockStateKey(actual);
                const actualTab = actualKey === 'inactive'
                    ? (actual.last_supplier_active === false ? 'inactive_supplier' : 'deactivated')
                    : actualKey;
                if (actualTab !== stockTab && VALID_STOCK_TABS.has(actualTab)) {
                    setStockTab(actualTab);
                    setActiveStat(actualTab === 'low' || actualTab === 'out' ? actualTab : null);
                    return undefined;
                }
            }
            return undefined;
        }

        const targetPage = Math.floor(idx / PRODUCTS_PER_PAGE) + 1;
        if (safePage !== targetPage) {
            setPage(targetPage);
            return undefined;
        }

        const row = document.querySelector(`tr[data-product-id="${highlightId}"]`);
        if (!row) {
            return undefined;
        }

        row.scrollIntoView({ behavior: 'smooth', block: 'center' });
        row.classList.remove('row-flash');
        void row.offsetWidth;
        row.classList.add('row-flash');

        const timer = setTimeout(() => {
            row.classList.remove('row-flash');
            setHighlightId(null);
        }, 2400);

        return () => {
            clearTimeout(timer);
            row.classList.remove('row-flash');
        };
    // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [loading, highlightId, highlightTrigger, sortedProducts, safePage]);

    useEffect(() => {
        if (!activeStat) return undefined;
        const onMouseDown = (event) => {
            if (!statGridRef.current?.contains(event.target)) {
                setActiveStat(null);
            }
        };
        document.addEventListener('mousedown', onMouseDown);
        return () => document.removeEventListener('mousedown', onMouseDown);
    }, [activeStat]);

    const selected = products.find((product) => String(product.id) === String(receiveForm.product_id));

    function setReceiveField(name, value) {
        setReceiveForm((current) => ({ ...current, [name]: value }));
    }

    function openReceive(product) {
        const parsed = splitProductNameSize(product.name || '', product.receiving_unit || '');
        setReceiveForm({
            ...EMPTY_RECEIVE_FORM,
            product_id: String(product.id),
            product_name: parsed.baseName,
            spec_value: parsed.specValue,
            unit_choice: parsed.unitChoice,
            unit_other: parsed.unitOther,
            sku: product.sku || '',
            dataset_code: product.dataset_code || '',
            category: product.category && product.category !== 'Uncategorized' ? product.category : '',
            price: Number(product.price ?? 0),
            current_stock: String(product.current_stock ?? 0),
            reorder_threshold: String(product.reorder_threshold ?? 0),
            supplier_id: product.last_supplier_id && product.last_supplier_active !== false
                ? String(product.last_supplier_id)
                : '',
            unit_of_measure: product.receiving_unit || '',
        });
        setReceiveError(null);
        setReceiveFieldErrors({});
        setReceiveOpen(true);
    }

    function resetReceive() {
        setReceiveOpen(false);
        setReceiveError(null);
        setReceiveFieldErrors({});
    }

    function openAddStock(product) {
        setAddStockForm({
            ...EMPTY_ADD_STOCK_FORM,
            product_id: String(product.id),
            product_name: product.name || '',
            current_stock: String(product.current_stock ?? 0),
            supplier_id: product.last_supplier_id && product.last_supplier_active !== false
                ? String(product.last_supplier_id)
                : '',
            unit_of_measure: product.receiving_unit || '',
        });
        setAddStockError(null);
        setAddStockFieldErrors([]);
        setAddStockOpen(true);
    }

    function resetAddStock() {
        setAddStockOpen(false);
        setAddStockError(null);
        setAddStockFieldErrors([]);
    }

    function openAdd() {
        if (products.length >= CAPACITY_LIMIT) {
            setCapacityCleanupOpen(true);
            return;
        }
        setAddForm(EMPTY_ADD_FORM);
        setSelectedExistingId(null);
        setNameDropdownOpen(false);
        setActiveSuggestIndex(-1);
        setHardwareError(null);
        setSuggestions({});
        setSuggesting(false);
        lastSuggestedName.current = '';
        currentNameRef.current = '';
        reorderTouchedRef.current = false;
        unitTouchedRef.current = false;
        sizeTouchedRef.current = false;
        skuTouchedRef.current = false;
        categoryTouchedRef.current = false;
        supplierTouchedRef.current = false;
        setShowAllUnits(false);
        setShowAllCategories(false);
        setAddAttempted(false);
        setAddError(null);
        setAddFieldErrors({});
        try { sessionStorage.removeItem(RECEIVE_DRAFT_KEY); } catch {}
        setAddOpen(true);
    }

    function resetAdd() {
        clearTimeout(suggestTimer.current);
        setAddOpen(false);
        setAddForm(EMPTY_ADD_FORM);
        setSelectedExistingId(null);
        setNameDropdownOpen(false);
        setActiveSuggestIndex(-1);
        setHardwareError(null);
        setSuggestions({});
        setSuggesting(false);
        lastSuggestedName.current = '';
        currentNameRef.current = '';
        reorderTouchedRef.current = false;
        unitTouchedRef.current = false;
        sizeTouchedRef.current = false;
        skuTouchedRef.current = false;
        categoryTouchedRef.current = false;
        supplierTouchedRef.current = false;
        setShowAllUnits(false);
        setShowAllCategories(false);
        setAddAttempted(false);
        setAddError(null);
        setAddFieldErrors({});
        try { sessionStorage.removeItem(RECEIVE_DRAFT_KEY); } catch {}
    }

    function applyAutocompleteChoice(option) {
        setNameDropdownOpen(false);
        setActiveSuggestIndex(-1);
        setHardwareError(null);
        setAddFieldErrors((prev) => ({ ...prev, new_product_name: undefined, custom_sku: undefined }));

        if (option.source === 'existing' && option.product) {
            const p = option.product;
            const parsed = splitProductNameSize(p.name || '', p.receiving_unit || '');
            const chosenName = option.label || parsed.baseName || p.name || '';
            const chosenUnit = parsed.unitChoice || 'piece';
            const uMeta = RECEIVING_UNIT_OPTIONS.find((opt) => opt.value === chosenUnit);
            const uSuffix = chosenUnit === 'other' ? (parsed.unitOther || '') : (uMeta?.suffix ?? '');
            const generatedSku = buildClientSku(chosenName, '', uSuffix, products);
            const existingSup = p.last_supplier_id && p.last_supplier_active !== false
                ? String(p.last_supplier_id)
                : (addForm.supplier_id || pickDefaultSupplierId(p.category));

            setSelectedExistingId(null);
            unitTouchedRef.current = Boolean(parsed.unitChoice);
            sizeTouchedRef.current = false;
            skuTouchedRef.current = false;
            categoryTouchedRef.current = Boolean(p.category && p.category !== 'Uncategorized');
            supplierTouchedRef.current = false;
            reorderTouchedRef.current = false;
            setSuggestions({});

            setAddForm({
                ...EMPTY_ADD_FORM,
                name: chosenName,
                unit_choice: chosenUnit,
                unit_other: parsed.unitOther || '',
                sku: generatedSku,
                category: p.category && p.category !== 'Uncategorized' ? p.category : '',
                supplier_id: existingSup || '',
            });
            return;
        }

        if (option.source === 'catalog' && option.item) {
            const item = option.item;
            const resolvedCat = resolveBestStoreCategory(item.category, item.baseName, dropdownCategories);
            const uMeta = RECEIVING_UNIT_OPTIONS.find((opt) => opt.value === item.unit);
            const uSuffix = uMeta?.suffix ?? '';
            const generatedSku = buildClientSku(item.baseName, '', uSuffix, products);

            clearTimeout(aiNameTimerRef.current);
            clearTimeout(suggestTimer.current);
            pickedSuggestionRef.current = String(item.baseName || '').trim().toLowerCase();
            setSuggesting(false);
            setSelectedExistingId(null);
            unitTouchedRef.current = Boolean(item.unit);
            sizeTouchedRef.current = false;
            skuTouchedRef.current = false;
            categoryTouchedRef.current = false;
            supplierTouchedRef.current = false;
            reorderTouchedRef.current = false;
            setSuggestions({ po_number: generateRandomPoNumber() });

            setAddForm({
                ...EMPTY_ADD_FORM,
                name: item.baseName,
                unit_choice: item.unit || 'piece',
                sku: generatedSku,
                category: resolvedCat || '',
                reorder_threshold: String(item.reorder ?? 10),
                supplier_id: '',
            });
        }
    }

    function navigateFromReceiveModal(targetPath) {
        const pickedSupplierName =
            suppliers.find((s) => String(s.id) === String(addForm.supplier_id))?.name
            || draftSupplierName
            || '';
        try {
            sessionStorage.setItem(
                RECEIVE_DRAFT_KEY,
                JSON.stringify({
                    addForm,
                    draftSupplierName: pickedSupplierName,
                    suggestions,
                    showAllUnits,
                    showAllCategories,
                    addAttempted: true,
                    reorderTouched: reorderTouchedRef.current,
                    unitTouched: unitTouchedRef.current,
                    categoryTouched: categoryTouchedRef.current,
                }),
            );
        } catch {}
        navigate(targetPath, { state: { fromStockIn: true, returnToReceiveModal: true } });
    }

    // Re-open Receive New Stock modal with preserved form draft when returning
    // via the Back button after adding a supplier or category.
    useEffect(() => {
        if (!location.state?.reopenReceiveModal || draftRestoredRef.current) return;
        draftRestoredRef.current = true;

        let restoredAttempted = true;
        try {
            const raw = sessionStorage.getItem(RECEIVE_DRAFT_KEY);
            if (raw) {
                const draft = JSON.parse(raw);
                const restoredForm = {
                    ...EMPTY_ADD_FORM,
                    ...(draft?.addForm ?? {}),
                    supplier_id: draft?.addForm?.supplier_id != null ? String(draft.addForm.supplier_id) : '',
                    category: draft?.addForm?.category != null ? String(draft.addForm.category) : '',
                };
                setAddForm(restoredForm);
                setDraftSupplierName(String(draft?.draftSupplierName ?? ''));
                setSuggestions(draft?.suggestions ?? {});
                setShowAllUnits(Boolean(draft?.showAllUnits));
                setShowAllCategories(Boolean(draft?.showAllCategories));
                restoredAttempted = draft?.addAttempted !== undefined ? Boolean(draft.addAttempted) : true;
                currentNameRef.current = '';
                lastSuggestedName.current = '';
                reorderTouchedRef.current = Boolean(draft?.reorderTouched);
                unitTouchedRef.current = Boolean(draft?.unitTouched);
                categoryTouchedRef.current = Boolean(draft?.categoryTouched);
                sessionStorage.removeItem(RECEIVE_DRAFT_KEY);
            }
        } catch {}

        setAddAttempted(restoredAttempted);
        setAddError(null);
        setAddFieldErrors({});
        setAddOpen(true);
        navigate('/stock-in', { replace: true, state: null });
    }, [location.state?.reopenReceiveModal, navigate]);

    // Merge the ghost hints into any field left blank, so the preview values
    // are used on submit even though they were only placeholders. Anything the
    // admin typed always wins.
    function mergeSuggestions() {
        return {
            ...addForm,
            sku: addForm.sku || suggestions.sku || '',
            category: addForm.category || '',
        };
    }

    function resolveListedCategory(candidate) {
        const raw = String(candidate ?? '').trim();
        if (!raw || categoriesList.length === 0) {
            return '';
        }
        return dropdownCategories.find((c) => c.toLowerCase() === raw.toLowerCase()) ?? '';
    }

    // Fill ONE field from its hint (Tab inside that field). Never overwrites
    // something the admin already typed.
    function acceptSuggestion(field) {
        const value = field === 'category'
            ? resolveListedCategory(suggestions[field])
            : suggestions[field];
        if (value == null || value === '') {
            return;
        }

        setAddForm((current) => {
            if (String(current[field] ?? '').trim() !== '') {
                return current;
            }
            return { ...current, [field]: value };
        });
    }

    // Tab on the product-name field commits the SKU hint only; category stays
    // manual so the dropdown never auto-selects without user choice.
    function acceptAllSuggestions() {
        setAddForm((current) => ({
            ...current,
            sku: current.sku || suggestions.sku || '',
        }));
    }

    // Tab-to-accept: fills the hint and lets focus move on naturally. Typed
    // values are never overwritten.
    function handleSuggestionTab(field) {
        return (event) => {
            if (event.key !== 'Tab' || event.shiftKey) {
                return;
            }
            if (field !== 'sku' && field !== 'category' && field !== 'po_number') {
                return;
            }
            if (String(addForm[field] ?? '').trim() !== '' || !suggestions[field]) {
                return;
            }
            acceptSuggestion(field);
        };
    }

    function handleNameTab(event) {
        if (event.key !== 'Tab' || event.shiftKey) {
            return;
        }
        if (!suggestions.sku && !suggestions.category) {
            return;
        }
        acceptAllSuggestions();
    }

    async function handleClearActivity() {
        setClearing(true);
        setClearError(null);

        try {
            const response = await del('/api/activity/recent?actions=stock_received,stock_adjusted,product_deactivated,product_reactivated');

            setClearConfirm(false);
            setActivity([]);
            clearConnectedNav('productAdded');
            setActivityPage(1);
            setToast(response?.message ?? 'Activity list cleared.');
            await refresh();
        } catch (err) {
            setClearError(validationMessages(err)[0] ?? err.message ?? 'Could not clear the activity list.');
        } finally {
            setClearing(false);
        }
    }

    async function handleSeedProducts(indices) {
        if (seeding) return;
        setSeeding(true);
        setSeedError(null);

        try {
            const response = await post('/api/inventory/seed', { indices });
            setSeedModalOpen(false);
            setToast(response?.message ?? 'Sample products added.');
            notifyConnectedNav('productAdded', response?.created ?? indices.length);
            if (Number(response?.created_categories) > 0) {
                notifyConnectedNav('categoriesSynced', Number(response.created_categories));
            }
            if (Number(response?.created_suppliers) > 0) {
                notifyConnectedNav('suppliersSynced', Number(response.created_suppliers));
            }
            await refresh();
        } catch (err) {
            setSeedError(validationMessages(err)[0] ?? err.message ?? 'Could not add the sample products.');
        } finally {
            setSeeding(false);
        }
    }

    async function handleDeleteAllConfirm() {
        if (deletingAll) return;
        setDeletingAll(true);
        setDeleteAllError(null);

        try {
            const response = await del('/api/inventory');
            setDeleteAllConfirm(false);
            const deleted = Number(response?.deleted) || 0;
            clearConnectedNav('productAdded');
            if (deleted > 0) {
                notifyConnectedNav('productAdded', -deleted, '/stock-in');
            }
            setToast(response?.message ?? 'All products deleted.');
            await refresh();
        } catch (err) {
            setDeleteAllError(validationMessages(err)[0] ?? err.message ?? 'Could not delete products.');
        } finally {
            setDeletingAll(false);
        }
    }

    function stockInToast(response) {
        const name = response.product?.name ?? response.stock_in?.product_name;
        const {
            stock_before: before,
            stock_after: after,
            piece_delta: added,
            defect_quantity: defectQty = 0,
            reference_id: referenceId,
        } = response.stock_in ?? {};
        const refSuffix = referenceId ? ` [Ref: ${referenceId}]` : '';

        if (Number(defectQty) > 0) {
            if (Number(added) > 0) {
                return `${name}: +${added} active stock (${before} to ${after}), ${defectQty} sorted to Defect Items${refSuffix}`;
            }
            return `${name}: ${defectQty} defective item(s) sorted directly to Defect Items${refSuffix}`;
        }

        return `${response.message} — ${name}: ${before} to ${after} (+${added} pcs)${refSuffix}`;
    }

    async function handleReceive(event) {
        event.preventDefault();
        setReceiveSubmitting(true);
        setReceiveError(null);
        setReceiveFieldErrors({});

        try {
            const baseName = String(receiveForm.product_name ?? '').trim();
            const specDigits = String(receiveForm.spec_value ?? '').replace(/[^0-9/ ]/g, '').replace(/\s+/g, ' ').trim();
            const unitMeta = RECEIVING_UNIT_OPTIONS.find((opt) => opt.value === receiveForm.unit_choice);
            const resolvedUnit = receiveForm.unit_choice === 'other'
                ? (String(receiveForm.unit_other ?? '').trim() || null)
                : (receiveForm.unit_choice || null);
            const unitSuffix = receiveForm.unit_choice === 'other'
                ? String(receiveForm.unit_other ?? '').trim()
                : (unitMeta?.suffix ?? '');
            const specSuffix = specDigits
                ? (unitSuffix === 'AWG'
                    ? `${specDigits} ${unitSuffix}`
                    : `${specDigits}${unitSuffix}`)
                : '';
            const fullProductName = specSuffix && !baseName.toLowerCase().endsWith(specSuffix.toLowerCase())
                ? `${baseName} ${specSuffix}`
                : baseName;

            const response = await put('/api/inventory/update', {
                id: Number(receiveForm.product_id),
                name: fullProductName,
                sku: receiveForm.sku.trim(),
                category: receiveForm.category || null,
                price: Number(receiveForm.price ?? 0),
                current_stock: Number(receiveForm.current_stock ?? 0),
                reorder_threshold: Number(receiveForm.reorder_threshold ?? 0),
                receiving_unit: resolvedUnit,
                supplier_id: receiveForm.supplier_id ? Number(receiveForm.supplier_id) : null,
            });

            setToast(response?.message ?? 'Stock details updated successfully.');
            setReceiveOpen(false);
            await refresh();
        } catch (err) {
            const fieldMap = {};
            const rawErrors = err.payload?.errors ?? {};
            Object.entries(rawErrors).forEach(([k, v]) => {
                const msg = Array.isArray(v) ? v[0] : v;
                if (msg) fieldMap[k] = String(msg);
            });
            if (!fieldMap.sku && /sku/i.test(err.message ?? '')) {
                fieldMap.sku = err.message;
            }
            setReceiveFieldErrors(fieldMap);
            setReceiveError(Object.keys(fieldMap).length === 0 ? (validationMessages(err)[0] ?? err.message) : null);
        } finally {
            setReceiveSubmitting(false);
        }
    }

    async function handleAddStock(event) {
        event.preventDefault();
        setAddStockSubmitting(true);
        setAddStockError(null);
        setAddStockFieldErrors([]);

        const totalQty = Number(addStockForm.quantity_received);
        const defectQty = addStockForm.defect_quantity !== '' ? Number(addStockForm.defect_quantity) : 0;
        if (!Number.isInteger(defectQty) || defectQty < 0 || defectQty > totalQty) {
            setAddStockError('Defect quantity must be between 0 and the quantity received.');
            setAddStockSubmitting(false);
            return;
        }

        try {
            const resolvedNote = addStockForm.note_type === 'other'
                ? (addStockForm.note.trim() || null)
                : (addStockForm.note_type || null);

            const response = await post('/api/inventory/stock-in', {
                product_id: addStockForm.product_id || null,
                supplier_id: addStockForm.supplier_id || null,
                po_number: addStockForm.po_number?.trim() || null,
                quantity_received: totalQty,
                defect_quantity: defectQty,
                unit_of_measure: addStockForm.unit_of_measure || null,
                note: resolvedNote,
            });

            setToast(stockInToast(response));
            setAddStockOpen(false);
            notifyConnectedNav('stockReceived', 1);
            if (defectQty > 0 && totalQty === defectQty) {
                setStockTab('defect');
                setActiveStat(null);
                setPage(1);
            }
            await refresh();
        } catch (err) {
            setAddStockError(err.message);
            setAddStockFieldErrors(validationMessages(err));
        } finally {
            setAddStockSubmitting(false);
        }
    }

    async function handleResolveDefectivePo(event) {
        event.preventDefault();
        if (!resolvePo) return;
        const trimmedNote = resolveNote.trim();
        if (!trimmedNote) {
            setResolvePoError('Please enter a resolution note before resolving this defective PO.');
            return;
        }
        setResolvePoError(null);
        setResolvingPo(true);
        try {
            const response = await post(`/api/inventory/defective-pos/${resolvePo.id}/resolve`, {
                status: resolveStatus,
                resolution_note: trimmedNote,
            });
            setToast(response?.message ?? 'Defective PO resolved.');
            setResolvePo(null);
            setResolveNote('');
            await refresh();
        } catch (err) {
            setResolvePoError(validationMessages(err)[0] ?? err.message ?? 'Could not resolve defective PO.');
        } finally {
            setResolvingPo(false);
        }
    }

    async function handleAdjust(event) {
        event.preventDefault();
        if (!adjustProduct) return;
        const parsedQty = Number(adjustForm.delta);
        if (!Number.isInteger(parsedQty) || parsedQty <= 0) {
            setAdjustError('Deduct quantity must be a positive whole number (e.g. 1, 2).');
            return;
        }
        setAdjustSaving(true);
        setAdjustError(null);

        try {
            const response = await post('/api/inventory/adjust', {
                product_id: adjustProduct.id,
                delta: parsedQty,
                reason: adjustForm.reason,
                reason_note: adjustForm.reason_note || null,
            });

            setToast(`${response.message}: ${response.adjustment.stock_before} to ${response.adjustment.stock_after}.`);
            const adjustedDelta = Number(response.adjustment?.delta ?? adjustForm.delta);
            if (adjustedDelta < 0) {
                notifyConnectedNav('productDeactivated', adjustedDelta);
            } else if (adjustedDelta > 0) {
                notifyConnectedNav('productReactivated', adjustedDelta);
            }
            setAdjustProduct(null);
            await refresh();
        } catch (err) {
            setAdjustError(validationMessages(err)[0] ?? err.message ?? 'Could not adjust stock.');
        } finally {
            setAdjustSaving(false);
        }
    }

    async function handleDeactivate(event) {
        event?.preventDefault();
        if (!deactivateProduct) return;
        setDeactivateSaving(true);
        setDeactivateError(null);

        try {
            const response = await del(`/api/inventory/${deactivateProduct.id}`);
            setToast(response?.message ?? 'Product deactivated.');
            setDeactivateProduct(null);
            notifyConnectedNav('productDeactivated', -1);
            await refresh();
        } catch (err) {
            setDeactivateError(validationMessages(err)[0] ?? err.message ?? 'Could not deactivate product.');
        } finally {
            setDeactivateSaving(false);
        }
    }

    async function handleReactivate(event) {
        event?.preventDefault();
        if (!reactivateProduct) return;
        setReactivateSaving(true);
        setReactivateError(null);

        try {
            const response = await del(`/api/inventory/${reactivateProduct.id}?reactivate=1`);
            setToast(response?.message ?? 'Product reactivated.');
            setReactivateProduct(null);
            notifyConnectedNav('productReactivated', 1);
            await refresh();
        } catch (err) {
            setReactivateError(validationMessages(err)[0] ?? err.message ?? 'Could not activate product.');
        } finally {
            setReactivateSaving(false);
        }
    }

    async function handleAdd(event) {
        event.preventDefault();
        setAddSubmitting(true);
        setAddError(null);
        setAddFieldErrors({});

        try {
            const merged = mergeSuggestions();
            setAddAttempted(true);

            const baseName = String(merged.name ?? '').trim();
            if (!matchedExistingProduct) {
                const localHw = checkLocalHardware(baseName, products);
                if (hardwareError || localHw.status === 'invalid') {
                    const msg = hardwareError
                        || localHw.message
                        || 'Invalid product name.';
                    setHardwareError(msg);
                    setAddFieldErrors({ new_product_name: msg });
                    setAddSubmitting(false);
                    return;
                }
            }

            if (suppliers.length === 0 || !merged.supplier_id || categoriesList.length === 0 || !String(merged.category ?? '').trim()) {
                setAddSubmitting(false);
                return;
            }

            const totalQty = Number(merged.quantity_received);
            const defectQty = merged.defect_quantity !== '' ? Number(merged.defect_quantity) : 0;
            if (!Number.isInteger(defectQty) || defectQty < 0 || defectQty > totalQty) {
                setAddFieldErrors({ defect_quantity: 'Defect quantity cannot exceed quantity received.' });
                setAddSubmitting(false);
                return;
            }

            const resolvedUnit = merged.unit_choice === 'other'
                ? (merged.unit_other.trim() || 'piece')
                : (merged.unit_choice || 'piece');
            const fullProductName = composeFullProductName(
                merged.name,
                merged.spec_value,
                merged.unit_choice,
                merged.unit_other,
            );

            const payload = matchedExistingProduct
                ? {
                    product_id: matchedExistingProduct.id,
                    supplier_id: merged.supplier_id || null,
                    po_number: merged.po_number?.trim() || null,
                    unit_of_measure: resolvedUnit,
                    quantity_received: totalQty,
                    defect_quantity: defectQty,
                    reorder_threshold: merged.reorder_threshold !== '' ? Number(merged.reorder_threshold) : undefined,
                    note: merged.note_type === 'others' ? (merged.note || null) : 'Received',
                }
                : {
                    new_product_name: fullProductName,
                    restock_if_exists: true,
                    custom_sku: merged.sku || null,
                    custom_category: merged.category || null,
                    unit_of_measure: resolvedUnit,
                    supplier_id: merged.supplier_id || null,
                    po_number: merged.po_number?.trim() || null,
                    quantity_received: totalQty,
                    defect_quantity: defectQty,
                    reorder_threshold: merged.reorder_threshold !== '' ? Number(merged.reorder_threshold) : 0,
                    note: merged.note_type === 'others' ? (merged.note || null) : 'Received',
                };

            const response = await post('/api/inventory/stock-in', payload);

            clearTimeout(suggestTimer.current);
            setToast(stockInToast(response));
            setAddOpen(false);
            rotatePlaceholderSample(placeholderSample.name, [fullProductName]);
            setAddForm(EMPTY_ADD_FORM);
            setSelectedExistingId(null);
            setNameDropdownOpen(false);
            setHardwareError(null);
            setSuggestions({});
            setSuggesting(false);
            lastSuggestedName.current = '';
            currentNameRef.current = '';
            notifyConnectedNav(matchedExistingProduct ? 'stockReceived' : 'stockReceivedNew', 1);

            // Immediately merge the newly created/updated product (and defect clone
            // if any) into local state so the table, stat cards, and capacity meter
            // update with 0ms delay instead of waiting for the full background refresh.
            const returnedRows = [response?.product, response?.defect_product].filter((p) => p && p.id != null);
            let addedCount = 0;
            if (returnedRows.length > 0) {
                const supplierObj = suppliers.find((s) => String(s.id) === String(merged.supplier_id)) || null;
                const existingIds = new Set(products.map((p) => p.id));
                returnedRows.forEach((row) => {
                    if (!existingIds.has(row.id)) addedCount += 1;
                });
                setProducts((prev) => {
                    const byId = new Map(prev.map((p) => [p.id, p]));
                    const fresh = [];
                    returnedRows.forEach((row) => {
                        const enriched = {
                            ...row,
                            supplier: row.supplier ?? (supplierObj ? { id: supplierObj.id, name: supplierObj.name } : null),
                            supplier_name: row.supplier_name ?? supplierObj?.name ?? '',
                            last_po_number: row.last_po_number ?? response?.stock_in?.po_number ?? (merged.po_number?.trim() || null),
                        };
                        if (byId.has(row.id)) {
                            byId.set(row.id, { ...byId.get(row.id), ...enriched });
                        } else {
                            fresh.push(enriched);
                        }
                    });
                    return [...fresh, ...Array.from(byId.values())];
                });
            }

            if (defectQty > 0 && totalQty === defectQty) {
                setStockTab('defect');
                setActiveStat(null);
                setPage(1);
            }
            if (!matchedExistingProduct || addedCount > 0) {
                const nextCount = products.length + (addedCount > 0 ? addedCount : 1);
                const lvl = getCapacityLevel(nextCount);
                if (lvl === 'full') {
                    setCapacityCleanupOpen(true);
                } else if (lvl === 'notice' || lvl === 'warning') {
                    setCapacityPrompt({ level: lvl, count: nextCount });
                }
            }
            // Refresh the table in the background so Recent Activity / Defective POs
            // stay in sync, and only prefetch the AI price hint AFTER refresh finishes.
            const newProdId = !matchedExistingProduct ? response?.product?.id : null;
            const newProdName = response?.product?.name || fullProductName;
            const newProdUnit = response?.product?.receiving_unit || resolvedUnit || 'piece';
            refresh().finally(() => {
                if (newProdId) {
                    window.setTimeout(() => {
                        prefetchPriceHint(newProdId, newProdName, newProdUnit);
                    }, 300);
                }
            });
        } catch (err) {
            if (isCapacityLimitError(err)) {
                setAddOpen(false);
                setCapacityCleanupOpen(true);
                return;
            }
            const fieldMap = {};
            const rawErrors = err.payload?.errors ?? {};
            Object.entries(rawErrors).forEach(([k, v]) => {
                const msg = Array.isArray(v) ? v[0] : v;
                if (msg) fieldMap[k] = String(msg);
            });
            if (!fieldMap.custom_sku && /sku/i.test(err.message ?? '')) {
                fieldMap.custom_sku = err.message;
            }
            if (!fieldMap.new_product_name && /product with this name|hardware/i.test(err.message ?? '')) {
                fieldMap.new_product_name = err.message;
            }
            if (fieldMap.new_product_name && /hardware/i.test(fieldMap.new_product_name)) {
                setHardwareError(fieldMap.new_product_name);
            }
            setAddFieldErrors(fieldMap);
            setAddError(Object.keys(fieldMap).length === 0 ? (validationMessages(err)[0] ?? err.message) : null);
        } finally {
            setAddSubmitting(false);
        }
    }

    const receiveInput = (name, props = {}) => ({
        value: receiveForm[name],
        onChange: (event) => setReceiveField(name, event.target.value),
        ...props,
    });

    const addInput = (name, props = {}) => ({
        value: addForm[name],
        onChange: (event) => setAddForm((current) => ({ ...current, [name]: event.target.value })),
        ...props,
    });

    return (
        <div className="page">
            {/* Permanent header region (matches the Products page): the hero
                stays put while the body loads, and carries its own load bar. */}
            <section className="page-hero">
                <header className="page-head">
                    <div>
                        <h2>Stock Inventory</h2>
                        <p>Receive deliveries and update stock levels.</p>
                    </div>
                </header>
            </section>

            {toast && <Toast tone="success" onClose={() => setToast(null)}>{toast}</Toast>}

            {loading && (
                /* Loading phase: the hero above stays put (its loadbar is the
                   progress UI) while these sections paint skeletons mirroring
                   the real page — no spinners anywhere. */
                <div className="page-loading-phase" aria-busy="true" aria-live="polite">
                    <div className="stat-grid">
                        {[0, 1, 2, 3].map((i) => (
                            <article key={i} className="card stat skeleton-card">
                                <span className="skeleton skeleton-sm" />
                                <span className="skeleton skeleton-lg" />
                                <span className="skeleton skeleton-line skeleton-sm" />
                            </article>
                        ))}
                    </div>

                    {/* Receive New Stock panel */}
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

                    {/* Inner tabs skeleton */}
                    <section className="card padded tabs-card">
                        <div className="mode-tabs" aria-hidden="true">
                            {STOCK_TABS.map((tab) => (
                                <span key={tab.key} className="skeleton" style={{ width: 92, height: 32, borderRadius: 8 }} />
                            ))}
                        </div>
                    </section>

                    {/* Stock Receiving table + pagination */}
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
                                            <th key={i}>
                                                <span className="skeleton skeleton-line skeleton-sm" style={{ width: '70%' }} />
                                            </th>
                                        ))}
                                    </tr>
                                </thead>
                                <tbody>
                                    {[0, 1, 2, 3, 4, 5].map((r) => (
                                        <tr key={r}>
                                            {[0, 1, 2, 3, 4, 5, 6].map((c) => (
                                                <td key={c}>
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

                    {/* Recent Activity List + pagination */}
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
            )}

            {!loading && (
                <>
                {stats && (
                    <div className="stat-grid" ref={statGridRef}>
                        <button
                            type="button"
                            className={`card stat stat-clickable${activeStat === 'products' ? ' is-active' : ''}`}
                            onClick={() => {
                                setActiveStat('products');
                                setStockTab('all');
                                clearFilters();
                                setPage(1);
                                if (location.search) navigate('/stock-in', { replace: true });
                                stockTableRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' });
                            }}
                        >
                            <span>Overall stocks</span>
                            <strong>{products.length}</strong>
                            <small className="stat-hint">All stock items across every status.</small>
                        </button>
                        <button
                            type="button"
                            className={`card stat stat-clickable${activeStat === 'low' ? ' is-active' : ''}`}
                            onClick={() => {
                                const next = stockTab === 'low' ? 'receive' : 'low';
                                setActiveStat(next === 'low' ? 'low' : null);
                                setStockTab(next);
                                clearFilters();
                                setPage(1);
                                if (location.search) navigate('/stock-in', { replace: true });
                                stockTableRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' });
                            }}
                        >
                            <span>Low stock</span>
                            <strong className={stats.low_stock_count > 0 ? 'text-warn' : ''}>{stats.low_stock_count}</strong>
                            <small className="stat-hint">At or below reorder threshold.</small>
                        </button>
                        <button
                            type="button"
                            className={`card stat stat-clickable${activeStat === 'out' ? ' is-active' : ''}`}
                            onClick={() => {
                                const next = stockTab === 'out' ? 'receive' : 'out';
                                setActiveStat(next === 'out' ? 'out' : null);
                                setStockTab(next);
                                clearFilters();
                                setPage(1);
                                if (location.search) navigate('/stock-in', { replace: true });
                                stockTableRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' });
                            }}
                        >
                            <span>Critical stock</span>
                            <strong className={stats.critical_stock_count > 0 ? 'text-danger' : ''}>{stats.critical_stock_count ?? 0}</strong>
                            <small className="stat-hint">Out of stock or zero on hand.</small>
                        </button>
                        <button
                            type="button"
                            className="card stat stat-clickable"
                            onClick={() => navigate('/suppliers')}
                        >
                            <span>Suppliers</span>
                            <strong>{stats.supplier_count}</strong>
                            <small className="stat-hint">Active suppliers.</small>
                        </button>
                    </div>
                )}

                {/* New-product entry point: the button opens the create + first
                    stock-in form in its own modal (mirrors the Products page). */}
                <section className="card panel panel-add">
                    <div className="panel-head">
                        <div>
                            <h3>Receive New Stock</h3>
                            <p className="muted">Create a catalogue entry and record its first received stock.</p>
                        </div>
                        <button type="button" className="btn btn-primary" onClick={openAdd}>
                            Receive New Stock
                        </button>
                    </div>
                </section>

                <section className="card padded">
                    <div className="filter-head">
                        <div>
                            <h3>Search & Filter Options</h3>
                            <p className="muted">Narrow products by name, SKU, category, unit or stock status.</p>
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
                                    onChange={(event) => setSearch(event.target.value)}
                                />
                            </label>
                            <label className="field">
                                <span>Category</span>
                                <select className="input" value={categoryFilter} onChange={(event) => setCategoryFilter(event.target.value)}>
                                    <option value="">All categories</option>
                                    {categories.map((category) => (
                                        <option key={category} value={category}>{category}</option>
                                    ))}
                                </select>
                            </label>
                            <label className="field">
                                <span>Unit</span>
                                <select className="input" value={unitFilter} onChange={(event) => setUnitFilter(event.target.value)}>
                                    <option value="">All units</option>
                                    {unitOptions.map((unit) => (
                                        <option key={unit} value={unit}>{unit}</option>
                                    ))}
                                </select>
                            </label>
                            <label className="field">
                                <span>Stock status</span>
                                <select className="input" value={levelFilter} onChange={(event) => setLevelFilter(event.target.value)}>
                                    <option value="">All statuses</option>
                                    <option value="in">In stock</option>
                                    <option value="low">Low stock</option>
                                    <option value="out">Critical / out of stock</option>
                                    <option value="defect">Defect items</option>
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

                <section className="card padded tabs-card">
                    <div className="mode-tabs" role="tablist">
                        {STOCK_TABS.map((tab) => (
                            <button
                                key={tab.key}
                                type="button"
                                role="tab"
                                aria-selected={stockTab === tab.key}
                                className={`mode-tab${stockTab === tab.key ? ' is-active' : ''}`}
                                onClick={() => {
                                    setStockTab(tab.key);
                                    setActiveStat(tab.key === 'low' || tab.key === 'out' ? tab.key : null);
                                    setPage(1);
                                    if (location.search) navigate('/stock-in', { replace: true });
                                }}
                            >
                                {tab.label}
                            </button>
                        ))}
                    </div>
                </section>

                {/* One row per catalogue product (mirrors the products/receiving
                    data): the Receive action opens the stock-in modal with the
                    product pre-selected. */}
                <section className="card padded" ref={stockTableRef}>
                    <div className="filter-head">
                        <div>
                            <h3>{activeTabMeta.title}</h3>
                            <p className="muted">{activeTabMeta.description}</p>
                        </div>
                        <CapacityMenuButton
                            label="Receive Stock"
                            count={products.length}
                            onOpenCleanup={() => setCapacityCleanupOpen(true)}
                        />
                        <div className="activity-options" ref={stockOptionsRef}>
                            <button
                                type="button"
                                className="icon-btn is-outlined"
                                onClick={() => setStockOptionsOpen((open) => !open)}
                                aria-haspopup="menu"
                                aria-expanded={stockOptionsOpen}
                                aria-label="Stock receiving options"
                            >
                                <svg viewBox="0 0 24 24" width="16" height="16" fill="currentColor" stroke="none" aria-hidden="true">
                                    <circle cx="12" cy="5" r="1.7" />
                                    <circle cx="12" cy="12" r="1.7" />
                                    <circle cx="12" cy="19" r="1.7" />
                                </svg>
                            </button>
                            {stockOptionsOpen && (
                                <div className="activity-options-panel" role="menu" aria-label="Stock receiving options">
                                    <DevOnly>
                                    <button
                                        type="button"
                                        className="activity-options-item"
                                        role="menuitem"
                                        disabled={seeding || deletingAll}
                                        onClick={() => {
                                            setStockOptionsOpen(false);
                                            setSeedError(null);
                                            setSeedModalOpen(true);
                                        }}
                                    >
                                        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                                            <path d="M21 8a2 2 0 0 0-1-1.73l-7-4a2 2 0 0 0-2 0l-7 4A2 2 0 0 0 3 8v8a2 2 0 0 0 1 1.73l7 4a2 2 0 0 0 2 0l7-4A2 2 0 0 0 21 16Z" />
                                            <path d="m3.3 7 8.7 5 8.7-5" />
                                            <path d="M12 22V12" />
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
                                            setStockOptionsOpen(false);

                                            if (products.length === 0) {
                                                setEmptyNotice({
                                                    title: 'No products to delete',
                                                    description: 'The stock list is already empty. Receive a new product first.',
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
                                        <span>Delete all products</span>
                                    </button>
                                </div>
                            )}
                        </div>
                    </div>
                    {stockTab === 'defective_pos' ? (
                        <div className="table-shell">
                            <div className="table-wrap">
                                <table className="table">
                                    <thead>
                                        <tr>
                                            <th>PO Number</th>
                                            <th>Product</th>
                                            <th>Supplier</th>
                                            <th>Defect Qty</th>
                                            <th>Status</th>
                                            <th>Date</th>
                                            <th>Actions</th>
                                        </tr>
                                    </thead>
                                    <tbody>
                                        {defectivePos.map((po) => {
                                            const statusPill = po.status === 'pending_return'
                                                ? { label: 'Pending Return', cls: 'pill-warn' }
                                                : po.status === 'replaced'
                                                    ? { label: 'Replaced', cls: 'pill-ok' }
                                                    : po.status === 'returned_to_supplier'
                                                        ? { label: 'Returned', cls: 'pill-info' }
                                                        : { label: 'Written Off', cls: 'pill-neutral' };
                                            return (
                                                <tr key={po.id}>
                                                    <td><strong>{po.po_number}</strong></td>
                                                    <td>
                                                        <div><strong>{po.product_name}</strong></div>
                                                        <small className="muted">{po.product_sku}</small>
                                                    </td>
                                                    <td>{po.supplier_name}</td>
                                                    <td><strong>{po.defect_quantity}</strong> pcs</td>
                                                    <td><span className={`pill ${statusPill.cls}`}>{statusPill.label}</span></td>
                                                    <td className="txn-date">{po.created_at}</td>
                                                    <td className="actions-cell">
                                                        {po.status === 'pending_return' ? (
                                                            <button
                                                                type="button"
                                                                className="btn btn-primary btn-sm"
                                                                onClick={() => {
                                                                    setResolvePo(po);
                                                                    setResolveStatus('replaced');
                                                                    setResolveNote('');
                                                                    setResolvePoError(null);
                                                                }}
                                                            >
                                                                Resolve
                                                            </button>
                                                        ) : (
                                                            <span className="muted" style={{ fontSize: '12px' }}>
                                                                {po.resolved_by ? `By ${po.resolved_by}` : 'Resolved'}
                                                            </span>
                                                        )}
                                                    </td>
                                                </tr>
                                            );
                                        })}
                                    </tbody>
                                </table>
                                {defectivePos.length === 0 && (
                                    <div className="table-empty table-empty-solid">
                                        <p className="table-empty-title">{activeTabMeta.emptyTitle}</p>
                                        <p className="table-empty-sub">{activeTabMeta.emptySub}</p>
                                    </div>
                                )}
                            </div>
                        </div>
                    ) : (
                        <>
                            <div className="table-shell">
                                <div className="table-wrap">
                            <table className="table">
                                <thead>
                                    <tr>
                                        <th
                                            className="sort-header"
                                            onClick={() => toggleSort('name')}
                                        >
                                            Product
                                            <span className={`sort-indicator${sortBy === 'name' ? ' is-active' : ''}`} aria-hidden="true">
                                                {sortBy === 'name' && sortDir === 'desc' ? '▼' : '▲'}
                                            </span>
                                        </th>
                                        <th
                                            className="sort-header"
                                            onClick={() => toggleSort('last_supplier_name')}
                                        >
                                            Supplier
                                            <span className={`sort-indicator${sortBy === 'last_supplier_name' ? ' is-active' : ''}`} aria-hidden="true">
                                                {sortBy === 'last_supplier_name' && sortDir === 'desc' ? '▼' : '▲'}
                                            </span>
                                        </th>
                                        <th
                                            className="sort-header"
                                            onClick={() => toggleSort('category')}
                                        >
                                            Category
                                            <span className={`sort-indicator${sortBy === 'category' ? ' is-active' : ''}`} aria-hidden="true">
                                                {sortBy === 'category' && sortDir === 'desc' ? '▼' : '▲'}
                                            </span>
                                        </th>
                                        <th
                                            className="sort-header"
                                            onClick={() => toggleSort('current_stock')}
                                        >
                                            <span className="sort-header-inner">
                                                <span>Current<br />stock</span>
                                                <span className={`sort-indicator${sortBy === 'current_stock' ? ' is-active' : ''}`} aria-hidden="true">
                                                    {sortBy === 'current_stock' && sortDir === 'desc' ? '▼' : '▲'}
                                                </span>
                                            </span>
                                        </th>
                                        <th
                                            className="sort-header"
                                            onClick={() => toggleSort('reorder_threshold')}
                                        >
                                            <span className="sort-header-inner">
                                                <span>Reorder<br />at</span>
                                                <span className={`sort-indicator${sortBy === 'reorder_threshold' ? ' is-active' : ''}`} aria-hidden="true">
                                                    {sortBy === 'reorder_threshold' && sortDir === 'desc' ? '▼' : '▲'}
                                                </span>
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
                                        <th>Actions</th>
                                    </tr>
                                </thead>
                                <tbody>
                                    {pagedProducts.map((product) => (
                                        <tr
                                            key={product.id}
                                            data-product-id={product.id}
                                            className={`row-clickable${!product.is_active ? ' row-inactive' : ''}`}
                                            onClick={() => setViewingStock(product)}
                                        >
                                            <td>
                                                {highlight(product.name, search.trim())}
                                            </td>
                                            <td>
                                                {product.last_supplier_active === false ? (
                                                    <span>
                                                        {product.last_supplier_name ? `${product.last_supplier_name} ` : ''}
                                                        <span className="pill pill-muted">Inactive</span>
                                                    </span>
                                                ) : (product.last_supplier_name || '—')}
                                            </td>
                                            <td>{product.category ? highlight(product.category, search.trim()) : <span className="muted">—</span>}</td>
                                            <td>{product.current_stock}</td>
                                            <td>{product.reorder_threshold}</td>
                                            <td>
                                                {resolvePo && (
                <Modal
                    title={`Resolve ${resolvePo.po_number}`}
                    subtitle={`${resolvePo.product_name} — ${resolvePo.defect_quantity} defective pcs (${resolvePo.supplier_name})`}
                    loading={resolvingPo}
                    onClose={() => !resolvingPo && setResolvePo(null)}
                >
                    <form className="form" onSubmit={handleResolveDefectivePo}>
                        <label className="field">
                            <span className="field-label">Resolution action *</span>
                            <select
                                value={resolveStatus}
                                disabled={resolvingPo}
                                onChange={(e) => setResolveStatus(e.target.value)}
                            >
                                <option value="replaced">Replaced by Supplier (restock to active inventory)</option>
                                <option value="returned_to_supplier">Returned to Supplier (remove from defect stock)</option>
                                <option value="written_off">Written Off / Disposed (remove from defect stock)</option>
                            </select>
                        </label>
                        <label className="field">
                            <span className="field-label">Resolution note <span className="text-danger">*</span></span>
                            <input
                                type="text"
                                maxLength={255}
                                data-allow-special="true"
                                required
                                placeholder="e.g. Supplier replaced batch on Dec 9"
                                value={resolveNote}
                                disabled={resolvingPo}
                                onChange={(e) => {
                                    setResolveNote(e.target.value);
                                    setResolvePoError(null);
                                }}
                            />
                        </label>
                        {resolvePoError && (
                            <p className="text-danger" style={{ fontSize: '13px', margin: 0 }}>{resolvePoError}</p>
                        )}
                        <div className="modal-actions modal-actions-end">
                            <button type="button" className="btn btn-ghost" disabled={resolvingPo} onClick={() => setResolvePo(null)}>
                                Cancel
                            </button>
                            <button type="submit" className="btn btn-primary" disabled={resolvingPo}>
                                {resolvingPo ? 'Saving…' : 'Confirm Resolution'}
                            </button>
                        </div>
                    </form>
                </Modal>
            )}

            {(() => {
                                                    const st = stockStatusPill(product);
                                                    return st.label
                                                        ? <span className={`pill ${st.className}`}>{st.label}</span>
                                                        : <span className="muted">—</span>;
                                                })()}
                                            </td>
                                            <td
                                                className="actions-cell"
                                                onClick={(e) => e.stopPropagation()}
                                            >
                                                <Tooltip
                                                    label={product.is_defect ? 'Defect items cannot add stock' : 'Add stock'}
                                                    className="btn btn-ghost btn-sm action-icon-btn"
                                                    disabled={Boolean(product.is_defect)}
                                                    onClick={() => openAddStock(product)}
                                                >
                                                    <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                                                        <path d="M21 11V7a2 2 0 0 0-2-2H5a2 2 0 0 0-2 2v10a2 2 0 0 0 2 2h7" />
                                                        <path d="M3 9h18" />
                                                        <path d="M18 14v7" />
                                                        <path d="m15 18 3 3 3-3" />
                                                    </svg>
                                                </Tooltip>
                                                <Tooltip
                                                    label={product.is_defect ? 'Defect items cannot be adjusted' : 'Adjust stock'}
                                                    className="btn btn-ghost btn-sm action-icon-btn"
                                                    disabled={Boolean(product.is_defect)}
                                                    onClick={() => {
                                                        setAdjustProduct(product);
                                                        setAdjustForm({ delta: '', reason: 'damaged', reason_note: '' });
                                                        setAdjustError(null);
                                                        setAdjustError(null);
                                                    }}
                                                >
                                                    <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                                                        <line x1="21" x2="14" y1="4" y2="4" />
                                                        <line x1="10" x2="3" y1="4" y2="4" />
                                                        <line x1="21" x2="12" y1="12" y2="12" />
                                                        <line x1="8" x2="3" y1="12" y2="12" />
                                                        <line x1="21" x2="16" y1="20" y2="20" />
                                                        <line x1="12" x2="3" y1="20" y2="20" />
                                                        <line x1="14" x2="14" y1="2" y2="6" />
                                                        <line x1="8" x2="8" y1="10" y2="14" />
                                                        <line x1="16" x2="16" y1="18" y2="22" />
                                                    </svg>
                                                </Tooltip>
                                                <Tooltip
                                                    label={product.is_defect ? 'Defect items cannot be edited' : 'Edit stock'}
                                                    className="btn btn-ghost btn-sm action-icon-btn"
                                                    disabled={Boolean(product.is_defect)}
                                                    onClick={() => openReceive(product)}
                                                >
                                                    <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                                                        <path d="M12 20h9" />
                                                        <path d="M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4Z" />
                                                    </svg>
                                                </Tooltip>
                                                {product.is_active ? (
                                                    <Tooltip
                                                        label="Deactivate"
                                                        className="btn btn-ghost btn-sm btn-danger-text action-toggle action-icon-btn"
                                                        onClick={() => {
                                                            setDeactivateProduct(product);
                                                            setDeactivateError(null);
                                                        }}
                                                    >
                                                        <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                                                            <circle cx="12" cy="12" r="9" />
                                                            <path d="m5.6 5.6 12.8 12.8" />
                                                        </svg>
                                                    </Tooltip>
                                                ) : (
                                                    <Tooltip
                                                        label="Activate"
                                                        className="btn btn-ghost btn-sm btn-success-text action-toggle action-icon-btn"
                                                        onClick={() => {
                                                            setReactivateProduct(product);
                                                            setReactivateError(null);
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
                                    ))}
                                </tbody>
                            </table>

                            {filteredProducts.length === 0 && (
                                <div className="table-empty table-empty-solid">
                                    <span className="table-empty-icon" aria-hidden="true">
                                        <svg viewBox="0 0 24 24" width="24" height="24" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round">
                                            <circle cx="11" cy="11" r="8" />
                                            <path d="M21 21l-4.35-4.35" />
                                            <path d="M11 8v6M8 11h6" />
                                        </svg>
                                    </span>
                                    <p className="table-empty-title">
                                        {hasActiveFilters ? 'No results found' : activeTabMeta.emptyTitle}
                                    </p>
                                    <p className="table-empty-sub">
                                        {hasActiveFilters ? 'Try adjusting your search or filters.' : activeTabMeta.emptySub}
                                    </p>
                                </div>
                            )}
                        </div>
                    </div>

                    {filteredProducts.length > 0 && (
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
                            <span className="page-detail">{Math.min(safePage * PRODUCTS_PER_PAGE, filteredProducts.length)} of {filteredProducts.length}</span>
                        </div>
                    )}
                        </>
                    )}
                </section>

                <section className="card padded recent-activity">
                    <div className="filter-head">
                        <div>
                            <h3>Recent Activity List</h3>
                            <p className="muted">See the things you did recently.</p>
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
                                                    description: 'The activity list is already empty. Receive stock and its activity will show up here.',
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
                                    <path d="M12 3v13" />
                                    <path d="M8 12l4 4 4-4" />
                                    <path d="M3 17v2a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2v-2" />
                                </svg>
                            </span>
                            <p className="table-empty-title">No stock activity yet</p>
                            <p className="table-empty-sub">Receive stock and it will show up here.</p>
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

            {adjustProduct && (
                <Modal
                    title="Adjust stock"
                    titleIcon={(
                        <span className="modal-title-icon" aria-hidden="true">
                            <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                                <line x1="21" x2="14" y1="4" y2="4" />
                                <line x1="10" x2="3" y1="4" y2="4" />
                                <line x1="21" x2="12" y1="12" y2="12" />
                                <line x1="8" x2="3" y1="12" y2="12" />
                                <line x1="21" x2="16" y1="20" y2="20" />
                                <line x1="12" x2="3" y1="20" y2="20" />
                                <line x1="14" x2="14" y1="2" y2="6" />
                                <line x1="8" x2="8" y1="10" y2="14" />
                                <line x1="16" x2="16" y1="18" y2="22" />
                            </svg>
                        </span>
                    )}
                    noClose
                    className="modal-adjust"
                    onClose={() => setAdjustProduct(null)}
                >
                    <form className="form" onSubmit={confirmBefore({ tone: 'warning', title: 'Apply stock adjustment?', description: 'The on-hand count will change and be logged in the audit trail.', confirmLabel: 'Apply' }, handleAdjust)}>
                        {adjustError && <div className="alert alert-error">{adjustError}</div>}
                        <div className="field">
                            <span className="field-label">Product</span>
                            <div className="readonly-value readonly-static">{adjustProduct.name}</div>
                            {(() => {
                                const current = Number(adjustProduct.current_stock ?? 0);
                                const deduct = Number(adjustForm.delta || 0);
                                const after = current - deduct;
                                return (
                                    <span className="field-hint" style={{ color: after < 0 ? 'var(--danger, #b91c1c)' : undefined }}>
                                        Current stock: <strong>{current}</strong>
                                        {deduct > 0 && <> &rarr; After adjustment: <strong>{after}</strong>{after < 0 ? ' (exceeds current stock)' : ''}</>}
                                    </span>
                                );
                            })()}
                        </div>
                        <div className="field-row">
                            <label className="field">
                                <span className="field-label">
                                    Deduct quantity <span className="text-danger">*</span>
                                </span>
                                <input
                                    type="text"
                                    inputMode="numeric"
                                    data-numeric-only="true"
                                    className="input"
                                    required
                                    placeholder="e.g. 2"
                                    value={adjustForm.delta}
                                    onChange={(event) => {
                                        const digits = event.target.value.replace(/[^0-9]/g, '').replace(/^0+/, '');
                                        setAdjustForm((c) => ({
                                            ...c,
                                            delta: digits,
                                        }));
                                        setAdjustError(null);
                                    }}
                                />
                            </label>
                            <label className="field">
                                <span className="field-label">
                                    Reason <span className="text-danger">*</span>
                                </span>
                                <select
                                    className="input"
                                    value={adjustForm.reason}
                                    onChange={(event) => setAdjustForm((c) => ({ ...c, reason: event.target.value }))}
                                >
                                    {ADJUST_REASONS.map((reason) => (
                                        <option key={reason.value} value={reason.value}>{reason.label}</option>
                                    ))}
                                </select>
                            </label>
                        </div>
                        <label className="field">
                            <span className="field-label">
                                Note {(adjustForm.reason === 'correction' || adjustForm.reason === 'internal_transfer') && <span className="text-danger">*</span>}
                            </span>
                            <input
                                type="text"
                                maxLength={255}
                                required={adjustForm.reason === 'correction' || adjustForm.reason === 'internal_transfer'}
                                placeholder={adjustForm.reason === 'correction' || adjustForm.reason === 'internal_transfer'
                                    ? 'Required: explain reason for correction or transfer'
                                    : 'e.g. Dented items found in box'}
                                value={adjustForm.reason_note}
                                onChange={(event) => setAdjustForm((c) => ({ ...c, reason_note: event.target.value }))}
                            />
                        </label>

                        <div className="modal-actions modal-actions-center">
                            <button type="button" className="btn btn-ghost" onClick={() => setAdjustProduct(null)}>Cancel</button>
                            <button type="submit" className="btn btn-primary" disabled={adjustSaving}>
                                {adjustSaving ? 'Applying…' : 'Apply'}
                            </button>
                        </div>
                    </form>
                </Modal>
            )}

            {deactivateProduct && (
                <ConfirmDialog
                    tone="danger"
                    title={<>Deactivate <strong>{deactivateProduct.name}</strong>?</>}
                    description="This removes the product from the active catalogue. Its stock history and transactions are preserved, and the SKU stays reserved."
                    confirmLabel="Deactivate"
                    loadingLabel="Deactivating…"
                    loading={deactivateSaving}
                    error={deactivateError}
                    onConfirm={handleDeactivate}
                    onCancel={() => setDeactivateProduct(null)}
                />
            )}

            {reactivateProduct && (
                <ConfirmDialog
                    tone="info"
                    title={<>Activate <strong>{reactivateProduct.name}</strong>?</>}
                    description="This puts the product back into the active catalogue so it shows in the Product List and the POS catalog again."
                    confirmLabel="Activate"
                    loadingLabel="Activating…"
                    loading={reactivateSaving}
                    error={reactivateError}
                    onConfirm={handleReactivate}
                    onCancel={() => setReactivateProduct(null)}
                />
            )}

            {receiveOpen && (
                <Modal
                    title="Edit Stock"
                    titleIcon={(
                        <span className="modal-title-icon" aria-hidden="true">
                            <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                                <path d="M11 4H4a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2v-7" />
                                <path d="M18.5 2.5a2.121 2.121 0 0 1 3 3L12 15l-4 1 1-4 9.5-9.5Z" />
                            </svg>
                        </span>
                    )}
                    noClose
                    onClose={resetReceive}
                >
                    <form className="form" onSubmit={confirmBefore({ tone: 'warning', title: 'Save stock changes?', description: 'The stock details will be updated.', confirmLabel: 'Save changes' }, handleReceive)}>
                        <label className="field">
                            <span>Product name</span>
                            <input
                                className="input"
                                type="text"
                                required
                                value={receiveForm.product_name}
                                onChange={(event) => {
                                    const raw = event.target.value;
                                    if (raw.length > 40) {
                                        setEmptyNotice({
                                            tone: 'warning',
                                            title: 'Character limit reached',
                                            description: 'Product name can only be up to 40 characters.',
                                        });
                                    }
                                    setReceiveField('product_name', raw.slice(0, 40));
                                    setReceiveFieldErrors((prev) => ({ ...prev, name: undefined }));
                                }}
                            />
                        </label>

                        <label className="field">
                            <span>Product size</span>
                            <input
                                type="text"
                                inputMode="text"
                                className="input"
                                placeholder="e.g. 2 or 1 1/2"
                                value={receiveForm.spec_value ?? ''}
                                onChange={(event) => {
                                    const raw = event.target.value;
                                    if (/[^0-9/ ]/.test(raw)) {
                                        setEmptyNotice({
                                            tone: 'info',
                                            title: 'Invalid product size',
                                            description: 'Product size only allows numbers and fractions (e.g. 2, 1/2, 1 1/2).',
                                        });
                                    }
                                    const stripped = raw
                                        .replace(/[^0-9/ ]/g, '')
                                        .replace(/\s{2,}/g, ' ');
                                    if (stripped.length > 12) {
                                        setEmptyNotice({
                                            tone: 'warning',
                                            title: 'Character limit reached',
                                            description: 'Product size can only be up to 12 characters.',
                                        });
                                    }
                                    setReceiveField('spec_value', stripped.slice(0, 12));
                                }}
                            />
                        </label>

                        <label className="field">
                            <span>Receiving unit</span>
                            {receiveForm.unit_choice === 'other' ? (
                                <div className="unit-other-wrap">
                                    <input
                                        type="text"
                                        className="input"
                                        maxLength={20}
                                        placeholder="Specify unit…"
                                        value={receiveForm.unit_other ?? ''}
                                        onChange={(event) => setReceiveField('unit_other', event.target.value)}
                                    />
                                    <button
                                        type="button"
                                        className="unit-other-back"
                                        title="Choose from unit list"
                                        aria-label="Choose from unit list"
                                        onClick={() => setReceiveForm((c) => ({ ...c, unit_choice: 'piece', unit_other: '' }))}
                                    >
                                        <svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                                            <path d="m6 9 6 6 6-6" />
                                        </svg>
                                    </button>
                                </div>
                            ) : (
                                <select
                                    className="input input-compact"
                                    value={receiveForm.unit_choice ?? 'piece'}
                                    onChange={(event) => setReceiveField('unit_choice', event.target.value)}
                                >
                                    {RECEIVING_UNIT_OPTIONS.map((opt) => (
                                        <option key={opt.value} value={opt.value}>
                                            {opt.label}
                                        </option>
                                    ))}
                                    <option value="other">Other…</option>
                                </select>
                            )}
                        </label>

                        <div className="field">
                            <span>SKU code</span>
                            <div className="readonly-field mono">{receiveForm.sku || '—'}</div>
                        </div>

                        {receiveForm.dataset_code && (
                            <div className="field">
                                <span>Code (from dataset)</span>
                                <div className="readonly-field mono">{receiveForm.dataset_code}</div>
                            </div>
                        )}

                        <div className="field">
                            <span>Current stock</span>
                            <div className="readonly-field">{receiveForm.current_stock}</div>
                        </div>

                        <label className="field">
                            <span>Reorder threshold</span>
                            <input
                                className="input"
                                type="number"
                                min="0"
                                step="1"
                                required
                                value={receiveForm.reorder_threshold}
                                onChange={(event) => setReceiveField('reorder_threshold', event.target.value)}
                            />
                        </label>

                        <label className="field">
                            <span>Supplier</span>
                            <select className="input" disabled={suppliers.length === 0} {...receiveInput('supplier_id')}>
                                <option value="" disabled hidden>No supplier</option>
                                {suppliers.map((supplier) => (
                                    <option key={supplier.id} value={supplier.id}>
                                        {supplier.name}
                                    </option>
                                ))}
                            </select>
                        </label>

                        <label className="field">
                            <span>Category</span>
                            <select
                                className="input"
                                disabled={dropdownCategories.length === 0}
                                value={receiveForm.category}
                                onChange={(event) => setReceiveField('category', event.target.value)}
                            >
                                <option value="" disabled hidden>No category</option>
                                {dropdownCategories.map((cat) => (
                                    <option key={cat} value={cat}>
                                        {cat}
                                    </option>
                                ))}
                            </select>
                        </label>

                        <div className="modal-actions modal-actions-center">
                            <button type="button" className="btn btn-ghost" onClick={resetReceive}>Cancel</button>
                            <button type="submit" className="btn btn-primary" disabled={receiveSubmitting}>
                                {receiveSubmitting ? 'Saving…' : 'Save changes'}
                            </button>
                        </div>
                    </form>
                </Modal>
            )}

            {addStockOpen && (() => {
                const addTotal = Number(addStockForm.quantity_received);
                const hasValidTotal = addStockForm.quantity_received !== '' && Number.isFinite(addTotal) && addTotal > 0;

                return (
                    <Modal
                        title="Add Stock"
                        titleIcon={(
                            <span className="modal-title-icon" aria-hidden="true">
                                <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                                    <path d="M21 11V7a2 2 0 0 0-2-2H5a2 2 0 0 0-2 2v10a2 2 0 0 0 2 2h7" />
                                    <path d="M3 9h18" />
                                    <path d="M18 14v7" />
                                    <path d="m15 18 3 3 3-3" />
                                </svg>
                            </span>
                        )}
                        noClose
                        className="modal-adjust"
                        onClose={resetAddStock}
                    >
                        <form className="form" onSubmit={confirmBefore({ tone: 'info', title: 'Add this stock?', description: 'The quantity will be recorded as a delivery. Defective units go to Defect Items.', confirmLabel: 'Add stock' }, handleAddStock)}>
                            <div className="field">
                                <span className="field-label">Product</span>
                                <div className="readonly-field">{addStockForm.product_name}</div>
                            </div>
                            <div className="field-row">
                                <div className="field">
                                    <span className="field-label">Current stock</span>
                                    <div className="readonly-field">{addStockForm.current_stock}</div>
                                </div>
                                <label className="field">
                                    <span className="field-label">Quantity received <span className="text-danger">*</span></span>
                                    <input
                                        type="text"
                                        inputMode="numeric"
                                        className="input"
                                        required
                                        autoFocus
                                        placeholder="e.g. 10"
                                        value={addStockForm.quantity_received}
                                        onChange={(event) => {
                                            const raw = event.target.value;
                                            if (/[^0-9]/.test(raw)) {
                                                setEmptyNotice({
                                                    tone: 'info',
                                                    title: 'Numbers only',
                                                    description: 'Quantity received only allows whole numbers.',
                                                });
                                            }
                                            const digits = raw.replace(/[^0-9]/g, '');
                                            if (digits.length > 7) {
                                                setEmptyNotice({
                                                    tone: 'warning',
                                                    title: 'Digit limit reached',
                                                    description: 'Quantity received can only be up to 7 digits.',
                                                });
                                            }
                                            setAddStockForm((c) => ({ ...c, quantity_received: digits.slice(0, 7) }));
                                        }}
                                    />
                                </label>
                            </div>
                            <div className="field-row">
                                <label className="field">
                                    <span className="field-label">
                                        Defect quantity
                                        <InfoTip text="Defective items received in this batch. Good items go to active stock; defects sort into Defect Items." />
                                    </span>
                                    <input
                                        type="text"
                                        inputMode="numeric"
                                        className="input"
                                        placeholder="0"
                                        value={addStockForm.defect_quantity}
                                        onChange={(event) => {
                                            const raw = event.target.value;
                                            if (/[^0-9]/.test(raw)) {
                                                setEmptyNotice({
                                                    tone: 'info',
                                                    title: 'Numbers only',
                                                    description: 'Defect quantity only allows whole numbers.',
                                                });
                                            }
                                            const digits = raw.replace(/[^0-9]/g, '');
                                            if (digits.length > 7) {
                                                setEmptyNotice({
                                                    tone: 'warning',
                                                    title: 'Digit limit reached',
                                                    description: 'Defect quantity can only be up to 7 digits.',
                                                });
                                            }
                                            setAddStockForm((c) => ({ ...c, defect_quantity: digits.slice(0, 7) }));
                                        }}
                                    />
                                </label>
                                <div className="field">
                                    <span className="field-label label-with-tip">
                                        PO Number (optional)
                                        <InfoTip text="Purchase Order (PO) reference number from the supplier delivery receipt. Used to track incoming deliveries and link any defective units under Defective POs." />
                                    </span>
                                    <input
                                        type="text"
                                        className="input"
                                        maxLength={50}
                                        placeholder="e.g. PO-2026-001"
                                        value={addStockForm.po_number}
                                        onChange={(event) => setAddStockForm((c) => ({ ...c, po_number: event.target.value }))}
                                    />
                                </div>
                            </div>
                            <div className="field-row">
                                <div className="field">
                                    <span className="field-label">Note</span>
                                    {addStockForm.note_type === 'other' ? (
                                        <div style={{ position: 'relative', display: 'flex', alignItems: 'center' }}>
                                            <input
                                                type="text"
                                                className="input"
                                                style={{ paddingRight: 36 }}
                                                maxLength={255}
                                                placeholder="Delivery receipt, remarks…"
                                                autoFocus
                                                value={addStockForm.note}
                                                onChange={(event) => setAddStockForm((c) => ({ ...c, note: event.target.value }))}
                                            />
                                            <button
                                                type="button"
                                                onClick={() => setAddStockForm((c) => ({ ...c, note_type: '', note: '' }))}
                                                title="Back to note list"
                                                aria-label="Back to note list"
                                                style={{
                                                    position: 'absolute',
                                                    right: 4,
                                                    top: '50%',
                                                    transform: 'translateY(-50%)',
                                                    width: 28,
                                                    height: 28,
                                                    border: 'none',
                                                    background: 'transparent',
                                                    color: 'var(--muted)',
                                                    cursor: 'pointer',
                                                    display: 'inline-flex',
                                                    alignItems: 'center',
                                                    justifyContent: 'center',
                                                    borderRadius: 6,
                                                }}
                                            >
                                                <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round">
                                                    <polyline points="6 9 12 15 18 9" />
                                                </svg>
                                            </button>
                                        </div>
                                    ) : (
                                        <select
                                            className="input"
                                            value={addStockForm.note_type}
                                            onChange={(event) => setAddStockForm((c) => ({
                                                ...c,
                                                note_type: event.target.value,
                                                note: '',
                                            }))}
                                        >
                                            <option value="" disabled hidden>Select note</option>
                                            <option value="Received">Received</option>
                                            <option value="other">Other…</option>
                                        </select>
                                    )}
                                </div>
                            </div>

                            <div className="modal-actions modal-actions-center">
                                <button type="button" className="btn btn-ghost" onClick={resetAddStock}>Cancel</button>
                                <button type="submit" className="btn btn-primary" disabled={addStockSubmitting}>
                                    {addStockSubmitting ? 'Adding…' : 'Add stock'}
                                </button>
                            </div>
                        </form>
                    </Modal>
                );
            })()}

            {addOpen && (() => {
                const totalReceivedNum = Number(addForm.quantity_received);
                const hasQty = addForm.quantity_received !== '' && Number.isFinite(totalReceivedNum) && totalReceivedNum > 0;
                const catalogOptions = autocompleteOptions;

                return (
                    <Modal
                        title={(
                            <span className="activity-detail-title">
                                <span className="activity-detail-infoicon" aria-hidden="true">
                                    <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                                        <path d="M12 3v9" />
                                        <path d="m9 9 3 3 3-3" />
                                        <rect x="3" y="13" width="18" height="8" rx="2" />
                                    </svg>
                                </span>
                                Receive New Stock
                            </span>
                        )}
                        className="modal-receive-wide"
                        onClose={resetAdd}
                        noClose
                        loading={suggesting}
                    >
                        <form className="form" onSubmit={confirmBefore({ tone: 'info', title: 'Receive this stock?', description: 'The delivery will be recorded. Defective units go to Defect Items.', confirmLabel: 'Receive' }, handleAdd)}>
                            <div className="receive-modal-grid">
                                <div className="receive-modal-main">
                                    <div className="field-row field-row-full">
                                        <div className="field" ref={autocompleteWrapRef}>
                                            <span className="field-label">
                                                Product name
                                                <InfoTip text="Pick from existing products to add stock, or enter hardware equipment to auto-fill details. Non-hardware items are blocked." />
                                                <span className="text-danger">*</span>
                                            </span>
                                            <div className="product-autocomplete-wrap">
                                                <input
                                                    type="text"
                                                    className="input"
                                                    required
                                                    autoComplete="off"
                                                    placeholder={placeholderSample.name}
                                                    autoFocus
                                                    aria-expanded={nameDropdownOpen && addForm.name.trim().length > 0 && autocompleteOptions.length > 0}
                                                    aria-autocomplete="list"
                                                    value={addForm.name}
                                                    onFocus={() => {
                                                        if (addForm.name.trim().length > 0) {
                                                            setNameDropdownOpen(true);
                                                        }
                                                    }}
                                                    onKeyDown={(event) => {
                                                        if (event.key === 'Escape') {
                                                            if (nameDropdownOpen) {
                                                                event.stopPropagation();
                                                                setNameDropdownOpen(false);
                                                                setActiveSuggestIndex(-1);
                                                            }
                                                            return;
                                                        }
                                                        if (event.key === 'ArrowDown') {
                                                            if (addForm.name.trim().length === 0 || autocompleteOptions.length === 0) {
                                                                return;
                                                            }
                                                            event.preventDefault();
                                                            setNameDropdownOpen(true);
                                                            setActiveSuggestIndex((idx) => (idx + 1) % autocompleteOptions.length);
                                                            return;
                                                        }
                                                        if (event.key === 'ArrowUp') {
                                                            if (addForm.name.trim().length === 0 || autocompleteOptions.length === 0) {
                                                                return;
                                                            }
                                                            event.preventDefault();
                                                            setNameDropdownOpen(true);
                                                            setActiveSuggestIndex((idx) => (idx <= 0 ? autocompleteOptions.length - 1 : idx - 1));
                                                            return;
                                                        }
                                                        if (event.key === 'Enter' && nameDropdownOpen && activeSuggestIndex >= 0 && autocompleteOptions[activeSuggestIndex]) {
                                                            event.preventDefault();
                                                            applyAutocompleteChoice(autocompleteOptions[activeSuggestIndex]);
                                                            return;
                                                        }
                                                        if (event.key === 'Tab') {
                                                            setNameDropdownOpen(false);
                                                            setActiveSuggestIndex(-1);
                                                        }
                                                    }}
                                                    onChange={(event) => {
                                                        const raw = event.target.value;
                                                        if (raw.length > 40) {
                                                            setEmptyNotice({
                                                                tone: 'warning',
                                                                title: 'Character limit reached',
                                                                description: 'Product name can only be up to 40 characters.',
                                                            });
                                                        }
                                                        const nextName = raw.slice(0, 40);
                                                        const trimmedNext = nextName.trim();
                                                        const rule = matchUnitSuggestion(nextName);
                                                        const localHw = checkLocalHardware(nextName, products);
                                                        pickedSuggestionRef.current = '';
                                                        setSelectedExistingId(null);
                                                        unitTouchedRef.current = false;
                                                        sizeTouchedRef.current = false;
                                                        skuTouchedRef.current = false;
                                                        categoryTouchedRef.current = false;
                                                        supplierTouchedRef.current = false;
                                                        reorderTouchedRef.current = false;
                                                        setSuggestions({});
                                                        setAddFieldErrors({});
                                                        setNameDropdownOpen(trimmedNext.length > 0);
                                                        setActiveSuggestIndex(-1);
                                                        setShowAllUnits(false);
                                                        setShowAllCategories(false);

                                                        if (trimmedNext === '') {
                                                            setHardwareError(null);
                                                            setAddForm({
                                                                ...EMPTY_ADD_FORM,
                                                                name: nextName,
                                                            });
                                                            return;
                                                        }

                                                        if (localHw.status === 'invalid') {
                                                            setHardwareError(localHw.message);
                                                        } else {
                                                            setHardwareError(null);
                                                        }

                                                        setAddForm(() => {
                                                            const next = { ...EMPTY_ADD_FORM, name: nextName };
                                                            if (trimmedNext.length < 2 || localHw.status === 'invalid') {
                                                                return next;
                                                            }
                                                            if (rule) {
                                                                next.unit_choice = rule.defaultUnit;
                                                                const sampleDigits = String(rule.sizePlaceholder ?? '').replace(/^e\.g\.\s*/i, '').trim();
                                                                if (sampleDigits) next.spec_value = sampleDigits;
                                                            }
                                                            const localCat = resolveBestStoreCategory('', nextName, dropdownCategories);
                                                            if (localCat) {
                                                                next.category = localCat;
                                                            }
                                                            if (!skuTouchedRef.current) {
                                                                const uMeta = RECEIVING_UNIT_OPTIONS.find((opt) => opt.value === next.unit_choice);
                                                                const uSuffix = next.unit_choice === 'other'
                                                                    ? String(next.unit_other ?? '').trim()
                                                                    : (uMeta?.suffix ?? '');
                                                                next.sku = buildClientSku(nextName, next.spec_value, uSuffix, products);
                                                            }
                                                            return next;
                                                        });
                                                        if (addFieldErrors.new_product_name) {
                                                            setAddFieldErrors((prev) => ({ ...prev, new_product_name: undefined }));
                                                        }
                                                    }}
                                                />
                                                {nameDropdownOpen && addForm.name.trim().length > 0 && (catalogOptions.length > 0 || hardwareError || addForm.name.trim().length >= 2) && (
                                                    <div className="product-autocomplete-menu" role="listbox" aria-label="Suggested hardware products">
                                                        {catalogOptions.length > 0 && !hardwareError ? (
                                                            catalogOptions.map((opt) => {
                                                                const flatIdx = autocompleteOptions.indexOf(opt);
                                                                const resolvedCat = resolveBestStoreCategory(opt.item.category, opt.item.baseName, dropdownCategories) || opt.item.category;
                                                                return (
                                                                    <button
                                                                        key={`catalog-${opt.item.baseName}`}
                                                                        type="button"
                                                                        role="option"
                                                                        aria-selected={activeSuggestIndex === flatIdx}
                                                                        className={`product-autocomplete-item${activeSuggestIndex === flatIdx ? ' is-highlighted' : ''}`}
                                                                        onMouseDown={(e) => e.preventDefault()}
                                                                        onClick={() => applyAutocompleteChoice(opt)}
                                                                    >
                                                                        <span className="product-autocomplete-name">
                                                                            {highlight(opt.label, addForm.name.trim())}
                                                                        </span>
                                                                        <span className="product-autocomplete-meta">
                                                                            {resolvedCat}
                                                                        </span>
                                                                    </button>
                                                                );
                                                            })
                                                        ) : (
                                                            <div className="product-autocomplete-empty" role="status">
                                                                <svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                                                                    <circle cx="11" cy="11" r="8" />
                                                                    <path d="m21 21-4.3-4.3" />
                                                                </svg>
                                                                <span>No hardware product match</span>
                                                            </div>
                                                        )}
                                                    </div>
                                                )}
                                            </div>
                                        </div>
                                    </div>
                                    {resolvePo && (
                <Modal
                    title={`Resolve ${resolvePo.po_number}`}
                    subtitle={`${resolvePo.product_name} — ${resolvePo.defect_quantity} defective pcs (${resolvePo.supplier_name})`}
                    loading={resolvingPo}
                    onClose={() => !resolvingPo && setResolvePo(null)}
                >
                    <form className="form" onSubmit={handleResolveDefectivePo}>
                        <label className="field">
                            <span className="field-label">Resolution action *</span>
                            <select
                                value={resolveStatus}
                                disabled={resolvingPo}
                                onChange={(e) => setResolveStatus(e.target.value)}
                            >
                                <option value="replaced">Replaced by Supplier (restock to active inventory)</option>
                                <option value="returned_to_supplier">Returned to Supplier (remove from defect stock)</option>
                                <option value="written_off">Written Off / Disposed (remove from defect stock)</option>
                            </select>
                        </label>
                        <label className="field">
                            <span className="field-label">Resolution note <span className="text-danger">*</span></span>
                            <input
                                type="text"
                                maxLength={255}
                                data-allow-special="true"
                                required
                                placeholder="e.g. Supplier replaced batch on Dec 9"
                                value={resolveNote}
                                disabled={resolvingPo}
                                onChange={(e) => {
                                    setResolveNote(e.target.value);
                                    setResolvePoError(null);
                                }}
                            />
                        </label>
                        {resolvePoError && (
                            <p className="text-danger" style={{ fontSize: '13px', margin: 0 }}>{resolvePoError}</p>
                        )}
                        <div className="modal-actions modal-actions-end">
                            <button type="button" className="btn btn-ghost" disabled={resolvingPo} onClick={() => setResolvePo(null)}>
                                Cancel
                            </button>
                            <button type="submit" className="btn btn-primary" disabled={resolvingPo}>
                                {resolvingPo ? 'Saving…' : 'Confirm Resolution'}
                            </button>
                        </div>
                    </form>
                </Modal>
            )}

            {(() => {
                                        const rule = matchUnitSuggestion(addForm.name);
                                        const activeMeta = RECEIVING_UNIT_OPTIONS.find((opt) => opt.value === addForm.unit_choice);
                                        const sizePlaceholder = activeMeta?.sizePlaceholder ?? rule?.sizePlaceholder ?? 'e.g. 1';

                                        return (
                                            <div className="field-row field-row-equal">
                                                <label className="field">
                                                    <span className="field-label">Product size <InfoTip text="Optional whole number or fraction size/spec (e.g. 2, 1/2, 1 1/2). Combined with the unit." /></span>
                                                    <input
                                                        type="text"
                                                        inputMode="text"
                                                        className="input"
                                                        disabled={Boolean(matchedExistingProduct)}
                                                        placeholder={sizePlaceholder}
                                                        value={addForm.spec_value}
                                                        onChange={(event) => {
                                                            const raw = event.target.value;
                                                            if (/[^0-9/ ]/.test(raw)) {
                                                                setEmptyNotice({
                                                                    tone: 'info',
                                                                    title: 'Invalid product size',
                                                                    description: 'Product size only allows numbers and fractions (e.g. 2, 1/2, 1 1/2).',
                                                                });
                                                            }
                                                            const stripped = raw
                                                                .replace(/[^0-9/ ]/g, '')
                                                                .replace(/\s{2,}/g, ' ');
                                                            if (stripped.length > 12) {
                                                                setEmptyNotice({
                                                                    tone: 'warning',
                                                                    title: 'Character limit reached',
                                                                    description: 'Product size can only be up to 12 characters.',
                                                                });
                                                            }
                                                            const clean = stripped.slice(0, 12);
                                                            sizeTouchedRef.current = clean.trim() !== '';
                                                            setSelectedExistingId(null);
                                                            setAddForm((current) => {
                                                                const next = { ...current, spec_value: clean };
                                                                if (!skuTouchedRef.current && next.name.trim()) {
                                                                    const uMeta = RECEIVING_UNIT_OPTIONS.find((opt) => opt.value === next.unit_choice);
                                                                    const uSuffix = next.unit_choice === 'other'
                                                                        ? String(next.unit_other ?? '').trim()
                                                                        : (uMeta?.suffix ?? '');
                                                                    next.sku = buildClientSku(next.name, clean, uSuffix, products);
                                                                }
                                                                return next;
                                                            });
                                                        }}
                                                    />
                                                </label>
                                                <div className="field">
                                                    <span className="field-label">Receiving unit <InfoTip text="Unit of measure for this product. Auto-suggested by AI; choose 'Other' for a custom unit." /></span>
                                                    {addForm.unit_choice === 'other' ? (
                                                        <div style={{ position: 'relative', display: 'flex', alignItems: 'center' }}>
                                                            <input
                                                                type="text"
                                                                className="input"
                                                                style={{ paddingRight: 36 }}
                                                                maxLength={20}
                                                                placeholder="Specify unit…"
                                                                autoFocus
                                                                disabled={Boolean(matchedExistingProduct)}
                                                                value={addForm.unit_other}
                                                                onChange={(event) => {
                                                                    const customUnit = event.target.value;
                                                                    pickedSuggestionRef.current = '';
                                                        setSelectedExistingId(null);
                                                                    setAddForm((current) => {
                                                                        const next = { ...current, unit_other: customUnit };
                                                                        if (!skuTouchedRef.current && next.name.trim()) {
                                                                            next.sku = buildClientSku(next.name, next.spec_value, customUnit.trim(), products);
                                                                        }
                                                                        return next;
                                                                    });
                                                                }}
                                                            />
                                                            {!matchedExistingProduct && (
                                                            <button
                                                                type="button"
                                                                onClick={() => {
                                                                    unitTouchedRef.current = true;
                                                                    pickedSuggestionRef.current = '';
                                                        setSelectedExistingId(null);
                                                                    setAddForm((current) => ({ ...current, unit_choice: '', unit_other: '' }));
                                                                }}
                                                                title="Back to unit list"
                                                                aria-label="Back to unit list"
                                                                style={{
                                                                    position: 'absolute',
                                                                    right: 4,
                                                                    top: '50%',
                                                                    transform: 'translateY(-50%)',
                                                                    width: 28,
                                                                    height: 28,
                                                                    border: 'none',
                                                                    background: 'transparent',
                                                                    color: 'var(--muted)',
                                                                    cursor: 'pointer',
                                                                    display: 'inline-flex',
                                                                    alignItems: 'center',
                                                                    justifyContent: 'center',
                                                                    borderRadius: 6,
                                                                }}
                                                            >
                                                                <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round">
                                                                    <polyline points="6 9 12 15 18 9" />
                                                                </svg>
                                                            </button>
                                                            )}
                                                        </div>
                                                    ) : (
                                                        <select
                                                            className="input"
                                                            disabled={Boolean(matchedExistingProduct)}
                                                            value={addForm.unit_choice}
                                                            onChange={(event) => {
                                                                const val = event.target.value;
                                                                unitTouchedRef.current = val !== '';
                                                                setSelectedExistingId(null);
                                                                setAddForm((current) => {
                                                                    const next = { ...current, unit_choice: val };
                                                                    if (!skuTouchedRef.current && next.name.trim() && val !== 'other') {
                                                                        const uMeta = RECEIVING_UNIT_OPTIONS.find((opt) => opt.value === val);
                                                                        next.sku = buildClientSku(next.name, next.spec_value, uMeta?.suffix ?? '', products);
                                                                    }
                                                                    return next;
                                                                });
                                                            }}
                                                        >
                                                            <option value="" disabled hidden>Select unit</option>
                                                            {RECEIVING_UNIT_OPTIONS.map((opt) => (
                                                                <option key={opt.value} value={opt.value}>
                                                                    {opt.label}
                                                                </option>
                                                            ))}
                                                            <option value="other">Other…</option>
                                                        </select>
                                                    )}
                                                </div>
                                            </div>
                                        );
                                    })()}
                                    <div className="field-row field-row-equal">
                                        <label className="field">
                                            <span className="field-label">Quantity received <InfoTip text="Total units received in this delivery (good + any defective items)." /><span className="text-danger">*</span></span>
                                            <input
                                                type="text"
                                                inputMode="numeric"
                                                required
                                                placeholder={placeholderSample.quantity}
                                                value={addForm.quantity_received}
                                                onChange={(event) => {
                                                    const raw = event.target.value;
                                                    if (/[^0-9]/.test(raw)) {
                                                        setEmptyNotice({
                                                            tone: 'info',
                                                            title: 'Numbers only',
                                                            description: 'Quantity received only allows whole numbers.',
                                                        });
                                                    }
                                                    const digits = raw.replace(/[^0-9]/g, '');
                                                    if (digits.length > 7) {
                                                        setEmptyNotice({
                                                            tone: 'warning',
                                                            title: 'Digit limit reached',
                                                            description: 'Quantity received can only be up to 7 digits.',
                                                        });
                                                    }
                                                    const clean = digits.slice(0, 7);
                                                    setAddForm((current) => {
                                                        if (reorderTouchedRef.current || matchedExistingProduct) {
                                                            return { ...current, quantity_received: clean };
                                                        }
                                                        const num = Number(clean);
                                                        const def = Number(current.defect_quantity || 0);
                                                        const good = Math.max(0, num - (Number.isFinite(def) ? def : 0));
                                                        const half = clean !== '' && Number.isFinite(num) && num >= 0
                                                            ? String(Math.floor(good / 2))
                                                            : (suggestions.reorder_threshold != null ? String(suggestions.reorder_threshold) : '');
                                                        return { ...current, quantity_received: clean, reorder_threshold: half };
                                                    });
                                                }}
                                            />
                                        </label>
                                        <label className="field">
                                            <span className="field-label">
                                                Defect quantity
                                                <InfoTip text="Defective or damaged units in this delivery. Good units go to active stock; defect units automatically sort into the Defect Items tab." />
                                            </span>
                                            <input
                                                type="text"
                                                inputMode="numeric"
                                                placeholder="0"
                                                value={addForm.defect_quantity}
                                                onChange={(event) => {
                                                    const raw = event.target.value;
                                                    if (/[^0-9]/.test(raw)) {
                                                        setEmptyNotice({
                                                            tone: 'info',
                                                            title: 'Numbers only',
                                                            description: 'Defect quantity only allows whole numbers.',
                                                        });
                                                    }
                                                    const digits = raw.replace(/[^0-9]/g, '');
                                                    if (digits.length > 7) {
                                                        setEmptyNotice({
                                                            tone: 'warning',
                                                            title: 'Digit limit reached',
                                                            description: 'Defect quantity can only be up to 7 digits.',
                                                        });
                                                    }
                                                    const clean = digits.slice(0, 7);
                                                    setAddForm((current) => {
                                                        const next = { ...current, defect_quantity: clean };
                                                        if (!reorderTouchedRef.current && !matchedExistingProduct && current.quantity_received !== '') {
                                                            const num = Number(current.quantity_received);
                                                            const def = Number(clean || 0);
                                                            const good = Math.max(0, num - def);
                                                            if (Number.isFinite(num) && num >= 0) {
                                                                next.reorder_threshold = String(Math.floor(good / 2));
                                                            }
                                                        }
                                                        return next;
                                                    });
                                                    if (addFieldErrors.defect_quantity) {
                                                        setAddFieldErrors((prev) => ({ ...prev, defect_quantity: undefined }));
                                                    }
                                                }}
                                            />
                                        </label>
                                        <label className="field">
                                            <span className="field-label label-with-tip">
                                                PO Number (optional)
                                                <InfoTip text="Purchase Order (PO) reference number from the supplier delivery receipt. Used to track incoming deliveries and link any defective units under Defective POs." />
                                            </span>
                                            <input
                                                type="text"
                                                className="mono"
                                                maxLength={50}
                                                placeholder={suggestions.po_number || `e.g. PO-${new Date().getFullYear()}-482`}
                                                value={addForm.po_number}
                                                onChange={(event) => setAddForm((current) => ({
                                                    ...current,
                                                    po_number: formatPoNumberInput(event.target.value, current.po_number),
                                                }))}
                                                onKeyDown={handleSuggestionTab('po_number')}
                                            />
                                        </label>
                                    </div>
                                    <div className="field-row field-row-equal">
                                        <label className="field">
                                            <span className="field-label">Reorder threshold <InfoTip text="Low-stock alert threshold. Auto-suggested by AI or half of good quantity received." /></span>
                                            <input
                                                type="text"
                                                inputMode="numeric"
                                                placeholder={placeholderSample.reorder}
                                                value={addForm.reorder_threshold}
                                                onKeyDown={(event) => {
                                                    if (event.key === '-') {
                                                        event.preventDefault();
                                                        setAddFieldErrors((prev) => ({
                                                            ...prev,
                                                            reorder_threshold: 'Negative values are not allowed.',
                                                        }));
                                                    }
                                                }}
                                                onChange={(event) => {
                                                    const raw = event.target.value;
                                                    const hasNeg = raw.includes('-');
                                                    const val = raw.replace(/[^0-9]/g, '');
                                                    reorderTouchedRef.current = val !== '';
                                                    setAddForm((current) => ({ ...current, reorder_threshold: val }));
                                                    setAddFieldErrors((prev) => ({
                                                        ...prev,
                                                        reorder_threshold: hasNeg ? 'Negative values are not allowed.' : undefined,
                                                    }));
                                                }}
                                            />
                                        </label>
                                        <label className="field">
                                            <span className="field-label">SKU <InfoTip text="Item code auto-generated from the product name and size, or editable manually." /></span>
                                            <input
                                                type="text"
                                                className="mono"
                                                maxLength={50}
                                                disabled={Boolean(matchedExistingProduct)}
                                                placeholder={suggestions.sku || placeholderSample.sku}
                                                value={addForm.sku}
                                                onChange={(event) => {
                                                    const val = event.target.value;
                                                    skuTouchedRef.current = val.trim() !== '';
                                                    setAddForm((current) => ({ ...current, sku: val }));
                                                    setAddFieldErrors((prev) => ({ ...prev, custom_sku: undefined }));
                                                }}
                                                onKeyDown={handleSuggestionTab('sku')}
                                            />
                                        </label>
                                    </div>
                                    <div className="choice-field">
                                        <span className="field-label">Note <InfoTip text="Optional remarks such as delivery receipt number." /></span>
                                        <div className="choice-list">
                                            <label className="choice-item">
                                                <input
                                                    type="checkbox"
                                                    name="note_type"
                                                    value="received"
                                                    checked={addForm.note_type === 'received'}
                                                    onChange={() => setAddForm((current) => ({ ...current, note_type: current.note_type === 'received' ? '' : 'received' }))}
                                                />
                                                <span>Received</span>
                                            </label>
                                            <div className="choice-item choice-item-other">
                                                <label className="choice-item-radio">
                                                    <input
                                                        type="checkbox"
                                                        name="note_type"
                                                        value="others"
                                                        checked={addForm.note_type === 'others'}
                                                        onChange={() => setAddForm((current) => ({ ...current, note_type: current.note_type === 'others' ? '' : 'others' }))}
                                                    />
                                                    <span>Others:</span>
                                                </label>
                                                <input
                                                    type="text"
                                                    className="input choice-item-input"
                                                    maxLength={255}
                                                    placeholder={placeholderSample.note}
                                                    value={addForm.note}
                                                    onChange={(event) => setAddForm((current) => ({ ...current, note: event.target.value }))}
                                                    disabled={addForm.note_type !== 'others'}
                                                />
                                            </div>
                                        </div>
                                    </div>
                                </div>

                                <div className="receive-modal-aside">
                                    <label className="field">
                                        <span className="field-label">
                                            Supplier
                                            <InfoTip text="Supplier who delivered the stock." />
                                            <span className="text-danger">*</span>
                                        </span>
                                        <select
                                            key={suppliers.length > 0 ? `suppliers-${suppliers.length}` : 'suppliers-empty'}
                                            className="input"
                                            required
                                            disabled={suppliers.length === 0 || Boolean(matchedExistingProduct && addForm.supplier_id)}
                                            value={String(addForm.supplier_id ?? '')}
                                            onChange={(event) => {
                                                supplierTouchedRef.current = event.target.value !== '';
                                                setAddForm((current) => ({ ...current, supplier_id: event.target.value }));
                                            }}
                                        >
                                            <option value="" disabled hidden>
                                                {suppliers.length === 0 ? 'No suppliers yet' : 'Select supplier'}
                                            </option>
                                            {addForm.supplier_id
                                                && !suppliers.some((s) => String(s.id) === String(addForm.supplier_id))
                                                && (
                                                    <option value={String(addForm.supplier_id)}>
                                                        {draftSupplierName || 'Selected supplier'}
                                                    </option>
                                                )}
                                            {suppliers.map((supplier) => (
                                                <option key={supplier.id} value={String(supplier.id)}>
                                                    {supplier.name}
                                                </option>
                                            ))}
                                        </select>
                                        {!loading && addAttempted && suppliers.length === 0 && (
                                            <span className="field-note field-empty-cta" role="alert">
                                                No suppliers yet, go{' '}
                                                <button
                                                    type="button"
                                                    className="link field-inline-link"
                                                    onClick={() => navigateFromReceiveModal('/suppliers')}
                                                >
                                                    add
                                                </button>
                                                .
                                            </span>
                                        )}
                                        {!loading && addAttempted && suppliers.length > 0 && !addForm.supplier_id && (
                                            <span className="field-note field-empty-cta" role="alert">
                                                Please select a supplier.
                                            </span>
                                        )}
                                    </label>
                                    {resolvePo && (
                <Modal
                    title={`Resolve ${resolvePo.po_number}`}
                    subtitle={`${resolvePo.product_name} — ${resolvePo.defect_quantity} defective pcs (${resolvePo.supplier_name})`}
                    loading={resolvingPo}
                    onClose={() => !resolvingPo && setResolvePo(null)}
                >
                    <form className="form" onSubmit={handleResolveDefectivePo}>
                        <label className="field">
                            <span className="field-label">Resolution action *</span>
                            <select
                                value={resolveStatus}
                                disabled={resolvingPo}
                                onChange={(e) => setResolveStatus(e.target.value)}
                            >
                                <option value="replaced">Replaced by Supplier (restock to active inventory)</option>
                                <option value="returned_to_supplier">Returned to Supplier (remove from defect stock)</option>
                                <option value="written_off">Written Off / Disposed (remove from defect stock)</option>
                            </select>
                        </label>
                        <label className="field">
                            <span className="field-label">Resolution note <span className="text-danger">*</span></span>
                            <input
                                type="text"
                                maxLength={255}
                                data-allow-special="true"
                                required
                                placeholder="e.g. Supplier replaced batch on Dec 9"
                                value={resolveNote}
                                disabled={resolvingPo}
                                onChange={(e) => {
                                    setResolveNote(e.target.value);
                                    setResolvePoError(null);
                                }}
                            />
                        </label>
                        {resolvePoError && (
                            <p className="text-danger" style={{ fontSize: '13px', margin: 0 }}>{resolvePoError}</p>
                        )}
                        <div className="modal-actions modal-actions-end">
                            <button type="button" className="btn btn-ghost" disabled={resolvingPo} onClick={() => setResolvePo(null)}>
                                Cancel
                            </button>
                            <button type="submit" className="btn btn-primary" disabled={resolvingPo}>
                                {resolvingPo ? 'Saving…' : 'Confirm Resolution'}
                            </button>
                        </div>
                    </form>
                </Modal>
            )}

            {(() => {
                                        const hasCategories = categoriesList.length > 0;
                                        const allCats = hasCategories ? dropdownCategories : [];

                                        return (
                                            <label className="field">
                                                <span className="field-label">
                                                    Category
                                                    <InfoTip text="Auto-suggested by AI from the product name; editable anytime." />
                                                    <span className="text-danger">*</span>
                                                </span>
                                                <select
                                                    key={allCats.length > 0 ? `categories-${allCats.length}` : 'categories-empty'}
                                                    className="input"
                                                    required
                                                    disabled={!hasCategories || Boolean(matchedExistingProduct && addForm.category)}
                                                    value={String(addForm.category ?? '')}
                                                    onChange={(event) => {
                                                        const val = event.target.value;
                                                        categoryTouchedRef.current = val !== '';
                                                        setAddForm((current) => ({ ...current, category: val }));
                                                    }}
                                                >
                                                    <option value="" disabled hidden>
                                                        {!hasCategories ? 'No categories yet' : 'Select category'}
                                                    </option>
                                                    {addForm.category && !allCats.includes(addForm.category) && (
                                                        <option value={addForm.category}>
                                                            {addForm.category}
                                                        </option>
                                                    )}
                                                    {allCats.map((cat) => (
                                                        <option key={cat} value={cat}>
                                                            {cat}
                                                        </option>
                                                    ))}
                                                </select>
                                                {!loading && addAttempted && !hasCategories && (
                                                    <span className="field-note field-empty-cta" role="alert">
                                                        No categories yet, go{' '}
                                                        <button
                                                            type="button"
                                                            className="link field-inline-link"
                                                            onClick={() => navigateFromReceiveModal('/categories')}
                                                        >
                                                            add
                                                        </button>
                                                        .
                                                    </span>
                                                )}
                                                {!loading && addAttempted && hasCategories && !addForm.category && (
                                                    <span className="field-note field-empty-cta" role="alert">
                                                        Please select a category.
                                                    </span>
                                                )}
                                            </label>
                                        );
                                    })()}
                                </div>
                            </div>

                            <div className="modal-actions modal-actions-center">
                                <button type="button" className="btn btn-ghost" onClick={resetAdd}>Cancel</button>
                                <button
                                    type="submit"
                                    className="btn btn-primary"
                                    disabled={addSubmitting}
                                    onClick={() => setAddAttempted(true)}
                                >
                                    {addSubmitting ? 'Receiving…' : 'Receive'}
                                </button>
                            </div>
                        </form>
                    </Modal>
                );
            })()}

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
                                <dt>Product</dt>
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

            {viewingStock && (() => {
                const st = stockStatusPill(viewingStock);
                const receivedTs = viewingStock.last_received_at || viewingStock.created_at;
                return (
                    <Modal
                        title={(
                            <span className="activity-detail-title">
                                <span className="activity-detail-infoicon" aria-hidden="true">
                                    <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                                        <circle cx="12" cy="12" r="9" />
                                        <path d="M12 11v5M12 8h.01" />
                                    </svg>
                                </span>
                                Stock details
                            </span>
                        )}
                        className="modal-detail-wide"
                        noClose
                        onClose={() => setViewingStock(null)}
                    >
                        <dl className="activity-detail-list detail-grid-2">
                            <div className="activity-detail-item">
                                <dt>Product</dt>
                                <dd><strong>{viewingStock.name}</strong></dd>
                            </div>
                            <div className="activity-detail-item">
                                <dt>SKU</dt>
                                <dd className="mono">{viewingStock.sku}</dd>
                            </div>
                            <div className="activity-detail-item">
                                <dt>Category</dt>
                                <dd>{viewingStock.category || '—'}</dd>
                            </div>
                            <div className="activity-detail-item">
                                <dt>Supplier</dt>
                                <dd>
                                    {viewingStock.last_supplier_active === false ? (
                                        <span>
                                            {viewingStock.last_supplier_name ? `${viewingStock.last_supplier_name} ` : ''}
                                            <span className="pill pill-muted">Inactive</span>
                                        </span>
                                    ) : (viewingStock.last_supplier_name || '—')}
                                </dd>
                            </div>
                            <div className="activity-detail-item">
                                <dt>Current Stock</dt>
                                <dd>{viewingStock.current_stock}</dd>
                            </div>
                            <div className="activity-detail-item">
                                <dt>Unit</dt>
                                <dd>{viewingStock.receiving_unit || 'piece'}</dd>
                            </div>
                            <div className="activity-detail-item">
                                <dt>Reorder At</dt>
                                <dd>{viewingStock.reorder_threshold}</dd>
                            </div>
                            <div className="activity-detail-item">
                                <dt>Status</dt>
                                <dd>
                                    {st.label
                                        ? <span className={`pill ${st.className}`}>{st.label}</span>
                                        : <span className="muted">—</span>}
                                </dd>
                            </div>
                            {viewingStock.last_stock_in_reference_id && (
                                <div className="activity-detail-item">
                                    <dt>Reference ID</dt>
                                    <dd className="mono">{viewingStock.last_stock_in_reference_id}</dd>
                                </div>
                            )}
                            {viewingStock.last_received_qty !== null && viewingStock.last_received_qty !== undefined && (
                                <div className="activity-detail-item">
                                    <dt>Last Received Qty</dt>
                                    <dd>{viewingStock.last_received_qty}</dd>
                                </div>
                            )}
                            {viewingStock.last_received_by && (
                                <div className="activity-detail-item">
                                    <dt>Received By</dt>
                                    <dd>{viewingStock.last_received_by}</dd>
                                </div>
                            )}
                            <div className="activity-detail-item">
                                <dt>Latest Received</dt>
                                <dd>
                                    {receivedTs
                                        ? `${timeAgo(receivedTs)} (${new Date(receivedTs).toLocaleString()})`
                                        : '—'}
                                </dd>
                            </div>
                            <div className="activity-detail-item">
                                <dt>PO Number</dt>
                                <dd className="mono">{viewingStock.last_po_number || '—'}</dd>
                            </div>
                            <div className="activity-detail-item detail-grid-full">
                                <dt>Note</dt>
                                <dd>{viewingStock.latest_note || '—'}</dd>
                            </div>
                        </dl>
                        <div className="modal-actions modal-actions-center">
                            <button type="button" className="btn btn-ghost" onClick={() => setViewingStock(null)}>
                                Close
                            </button>
                        </div>
                    </Modal>
                );
            })()}

            {emptyNotice && (
                <MessageDialog
                    tone={emptyNotice.tone || 'info'}
                    title={emptyNotice.title}
                    description={emptyNotice.description}
                    onClose={() => setEmptyNotice(null)}
                />
            )}

            {deleteAllConfirm && (
                <ConfirmDialog
                    tone="danger"
                    title="Delete all products?"
                    description={`This permanently deletes all ${products.length} product(s) in the catalogue. Any products linked to transaction or stock history are kept. This action cannot be undone.`}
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
                    description="This permanently deletes the stock receiving history from the activity log. This action cannot be undone."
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
                catalogKey="products"
                loading={seeding}
                error={seedError}
                onConfirm={handleSeedProducts}
                onCancel={() => {
                    if (!seeding) {
                        setSeedModalOpen(false);
                        setSeedError(null);
                    }
                }}
            />

            {resolvePo && (
                <Modal
                    title={`Resolve ${resolvePo.po_number}`}
                    subtitle={`${resolvePo.product_name} — ${resolvePo.defect_quantity} defective pcs (${resolvePo.supplier_name})`}
                    loading={resolvingPo}
                    onClose={() => !resolvingPo && setResolvePo(null)}
                >
                    <form className="form" onSubmit={handleResolveDefectivePo}>
                        <label className="field">
                            <span className="field-label">Resolution action *</span>
                            <select
                                value={resolveStatus}
                                disabled={resolvingPo}
                                onChange={(e) => setResolveStatus(e.target.value)}
                            >
                                <option value="replaced">Replaced by Supplier (restock to active inventory)</option>
                                <option value="returned_to_supplier">Returned to Supplier (remove from defect stock)</option>
                                <option value="written_off">Written Off / Disposed (remove from defect stock)</option>
                            </select>
                        </label>
                        <label className="field">
                            <span className="field-label">Resolution note <span className="text-danger">*</span></span>
                            <input
                                type="text"
                                maxLength={255}
                                data-allow-special="true"
                                required
                                placeholder="e.g. Supplier replaced batch on Dec 9"
                                value={resolveNote}
                                disabled={resolvingPo}
                                onChange={(e) => {
                                    setResolveNote(e.target.value);
                                    setResolvePoError(null);
                                }}
                            />
                        </label>
                        {resolvePoError && (
                            <p className="text-danger" style={{ fontSize: '13px', margin: 0 }}>{resolvePoError}</p>
                        )}
                        <div className="modal-actions modal-actions-end">
                            <button type="button" className="btn btn-ghost" disabled={resolvingPo} onClick={() => setResolvePo(null)}>
                                Cancel
                            </button>
                            <button type="submit" className="btn btn-primary" disabled={resolvingPo}>
                                {resolvingPo ? 'Saving…' : 'Confirm Resolution'}
                            </button>
                        </div>
                    </form>
                </Modal>
            )}

            {(() => {
                const receiveMsgs = [...new Set([receiveError, ...Object.values(receiveFieldErrors)].filter(Boolean))];
                const addStockMsgs = [...new Set([addStockError, ...addStockFieldErrors].filter(Boolean))];
                const addMsgs = [...new Set([addError, ...Object.values(addFieldErrors)].filter(Boolean))];
                const adjustMsgs = adjustError ? [adjustError] : [];

                if (adjustMsgs.length > 0) {
                    return (
                        <MessageDialog
                            tone="danger"
                            title="Cannot adjust stock"
                            messages={adjustMsgs}
                            onClose={() => setAdjustError(null)}
                        />
                    );
                }
                if (receiveMsgs.length > 0) {
                    return (
                        <MessageDialog
                            tone="danger"
                            title="Cannot save stock details"
                            messages={receiveMsgs}
                            onClose={() => {
                                setReceiveError(null);
                                setReceiveFieldErrors({});
                            }}
                        />
                    );
                }
                if (addStockMsgs.length > 0) {
                    return (
                        <MessageDialog
                            tone="danger"
                            title="Cannot add stock"
                            messages={addStockMsgs}
                            onClose={() => {
                                setAddStockError(null);
                                setAddStockFieldErrors([]);
                            }}
                        />
                    );
                }
                if (addMsgs.length > 0) {
                    return (
                        <MessageDialog
                            tone="danger"
                            title="Invalid input"
                            messages={addMsgs}
                            onClose={() => {
                                setAddError(null);
                                setAddFieldErrors({});
                            }}
                        />
                    );
                }
                return null;
            })()}

            <CapacityThresholdDialog
                level={capacityPrompt?.level}
                label="Receive Stock"
                count={capacityPrompt?.count ?? products.length}
                onClose={() => setCapacityPrompt(null)}
                onOpenCleanup={() => setCapacityCleanupOpen(true)}
            />

            <CapacityCleanupModal
                open={capacityCleanupOpen}
                module="products"
                backupModule="stock-inventory"
                label="Receive Stock"
                count={products.length}
                onClose={() => setCapacityCleanupOpen(false)}
                onCleaned={async () => {
                    await refresh();
                }}
            />
        </div>
    );
}
