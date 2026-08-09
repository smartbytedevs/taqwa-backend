'use strict';

const { buildEmail } = require('./base');
const {
  escapeHtml,
  formatMinorUnits,
  orderSummaryHtml,
  orderSummaryText,
  deliveryAddressHtml,
} = require('./helpers');
const { NOTIFICATION_EVENT_CATEGORIES } = require('../notification.constants');

/**
 * Order lifecycle templates (Phase 11, ADR-0019).
 *
 * Data shape (built by the OrderService / AdminOrderService callers):
 *   {
 *     entityRef: <order id>,
 *     order: {
 *       orderNumber, status, paymentMethod, grandTotalMinorUnits,
 *       deliveryFeeMinorUnits,
 *       items: [{ productName, quantity, lineTotalMinorUnits }],
 *       delivery: { address: { fullName, phone, line1, line2, area, city, district, postalCode } },
 *     },
 *   }
 */

const category = NOTIFICATION_EVENT_CATEGORIES.ORDER;

const ORDER_PLACED = {
  key: 'ORDER_PLACED',
  category,
  render: ({ customer, data }) => {
    const order = data.order || {};
    const subject = `Order ${order.orderNumber || ''} received`;
    const paymentNote =
      order.paymentMethod === 'COD'
        ? '<p style="margin:0 0 16px;font-size:14px;color:#3f3f46;">You have chosen Cash on Delivery — please keep the order amount ready at delivery.</p>'
        : '<p style="margin:0 0 16px;font-size:14px;color:#3f3f46;">We will contact you with bank transfer details shortly.</p>';
    return buildEmail({
      customer,
      subject,
      title: 'Thank you for your order',
      bodyHtml: `${orderSummaryHtml(order)}${paymentNote}${deliveryAddressHtml(order)}
        <p style="margin:0;font-size:14px;color:#3f3f46;">Our team will confirm your order shortly.</p>`,
      bodyText: `Your order ${order.orderNumber || ''} has been placed successfully.\n\n${orderSummaryText(order)}\n\nOur team will confirm your order shortly.`,
    });
  },
};

const ORDER_CONFIRMED = {
  key: 'ORDER_CONFIRMED',
  category,
  render: ({ customer, data }) => {
    const order = data.order || {};
    const subject = `Order ${order.orderNumber || ''} confirmed`;
    return buildEmail({
      customer,
      subject,
      title: 'Your order is confirmed',
      bodyHtml: `<p style="margin:0 0 16px;font-size:14px;color:#3f3f46;">Great news — order ${escapeHtml(
        order.orderNumber || ''
      )} has been confirmed and is being prepared for delivery.</p>
        <p style="margin:0;font-size:14px;color:#3f3f46;">We will notify you when it is dispatched.</p>`,
      bodyText: `Order ${order.orderNumber || ''} has been confirmed and is being prepared for delivery.`,
    });
  },
};

const ORDER_PROCESSING = {
  key: 'ORDER_PROCESSING',
  category,
  render: ({ customer, data }) => {
    const order = data.order || {};
    const subject = `Order ${order.orderNumber || ''} is being processed`;
    return buildEmail({
      customer,
      subject,
      title: 'Your order is being processed',
      bodyHtml: `<p style="margin:0;font-size:14px;color:#3f3f46;">We are working on order ${escapeHtml(
        order.orderNumber || ''
      )}. You will receive a notification once it is handed to our courier.</p>`,
      bodyText: `Order ${order.orderNumber || ''} is being processed.`,
    });
  },
};

const ORDER_REJECTED = {
  key: 'ORDER_REJECTED',
  category,
  render: ({ customer, data }) => {
    const order = data.order || {};
    const subject = `Order ${order.orderNumber || ''} could not be confirmed`;
    return buildEmail({
      customer,
      subject,
      title: 'We could not confirm your order',
      bodyHtml: `<p style="margin:0 0 16px;font-size:14px;color:#3f3f46;">Unfortunately order ${escapeHtml(
        order.orderNumber || ''
      )} could not be confirmed. Any stock held for it has been released, and no payment has been taken.</p>
        <p style="margin:0;font-size:14px;color:#3f3f46;">If you believe this is a mistake, please contact our support team.</p>`,
      bodyText: `Order ${order.orderNumber || ''} could not be confirmed. No payment has been taken.`,
    });
  },
};

const ORDER_CANCELLED = {
  key: 'ORDER_CANCELLED',
  category,
  render: ({ customer, data }) => {
    const order = data.order || {};
    const subject = `Order ${order.orderNumber || ''} cancelled`;
    return buildEmail({
      customer,
      subject,
      title: 'Your order has been cancelled',
      bodyHtml: `<p style="margin:0 0 16px;font-size:14px;color:#3f3f46;">Order ${escapeHtml(
        order.orderNumber || ''
      )} has been cancelled. Any stock reserved for it has been released.</p>
        <p style="margin:0;font-size:14px;color:#3f3f46;">If you already sent a payment, our team will follow up with a refund.</p>`,
      bodyText: `Order ${order.orderNumber || ''} has been cancelled.`,
    });
  },
};

module.exports = {
  ORDER_PLACED,
  ORDER_CONFIRMED,
  ORDER_PROCESSING,
  ORDER_REJECTED,
  ORDER_CANCELLED,
};
