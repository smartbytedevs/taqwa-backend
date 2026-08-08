'use strict';

const { ORDER_STATUSES } = require('./order.constants');

/**
 * Order state machine (Phase 07, ADR-0015).
 *
 * Reachable transitions:
 *
 *   PENDING  → CONFIRMED   (staff/admin confirm)
 *   CONFIRMED → PROCESSING (staff/admin process)
 *   PENDING  → REJECTED    (staff/admin reject; terminal)
 *   PENDING  → CANCELLED   (customer own / admin cancel; terminal)
 *   CONFIRMED → CANCELLED  (customer own / admin cancel; terminal)
 *
 * SHIPPED / DELIVERED / RETURN_REQUESTED / RETURNED are RESERVED for future
 * phases and have NO valid transition — any attempt surfaces
 * ORDER_INVALID_STATE.
 *
 * The transition table is the SINGLE source of truth; services derive the
 * allowed-from sets from it, so the state machine cannot drift from the
 * transition guards.
 */

/**
 * Map: target status → the set of source statuses from which it is reachable.
 * Only reachable targets appear; reserved targets are intentionally absent
 * (no valid transition → ORDER_INVALID_STATE).
 */
const VALID_TRANSITIONS = Object.freeze({
  [ORDER_STATUSES.CONFIRMED]: Object.freeze([ORDER_STATUSES.PENDING]),
  [ORDER_STATUSES.PROCESSING]: Object.freeze([ORDER_STATUSES.CONFIRMED]),
  [ORDER_STATUSES.REJECTED]: Object.freeze([ORDER_STATUSES.PENDING]),
  [ORDER_STATUSES.CANCELLED]: Object.freeze([
    ORDER_STATUSES.PENDING,
    ORDER_STATUSES.CONFIRMED,
  ]),
});

/**
 * Which actor may perform each transition. `customer` transitions are also
 * allowed for admin (a staff/admin cancelling via the admin surface); the
 * customer-facing cancel is restricted by the customer order service.
 */
const TRANSITION_ACTORS = Object.freeze({
  [ORDER_STATUSES.CONFIRMED]: Object.freeze(['admin', 'staff']),
  [ORDER_STATUSES.PROCESSING]: Object.freeze(['admin', 'staff']),
  [ORDER_STATUSES.REJECTED]: Object.freeze(['admin', 'staff']),
  [ORDER_STATUSES.CANCELLED]: Object.freeze(['customer', 'admin']),
});

function canTransition(fromStatus, toStatus) {
  const sources = VALID_TRANSITIONS[toStatus];
  return Boolean(sources && sources.includes(fromStatus));
}

module.exports = {
  VALID_TRANSITIONS,
  TRANSITION_ACTORS,
  canTransition,
};
