'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');

const { NotificationService, createMaybeNotify } = require('../../../src/modules/notifications/notification.service');
const {
  NOTIFICATION_EVENT_TYPES,
  NOTIFICATION_STATUSES,
} = require('../../../src/modules/notifications/notification.constants');
const {
  NOTIFICATION_ERROR_CODES,
} = require('../../../src/modules/notifications/notification.errors');
const { notificationTemplates } = require('../../../src/modules/notifications/templates');
const { createMemoryEmailService } = require('../../../src/integrations/email/email.mock');

const CUSTOMER = '507f1f77bcf86cd799439111';

function makeUser(overrides = {}) {
  return {
    _id: CUSTOMER,
    email: 'customer@taqwa.test',
    displayName: 'Ayesha Customer',
    phone: '+971501234567',
    ...overrides,
  };
}

function createMemoryNotificationRepository(initial = []) {
  const docs = [...initial];
  let seq = 0;

  const find = (id) => docs.find((d) => String(d._id) === String(id)) || null;

  return {
    docs,

    async create(data) {
      const now = new Date();
      const doc = {
        _id: `notif-${++seq}`,
        ...data,
        status: NOTIFICATION_STATUSES.QUEUED,
        attempts: 0,
        createdAt: now,
        updatedAt: now,
      };
      docs.push(doc);
      return doc;
    },

    async findRecentDuplicate(recipient, eventType, entityRef, since) {
      const found = docs.find(
        (d) =>
          String(d.recipient) === String(recipient) &&
          d.eventType === eventType &&
          d.entityRef === String(entityRef) &&
          new Date(d.createdAt) >= new Date(since)
      );
      return found || null;
    },

    async markSent(id, { provider, providerRef, deliveredAt }) {
      const doc = find(id);
      Object.assign(doc, {
        status: NOTIFICATION_STATUSES.SENT,
        provider: provider || null,
        providerRef: providerRef || null,
        deliveredAt,
        attempts: doc.attempts + 1,
      });
      return doc;
    },

    async markFailed(id, { code, message, at }) {
      const doc = find(id);
      Object.assign(doc, {
        status: NOTIFICATION_STATUSES.FAILED,
        lastAttemptAt: at || new Date(),
        lastError: { code, message },
        attempts: doc.attempts + 1,
      });
      return doc;
    },

    async markSkipped(id, { reason, at }) {
      const doc = find(id);
      Object.assign(doc, {
        status: NOTIFICATION_STATUSES.SKIPPED,
        lastAttemptAt: at || new Date(),
        lastError: { code: 'SKIPPED', message: reason || null },
        attempts: doc.attempts + 1,
      });
      return doc;
    },
  };
}

function createMemoryUserRepository(users) {
  return {
    async findById(id) {
      return users.find((u) => String(u._id) === String(id)) || null;
    },
  };
}

function createHarness({
  users = [makeUser()],
  notifications = [],
  emailService = createMemoryEmailService(),
  enabled = true,
  dedupeWindowMs = 60 * 60 * 1000,
  templateRegistry = notificationTemplates,
} = {}) {
  const notificationRepo = createMemoryNotificationRepository(notifications);
  const userRepo = createMemoryUserRepository(users);
  const service = new NotificationService({
    notificationRepository: notificationRepo,
    userRepository: userRepo,
    templateRegistry,
    emailService,
    enabled,
    dedupeWindowMs,
  });
  return { service, notificationRepo, userRepo, emailService };
}

function paymentEventData(overrides = {}) {
  return {
    entityRef: 'pay-1',
    order: { orderNumber: 'TAQ-20260808-000001' },
    payment: { transactionReference: 'REF-1', amountMinorUnits: 248000 },
    ...overrides,
  };
}

test('notify renders the template, sends email, and marks the record SENT', async () => {
  const { service, notificationRepo, emailService } = createHarness();
  const notification = await service.notify({
    userId: CUSTOMER,
    eventType: NOTIFICATION_EVENT_TYPES.PAYMENT_VERIFIED,
    data: paymentEventData(),
  });

  assert.ok(notification);
  assert.equal(notification.status, NOTIFICATION_STATUSES.SENT);
  assert.equal(notification.eventType, NOTIFICATION_EVENT_TYPES.PAYMENT_VERIFIED);
  assert.equal(notification.recipient, CUSTOMER);
  assert.equal(notification.attempts, 1);
  assert.equal(notification.provider, 'mock');

  assert.equal(emailService.calls.sends.length, 1);
  const sent = emailService.calls.sends[0];
  assert.equal(sent.to, 'customer@taqwa.test');
  assert.match(sent.subject, /Payment verified for order TAQ-20260808-000001/);
  assert.match(sent.text, /2,480\.00/); // formatted minor units
  assert.equal(notificationRepo.docs[0].status, NOTIFICATION_STATUSES.SENT);
});

