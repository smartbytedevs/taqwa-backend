'use strict';

const { escapeHtml } = require('./helpers');

/**
 * Email shell builder (Phase 11, ADR-0019).
 *
 * Every template produces `{ subject, html, text }` through this shared shell so
 * the transactional emails share one brand voice (Taqwa), one layout, and one
 * plain-text fallback. `bodyHtml`/`bodyText` are template-specific fragments;
 * all user-controlled values must already be escaped by the caller.
 */
function buildEmail({ customer, subject, title, bodyHtml, bodyText }) {
  const name = customer && customer.name ? customer.name : 'there';
  const greeting = `Assalamu alaikum ${escapeHtml(name)},`;

  const html = `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${escapeHtml(subject)}</title>
</head>
<body style="margin:0;padding:0;background:#f4f4f5;font-family:Arial,Helvetica,sans-serif;color:#18181b;">
  <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:#f4f4f5;padding:24px 0;">
    <tr>
      <td align="center">
        <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:600px;background:#ffffff;border-radius:8px;overflow:hidden;">
          <tr>
            <td style="background:#1b6e4b;padding:20px 28px;">
              <span style="color:#ffffff;font-size:20px;font-weight:700;">Taqwa</span>
              <span style="color:#d1fae5;font-size:13px;margin-left:8px;">taqwactg.com</span>
            </td>
          </tr>
          <tr>
            <td style="padding:28px;">
              <h1 style="margin:0 0 16px;font-size:20px;color:#18181b;">${escapeHtml(title)}</h1>
              <p style="margin:0 0 16px;font-size:14px;color:#3f3f46;">${greeting}</p>
              ${bodyHtml}
              <p style="margin:24px 0 0;font-size:12px;color:#71717a;border-top:1px solid #e4e4e7;padding-top:16px;">
                You received this email because you have an account at Taqwa (taqwactg.com).<br>
                If you believe this was sent in error, please ignore it.
              </p>
            </td>
          </tr>
        </table>
      </td>
    </tr>
  </table>
</body>
</html>`;

  const text = `${subject}

${greeting}

${bodyText}

Taqwa (taqwactg.com)`;

  return { subject, html, text };
}

module.exports = { buildEmail };
