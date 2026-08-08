'use strict';

process.env.NODE_ENV = 'test';

const { test } = require('node:test');
const assert = require('node:assert/strict');

const {
  VALID_TRANSITIONS,
  TRANSITION_ACTORS,
  canTransition,
} = require('../../../src/modules/orders/order.state-machine');
const {
  ORDER_STATUSES,
  REACHABLE_ORDER_STATUSES,
  RESERVED_ORDER_STATUSES,
} = require('../../../src/modules/orders/order.constants');

test('every reachable forward transition is allowed', () => {
  assert.equal(canTransition(ORDER_STATUSES.PENDING, ORDER_STATUSES.CONFIRMED), true);
  assert.equal(canTransition(ORDER_STATUSES.CONFIRMED, ORDER_STATUSES.PROCESSING), true);
});

test('terminal transitions are allowed exactly from their reachable sources', () => {
  assert.equal(canTransition(ORDER_STATUSES.PENDING, ORDER_STATUSES.REJECTED), true);
  assert.equal(canTransition(ORDER_STATUSES.CONFIRMED, ORDER_STATUSES.REJECTED), false);

  assert.equal(canTransition(ORDER_STATUSES.PENDING, ORDER_STATUSES.CANCELLED), true);
  assert.equal(canTransition(ORDER_STATUSES.CONFIRMED, ORDER_STATUSES.CANCELLED), true);
  assert.equal(canTransition(ORDER_STATUSES.PROCESSING, ORDER_STATUSES.CANCELLED), false);
  assert.equal(canTransition(ORDER_STATUSES.REJECTED, ORDER_STATUSES.CANCELLED), false);
});

test('the state machine is acyclic for reachable states', () => {
  for (const to of Object.keys(VALID_TRANSITIONS)) {
    for (const from of Object.keys(VALID_TRANSITIONS)) {
      if (canTransition(from, to)) {
        assert.equal(
          canTransition(to, from),
          false,
          `${from} -> ${to} must not have a reverse edge`
        );
      }
    }
  }
});

test('reserved (future-phase) states have no valid transition', () => {
  for (const reserved of RESERVED_ORDER_STATUSES) {
    for (const from of [...REACHABLE_ORDER_STATUSES, ...RESERVED_ORDER_STATUSES]) {
      assert.equal(canTransition(from, reserved), false, `${from} -> ${reserved} must be blocked`);
    }
  }
});

test('unknown statuses are never transitionable', () => {
  assert.equal(canTransition('UNKNOWN', ORDER_STATUSES.CONFIRMED), false);
  assert.equal(canTransition(ORDER_STATUSES.PENDING, 'UNKNOWN'), false);
  assert.equal(canTransition(undefined, ORDER_STATUSES.CONFIRMED), false);
});

test('confirm/process/reject are admin+staff; cancel is customer+admin', () => {
  assert.deepEqual(TRANSITION_ACTORS[ORDER_STATUSES.CONFIRMED], ['admin', 'staff']);
  assert.deepEqual(TRANSITION_ACTORS[ORDER_STATUSES.PROCESSING], ['admin', 'staff']);
  assert.deepEqual(TRANSITION_ACTORS[ORDER_STATUSES.REJECTED], ['admin', 'staff']);
  assert.deepEqual(TRANSITION_ACTORS[ORDER_STATUSES.CANCELLED], ['customer', 'admin']);
});
