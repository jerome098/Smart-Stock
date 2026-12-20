import { formatPeso } from '../lib/format.js';

function escapeHtml(text) {
    return String(text ?? '')
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;');
}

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
        const rowsHtml = items.map((item) => `
            <tr>
                <td class="c">${escapeHtml(item.quantity)}</td>
                <td>${escapeHtml(item.name)}</td>
                <td class="r">${escapeHtml(formatPeso(item.unitPrice))}</td>
                <td class="r"><strong>${escapeHtml(formatPeso(item.lineTotal))}</strong></td>
            </tr>
        `).join('');

        const padHtml = Array.from({ length: padCount })
            .map(() => '<tr><td>&nbsp;</td><td>&nbsp;</td><td>&nbsp;</td><td>&nbsp;</td></tr>')
            .join('');

        const paymentRows = isGcash
            ? `<tr><td colspan="3" class="sub-lbl">Amount Paid</td><td class="r">${escapeHtml(formatPeso(paymentAmount))}</td></tr>`
            : `<tr><td colspan="3" class="sub-lbl">Payment Received</td><td class="r">${escapeHtml(formatPeso(paymentAmount))}</td></tr>
               <tr><td colspan="3" class="sub-lbl">Change</td><td class="r">${escapeHtml(formatPeso(changeAmount))}</td></tr>`;

        const channelRow = channelLabel
            ? `<div class="field"><span class="lbl">Channel:</span><span class="val">${escapeHtml(channelLabel)}</span></div>`
            : '';

        const refRow = isGcash && paymentReference
            ? `<div class="field"><span class="lbl">Reference:</span><span class="val">${escapeHtml(paymentReference)}</span></div>`
            : '';

        const refundBlock = refundInfo
            ? `<div class="refund-box">
                 <strong>REFUNDED</strong>${refundInfo.refundedAt ? ` (${escapeHtml(refundInfo.refundedAt)})` : ''}
                 <div>Refunded via: ${escapeHtml(refundInfo.method === 'gcash' ? 'GCash' : 'Cash')}</div>
                 ${refundInfo.reason ? `<div>Reason: ${escapeHtml(refundInfo.reason)}</div>` : ''}
               </div>`
            : '';

        const iframe = document.createElement('iframe');
        iframe.style.position = 'fixed';
        iframe.style.right = '0';
        iframe.style.bottom = '0';
        iframe.style.width = '0';
        iframe.style.height = '0';
        iframe.style.border = '0';
        document.body.appendChild(iframe);

        const doc = iframe.contentWindow.document;
        doc.open();
        doc.write(`<!doctype html>
<html>
<head>
<meta charset="utf-8" />
<title>Sales Receipt ${escapeHtml(receiptNumber)}</title>
<style>
  * { box-sizing: border-box; }
  body { font-family: "Segoe UI", Arial, sans-serif; color: #1b2430; margin: 0; padding: 20px; background: #fff; }
  .paper { max-width: 460px; margin: 0 auto; border: 1.5px solid #2b3a4a; padding: 16px 18px; background: #fcfbf7; }
  .top { display: flex; justify-content: space-between; align-items: flex-start; border-bottom: 2px solid #2b3a4a; padding-bottom: 10px; margin-bottom: 10px; gap: 12px; }
  .store { font-size: 16px; font-weight: 900; letter-spacing: 0.04em; display: block; }
  .badge { display: inline-block; margin-top: 4px; padding: 2px 8px; border: 1px solid #2b3a4a; font-size: 10px; font-weight: 800; letter-spacing: 0.14em; }
  .serial { text-align: right; font-family: Consolas, monospace; }
  .no-lbl { font-size: 11px; color: #555; margin-right: 4px; }
  .no-val { font-size: 15px; font-weight: 800; color: #c81e1e; }
  .fields { margin-bottom: 10px; font-size: 12px; }
  .field-row { display: flex; gap: 12px; }
  .field { flex: 1; display: flex; gap: 6px; border-bottom: 1px solid #9aa5b1; padding: 4px 0 3px; }
  .lbl { color: #52606d; font-weight: 600; white-space: nowrap; }
  .val { font-weight: 600; color: #1b2430; }
  table { width: 100%; border-collapse: collapse; font-size: 12px; border: 1.5px solid #2b3a4a; }
  th, td { border: 1px solid #9aa5b1; padding: 5px 7px; }
  th { background: #eef1f4; font-size: 10.5px; font-weight: 800; letter-spacing: 0.05em; text-align: left; }
  th.r, td.r { text-align: right; white-space: nowrap; }
  th.c, td.c { text-align: center; width: 42px; }
  tfoot .grand td { background: #eef1f4; font-weight: 800; font-size: 13px; border-top: 1.5px solid #2b3a4a; }
  .sub-lbl { text-align: right; color: #52606d; font-weight: 600; }
  .refund-box { margin-top: 10px; padding: 8px 10px; border: 1px solid #c81e1e; background: #fef2f2; color: #991b1b; font-size: 11.5px; line-height: 1.45; }
  .foot { text-align: center; font-size: 11.5px; color: #52606d; margin: 10px 0 0; font-style: italic; }
</style>
</head>
<body>
  <div class="paper">
    <div class="top">
      <div>
        <span class="store">SMART-STOCK HARDWARE</span>
        <span class="badge">SALES RECEIPT</span>
      </div>
      <div class="serial">
        <span class="no-lbl">No.</span><span class="no-val">${escapeHtml(receiptNumber)}</span>
      </div>
    </div>
    <div class="fields">
      <div class="field"><span class="lbl">Date:</span><span class="val">${escapeHtml(formattedDate)}</span></div>
      <div class="field-row">
        <div class="field"><span class="lbl">Cashier:</span><span class="val">${escapeHtml(cashierName)}</span></div>
        <div class="field"><span class="lbl">Payment:</span><span class="val">${escapeHtml(paymentText)}</span></div>
      </div>
      ${channelRow}
      ${refRow}
    </div>
    <table>
      <thead>
        <tr>
          <th class="c">QUANTITY</th>
          <th>ARTICLES / ITEM</th>
          <th class="r">UNIT PRICE</th>
          <th class="r">AMOUNT</th>
        </tr>
      </thead>
      <tbody>${rowsHtml}${padHtml}</tbody>
      <tfoot>
        <tr class="grand"><td colspan="3" style="text-align:right;">TOTAL AMOUNT</td><td class="r">${escapeHtml(formatPeso(totalAmount))}</td></tr>
        ${paymentRows}
      </tfoot>
    </table>
    ${refundBlock}
    <p class="foot">Thank you for your purchase.</p>
  </div>
</body>
</html>`);
        doc.close();
        iframe.contentWindow.focus();
        iframe.contentWindow.print();
        window.setTimeout(() => {
            if (iframe.parentNode) iframe.parentNode.removeChild(iframe);
        }, 1000);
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
