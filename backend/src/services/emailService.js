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

function parseFromAddress(fromRaw) {
  const raw = String(fromRaw || 'SeatOnce <no-reply@seatonce.local>').trim();
  const match = /^(.*?)\s*<([^>]+)>$/.exec(raw);
  if (match) {
    return { name: match[1].replace(/^["']|["']$/g, '').trim() || 'SeatOnce', email: match[2].trim() };
  }
  return { name: 'SeatOnce', email: raw };
}

function createEmailService(config, customTransport = null, fetchImpl = globalThis.fetch) {
  let transport = customTransport;
  const resendApiKey = String(config.resendApiKey || '').trim();
  const brevoApiKey = String(config.brevoApiKey || '').trim();

  if (!transport && !resendApiKey && !brevoApiKey && config.smtp && config.smtp.host) {
    const hasAuth = Boolean(config.smtp.user && config.smtp.pass);
    if (hasAuth || isLocalRelayHost(config.smtp.host)) {
      transport = nodemailer.createTransport({
        host: config.smtp.host,
        port: config.smtp.port || 587,
        secure: Boolean(config.smtp.secure),
        auth: hasAuth ? { user: config.smtp.user, pass: config.smtp.pass } : undefined,
        connectionTimeout: 8000,
        greetingTimeout: 8000,
        socketTimeout: 10000,
      });
    } else if (process.env.NODE_ENV !== 'test') {
      console.warn(
        `[MAILER] SMTP_HOST "${config.smtp.host}" is missing SMTP_USER or SMTP_PASS in backend/.env; email sending disabled until credentials are set.`
      );
    }
  }

  function isConfigured() {
    return Boolean(transport || resendApiKey || brevoApiKey);
  }

  async function sendViaResend({ from, to, subject, text, html }) {
    const res = await fetchImpl('https://api.resend.com/emails', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${resendApiKey}`,
      },
      body: JSON.stringify({ from, to: [to], subject, text, html }),
      signal: AbortSignal.timeout(10000),
    });
    const body = await res.json().catch(() => ({}));
    if (!res.ok) {
      throw new Error(body.message || `Resend HTTP ${res.status}`);
    }
    return { sent: true, configured: true, provider: 'resend', messageId: body.id || null };
  }

  async function sendViaBrevo({ from, to, name, subject, text, html }) {
    const sender = parseFromAddress(from);
    const res = await fetchImpl('https://api.brevo.com/v3/smtp/email', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'api-key': brevoApiKey,
      },
      body: JSON.stringify({
        sender,
        to: [{ email: to, name: name || to }],
        subject,
        textContent: text,
        htmlContent: html,
      }),
      signal: AbortSignal.timeout(10000),
    });
    const body = await res.json().catch(() => ({}));
    if (!res.ok) {
      throw new Error(body.message || `Brevo HTTP ${res.status}`);
    }
    return { sent: true, configured: true, provider: 'brevo', messageId: body.messageId || null };
  }

  async function sendPasswordResetEmail({ to, name, resetUrl, ttlMinutes }) {
    if (!isConfigured()) {
      return { sent: false, configured: false };
    }

    const safeName = escapeHtml(name || 'SeatOnce user');
    const safeUrl = escapeHtml(resetUrl);
    const from = config.smtp?.from || 'SeatOnce <no-reply@seatonce.local>';
    const subject = 'Reset your SeatOnce password';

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
      if (!customTransport && resendApiKey) {
        return await sendViaResend({ from, to, subject, text, html });
      }
      if (!customTransport && brevoApiKey) {
        return await sendViaBrevo({ from, to, name, subject, text, html });
      }
      const info = await transport.sendMail({ from, to, subject, text, html });
      return { sent: true, configured: true, provider: 'smtp', messageId: info?.messageId || null };
    } catch (err) {
      const msg = err && err.message ? err.message : String(err);
      const isTimeoutOrBlocked = /timeout|ETIMEDOUT|ECONNREFUSED|ENETUNREACH|EHOSTUNREACH/i.test(msg);
      console.error('[MAILER] Email delivery failed:', msg);
      if (isTimeoutOrBlocked) {
        console.error(
          '[MAILER] Hint: Render Free web services block outbound SMTP ports 25/465/587. Set RESEND_API_KEY or BREVO_API_KEY for HTTPS (port 443) delivery.'
        );
      }
      const isProd = process.env.NODE_ENV === 'production';
      throw new AppError(
        502,
        'EMAIL_DELIVERY_FAILED',
        isTimeoutOrBlocked
          ? 'Email server connection timed out (outbound SMTP ports 25/465/587 are blocked on Render Free tier; configure RESEND_API_KEY or BREVO_API_KEY for HTTPS email delivery).'
          : isProd
            ? 'Unable to send password reset email at this time. Please check email provider settings.'
            : `Failed to send password reset email (${msg}).`
      );
    }
  }

  return { isConfigured, sendPasswordResetEmail };
}

module.exports = { createEmailService };
