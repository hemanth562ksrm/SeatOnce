const nodemailer = require('nodemailer');

function escapeHtml(value) {
  return String(value || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function createEmailService(config, customTransport = null) {
  let transport = customTransport;

  if (!transport && config.smtp && config.smtp.host) {
    const auth =
      config.smtp.user || config.smtp.pass
        ? { user: config.smtp.user, pass: config.smtp.pass }
        : undefined;

    transport = nodemailer.createTransport({
      host: config.smtp.host,
      port: config.smtp.port || 587,
      secure: Boolean(config.smtp.secure),
      auth,
    });
  }

  async function sendPasswordResetEmail({ to, name, resetUrl, ttlMinutes }) {
    if (!transport) {
      if (process.env.NODE_ENV !== 'test') {
        console.warn('[MAILER] SMTP_HOST not configured; password reset email was not dispatched');
      }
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

    await transport.sendMail({
      from: config.smtp?.from || 'SeatOnce <no-reply@seatonce.local>',
      to,
      subject: 'Reset your SeatOnce password',
      text,
      html,
    });

    return { sent: true, configured: true };
  }

  return { sendPasswordResetEmail };
}

module.exports = { createEmailService };
