import { useEffect, useMemo, useRef, useState } from 'react';
import QRCode from 'qrcode';
import { usePageLoadbar } from './PageLoadbar.jsx';
import { useNavigate } from 'react-router-dom';
import Modal from './Modal.jsx';
import MessageDialog from './MessageDialog.jsx';
import SalesReceiptSlip from './SalesReceiptSlip.jsx';
import { CapacityCleanupModal, CAPACITY_LIMIT, isCapacityLimitError } from './CapacityGuard.jsx';
import PosRecentActivity from './PosRecentActivity.jsx';
import Alert, { Toast } from './Feedback.jsx';
import { get, post, validationMessages } from '../lib/api.js';
import { formatPeso } from '../lib/format.js';
import { notifyConnectedNav } from '../lib/navBadges.js';
import { useAuth } from '../auth/AuthContext.jsx';
import { useDevMode } from '../lib/devMode.js';

const QUICK_CASH = [20, 50, 100];
const PER_PAGE = 12;

function receiptNo(saleId) {
    return 'SS-' + String(saleId ?? 0).padStart(6, '0');
}

/**
 * Shared POS terminal used by both dashboards.
 *
 * The selling UI is identical on purpose — one cashier-facing workflow, one set
 * of keyboard/mouse habits — but the two terminals differ in what they record:
 *
 *   - `channel="cashier"` → the Cashier dashboard's till. Sales are attributed
 *     to the cashier on duty and show as "Cashier POS" in Transactions.
 *   - `channel="admin"`   → the Admin dashboard's own till. Sales are stamped
 *     as admin transactions (an override/assist sale, e.g. the owner covering
 *     the counter) and show as "Admin POS" in Transactions.
 *
 * The channel is decided by the backend from the authenticated role, so the
 * copy here only frames the screen; it can never fake a channel.
 */
