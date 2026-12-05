const nodemailer = require('nodemailer');
const { AppError } = require('../middleware/errorHandler');

function escapeHtml(value) {
  return String(value || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function isLocalRelayHost(host) {
  const h = String(host || '').trim().toLowerCase();
  return h === 'localhost' || h === '127.0.0.1' || h === '::1';
}

function createEmailService(config, customTransport = null) {
  let transport = customTransport;

  if (!transport && config.smtp && config.smtp.host) {
    const hasAuth = Boolean(config.smtp.user && config.smtp.pass);
    if (hasAuth || isLocalRelayHost(config.smtp.host)) {
      transport = nodemailer.createTransport({
        host: config.smtp.host,
        port: config.smtp.port || 587,
        secure: Boolean(config.smtp.secure),
        auth: hasAuth ? { user: config.smtp.user, pass: config.smtp.pass } : undefined,
      });
    } else if (process.env.NODE_ENV !== 'test') {
      console.warn(
        `[MAILER] SMTP_HOST "${config.smtp.host}" is missing SMTP_USER or SMTP_PASS in backend/.env; email sending disabled until credentials are set.`
      );
    }
  }

  function isConfigured() {
    return Boolean(transport);
  }

  async function sendPasswordResetEmail({ to, name, resetUrl, ttlMinutes }) {
    if (!transport) {
      return { sent: false, configured: false };
    }

    const safeName = escapeHtml(name || 'SeatOnce user');
    const safeUrl = escapeHtml(resetUrl);

    const text = [
      `Hi ${name || 'SeatOnce user'},`,
      '',
      'We received a request to reset your SeatOnce password.',
      `Open the link below within ${ttlMinutes} minutes to set a new password:`,
      '',
      resetUrl,
      '',
      'If you did not request a password reset, you can safely ignore this email. Your existing password will remain unchanged.',
    ].join('\n');

    const html = `
      <div style="font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif; color: #0f172a; max-width: 560px; margin: 0 auto; padding: 24px;">
        <h2 style="color: #F47B35; margin: 0 0 12px;">SeatOnce Password Reset</h2>
        <p>Hi ${safeName},</p>
        <p>We received a request to reset the password for your SeatOnce account. This link expires in <strong>${Number(ttlMinutes)} minutes</strong> and can only be used once.</p>
        <p style="margin: 24px 0;">
          <a href="${safeUrl}" style="display: inline-block; background: #F47B35; color: #ffffff; text-decoration: none; font-weight: 700; padding: 12px 22px; border-radius: 8px;">Reset Password</a>
        </p>
        <p style="font-size: 13px; color: #475569;">If the button does not work, copy and paste this URL into your browser:</p>
        <p style="font-size: 12px; word-break: break-all; color: #334155;">${safeUrl}</p>
        <hr style="border: none; border-top: 1px solid #e2e8f0; margin: 20px 0;" />
        <p style="font-size: 12px; color: #64748b;">If you did not request a password reset, you can safely ignore this email.</p>
      </div>
    `;

    try {
      const info = await transport.sendMail({
        from: config.smtp?.from || 'SeatOnce <no-reply@seatonce.local>',
        to,
        subject: 'Reset your SeatOnce password',
        text,
        html,
      });
      return { sent: true, configured: true, messageId: info?.messageId || null };
    } catch (err) {
      console.error('[MAILER] SMTP delivery failed:', err && err.message ? err.message : err);
      const isProd = process.env.NODE_ENV === 'production';
      throw new AppError(
        502,
        'EMAIL_DELIVERY_FAILED',
        isProd
          ? 'Unable to send password reset email at this time. Please try again later.'
          : `Failed to send password reset email via SMTP (${err.message || 'unknown SMTP error'}). Check SMTP_HOST, SMTP_PORT, SMTP_USER, SMTP_PASS, and SMTP_FROM.`
      );
    }
  }

  return { isConfigured, sendPasswordResetEmail };
}

module.exports = { createEmailService };
