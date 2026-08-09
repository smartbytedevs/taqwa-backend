'use strict';

const orderTemplates = require('./order.templates');
const paymentTemplates = require('./payment.templates');
const courierTemplates = require('./courier.templates');
const returnTemplates = require('./return.templates');
const refundTemplates = require('./refund.templates');

/**
 * Notification template registry (Phase 11, ADR-0019).
 *
 * Maps NOTIFICATION_EVENT_TYPES → `{ key, category, render }`. `render` takes
 * `{ customer, data }` and returns `{ subject, html, text }` (customer =
 * `{ name, email, phone }`, data = the sanitized event payload built by the
 * calling business service). The registry is injected into the
 * NotificationService, so tests can substitute a stub registry.
 */
const notificationTemplates = Object.freeze({
  ...orderTemplates,
  ...paymentTemplates,
  ...courierTemplates,
  ...returnTemplates,
  ...refundTemplates,
});

const TEMPLATE_KEYS = Object.freeze(Object.keys(notificationTemplates));

module.exports = { notificationTemplates, TEMPLATE_KEYS };
