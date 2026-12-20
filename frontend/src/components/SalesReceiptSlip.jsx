import { formatPeso } from '../lib/format.js';

function formatReceiptDate(value) {
    if (!value) return '';
    // If already a human-formatted date string (e.g. from Transactions API),
    // return it directly; otherwise format ISO timestamps cleanly.
    const parsed = new Date(value);
    if (Number.isNaN(parsed.getTime())) {
        return String(value);
    }
    return parsed.toLocaleString('en-US', {
        month: 'short',
        day: 'numeric',
        year: 'numeric',
        hour: 'numeric',
        minute: '2-digit',
        hour12: true,
    });
}

/**
 * Shared authentic Philippine hardware store paper receipt ("resibo") slip.
 * Used by both POS Checkout (after completing a sale) and Transactions (view / reprint).
 */
export default function SalesReceiptSlip({
    receiptNumber,
    dateText,
    cashierName,
    paymentMethod = 'cash',
    paymentReference = null,
    channelLabel = null,
    items = [],
    totalAmount = 0,
    paymentAmount = 0,
    changeAmount = 0,
    refundInfo = null,
    closeLabel = 'Done',
    closeVariant = 'primary',
    onClose,
}) {
    const isGcash = paymentMethod === 'gcash';
    const paymentText = isGcash ? 'GCash (Online)' : 'Cash';
    const formattedDate = formatReceiptDate(dateText);
    const padCount = Math.max(0, 4 - items.length);

    function handlePrint() {
        // Clone the rendered .receipt-paper directly into document.body so @media print
        // can hide #root with display:none — 100% CSP-safe on Render and never blank/clipped.
        const source = document.querySelector('.modal-receipt .receipt-paper');
        if (!source) {
            window.print();
            return;
        }

        const existing = document.getElementById('smartstock-print-root');
        if (existing) existing.remove();

        const printRoot = document.createElement('div');
        printRoot.id = 'smartstock-print-root';
        printRoot.appendChild(source.cloneNode(true));
        document.body.appendChild(printRoot);

        const prevTitle = document.title;
        document.title = `Sales Receipt ${receiptNumber}`;
        document.body.classList.add('is-printing-receipt');

        const cleanup = () => {
            document.body.classList.remove('is-printing-receipt');
            document.title = prevTitle;
            const node = document.getElementById('smartstock-print-root');
            if (node) node.remove();
            window.removeEventListener('afterprint', cleanup);
        };
        window.addEventListener('afterprint', cleanup);
        window.print();
    }

    return (
        <div className="receipt-paper-wrap">
            <div className="receipt-paper">
                <div className="receipt-paper-top">
                    <div className="receipt-paper-brand">
                        <strong className="receipt-paper-store">SMART-STOCK HARDWARE</strong>
                        <div className="receipt-paper-badges">
                            <span className="receipt-paper-badge">SALES RECEIPT</span>
                            {refundInfo && <span className="receipt-paper-badge is-refunded">REFUNDED</span>}
                        </div>
                    </div>
                    <div className="receipt-paper-serial">
                        <span className="receipt-paper-no-label">No.</span>
                        <strong className="mono receipt-paper-no">{receiptNumber}</strong>
                    </div>
                </div>

                <div className="receipt-paper-fields">
                    <div className="receipt-paper-field">
                        <span className="receipt-paper-label">Date:</span>
                        <span className="receipt-paper-value">{formattedDate}</span>
                    </div>
                    <div className="receipt-paper-field-row">
                        <div className="receipt-paper-field">
                            <span className="receipt-paper-label">Cashier:</span>
                            <span className="receipt-paper-value">{cashierName}</span>
                        </div>
                        <div className="receipt-paper-field">
                            <span className="receipt-paper-label">Payment:</span>
                            <span className="receipt-paper-value">{paymentText}</span>
                        </div>
                    </div>
                    {channelLabel && (
                        <div className="receipt-paper-field">
                            <span className="receipt-paper-label">Channel:</span>
                            <span className="receipt-paper-value">{channelLabel}</span>
                        </div>
                    )}
                    {isGcash && paymentReference && (
                        <div className="receipt-paper-field">
                            <span className="receipt-paper-label">Reference:</span>
                            <span className="receipt-paper-value mono">{paymentReference}</span>
                        </div>
                    )}
                </div>

                <div className={`receipt-paper-table-wrap${items.length > 6 ? ' is-scrollable' : ''}`}>
                    <table className="receipt-paper-table">
                        <thead>
                            <tr>
                                <th className="col-qty">QUANTITY</th>
                                <th className="col-item">ARTICLES / ITEM</th>
                                <th className="col-price">UNIT PRICE</th>
                                <th className="col-amt">AMOUNT</th>
                            </tr>
                        </thead>
                        <tbody>
                            {items.map((item, index) => (
                                <tr key={index}>
                                    <td className="col-qty mono">{item.quantity}</td>
                                    <td className="col-item">{item.name}</td>
                                    <td className="col-price mono">{formatPeso(item.unitPrice)}</td>
                                    <td className="col-amt mono"><strong>{formatPeso(item.lineTotal)}</strong></td>
                                </tr>
                            ))}
                            {Array.from({ length: padCount }).map((_, idx) => (
                                <tr key={`pad-${idx}`} className="receipt-paper-pad-row" aria-hidden="true">
                                    <td className="col-qty">&nbsp;</td>
                                    <td className="col-item">&nbsp;</td>
                                    <td className="col-price">&nbsp;</td>
                                    <td className="col-amt">&nbsp;</td>
                                </tr>
                            ))}
                        </tbody>
                        <tfoot>
                            <tr className="receipt-paper-grand">
                                <td colSpan={3} className="receipt-paper-total-label">TOTAL AMOUNT</td>
                                <td className="col-amt mono"><strong>{formatPeso(totalAmount)}</strong></td>
                            </tr>
                            {isGcash ? (
                                <tr>
                                    <td colSpan={3} className="receipt-paper-total-sub">Amount Paid</td>
                                    <td className="col-amt mono">{formatPeso(paymentAmount)}</td>
                                </tr>
                            ) : (
                                <>
                                    <tr>
                                        <td colSpan={3} className="receipt-paper-total-sub">Payment Received</td>
                                        <td className="col-amt mono">{formatPeso(paymentAmount)}</td>
                                    </tr>
                                    <tr>
                                        <td colSpan={3} className="receipt-paper-total-sub">Change</td>
                                        <td className="col-amt mono">{formatPeso(changeAmount)}</td>
                                    </tr>
                                </>
                            )}
                        </tfoot>
                    </table>
                </div>

                {refundInfo && (
                    <div className="receipt-paper-refund-box">
                        <strong>Refunded</strong>
                        {refundInfo.refundedAt ? ` (${refundInfo.refundedAt})` : ''}
                        {' · '}
                        Via {refundInfo.method === 'gcash' ? 'GCash' : 'Cash'}
                        {refundInfo.reason ? `: ${refundInfo.reason}` : ''}
                    </div>
                )}

                <p className="receipt-paper-footer">Thank you for your purchase.</p>
            </div>

            <div className="modal-actions modal-actions-center receipt-slip-actions">
                <button type="button" className="btn btn-ghost" onClick={handlePrint}>
                    <svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                        <polyline points="6 9 6 2 18 2 18 9" />
                        <path d="M6 18H4a2 2 0 0 1-2-2v-5a2 2 0 0 1 2-2h16a2 2 0 0 1 2 2v5a2 2 0 0 1-2 2h-2" />
                        <rect x="6" y="14" width="12" height="8" />
                    </svg>
                    Print
                </button>
                <button
                    type="button"
                    className={closeVariant === 'primary' ? 'btn btn-primary' : 'btn btn-ghost'}
                    onClick={onClose}
                >
                    {closeLabel}
                </button>
            </div>
        </div>
    );
}
