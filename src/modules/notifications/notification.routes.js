'use strict';

const config = require('../../config');
const Notification = require('./notification.model');
const User = require('../users/user.model');
const { createNotificationRepository } = require('./notification.repository');
const { createUserRepository } = require('../users/user.repository');
const { NotificationService, createMaybeNotify } = require('./notification.service');
const { notificationTemplates } = require('./templates');
const { createEmailProvider } = require('../../integrations/email');

/**
 * Default notification service bound to the central config (Phase 11,
 * ADR-0019).
 *
 * This is the COMPOSITION point: every business module that wants notifications
 * imports `defaultNotificationService` from here (or overrides it in tests with
 * a stub/real service + mock email provider). Only DB operations happen at
 * request time — module load is connection-free. The email provider is selected
 * from `config.email.provider` (mock in development/tests, SMTP in production)
 * and sending is best-effort.
 */
const defaultEmailService = createEmailProvider(config.email);

const defaultNotificationService = new NotificationService({
  notificationRepository: createNotificationRepository(Notification),
  userRepository: createUserRepository(User),
  templateRegistry: notificationTemplates,
  emailService: defaultEmailService,
  enabled: config.notifications.enabled,
  dedupeWindowMs: config.notifications.dedupeWindowMs,
});

module.exports = {
  defaultNotificationService,
  defaultEmailService,
  NotificationService,
  createMaybeNotify,
};
