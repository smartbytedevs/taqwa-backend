'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');

const { notificationTemplates } = require('../../../src/modules/notifications/templates');
const { NOTIFICATION_EVENT_TYPES } = require('../../../src/modules/notifications/notification.constants');

const CUSTOMER = { name: 'Ayesha', email: 'customer@taqwa.test', phone: '+971501234567' };
const DATA = {
  entityRef: 'pay-1',
  order: { orderNumber: 'TAQ-20260808-000001' },
  payment: { transactionReference: 'REF-1', amountMinorUnits: 248000 },
};

test('every NOTIFICATION_EVENT_TYPE has a registered template', () => {
  for (const eventType of Object.values(NOTIFICATION_EVENT_TYPES)) {
    const template = notificationTemplates[eventType];
    assert.ok(template, `missing template for ${eventType}`);
    assert.equal(template.key, eventType, `template key mismatch for ${eventType}`);
    assert.equal(typeof template.render, 'function', `template render missing for ${eventType}`);
  }
});

test('payment templates render the order number and formatted amount', () => {
  const submitted = notificationTemplates[NOTIFICATION_EVENT_TYPES.PAYMENT_SUBMITTED].render({
    customer: CUSTOMER,
    data: DATA,
  });
  assert.match(submitted.subject, /Payment received for order TAQ-20260808-000001/);
  assert.match(submitted.text, /2,480\.00/);
  assert.ok(submitted.html.includes('REF-1'), 'HTML includes the transaction reference');
  assert.ok(submitted.html);

  const verified = notificationTemplates[NOTIFICATION_EVENT_TYPES.PAYMENT_VERIFIED].render({
    customer: CUSTOMER,
    data: DATA,
  });
  assert.match(verified.subject, /Payment verified for order TAQ-20260808-000001/);
  assert.match(verified.text, /has been verified/);
});

test('rejected-payment template surfaces the staff note and HTML-escapes it', () => {
  const rejected = notificationTemplates[NOTIFICATION_EVENT_TYPES.PAYMENT_REJECTED].render({
    customer: CUSTOMER,
    data: { ...DATA, note: '<script>alert(1)</script> & "reason"' },
  });
  assert.match(rejected.subject, /Action needed: payment for order TAQ-20260808-000001/);
  assert.ok(rejected.html.includes('&lt;script&gt;'), 'note must be HTML-escaped');
  assert.ok(rejected.text.includes('resubmit your payment proof'));
});

test('templates tolerate missing optional data', () => {
  const submitted = notificationTemplates[NOTIFICATION_EVENT_TYPES.PAYMENT_SUBMITTED].render({
    customer: CUSTOMER,
    data: { entityRef: 'pay-2' },
  });
  assert.match(submitted.subject, /Payment received for order/);
  assert.ok(submitted.html && submitted.text);

  const rejected = notificationTemplates[NOTIFICATION_EVENT_TYPES.PAYMENT_REJECTED].render({
    customer: CUSTOMER,
    data: { order: { orderNumber: null }, note: null },
  });
  assert.match(rejected.subject, /Action needed/);
});
