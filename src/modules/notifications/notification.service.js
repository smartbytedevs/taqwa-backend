'use strict';

const { NOTIFICATION_CHANNELS } = require('./notification.constants');
const {
  NOTIFICATION_ERROR_CODES,
  NotificationError,
} = require('./notification.errors');

const DEFAULT_DEDUPE_WINDOW_MS = 60 * 60 * 1000; // 1 hour
const ERROR_MESSAGE_MAX = 500;

/**
 * Best-effort notification dispatcher factory (Phase 11, ADR-0019).
 *
 * Business services inject an optional notificationService and call
 * `maybeNotify({ userId, eventType, data })` AFTER their own transaction has
 * committed. This wrapper is the canonical "side effect that must never fail
 * the primary operation" pattern (the same shape as
 * AdminOrderService.maybeAutoDispatch): a missing notificationService is a
 * no-op, and provider/render errors are logged and swallowed.
 */
function createMaybeNotify(notificationService) {
  if (!notificationService || typeof notificationService.notify !== 'function') {
    return async function maybeNotify() {
      return null;
    };
  }
  return async function maybeNotify({ userId, eventType, data }) {
    try {
      return await notificationService.notify({ userId, eventType, data });
    } catch (err) {
      console.error('[notifications] failed to notify', {
        eventType,
        userId,
        error: err && err.message ? err.message : String(err),
      });
      return null;
    }
  };
}

/**
 * Notification business logic (Phase 11, ADR-0019).
 *
 * Creates a Notification audit record (at QUEUED — the retry safety net) and
 * attempts best-effort delivery through the injected email service. The
 * business operation that triggered the notification is NEVER affected:
 *
 *   - disabled / unknown channel / missing recipient (user without email) →
 *     nothing persisted (a user without an email has no deliverable address).
 *   - unknown event type / template render bug → NotificationError (callers
 *     swallow via maybeNotify and log).
 *   - provider failure → the Notification is marked FAILED with the provider
 *     error recorded; retryable via a future retry worker.
 *   - no email service configured → the Notification is marked SKIPPED.
 *
 * Within-window deduplication: identical { recipient, eventType, entityRef }
 * notifications created inside `dedupeWindowMs` are skipped — defense-in-depth
 * on top of the business services' own idempotency short-circuits.
 */
class NotificationService {
  constructor({
    notificationRepository,
    userRepository,
    templateRegistry = {},
    emailService = null,
    enabled = true,
    dedupeWindowMs = DEFAULT_DEDUPE_WINDOW_MS,
    now = Date.now,
  }) {
    if (!notificationRepository || typeof notificationRepository.create !== 'function') {
      throw new Error('NotificationService requires a notificationRepository');
    }
    if (!userRepository || typeof userRepository.findById !== 'function') {
      throw new Error('NotificationService requires a userRepository');
    }
    this.notificationRepository = notificationRepository;
    this.userRepository = userRepository;
    this.templateRegistry = templateRegistry;
    this.emailService = emailService;
    this.enabled = Boolean(enabled);
    this.dedupeWindowMs = Number(dedupeWindowMs) || 0;
    this.now = now;
  }

  isEnabled() {
    return this.enabled;
  }

  /**
   * Builds and dispatches one notification. Returns the Notification document
   * when one was created, or `null` when there was nothing to do (disabled,
   * unknown channel, no recipient, or deduplicated).
   */
  async notify({ userId, eventType, data = {}, channel = NOTIFICATION_CHANNELS.EMAIL }) {
    if (!this.enabled || channel !== NOTIFICATION_CHANNELS.EMAIL) {
      return null;
    }

    const template = this.templateRegistry[eventType];
    if (!template) {
      throw new NotificationError(
        NOTIFICATION_ERROR_CODES.UNKNOWN_EVENT_TYPE,
        `Unknown notification event type: ${eventType}`
      );
    }

    const user = await this.userRepository.findById(userId);
    if (!user || !user.email) {
      return null; // no deliverable address — nothing to record
    }

    const entityRef = data.entityRef ? String(data.entityRef) : null;
    if (entityRef && this.dedupeWindowMs > 0) {
      const since = new Date(this.now() - this.dedupeWindowMs);
      const existing = await this.notificationRepository.findRecentDuplicate(
        userId,
        eventType,
        entityRef,
        since
      );
      if (existing) {
        return null; // already notified for this entity within the window
      }
    }

    const customer = {
      name: user.displayName || user.email,
      email: user.email,
      phone: user.phone || null,
    };

    let rendered;
    try {
      rendered = template.render({ customer, data });
    } catch (err) {
      throw new NotificationError(
        NOTIFICATION_ERROR_CODES.RENDER_FAILED,
        `Template render failed for ${eventType}: ${err.message || String(err)}`,
        err
      );
    }

    const now = new Date();
    const notification = await this.notificationRepository.create({
      recipient: userId,
      channel,
      eventType,
      templateKey: template.key || eventType,
      entityRef,
      payload: data,
      status: 'QUEUED',
      attempts: 0,
    });

    if (!this.emailService || typeof this.emailService.sendEmail !== 'function') {
      await this.notificationRepository.markSkipped(notification._id, {
        reason: 'No email provider configured',
        at: now,
      });
      return notification;
    }

    try {
      const result = await this.emailService.sendEmail({
        to: customer.email,
        subject: rendered.subject,
        html: rendered.html,
        text: rendered.text,
      });
      await this.notificationRepository.markSent(notification._id, {
        provider: (result && result.provider) || this.emailService.provider || null,
        providerRef: (result && result.messageId) || null,
        deliveredAt: now,
      });
    } catch (err) {
      await this.notificationRepository.markFailed(notification._id, {
        code: (err && err.code) || 'EMAIL_SEND_FAILED',
        message: String((err && err.message) || err).slice(0, ERROR_MESSAGE_MAX),
        at: now,
      });
    }

    return notification;
  }
}

module.exports = { NotificationService, createMaybeNotify };