test('disabled service is a no-op: nothing persisted, nothing sent', async () => {
  const { service, notificationRepo, emailService } = createHarness({ enabled: false });
  const result = await service.notify({
    userId: CUSTOMER,
    eventType: NOTIFICATION_EVENT_TYPES.PAYMENT_SUBMITTED,
    data: paymentEventData(),
  });
  assert.equal(result, null);
  assert.equal(notificationRepo.docs.length, 0);
  assert.equal(emailService.calls.sends.length, 0);
});

test('unknown event type throws a controlled NotificationError', async () => {
  const { service } = createHarness();
  await assert.rejects(
    () => service.notify({ userId: CUSTOMER, eventType: 'NOT_A_REAL_EVENT', data: {} }),
    (err) =>
      err.code === NOTIFICATION_ERROR_CODES.UNKNOWN_EVENT_TYPE &&
      /Unknown notification event type/.test(err.message)
  );
});

test('a recipient without an email address is skipped silently', async () => {
  const { service, notificationRepo, emailService } = createHarness({
    users: [makeUser({ email: undefined })],
  });
  const result = await service.notify({
    userId: CUSTOMER,
    eventType: NOTIFICATION_EVENT_TYPES.PAYMENT_SUBMITTED,
    data: paymentEventData(),
  });
  assert.equal(result, null);
  assert.equal(notificationRepo.docs.length, 0);
  assert.equal(emailService.calls.sends.length, 0);
});

test('no email service configured → record is marked SKIPPED', async () => {
  const { service, notificationRepo } = createHarness({ emailService: null });
  const notification = await service.notify({
    userId: CUSTOMER,
    eventType: NOTIFICATION_EVENT_TYPES.PAYMENT_SUBMITTED,
    data: paymentEventData(),
  });
  assert.equal(notification.status, NOTIFICATION_STATUSES.SKIPPED);
  assert.equal(notificationRepo.docs[0].status, NOTIFICATION_STATUSES.SKIPPED);
});

test('provider failure → record is marked FAILED with the error, never throws', async () => {
  const { service, notificationRepo, emailService } = createHarness();
  emailService.failNextSendWith(Object.assign(new Error('SMTP down'), { code: 'SMTP_CONNECTION_FAILED' }));

  const notification = await service.notify({
    userId: CUSTOMER,
    eventType: NOTIFICATION_EVENT_TYPES.PAYMENT_REJECTED,
    data: paymentEventData({ note: 'unclear proof' }),
  });

  assert.equal(notification.status, NOTIFICATION_STATUSES.FAILED);
  assert.equal(notificationRepo.docs[0].status, NOTIFICATION_STATUSES.FAILED);
  assert.equal(notificationRepo.docs[0].lastError.code, 'SMTP_CONNECTION_FAILED');
  assert.match(notificationRepo.docs[0].lastError.message, /SMTP down/);
  assert.equal(notification.attempts, 1);
});

test('within-window dedupe suppresses an identical resend', async () => {
  const { service, emailService } = createHarness();
  const first = await service.notify({
    userId: CUSTOMER,
    eventType: NOTIFICATION_EVENT_TYPES.PAYMENT_SUBMITTED,
    data: paymentEventData(),
  });
  const second = await service.notify({
    userId: CUSTOMER,
    eventType: NOTIFICATION_EVENT_TYPES.PAYMENT_SUBMITTED,
    data: paymentEventData(),
  });

  assert.ok(first);
  assert.equal(second, null);
  assert.equal(emailService.calls.sends.length, 1, 'only one email is delivered');
});

test('dedupe does not suppress a different entity', async () => {
  const { service, emailService } = createHarness();
  await service.notify({
    userId: CUSTOMER,
    eventType: NOTIFICATION_EVENT_TYPES.PAYMENT_SUBMITTED,
    data: paymentEventData({ entityRef: 'pay-1' }),
  });
  await service.notify({
    userId: CUSTOMER,
    eventType: NOTIFICATION_EVENT_TYPES.PAYMENT_SUBMITTED,
    data: paymentEventData({ entityRef: 'pay-2' }),
  });
  assert.equal(emailService.calls.sends.length, 2);
});

test('createMaybeNotify is a no-op without a notification service', async () => {
  const maybeNotify = createMaybeNotify(null);
  const result = await maybeNotify({
    userId: CUSTOMER,
    eventType: NOTIFICATION_EVENT_TYPES.PAYMENT_SUBMITTED,
    data: paymentEventData(),
  });
  assert.equal(result, null);
});

test('createMaybeNotify swallows and logs notification-service failures', async () => {
  const failingService = {
    async notify() {
      throw new Error('boom');
    },
  };
  const maybeNotify = createMaybeNotify(failingService);
  const result = await maybeNotify({
    userId: CUSTOMER,
    eventType: NOTIFICATION_EVENT_TYPES.PAYMENT_SUBMITTED,
    data: paymentEventData(),
  });
  assert.equal(result, null);
});
