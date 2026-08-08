'use strict';

/**
 * Order & checkout constants (Phase 07, ADR-0015).
 *
 * All order money is INTEGER MINOR UNITS (paisa) — the same representation as
 * the product catalog (ADR-0013). Every amount is computed server-side at
 * checkout; client-supplied totals, discounts, and delivery fees are ignored.
 */

/**
 * Order status machine. REACHABLE states in Phase 07:
 *
 *   PENDING → CONFIRMED → PROCESSING   (staff/admin forward path)
 *   PENDING → REJECTED                  (staff/admin, terminal)
 *   PENDING | CONFIRMED → CANCELLED     (customer own + admin, terminal)
 *
 * SHIPPED / DELIVERED / RETURN_REQUESTED / RETURNED are RESERVED for future
 * phases (courier/returns) — they are unreachable in Phase 07 and any attempt
 * to reach them fails with ORDER_INVALID_STATE.
 */
const ORDER_STATUSES = Object.freeze({
  PENDING: 'PENDING',
  CONFIRMED: 'CONFIRMED',
  PROCESSING: 'PROCESSING',
  CANCELLED: 'CANCELLED',
  REJECTED: 'REJECTED',
  SHIPPED: 'SHIPPED',
  DELIVERED: 'DELIVERED',
  RETURN_REQUESTED: 'RETURN_REQUESTED',
  RETURNED: 'RETURNED',
});

const ORDER_STATUS_VALUES = Object.freeze(Object.values(ORDER_STATUSES));

const REACHABLE_ORDER_STATUSES = Object.freeze([
  ORDER_STATUSES.PENDING,
  ORDER_STATUSES.CONFIRMED,
  ORDER_STATUSES.PROCESSING,
  ORDER_STATUSES.CANCELLED,
  ORDER_STATUSES.REJECTED,
]);

const RESERVED_ORDER_STATUSES = Object.freeze([
  ORDER_STATUSES.SHIPPED,
  ORDER_STATUSES.DELIVERED,
  ORDER_STATUSES.RETURN_REQUESTED,
  ORDER_STATUSES.RETURNED,
]);

/**
 * Delivery zones (server-derived, NEVER client-supplied). The fee table is
 * PENDING business confirmation: both entries currently contribute 0, and
 * changing the amounts is a single-point change here.
 */
const DELIVERY_ZONES = Object.freeze({
  INSIDE_CHITTAGONG: 'INSIDE_CHITTAGONG',
  OUTSIDE_CHITTAGONG: 'OUTSIDE_CHITTAGONG',
});

const DELIVERY_ZONE_VALUES = Object.freeze(Object.values(DELIVERY_ZONES));

const DELIVERY_FEES_MINOR_UNITS = Object.freeze({
  [DELIVERY_ZONES.INSIDE_CHITTAGONG]: 0,
  [DELIVERY_ZONES.OUTSIDE_CHITTAGONG]: 0,
});

/**
 * Order payment methods. `COD` is the Phase 07 default (paid on delivery).
 * `MANUAL` (Phase 08, ADR-0016) opts the order into manual payment capture:
 * the customer submits a proof of payment against a PaymentMethod document
 * (`/api/v1/orders/:orderId/payment`) and staff/admin verify it. The order
 * value is still a server-controlled enum — never a client string.
 */
const PAYMENT_METHODS = Object.freeze({
  COD: 'COD',
  MANUAL: 'MANUAL',
});

const PAYMENT_METHOD_VALUES = Object.freeze(Object.values(PAYMENT_METHODS));

const ORDER_LIMITS = Object.freeze({
  IDEMPOTENCY_KEY_MAX: 100,
  NOTES_MAX: 1000,
  NOTE_MAX: 500,
  FULL_NAME_MAX: 150,
  PHONE_MAX: 30,
  LINE_MAX: 300,
  CITY_MAX: 100,
  AREA_MAX: 100,
  DISTRICT_MAX: 100,
  POSTAL_CODE_MAX: 20,
  COUNTRY: 'BD',
  ORDER_NUMBER_PREFIX: 'TAQ-',
  ORDER_NUMBER_SEQUENCE_WIDTH: 6,
  ORDER_NUMBER_RETRIES: 5,
});

/**
 * Whitelist of every client-writable order field. Shared by the validator and
 * the service to reject unknown/immutable/operator keys (`$set`, `_id`,
 * `customerId`, `userId`, `orderNumber`, `status`, `totals`, `deliveryFee`,
 * `discount`, `items`, ...). Prevents mass-assignment, operator injection, and
 * client-controlled money/status/identity. `customerId`, totals, zone, fee,
 * orderNumber, and status are ALWAYS server-derived.
 */
const ORDER_INPUT_FIELDS = Object.freeze(['delivery', 'notes', 'paymentMethod']);

const ORDER_MESSAGES = Object.freeze({
  ORDER_CREATED: 'Order created successfully',
  ORDERS_FETCHED: 'Orders retrieved successfully',
  ORDER_FETCHED: 'Order retrieved successfully',
  ORDER_CANCELLED: 'Order cancelled successfully',
  ORDER_CONFIRMED: 'Order confirmed successfully',
  ORDER_PROCESSED: 'Order processed successfully',
  ORDER_REJECTED: 'Order rejected successfully',
  ORDER_NOT_FOUND: 'Order not found',
  CART_EMPTY: 'Cart is empty',
  INVALID_ORDER: 'Invalid order data',
  INVALID_DELIVERY_ADDRESS: 'Invalid delivery address',
  CANCELLATION_NOT_ALLOWED: 'This order cannot be cancelled',
  CONFIRMATION_NOT_ALLOWED: 'This order cannot be confirmed',
  PROCESSING_NOT_ALLOWED: 'This order cannot be processed',
  REJECTION_NOT_ALLOWED: 'This order cannot be rejected',
  INVALID_STATE: 'Order is in an invalid state for this operation',
  IDEMPOTENCY_CONFLICT: 'Idempotency-Key conflict: a different order was already created with this key',
  CHECKOUT_FAILED: 'Checkout could not be completed',
  ORDER_NUMBER_GENERATION_FAILED: 'Could not generate a unique order number',
});

module.exports = {
  ORDER_STATUSES,
  ORDER_STATUS_VALUES,
  REACHABLE_ORDER_STATUSES,
  RESERVED_ORDER_STATUSES,
  DELIVERY_ZONES,
  DELIVERY_ZONE_VALUES,
  DELIVERY_FEES_MINOR_UNITS,
  PAYMENT_METHODS,
  PAYMENT_METHOD_VALUES,
  ORDER_LIMITS,
  ORDER_INPUT_FIELDS,
  ORDER_MESSAGES,
};
