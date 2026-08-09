'use strict';

/**
 * Shared template helpers (Phase 11, ADR-0019).
 *
 * All templates escape user-controlled values before interpolating into HTML.
 * Money is integer minor units (paisa) everywhere; `formatMinorUnits` renders
 * the BDT taka symbol (৳) with two decimal places.
 */

function escapeHtml(value) {
  return String(value == null ? '' : value)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function formatMinorUnits(value) {
  const minor = Number(value) || 0;
  const taka = (minor / 100).toLocaleString('en-US', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  });
  return `\u09F3${taka}`;
}

function formatDate(value) {
  if (!value) {
    return '';
  }
  const date = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(date.getTime())) {
    return '';
  }
  return date.toISOString();
}

function orderSummaryHtml(order) {
  const items = (order && order.items) || [];
  if (items.length === 0) {
    return '<p style="margin:0 0 16px;font-size:14px;color:#3f3f46;">Order items were not captured.</p>';
  }
  const rows = items
    .map(
      (item) => `<tr>
        <td style="padding:8px 0;font-size:14px;color:#18181b;">${escapeHtml(item.productName)} × ${Number(item.quantity) || 0}</td>
        <td align="right" style="padding:8px 0;font-size:14px;color:#18181b;">${formatMinorUnits(item.lineTotalMinorUnits)}</td>
      </tr>`
    )
    .join('');
  return `<table role="presentation" width="100%" style="border-collapse:collapse;">
    <thead>
      <tr>
        <th align="left" style="padding:6px 0;font-size:12px;color:#71717a;border-bottom:1px solid #e4e4e7;">Item</th>
        <th align="right" style="padding:6px 0;font-size:12px;color:#71717a;border-bottom:1px solid #e4e4e7;">Total</th>
      </tr>
    </thead>
    <tbody>${rows}</tbody>
    <tfoot>
      <tr>
        <td style="padding:8px 0;font-size:13px;color:#3f3f46;">Delivery</td>
        <td align="right" style="padding:8px 0;font-size:13px;color:#3f3f46;">${formatMinorUnits(order.deliveryFeeMinorUnits)}</td>
      </tr>
      <tr>
        <td style="padding:8px 0;font-size:13px;font-weight:600;color:#18181b;">Order total</td>
        <td align="right" style="padding:8px 0;font-size:13px;font-weight:600;color:#18181b;">${formatMinorUnits(order.grandTotalMinorUnits)}</td>
      </tr>
    </tfoot>
  </table>`;
}

function orderSummaryText(order) {
  const items = (order && order.items) || [];
  const lines = items.map(
    (item) =>
      `${escapeHtml(item.productName)} × ${Number(item.quantity) || 0} — ${formatMinorUnits(item.lineTotalMinorUnits)}`
  );
  if (order.deliveryFeeMinorUnits) {
    lines.push(`Delivery — ${formatMinorUnits(order.deliveryFeeMinorUnits)}`);
  }
  lines.push(`Order total — ${formatMinorUnits(order.grandTotalMinorUnits)}`);
  return lines.join('\n');
}

function deliveryAddressHtml(order) {
  const address = (order && order.delivery && order.delivery.address) || {};
  const parts = [
    address.fullName,
    address.phone,
    [address.line1, address.line2].filter(Boolean).join(', '),
    [address.area, address.city].filter(Boolean).join(', '),
    address.district,
    address.postalCode,
  ].filter(Boolean);
  if (parts.length === 0) {
    return '';
  }
  return `<p style="margin:0 0 16px;font-size:14px;color:#3f3f46;">Delivering to:<br>${parts
    .map(escapeHtml)
    .join('<br>')}</p>`;
}

module.exports = {
  escapeHtml,
  formatMinorUnits,
  formatDate,
  orderSummaryHtml,
  orderSummaryText,
  deliveryAddressHtml,
};