export default function PosTerminal({ channel = 'cashier' }) {
    const isAdmin = channel === 'admin';
    const { user } = useAuth();
    const devMode = useDevMode();
    const navigate = useNavigate();

    const [items, setItems] = useState([]);
    const [categoriesList, setCategoriesList] = useState([]);
    const [loading, setLoading] = useState(true);
    usePageLoadbar(loading);
    const [error, setError] = useState(null);
    // Bumped after every successful checkout so the admin Recent Activity
    // List refetches and shows the new sale immediately.
    const [salesVersion, setSalesVersion] = useState(0);

    const [search, setSearch] = useState('');
    const [category, setCategory] = useState('');
    const [status, setStatus] = useState('');
    const [sort, setSort] = useState('');
    const [page, setPage] = useState(1);

    const [cart, setCart] = useState([]); // [{ product, quantity }]
    const [paymentMode, setPaymentMode] = useState('cash'); // 'cash' | 'gcash'
    const [payment, setPayment] = useState('');
    const [submitting, setSubmitting] = useState(false);
    const [checkoutError, setCheckoutError] = useState(null);
    const [receipt, setReceipt] = useState(null);
    const [gcashLoading, setGcashLoading] = useState(false);
    const [gcashSession, setGcashSession] = useState(null);
    const [gcashError, setGcashError] = useState(null);
    const [posNotice, setPosNotice] = useState(null);
    const [capacityCleanupOpen, setCapacityCleanupOpen] = useState(false);
    const [capacityCount, setCapacityCount] = useState(CAPACITY_LIMIT);
    const [toast, setToast] = useState(null);

    // Transient "+N"/"-N" badges keyed by product id (same idea as the Products
    // page stock-delta badge): pop in over the card, then disappear.
    //
    // The number always describes the change in AVAILABLE stock, never the cart
    // direction — adding to the cart takes stock off the shelf (so "-1" and the
    // "N left" pill drops by one), while removing a line or clearing the cart
    // puts stock back (so "+N" and the pill climbs back).
    const [confirmCheckoutOpen, setConfirmCheckoutOpen] = useState(false);
    const [cartDeltas, setCartDeltas] = useState({});
    const cartDeltaSeq = useRef(0);
    const deltaTimers = useRef(new Map());
    const cartListRef = useRef(null);
    const [cartScroll, setCartScroll] = useState({ up: false, down: false });

    function syncCartScroll() {
        const el = cartListRef.current;
        if (!el) {
            setCartScroll({ up: false, down: false });
            return;
        }
        const up = el.scrollTop > 4;
        const down = el.scrollTop + el.clientHeight < el.scrollHeight - 4;
        setCartScroll((prev) => (prev.up === up && prev.down === down ? prev : { up, down }));
    }

    function scrollCartBy(step) {
        const el = cartListRef.current;
        if (!el) return;
        const rowHeight = 46;
        const currentIndex = Math.round(el.scrollTop / rowHeight);
        const nextTop = Math.max(0, (currentIndex + step) * rowHeight);
        el.scrollTop = nextTop;
        syncCartScroll();
    }

    useEffect(() => {
        const frame = window.requestAnimationFrame(syncCartScroll);
        return () => window.cancelAnimationFrame(frame);
    }, [cart.length]);

    function showCartDelta(productId, delta) {
        if (!delta) {
            return;
        }

        const key = ++cartDeltaSeq.current;
        setCartDeltas((current) => ({ ...current, [productId]: { delta, key } }));

        // Safety net: a card that is not on the current page never fires
        // onAnimationEnd, so clear stale badges on a timer as well.
        const pending = deltaTimers.current.get(productId);

        if (pending) {
            clearTimeout(pending);
        }

        deltaTimers.current.set(
            productId,
            setTimeout(() => {
                deltaTimers.current.delete(productId);
                clearCartDelta(productId, key);
            }, 2100),
        );
    }

    function clearCartDelta(productId, key) {
        setCartDeltas((current) => {
            const entry = current[productId];

            // Ignore a late animation end belonging to an older badge.
            if (!entry || (key !== undefined && entry.key !== key)) {
                return current;
            }

            const next = { ...current };
            delete next[productId];

            return next;
        });
    }

    useEffect(() => () => {
        deltaTimers.current.forEach((timer) => clearTimeout(timer));
        deltaTimers.current.clear();
    }, []);

    useEffect(() => {
        let active = true;

        get('/api/pos/products', isAdmin && devMode ? { dev_mode: 1 } : undefined)
            .then((rows) => {
                if (active) {
                    setItems(Array.isArray(rows) ? rows : []);
                }
            })
            .catch((err) => {
                if (!active) {
                    return;
                }

                if (err.status === 401) {
                    navigate('/login', { replace: true });

                    return;
                }

                setError(err.message);
            })
            .finally(() => {
                if (active) {
                    setLoading(false);
                }
            });

        if (isAdmin) {
            get('/api/categories')
                .then((res) => {
                    if (active) {
                        setCategoriesList(Array.isArray(res?.categories) ? res.categories : []);
                    }
                })
                .catch(() => {});
        }

        return () => {
            active = false;
        };
    }, [navigate, isAdmin, devMode]);

    const categories = useMemo(() => {
        const map = new Map();
        const addCat = (raw) => {
            const trimmed = String(raw ?? '').trim();
            if (!trimmed) return;
            const key = trimmed.toLowerCase();
            if (!map.has(key)) {
                map.set(key, trimmed);
            }
        };
        categoriesList.forEach((cat) => addCat(cat?.name));
        items.forEach((item) => addCat(item?.category));
        return Array.from(map.values()).sort((a, b) => a.localeCompare(b));
    }, [categoriesList, items]);

    const filtered = useMemo(() => {
        const needle = search.trim().toLowerCase();

        const rows = items.filter((item) => {
            if (item.is_defect || item.is_active === false || item.is_active === 0) {
                return false;
            }

            if (category && item.category !== category) {
                return false;
            }

            if (status) {
                // Same stock-state rule as the Products table and the card badges.
                const stock = Number(item.current_stock);
                const out = stock <= 0;
                const low = !out && stock <= Number(item.reorder_threshold);
                const state = out ? 'out' : low ? 'low' : 'in';

                if (state !== status) {
                    return false;
                }
            }

            if (!needle) {
                return true;
            }

            return [item.name, item.sku, String(item.id)]
                .filter(Boolean)
                .some((value) => String(value).toLowerCase().includes(needle));
        });

        // Client-side sort; the default keeps the backend's newest-first order.
        const sorted = [...rows];

        if (sort === 'name') {
            sorted.sort((a, b) => String(a.name).localeCompare(String(b.name)));
        } else if (sort === 'price-asc') {
            sorted.sort((a, b) => Number(a.price) - Number(b.price));
        } else if (sort === 'price-desc') {
            sorted.sort((a, b) => Number(b.price) - Number(a.price));
        }

        return sorted;
    }, [items, search, category, status, sort]);

    // 12 cards per page, same compact pager as the Products table.
    const lastPage = Math.max(1, Math.ceil(filtered.length / PER_PAGE));
    const safePage = Math.min(page, lastPage);
    const paged = useMemo(
        () => filtered.slice((safePage - 1) * PER_PAGE, safePage * PER_PAGE),
        [filtered, safePage],
    );

    // Never strand the user on an out-of-range page when filters change.
    useEffect(() => {
        setPage(1);
    }, [search, category, status, sort]);

    const subtotal = useMemo(
        () => cart.reduce((sum, line) => sum + Number(line.product.price) * line.quantity, 0),
        [cart],
    );

    const total = Math.round(subtotal * 100) / 100;
    const paymentValue = Number(payment) || 0;
    const change = Math.round((paymentValue - total) * 100) / 100;

    function stockOf(productId) {
        // Prefer the live catalog row; fall back to the cart's snapshot.
        return items.find((item) => item.id === productId)?.current_stock ?? 0;
    }

    function inCartQty(productId) {
        return cart.find((line) => line.product.id === productId)?.quantity ?? 0;
    }

    /**
     * Stock still available for new cart lines = on-hand stock minus everything
     * already parked in the cart. This is what the "N left" pill shows, so it
     * moves the moment an item is clicked.
     */
    function availableOf(product) {
        return Math.max(0, (Number(product.current_stock) || 0) - inCartQty(product.id));
    }

    function addToCart(product) {
        if (product.is_defect || product.is_active === false || product.is_active === 0) {
            return;
        }

        const stock = Number(product.current_stock) || 0;

        if (stock <= 0) {
            return;
        }

        const existing = cart.find((line) => line.product.id === product.id);

        if (existing && existing.quantity >= stock) {
            return;
        }

        // One unit leaves the shelf and goes into the cart.
        showCartDelta(product.id, -1);
        setCheckoutError(null);
        setCart((current) => {
            const line = current.find((entry) => entry.product.id === product.id);

            if (line) {
                return current.map((entry) =>
                    entry.product.id === product.id ? { ...entry, quantity: entry.quantity + 1 } : entry,
                );
            }

            return [...current, { product, quantity: 1 }];
        });
    }

    function setQuantity(productId, quantity) {
        const stock = stockOf(productId);
        const before = cart.find((line) => line.product.id === productId)?.quantity ?? 0;
        const next = Math.max(0, Math.min(Number(quantity) || 0, stock));

        if (next !== before) {
            // Cart goes down → stock goes back up, and vice versa.
            showCartDelta(productId, before - next);
        }

        setCart((current) =>
            current
                .map((line) => (line.product.id === productId ? { ...line, quantity: next } : line))
                .filter((line) => line.quantity > 0),
        );
    }

    function removeLine(productId) {
        const before = cart.find((line) => line.product.id === productId)?.quantity ?? 0;

        if (before > 0) {
            // The whole line goes back on the shelf.
            showCartDelta(productId, before);
        }

        setCart((current) => current.filter((line) => line.product.id !== productId));
    }

    function clearCart() {
        // Every line returns to stock, so each product card shows the full
        // return total (+N) for that item — not one combined badge.
        cart.forEach((line) => showCartDelta(line.product.id, line.quantity));

        setCart([]);
        setPayment('');
        setCheckoutError(null);
    }

    function addCash(amount) {
        // Denominations stack instead of replacing: ₱20 then ₱20 again is ₱40.
        setPayment((current) => {
            const base = Number(current) || 0;

            return String(Math.round((base + amount) * 100) / 100);
        });
    }

    function clearFilters() {
        setSearch('');
        setCategory('');
        setStatus('');
        setSort('');
    }

    async function handleCheckout() {
        if (cart.length === 0) {
            return;
        }

        setSubmitting(true);
        setCheckoutError(null);

        try {
            const response = await post('/api/pos/checkout', {
                cart_items: cart.map((line) => ({
                    product_id: line.product.id,
                    quantity: line.quantity,
                })),
                payment_amount: paymentValue,
                dev_mode: isAdmin && devMode,
            });

            setConfirmCheckoutOpen(false);
            setReceipt({
                saleId: response.sale_id,
                channel: response.channel ?? channel,
                paymentMethod: response.payment_method ?? 'cash',
                paymentReference: response.payment_reference ?? null,
                cashier: user?.name || (isAdmin ? 'Administrator' : 'Cashier'),
                createdAt: new Date().toISOString(),
                items: cart.map((line) => ({
                    name: line.product.name,
                    sku: line.product.sku,
                    quantity: line.quantity,
                    unit: line.product.sell_unit,
                    unitPrice: Number(line.product.price),
                    lineTotal: Math.round(Number(line.product.price) * line.quantity * 100) / 100,
                })),
                total: response.total_amount,
                payment: response.payment_amount,
                change: response.change_amount ?? response.change,
                stockUpdates: response.products ?? [],
            });
            notifyConnectedNav('saleCompleted', 1);
            setSalesVersion((value) => value + 1);
        } catch (err) {
            setConfirmCheckoutOpen(false);
            if (err.status === 401) {
                navigate('/login', { replace: true });

                return;
            }

            if (isCapacityLimitError(err)) {
                const curr = err?.payload?.current ?? CAPACITY_LIMIT;
                if (isAdmin) {
                    setCapacityCount(curr);
                    setCapacityCleanupOpen(true);
                } else {
                    setPosNotice({
                        tone: 'warning',
                        title: 'Transaction capacity reached',
                        description: 'Transactions have reached the 500-record capacity limit. Please ask the Store Admin to back up and clean up old records.',
                    });
                }
                return;
            }

            if (err.status === 409) {
                // Stale cart vs live stock: clamp the offending line.
                const productId = err.payload?.product_id;

                if (productId !== undefined) {
                    setQuantity(productId, err.payload?.available_stock ?? 0);
                }

                setCheckoutError(
                    `${err.message}${err.payload?.product_name ? ` (${err.payload.product_name})` : ''}` +
                        (err.payload?.available_stock !== undefined
                            ? `, only ${err.payload.available_stock} left.`
                            : ''),
                );
            } else if (err.status === 402) {
                setCheckoutError(
                    `${err.message} Total is ${formatPeso(err.payload?.total_amount ?? total)}.`,
                );
            } else {
                setCheckoutError(validationMessages(err)[0] ?? err.message);
            }
        } finally {
            setSubmitting(false);
        }
    }

    function handleOpenCheckout() {
        setCheckoutError(null);
        if (cart.length === 0) {
            setPosNotice({
                tone: 'info',
                title: 'Cart is empty',
                description: 'Add at least one product to the cart before proceeding to payment.',
            });
            return;
        }
        if (paymentValue < total) {
            setPosNotice({
                tone: 'warning',
                title: 'Insufficient payment',
                description: `Enter a cash amount of at least ${formatPeso(total)} (still short by ${formatPeso(Math.max(0, total - paymentValue))}) before checking out.`,
            });
            return;
        }
        setConfirmCheckoutOpen(true);
    }

    async function handleStartGcash() {
        if (submitting || gcashLoading) {
            return;
        }
        if (cart.length === 0) {
            setPosNotice({
                tone: 'info',
                title: 'Cart is empty',
                description: 'Add at least one product to the cart before generating a GCash QR code.',
            });
            return;
        }

        setGcashLoading(true);
        setCheckoutError(null);
        setGcashError(null);

        const itemsSnapshot = cart.map((line) => ({
            name: line.product.name,
            sku: line.product.sku,
            quantity: line.quantity,
            unit: line.product.sell_unit,
            unitPrice: Number(line.product.price),
            lineTotal: Math.round(Number(line.product.price) * line.quantity * 100) / 100,
        }));

        try {
            const response = await post('/api/pos/gcash/initiate', {
                cart_items: cart.map((line) => ({
                    product_id: line.product.id,
                    quantity: line.quantity,
                })),
                dev_mode: isAdmin && devMode,
            });

            const qrDataUrl = await QRCode.toDataURL(response.invoice_url, {
                width: 220,
                margin: 2,
                color: { dark: '#0f172a', light: '#ffffff' },
            });

            setGcashSession({
                invoiceId: response.invoice_id,
                externalId: response.external_id,
                invoiceUrl: response.invoice_url,
                qrDataUrl,
                totalAmount: response.total_amount,
                sandbox: Boolean(response.sandbox),
                status: response.status ?? 'PENDING',
                itemsSnapshot,
            });
        } catch (err) {
            if (err.status === 401) {
                navigate('/login', { replace: true });
                return;
            }
            if (err.status === 409) {
                const productId = err.payload?.product_id;
                if (productId !== undefined) {
                    setQuantity(productId, err.payload?.available_stock ?? 0);
                }
            }
            setCheckoutError(validationMessages(err)[0] ?? err.message ?? 'Could not start GCash payment.');
        } finally {
            setGcashLoading(false);
        }
    }

    useEffect(() => {
        if (!gcashSession || gcashSession.status !== 'PENDING') {
            return undefined;
        }

        let cancelled = false;
        let inFlight = false;

        async function pollStatus() {
            if (cancelled || inFlight) return;
            inFlight = true;
            try {
                const res = await get(`/api/pos/gcash/${encodeURIComponent(gcashSession.invoiceId)}/status`);
                if (cancelled) return;

                if (res.completed && res.status === 'PAID') {
                    const snapshot = gcashSession.itemsSnapshot;
                    setGcashSession(null);
                    setGcashError(null);
                    setReceipt({
                        saleId: res.sale_id,
                        channel: res.channel ?? channel,
                        paymentMethod: 'gcash',
                        paymentReference: res.payment_reference ?? gcashSession.invoiceId,
                        cashier: user?.name || (isAdmin ? 'Administrator' : 'Cashier'),
                        createdAt: new Date().toISOString(),
                        items: snapshot,
                        total: res.total_amount,
                        payment: res.payment_amount,
                        change: 0,
                        stockUpdates: res.products ?? [],
                    });
                    notifyConnectedNav('saleCompleted', 1);
                    setSalesVersion((value) => value + 1);
                    return;
                }

                if (res.status === 'EXPIRED' || res.status === 'FAILED') {
                    setGcashSession((prev) => (prev ? { ...prev, status: res.status } : null));
                    setGcashError(
                        res.status === 'EXPIRED'
                            ? 'This GCash QR session has expired. Close and generate a new one.'
                            : (res.message ?? 'GCash payment could not be completed.'),
                    );
                }
            } catch (err) {
                if (cancelled) return;
                if (err.status === 404 || err.status === 409) {
                    setGcashSession((prev) => (prev ? { ...prev, status: 'FAILED' } : null));
                    setGcashError(err.message ?? 'GCash payment session could not be verified.');
                }
            } finally {
                inFlight = false;
            }
        }

        const timer = window.setInterval(pollStatus, 2500);
        return () => {
            cancelled = true;
            window.clearInterval(timer);
        };
    }, [gcashSession, channel]);

    function finalizeSaleUi() {
        const updates = receipt?.stockUpdates ?? [];
        if (updates.length > 0) {
            const updateMap = new Map(updates.map((row) => [row.id, row]));
            setItems((current) => {
                const bought = [];
                const rest = [];
                for (const item of current) {
                    const updated = updateMap.get(item.id);
                    if (updated) {
                        bought.push({ ...item, ...updated });
                    } else {
                        rest.push(item);
                    }
                }
                return [...bought, ...rest];
            });
            setPage(1);
        }

        setCart([]);
        setPayment('');
        setReceipt(null);
    }

    /**
     * Dismiss the receipt and confirm the completed sale with a toast. The
     * receipt modal is the transaction summary; this is the "done" signal once
     * the cashier clicks "New sale". Closing via backdrop/Esc only resets.
     */
    function dismissReceipt() {
        const saleId = receipt?.saleId;
        const saleTotal = receipt?.total;

        finalizeSaleUi();
        setToast(
            saleId
                ? `Sale ${receiptNo(saleId)} completed successfully. Total ${formatPeso(saleTotal ?? 0)}.`
                : 'Purchase completed successfully.',
        );
    }

    return (
        <div className="page">
            <section className="page-hero">
                <header className="page-head">
                    <div>
                        <div className="page-title">
                            <h2>{isAdmin ? 'Point of Sale Checkout (Admin)' : 'Point of Sale (Cashier)'}</h2>
                        </div>
                        <p>
                            {isAdmin
                                ? 'Sell products and take payments.'
                                : 'Click an item to add it to the cart, then take payment.'}
                        </p>
                    </div>
                </header>
            </section>

            {loading && (
                /* Loading phase: the hero above stays put while these sections
                   paint skeletons mirroring the real POS layout — no spinners. */
                <div className="page-loading-phase" aria-busy="true" aria-live="polite">
                    <div className="pos-layout">
                        <section className="pos-catalog-col">
                            <section className="card padded pos-filter-card">
                                <div className="filter-head">
                                    <div style={{ flex: 1, minWidth: 0 }}>
                                        <span className="skeleton skeleton-lg" style={{ marginBottom: 8 }} />
                                        <span className="skeleton skeleton-line skeleton-sm" />
                                    </div>
                                </div>
                                <div className="filter-shell">
                                    <div className="filter-grid">
                                        {[0, 1, 2, 3].map((i) => (
                                            <div key={i} className="field">
                                                <span className="skeleton skeleton-sm" />
                                                <span className="skeleton" style={{ height: 42 }} />
                                            </div>
                                        ))}
                                        <div className="field">
                                            <span className="sr-only">Clear filters</span>
                                            <span className="skeleton" style={{ height: 42, width: 108 }} />
                                        </div>
                                    </div>
                                </div>
                            </section>
                        </section>

                        <div className="pos-shell pos-grid-shell">
                            <header className="filter-head pos-grid-head">
                                <div style={{ flex: 1, minWidth: 0 }}>
                                    <span className="skeleton skeleton-lg" style={{ marginBottom: 8 }} />
                                    <span className="skeleton skeleton-line skeleton-sm" />
                                </div>
                            </header>

                            <div className="pos-workspace">
                                <div className="pos-catalog-area">
                                    <div className="pos-grid">
                                        {[0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11].map((i) => (
                                            <article key={i} className="card pos-card skeleton-card" aria-hidden="true">
                                                <header>
                                                    <span className="skeleton" style={{ width: 64, height: 10 }} />
                                                    <span className="skeleton" style={{ width: 52, height: 20, borderRadius: 999 }} />
                                                </header>
                                                <span className="skeleton skeleton-line" style={{ width: '72%', height: 14 }} />
                                                <span className="skeleton skeleton-line skeleton-sm" style={{ width: '45%' }} />
                                                <footer>
                                                    <span className="skeleton" style={{ width: 60, height: 16 }} />
                                                    <span className="skeleton" style={{ width: 42, height: 10 }} />
                                                </footer>
                                            </article>
                                        ))}
                                    </div>
                                </div>

                                <aside className="cart-panel" aria-hidden="true">
                                    <section className="card cart-block">
                                        <div className="cart-block-head">
                                            <span className="skeleton" style={{ width: 48, height: 16 }} />
                                            <span className="skeleton" style={{ width: 42, height: 24 }} />
                                        </div>
                                        <ul className="cart-lines is-skeleton">
                                            {[0, 1, 2].map((i) => (
                                                <li key={i} className="cart-line">
                                                    <div className="cart-line-info">
                                                        <span className="skeleton skeleton-line" style={{ width: '75%', marginBottom: 6 }} />
                                                        <span className="skeleton skeleton-line skeleton-sm" style={{ width: '45%' }} />
                                                    </div>
                                                    <span className="skeleton" style={{ width: 72, height: 28, borderRadius: 8 }} />
                                                    <span className="skeleton" style={{ width: 48, height: 12 }} />
                                                    <span className="skeleton" style={{ width: 22, height: 22, borderRadius: 6 }} />
                                                </li>
                                            ))}
                                        </ul>
                                    </section>

                                    <section className="card cart-block">
                                        <div className="cart-block-head">
                                            <span className="skeleton" style={{ width: 64, height: 16 }} />
                                        </div>
                                        <div className="cart-summary">
                                            <div className="payment-mode-tabs" aria-hidden="true">
                                                <span className="skeleton" style={{ flex: 1, height: 32, borderRadius: 7 }} />
                                                <span className="skeleton" style={{ flex: 1, height: 32, borderRadius: 7 }} />
                                            </div>
                                            <div className="cart-row">
                                                <span className="skeleton" style={{ width: 60, height: 12 }} />
                                                <span className="skeleton" style={{ width: 54, height: 12 }} />
                                            </div>
                                            <div className="field">
                                                <span className="skeleton skeleton-sm" />
                                                <span className="skeleton" style={{ height: 42 }} />
                                            </div>
                                            <div className="quick-cash">
                                                {[0, 1, 2, 3, 4].map((i) => (
                                                    <span key={i} className="skeleton" style={{ width: 52, height: 30, borderRadius: 8 }} />
                                                ))}
                                            </div>
                                            <div className="cart-row">
                                                <span className="skeleton" style={{ width: 44, height: 12 }} />
                                                <span className="skeleton" style={{ width: 56, height: 12 }} />
                                            </div>
                                            <span className="skeleton" style={{ width: '100%', height: 46, borderRadius: 10 }} />
                                        </div>
                                    </section>
                                </aside>
                            </div>

                            <div className="pagination" aria-hidden="true">
                                <span className="skeleton" style={{ width: 34, height: 34 }} />
                                <span className="skeleton" style={{ width: 20, height: 12 }} />
                                <span className="skeleton" style={{ width: 34, height: 34 }} />
                            </div>
                        </div>
                    </div>
                </div>
            )}

            {!loading && (
            <div className="pos-layout">
                <section className="pos-catalog-col">
                    <section className="card padded pos-filter-card">
                        <div className="filter-head">
                            <div>
                                <h3>Search & Filter Options</h3>
                                <p className="muted">Narrow the catalogue by item name, SKU, category or stock status.</p>
                            </div>
                        </div>
                        <div className="filter-shell">
                            <div className="filter-grid">
                                <label className="field">
                                    <span>Search</span>
                                    <input
                                        type="search"
                                        placeholder="Item name, SKU or ID…"
                                        value={search}
                                        onChange={(event) => setSearch(event.target.value)}
                                    />
                                </label>
                                <label className="field">
                                    <span>Category</span>
                                    <select
                                        className="input"
                                        value={category}
                                        onChange={(event) => setCategory(event.target.value)}
                                    >
                                        <option value="">All categories</option>
                                        {categories.map((cat) => (
                                            <option key={cat} value={cat}>
                                                {cat}
                                            </option>
                                        ))}
                                    </select>
                                </label>
                                <label className="field">
                                    <span>Status</span>
                                    <select
                                        className="input"
                                        value={status}
                                        onChange={(event) => setStatus(event.target.value)}
                                    >
                                        <option value="">All statuses</option>
                                        <option value="in">In stock</option>
                                        <option value="low">Low stock</option>
                                        <option value="out">Out of stock</option>
                                    </select>
                                </label>
                                <label className="field">
                                    <span>Sort by</span>
                                    <select
                                        className="input"
                                        value={sort}
                                        onChange={(event) => setSort(event.target.value)}
                                    >
                                        <option value="">Newest first</option>
                                        <option value="name">Name A–Z</option>
                                        <option value="price-asc">Price: low to high</option>
                                        <option value="price-desc">Price: high to low</option>
                                    </select>
                                </label>
                                <div className="field">
                                    <span className="sr-only">Clear filters</span>
                                    <button
                                        type="button"
                                        className="btn btn-ghost"
                                        onClick={clearFilters}
                                        disabled={!search.trim() && !category && !status && !sort}
                                    >
                                        Clear Filters
                                    </button>
                                </div>
                            </div>
                        </div>
                    </section>
                </section>

                <div className="pos-shell pos-grid-shell">
                    <header className="filter-head pos-grid-head">
                        <div>
                            <h3>Product Catalogue List</h3>
                            <p className="muted">
                                Active products available for sale, with price and stock still available to add.
                            </p>
                        </div>
                    </header>
                    <div className="pos-workspace">
                        <div className="pos-catalog-area">
                            {error && <Alert tone="error">{error}</Alert>}

                            {!error && filtered.length > 0 && (
                                <div className={`pos-grid${paged.length >= 9 ? ' is-stretch' : ''}`}>
                                    {paged.map((item) => {
                                        const isDefect = Boolean(item.is_defect);
                                        const deactivated = isDefect || item.is_active === false || item.is_active === 0;
                                        const stock = Number(item.current_stock) || 0;
                                        // "left" is what can still be added, so it drops as
                                        // soon as the item is clicked into the cart.
                                        const available = availableOf(item);
                                        const out = !deactivated && stock <= 0;
                                        const allInCart = !deactivated && !out && available <= 0;
                                        const low = !deactivated && !out && !allInCart && available <= Number(item.reorder_threshold);
                                        const delta = cartDeltas[item.id];
                                        const inactiveLabel = isDefect
                                            ? 'Defect items'
                                            : (item.last_supplier_active === false ? 'Inactive supplier' : 'Deactivated');
                                        const nameLen = (item.name || '').trim().length;
                                        const nameSizeClass = nameLen > 40 ? 'is-very-long-name' : nameLen > 28 ? 'is-long-name' : '';

                                        return (
                                            <button
                                                key={item.id}
                                                type="button"
                                                className={`card pos-card pos-pick ${deactivated || out ? 'is-out' : low || allInCart ? 'is-low' : ''}`}
                                                onClick={() => addToCart(item)}
                                                disabled={deactivated || out || allInCart}
                                                title={
                                                    deactivated
                                                        ? inactiveLabel
                                                        : out
                                                          ? 'Out of stock'
                                                          : allInCart
                                                            ? 'All available stock is already in the cart'
                                                            : `Add ${item.name} to cart`
                                                }
                                            >
                                                {delta && (
                                                    <span
                                                        key={delta.key}
                                                        className={`pos-cart-delta ${delta.delta > 0 ? 'is-up' : 'is-down'}`}
                                                        onAnimationEnd={() => clearCartDelta(item.id, delta.key)}
                                                    >
                                                        {delta.delta > 0 ? `+${delta.delta}` : delta.delta}
                                                    </span>
                                                )}
                                                <header>
                                                    <span className="muted pos-card-category">{item.category || 'Uncategorised'}</span>
                                                </header>
                                                <h3 className={`pos-card-name${nameSizeClass ? ` ${nameSizeClass}` : ''}`}>{item.name}</h3>
                                                <div className="pos-card-meta">
                                                    <span className="mono muted pos-card-sku">{item.sku}</span>
                                                    <span className={`pill ${deactivated || out ? 'pill-danger' : low || allInCart ? 'pill-warn' : 'pill-ok'}`}>
                                                        {deactivated
                                                            ? inactiveLabel
                                                            : out
                                                              ? 'Out of stock'
                                                              : `${available} left`}
                                                    </span>
                                                </div>
                                                <footer>
                                                    <strong>{formatPeso(item.price)}</strong>
                                                    <span className="muted">per {item.sell_unit}</span>
                                                </footer>
                                            </button>
                                        );
                                    })}
                                </div>
                            )}

                            {!error && filtered.length === 0 && (
                                <div className="table-empty table-empty-solid">
                                    <span className="table-empty-icon" aria-hidden="true">
                                        <svg viewBox="0 0 24 24" width="24" height="24" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round">
                                            <circle cx="11" cy="11" r="8" />
                                            <path d="M21 21l-4.35-4.35" />
                                            <path d="M11 8v6M8 11h6" />
                                        </svg>
                                    </span>
                                    <p className="table-empty-title">
                                        {search.trim() || category || status ? 'No results found' : 'No products available'}
                                    </p>
                                    <p className="table-empty-sub">
                                        {search.trim() || category || status
                                            ? 'Try adjusting your search or filters.'
                                            : 'Add active products on the Products page to start selling.'}
                                    </p>
                                </div>
                            )}
                        </div>

                        <aside className="cart-panel">
                            <section className="card cart-block">
                                <div className="cart-block-head">
                                    <h3>Cart</h3>
                                    <button
                                        type="button"
                                        className="btn btn-ghost btn-sm"
                                        onClick={clearCart}
                                        disabled={cart.length === 0}
                                    >
                                        Clear
                                    </button>
                                </div>

                                {cart.length === 0 && <p className="muted cart-empty">Click items on the left to start a sale.</p>}

                                {cart.length > 0 && (
                                    <div className="cart-scroll-area">
                                        <div className="cart-scroll-slot">
                                            <button
                                                type="button"
                                                className={`cart-arrow-btn${cartScroll.up ? ' is-visible' : ''}`}
                                                onClick={() => scrollCartBy(-1)}
                                                tabIndex={cartScroll.up ? 0 : -1}
                                                aria-hidden={!cartScroll.up}
                                                aria-label="Scroll up cart items"
                                                title="Scroll up"
                                            >
                                                <svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                                                    <path d="m18 15-6-6-6 6" />
                                                </svg>
                                            </button>
                                        </div>

                                        <ul
                                            ref={cartListRef}
                                            className="cart-lines"
                                            onScroll={syncCartScroll}
                                        >
                                            {cart.map((line) => (
                                                <li key={line.product.id} className="cart-line">
                                                    <button
                                                        type="button"
                                                        className="cart-remove"
                                                        onClick={() => removeLine(line.product.id)}
                                                        aria-label={`Remove ${line.product.name}`}
                                                        title={`Remove ${line.product.name}`}
                                                    >
                                                        ✕
                                                    </button>
                                                    <div className="cart-line-info" title={line.product.name}>
                                                        <strong>{line.product.name}</strong>
                                                        <small className="cart-line-subprice">
                                                            {formatPeso(Number(line.product.price) * line.quantity)}
                                                        </small>
                                                    </div>
                                                    <div className="stepper">
                                                        <button type="button" onClick={() => setQuantity(line.product.id, line.quantity - 1)} aria-label="Decrease">
                                                            −
                                                        </button>
                                                        <input
                                                            type="number"
                                                            min="1"
                                                            max={stockOf(line.product.id)}
                                                            value={line.quantity}
                                                            onChange={(event) => setQuantity(line.product.id, event.target.value)}
                                                        />
                                                        <button
                                                            type="button"
                                                            onClick={() => addToCart(line.product)}
                                                            disabled={line.quantity >= stockOf(line.product.id)}
                                                            aria-label="Increase"
                                                        >
                                                            +
                                                        </button>
                                                    </div>
                                                </li>
                                            ))}
                                        </ul>

                                        <div className="cart-scroll-slot">
                                            <button
                                                type="button"
                                                className={`cart-arrow-btn${cartScroll.down ? ' is-visible' : ''}`}
                                                onClick={() => scrollCartBy(1)}
                                                tabIndex={cartScroll.down ? 0 : -1}
                                                aria-hidden={!cartScroll.down}
                                                aria-label="Scroll down cart items"
                                                title="Scroll down"
                                            >
                                                <svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                                                    <path d="m6 9 6 6 6-6" />
                                                </svg>
                                            </button>
                                        </div>
                                    </div>
                                )}

                            </section>

                            <section className="card cart-block">
                                <div className="cart-block-head">
                                    <h3>Payment</h3>
                                </div>

                                <div className="cart-summary">
                                    <div className="payment-mode-tabs" role="tablist" aria-label="Payment method">
                                        <button
                                            type="button"
                                            role="tab"
                                            aria-selected={paymentMode === 'cash'}
                                            className={`payment-mode-tab${paymentMode === 'cash' ? ' is-active' : ''}`}
                                            onClick={() => {
                                                setPaymentMode('cash');
                                                setCheckoutError(null);
                                            }}
                                        >
                                            Cash
                                        </button>
                                        <button
                                            type="button"
                                            role="tab"
                                            aria-selected={paymentMode === 'gcash'}
                                            className={`payment-mode-tab${paymentMode === 'gcash' ? ' is-active is-gcash' : ''}`}
                                            onClick={() => {
                                                setPaymentMode('gcash');
                                                setCheckoutError(null);
                                            }}
                                        >
                                            GCash
                                        </button>
                                    </div>

                                    <div className="cart-row">
                                        <span>Subtotal</span>
                                        <strong>{formatPeso(total)}</strong>
                                    </div>

                                    <div className="payment-mode-stack">
                                        <div
                                            className={`payment-mode-body${paymentMode === 'cash' ? ' is-active' : ''}`}
                                            aria-hidden={paymentMode !== 'cash'}
                                        >
                                            <div className="payment-mode-fields">
                                                <label className="field">
                                                    <span>Payment received</span>
                                                    <input
                                                        type="number"
                                                        min="0"
                                                        step="0.01"
                                                        placeholder="0.00"
                                                        value={payment}
                                                        tabIndex={paymentMode === 'cash' ? 0 : -1}
                                                        onChange={(event) => setPayment(event.target.value)}
                                                    />
                                                </label>

                                                <div className="quick-cash">
                                                    <button
                                                        type="button"
                                                        className="btn btn-ghost btn-sm"
                                                        tabIndex={paymentMode === 'cash' ? 0 : -1}
                                                        onClick={() => setPayment(total > 0 ? total.toFixed(2) : '0.00')}
                                                        disabled={cart.length === 0}
                                                    >
                                                        Exact
                                                    </button>
                                                    {QUICK_CASH.map((amount) => (
                                                        <button
                                                            key={amount}
                                                            type="button"
                                                            className="btn btn-ghost btn-sm"
                                                            tabIndex={paymentMode === 'cash' ? 0 : -1}
                                                            onClick={() => addCash(amount)}
                                                        >
                                                            ₱{amount}
                                                        </button>
                                                    ))}
                                                    <button
                                                        type="button"
                                                        className="btn btn-danger btn-sm"
                                                        tabIndex={paymentMode === 'cash' ? 0 : -1}
                                                        onClick={() => setPayment('')}
                                                        disabled={!payment}
                                                    >
                                                        Clear
                                                    </button>
                                                </div>

                                                <div className={`cart-row change-row ${change < 0 ? 'is-short' : ''}`}>
                                                    <span>{change < 0 ? 'Still needed' : 'Change'}</span>
                                                    <strong>{formatPeso(Math.abs(change))}</strong>
                                                </div>

                                                {paymentMode === 'cash' && checkoutError && (
                                                    <Alert tone="error">{checkoutError}</Alert>
                                                )}
                                            </div>

                                            <button
                                                type="button"
                                                className="btn btn-primary btn-lg btn-block"
                                                tabIndex={paymentMode === 'cash' ? 0 : -1}
                                                disabled={gcashLoading}
                                                onClick={() => {
                                                    if (!submitting && !confirmCheckoutOpen) {
                                                        handleOpenCheckout();
                                                    }
                                                }}
                                            >
                                                {`Checkout · ${formatPeso(total)}`}
                                            </button>
                                        </div>

                                        <div
                                            className={`payment-mode-body${paymentMode === 'gcash' ? ' is-active' : ''}`}
                                            aria-hidden={paymentMode !== 'gcash'}
                                        >
                                            <div className="payment-mode-fields">
                                                <div className="gcash-info-card">
                                                    <div className="gcash-info-head">
                                                        <strong>GCash QR Payment</strong>
                                                        <span className="gcash-info-badge">Online</span>
                                                    </div>
                                                    <p className="muted payment-mode-note">
                                                        Generates a scannable QR code for the exact cart total. No change calculation needed.
                                                    </p>
                                                    <div className="gcash-info-meta">
                                                        <span>Method</span>
                                                        <strong>Xendit GCash Sandbox</strong>
                                                    </div>
                                                </div>

                                                {paymentMode === 'gcash' && checkoutError && (
                                                    <Alert tone="error">{checkoutError}</Alert>
                                                )}
                                            </div>

                                            <button
                                                type="button"
                                                className="btn btn-gcash btn-lg btn-block"
                                                tabIndex={paymentMode === 'gcash' ? 0 : -1}
                                                disabled={submitting || gcashLoading}
                                                onClick={handleStartGcash}
                                            >
                                                {gcashLoading ? 'Generating GCash QR…' : `Process to G-Cash · ${formatPeso(total)}`}
                                            </button>
                                        </div>
                                    </div>
                                </div>
                            </section>
                        </aside>
                    </div>

                    {!error && filtered.length > 0 && (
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
                            <span className="page-detail">{Math.min(safePage * PER_PAGE, filtered.length)} of {filtered.length}</span>
                        </div>
                    )}
                </div>
            </div>
            )}

            {!loading && <PosRecentActivity refreshKey={salesVersion} channel={channel} />}

            {confirmCheckoutOpen && !receipt && (
                <Modal
                    title="Confirm checkout"
                    titleIcon={
                        <span className="modal-title-icon" aria-hidden="true">
                            <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                                <circle cx="12" cy="12" r="9" />
                                <path d="M12 11v5M12 8h.01" />
                            </svg>
                        </span>
                    }
                    noClose
                    className="modal-confirm-checkout-auto"
                    onClose={() => {
                        if (!submitting) {
                            setConfirmCheckoutOpen(false);
                        }
                    }}
                >
                    <div className="receipt">
                        <div style={{ textAlign: 'center', marginBottom: 10 }}>
                            <div style={{ fontSize: 16, fontWeight: 800, letterSpacing: '0.05em' }}>SMART-STOCK HARDWARE</div>
                        </div>

                        <dl className="receipt-dl" style={{ marginBottom: 10 }}>
                            <div className="receipt-dl-row">
                                <dt style={{ whiteSpace: 'nowrap', width: 'auto', maxWidth: 'none' }}>Cashier</dt>
                                <dd><strong>{user?.name || '—'}</strong></dd>
                            </div>
                            <div className="receipt-dl-row">
                                <dt style={{ whiteSpace: 'nowrap', width: 'auto', maxWidth: 'none' }}>Payment</dt>
                                <dd><strong>Cash</strong></dd>
                            </div>
                        </dl>

                        <div className="table-shell" style={{ marginBottom: 12, maxHeight: '36vh', overflowY: 'auto' }}>
                            <div className="table-wrap">
                                <table className="table" style={{ fontSize: 12.5, width: '100%' }}>
                                    <thead>
                                        <tr>
                                            <th style={{ padding: '6px 8px', whiteSpace: 'nowrap' }}>QUANTITY</th>
                                            <th style={{ padding: '6px 8px' }}>ARTICLES / ITEM</th>
                                            <th style={{ padding: '6px 8px', textAlign: 'right', whiteSpace: 'nowrap' }}>UNIT PRICE</th>
                                            <th style={{ padding: '6px 8px', textAlign: 'right', whiteSpace: 'nowrap' }}>AMOUNT</th>
                                        </tr>
                                    </thead>
                                    <tbody>
                                        {cart.map((line) => (
                                            <tr key={line.product.id}>
                                                <td style={{ padding: '6px 8px', whiteSpace: 'nowrap' }}>{line.quantity}</td>
                                                <td className="confirm-checkout-item" style={{ padding: '6px 8px' }}>{line.product.name}</td>
                                                <td style={{ padding: '6px 8px', textAlign: 'right', whiteSpace: 'nowrap' }}>{formatPeso(Number(line.product.price))}</td>
                                                <td style={{ padding: '6px 8px', textAlign: 'right', whiteSpace: 'nowrap' }}>
                                                    <strong>{formatPeso(Math.round(Number(line.product.price) * line.quantity * 100) / 100)}</strong>
                                                </td>
                                            </tr>
                                        ))}
                                    </tbody>
                                </table>
                            </div>
                        </div>

                        <dl className="receipt-dl">
                            <div className="receipt-dl-row receipt-dl-emphasis">
                                <dt style={{ whiteSpace: 'nowrap', width: 'auto', maxWidth: 'none' }}>TOTAL AMOUNT</dt>
                                <dd><strong>{formatPeso(total)}</strong></dd>
                            </div>
                            <div className="receipt-dl-row">
                                <dt style={{ whiteSpace: 'nowrap', width: 'auto', maxWidth: 'none' }}>Payment Received</dt>
                                <dd><strong>{formatPeso(paymentValue)}</strong></dd>
                            </div>
                            <div className="receipt-dl-row">
                                <dt style={{ whiteSpace: 'nowrap', width: 'auto', maxWidth: 'none' }}>Change</dt>
                                <dd><strong>{formatPeso(Math.max(0, change))}</strong></dd>
                            </div>
                        </dl>

                        <div className="modal-actions modal-actions-center">
                            <button
                                type="button"
                                className="btn btn-ghost"
                                disabled={submitting}
                                onClick={() => setConfirmCheckoutOpen(false)}
                            >
                                Cancel
                            </button>
                            <button
                                type="button"
                                className="btn btn-primary"
                                disabled={submitting}
                                onClick={handleCheckout}
                            >
                                {submitting ? 'Processing…' : 'Confirm payment'}
                            </button>
                        </div>
                    </div>
                </Modal>
            )}

            {receipt && (
                <Modal
                    title="Receipt details"
                    titleIcon={
                        <span className="modal-title-icon" aria-hidden="true">
                            <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                                <path d="M4 3h16v18l-2.5-1.5L15 21l-3-1.5L9 21l-2.5-1.5L4 21V3z" />
                                <path d="M8 8h8M8 12h8M8 16h5" />
                            </svg>
                        </span>
                    }
                    className="modal-receipt"
                    noClose
                    onClose={finalizeSaleUi}
                >
                    <SalesReceiptSlip
                        receiptNumber={receiptNo(receipt.saleId)}
                        dateText={receipt.createdAt}
                        cashierName={receipt.cashier || (isAdmin ? 'Administrator' : 'Cashier')}
                        paymentMethod={receipt.paymentMethod}
                        paymentReference={receipt.paymentReference}
                        items={receipt.items}
                        totalAmount={receipt.total}
                        paymentAmount={receipt.payment}
                        changeAmount={receipt.change}
                        closeLabel="Done"
                        closeVariant="primary"
                        onClose={dismissReceipt}
                    />
                </Modal>
            )}

            {gcashSession && (
                <Modal
                    title="GCash QR Payment"
                    titleIcon={
                        <span className="modal-title-icon" aria-hidden="true">
                            <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                                <rect x="3" y="3" width="7" height="7" rx="1" />
                                <rect x="14" y="3" width="7" height="7" rx="1" />
                                <rect x="3" y="14" width="7" height="7" rx="1" />
                                <path d="M14 14h3v3h-3zM18 18h3v3h-3zM14 20h2M20 14v2" />
                            </svg>
                        </span>
                    }
                    className="modal-gcash-wide"
                    onClose={() => {
                        setGcashSession(null);
                        setGcashError(null);
                    }}
                >
                    <div className="gcash-modal-grid">
                        {/* Left column: QR code & live confirmation status */}
                        <div className="gcash-qr-panel">
                            <div className="gcash-qr-box">
                                <img
                                    src={gcashSession.qrDataUrl}
                                    alt="Scan QR code to pay with GCash Sandbox"
                                    width={200}
                                    height={200}
                                />
                            </div>
                            <p className="muted gcash-qr-caption">
                                Scan with your phone camera or QR scanner
                            </p>
                            {gcashSession.status === 'PENDING' && (
                                <div className="gcash-status-row" role="status">
                                    <span className="gcash-pulse" aria-hidden="true" />
                                    <span>Waiting for confirmation…</span>
                                </div>
                            )}
                        </div>

                        {/* Right column: payment summary, reference & actions */}
                        <div className="gcash-details-panel">
                            {gcashSession.sandbox && (
                                <span className="gcash-sandbox-pill">
                                    SANDBOX TEST MODE
                                </span>
                            )}

                            <div className="gcash-amount-box">
                                <span className="muted">Amount to pay</span>
                                <strong>{formatPeso(gcashSession.totalAmount)}</strong>
                            </div>

                            <dl className="gcash-meta-list">
                                <div className="gcash-meta-row">
                                    <dt>Method</dt>
                                    <dd>GCash (Xendit)</dd>
                                </div>
                                <div className="gcash-meta-row">
                                    <dt>Items</dt>
                                    <dd>
                                        {(() => {
                                            const qty = cart.reduce((sum, line) => sum + line.quantity, 0);
                                            return `${qty} ${qty === 1 ? 'item' : 'items'}`;
                                        })()}
                                    </dd>
                                </div>
                                <div className="gcash-meta-row">
                                    <dt>Reference</dt>
                                    <dd className="mono">{gcashSession.externalId}</dd>
                                </div>
                            </dl>

                            <p className="muted gcash-hint">
                                {gcashSession.sandbox
                                    ? 'No real money will be deducted. The receipt will appear automatically once payment is confirmed.'
                                    : 'The receipt will appear automatically once payment is confirmed.'}
                            </p>

                            {gcashError && <Alert tone="error">{gcashError}</Alert>}
                        </div>
                    </div>

                    <div className="modal-actions modal-actions-center gcash-actions">
                        <button
                            type="button"
                            className="btn btn-ghost"
                            onClick={() => {
                                setGcashSession(null);
                                setGcashError(null);
                            }}
                        >
                            Cancel
                        </button>
                    </div>
                </Modal>
            )}

            {posNotice && (
                <MessageDialog
                    tone={posNotice.tone}
                    title={posNotice.title}
                    description={posNotice.description}
                    closeLabel="Got it"
                    onClose={() => setPosNotice(null)}
                />
            )}

            {toast && (
                <Toast tone="success" onClose={() => setToast(null)}>
                    {toast}
                </Toast>
            )}

            {isAdmin && (
                <CapacityCleanupModal
                    open={capacityCleanupOpen}
                    module="transactions"
                    label="Transactions"
                    count={capacityCount}
                    onClose={() => setCapacityCleanupOpen(false)}
                    onCleaned={(res) => {
                        setToast(res?.message || 'Old transactions cleaned up after backup.');
                        if (res?.status?.current != null) {
                            setCapacityCount(res.status.current);
                        }
                    }}
                />
            )}
        </div>
    );
}

