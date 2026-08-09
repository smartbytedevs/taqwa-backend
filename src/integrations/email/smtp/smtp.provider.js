'use strict';

const { SmtpClient } = require('./smtp.client');
const { EmailProviderError, EMAIL_PROVIDER_ERROR_CODES } = require('../email.errors');

/**
 * SMTP email provider (Phase 11, ADR-0019).
 *
 * Implements the email interface (email.interface.js) on top of the minimal
 * dependency-free SMTP client. Selected when `EMAIL_PROVIDER=smtp`; the mock
 * provider is the default in development and tests.
 *
 * Configuration validation is DEFERRED to the first send (per the provider
 * interface contract) so application boot never fails on missing credentials —
 * a send with an unconfigured provider records NOT_CONFIGURED on the
 * Notification document instead.
 */
function createSmtpEmailProvider({ host, port, user, password, from, timeoutMs, secure } = {}) {
  return {
    provider: 'smtp',

    async sendEmail({ to, subject, html, text }) {
      const missing = [];
      if (!host) missing.push('EMAIL_HOST');
      if (!from) missing.push('EMAIL_FROM');
      if (missing.length > 0) {
        throw new EmailProviderError(
          EMAIL_PROVIDER_ERROR_CODES.NOT_CONFIGURED,
          `SMTP email is not configured (missing: ${missing.join(', ')}). See .env.example.`
        );
      }
      const client = new SmtpClient({
        host,
        port,
        user,
        password,
        secure,
        timeoutMs,
      });
      return client.send({ from, to, subject, html, text });
    },
  };
}

module.exports = { createSmtpEmailProvider };
