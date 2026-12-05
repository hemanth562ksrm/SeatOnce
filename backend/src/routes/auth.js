const crypto = require('crypto');
const express = require('express');
const bcrypt = require('bcrypt');
const jwt = require('jsonwebtoken');
const { z } = require('zod');
const { withTransaction } = require('../db');
const { AppError } = require('../middleware/errorHandler');
const { requireAuth } = require('../middleware/auth');
const { createAuthRateLimiter } = require('../middleware/security');
const { createEmailService } = require('../services/emailService');
const { recordAuditLog } = require('../services/auditService');

const strongPasswordSchema = z
  .string()
  .min(8, 'Password must be at least 8 characters')
  .max(128, 'Password must be at most 128 characters')
  .regex(/[A-Za-z]/, 'Password must include at least one letter')
  .regex(/\d/, 'Password must include at least one number');

const signupSchema = z
  .object({
    email: z.string().trim().toLowerCase().email().max(254),
    password: strongPasswordSchema,
    confirmPassword: z.string().optional(),
    name: z.string().trim().min(1, 'Name is required').max(200),
  })
  .refine((d) => d.confirmPassword === undefined || d.password === d.confirmPassword, {
    path: ['confirmPassword'],
    message: 'Passwords do not match',
  });

const adminSignupSchema = z.object({
  email: z.string().trim().toLowerCase().email().max(254),
  password: strongPasswordSchema,
  name: z.string().trim().min(1, 'Name is required').max(200),
  inviteCode: z.string().min(1, 'Invite code is required').max(256),
});

const loginSchema = z.object({
  email: z.string().trim().toLowerCase().email().max(254),
  password: z.string().min(1, 'Password is required').max(128),
  rememberMe: z.boolean().optional(),
});

const forgotPasswordSchema = z.object({
  email: z.string().trim().toLowerCase().email().max(254),
});

const validateResetTokenSchema = z.object({
  token: z.string().trim().min(32, 'Invalid reset token').max(256),
});

const resetPasswordSchema = z
  .object({
    token: z.string().trim().min(32, 'Invalid reset token').max(256),
    password: strongPasswordSchema,
    confirmPassword: z.string().min(1, 'Confirm password is required').max(128),
  })
  .refine((d) => d.password === d.confirmPassword, {
    path: ['confirmPassword'],
    message: 'Passwords do not match',
  });

function hashResetToken(rawToken) {
  return crypto.createHash('sha256').update(String(rawToken)).digest('hex');
}

function signToken(user, jwtSecret, expiresIn = '24h') {
  return jwt.sign(
    {
      sub: user.id,
      email: user.email,
      name: user.name,
      role: user.role,
      tv: user.token_version || 1,
    },
    jwtSecret,
    { expiresIn }
  );
}

function timingSafeMatch(a, b) {
  const bufA = Buffer.from(a, 'utf8');
  const bufB = Buffer.from(b, 'utf8');
  if (bufA.length !== bufB.length) return false;
  return crypto.timingSafeEqual(bufA, bufB);
}

function createAuthRouter(pool, config, emailService = null) {
  const router = express.Router();
  const mailer = emailService || createEmailService(config);
  const rateLimiter = createAuthRateLimiter({
    maxPerIp: config.authRateLimitMax || 500,
    maxResetPerIp: config.resetRateLimitMax || 20,
    maxResetPerEmail: config.resetEmailRateLimitMax || 5,
  });

  // Public signup ALWAYS assigns role='USER', never trusting any role field in req.body
  router.post('/auth/signup', rateLimiter, async (req, res, next) => {
    try {
      const { email, password, name } = signupSchema.parse(req.body);

      const existingRes = await pool.query('SELECT id FROM users WHERE email = $1', [email]);
      if (existingRes.rows.length > 0) {
        throw new AppError(409, 'EMAIL_EXISTS', 'An account with this email already exists');
      }

      const passwordHash = await bcrypt.hash(password, config.bcryptRounds);

      let result;
      try {
        result = await pool.query(
          `INSERT INTO users (email, password_hash, name, role, is_active, token_version)
           VALUES ($1, $2, $3, 'USER', TRUE, 1)
           RETURNING id, email, name, role, is_active, token_version, avatar_url, created_at`,
          [email, passwordHash, name]
        );
      } catch (err) {
        if (err && err.code === '23505') {
          throw new AppError(409, 'EMAIL_EXISTS', 'An account with this email already exists');
        }
        throw err;
      }

      const user = result.rows[0];
      const token = signToken(user, config.jwtSecret);
      delete user.token_version;
      return res.status(201).json({ token, user });
    } catch (err) {
      return next(err);
    }
  });

  // Admin signup is gated by server-side ADMIN_INVITE_CODE env var (disabled if unset)
  router.post('/auth/admin/signup', rateLimiter, async (req, res, next) => {
    try {
      if (!config.adminInviteCode) {
        throw new AppError(403, 'FORBIDDEN', 'Admin registration is disabled');
      }

      const { email, password, name, inviteCode } = adminSignupSchema.parse(req.body);
      if (!timingSafeMatch(inviteCode, config.adminInviteCode)) {
        throw new AppError(403, 'FORBIDDEN', 'Invalid admin invite code');
      }

      const passwordHash = await bcrypt.hash(password, config.bcryptRounds);
      let result;
      try {
        result = await pool.query(
          `INSERT INTO users (email, password_hash, name, role, is_active, token_version)
           VALUES ($1, $2, $3, 'ADMIN', TRUE, 1)
           RETURNING id, email, name, role, is_active, token_version, avatar_url, created_at`,
          [email, passwordHash, name]
        );
      } catch (err) {
        if (err && err.code === '23505') {
          throw new AppError(409, 'EMAIL_EXISTS', 'An account with this email already exists');
        }
        throw err;
      }

      const user = result.rows[0];
      const token = signToken(user, config.jwtSecret);
      delete user.token_version;
      return res.status(201).json({ token, user });
    } catch (err) {
      return next(err);
    }
  });

  router.post('/auth/login', rateLimiter, async (req, res, next) => {
    try {
      const { email, password, rememberMe } = loginSchema.parse(req.body);

      const result = await pool.query(
        `SELECT id, email, name, role, is_active, token_version, avatar_url, password_hash, created_at
         FROM users
         WHERE email = $1`,
        [email]
      );

      if (result.rows.length === 0) {
        throw new AppError(401, 'INVALID_CREDENTIALS', 'Invalid email or password');
      }

      const row = result.rows[0];
      const valid = await bcrypt.compare(password, row.password_hash);
      if (!valid) {
        throw new AppError(401, 'INVALID_CREDENTIALS', 'Invalid email or password');
      }

      if (row.is_active === false) {
        throw new AppError(
          403,
          'ACCOUNT_DEACTIVATED',
          'Your account has been deactivated by an administrator'
        );
      }

      const user = {
        id: row.id,
        email: row.email,
        name: row.name,
        role: row.role,
        is_active: row.is_active,
        avatar_url: row.avatar_url || null,
        created_at: row.created_at,
      };
      const token = signToken(
        { ...user, token_version: row.token_version || 1 },
        config.jwtSecret,
        rememberMe ? '7d' : '24h'
      );
      return res.status(200).json({ token, user });
    } catch (err) {
      return next(err);
    }
  });

  /**
   * Generates a cryptographic single-use password reset token, stores only its SHA-256 hash
   * with an expiry timestamp in PostgreSQL, sends the link via SMTP, and always responds with
   * a generic message to prevent email enumeration.
   */
  router.post('/auth/forgot-password', rateLimiter, async (req, res, next) => {
    try {
      const { email } = forgotPasswordSchema.parse(req.body);

      // Fail loudly (without leaking account existence) if SMTP email transport is not configured
      const mailerReady =
        typeof mailer.isConfigured === 'function' ? mailer.isConfigured() : true;
      if (!mailerReady) {
        const isProd = process.env.NODE_ENV === 'production';
        throw new AppError(
          503,
          'SMTP_NOT_CONFIGURED',
          isProd
            ? 'Password reset email delivery is currently unavailable. Please contact support.'
            : 'Email service (SMTP) is not configured in development. Configure SMTP_HOST, SMTP_PORT, SMTP_USER, SMTP_PASS, SMTP_FROM, and FRONTEND_URL in backend/.env.'
        );
      }

      const ttlMinutes = config.resetTokenTtlMinutes || 15;
      const ttlSeconds = Math.max(60, Math.round(ttlMinutes * 60));

      const userRes = await pool.query(
        `SELECT id, email, name, role, is_active
         FROM users
         WHERE email = $1`,
        [email]
      );

      if (userRes.rows.length > 0 && userRes.rows[0].is_active !== false) {
        const user = userRes.rows[0];
        const rawToken = crypto.randomBytes(32).toString('hex');
        const tokenHash = hashResetToken(rawToken);

        await pool.query(
          `UPDATE users
           SET password_reset_token_hash = $1,
               password_reset_expires_at = clock_timestamp() + make_interval(secs => $2)
           WHERE id = $3`,
          [tokenHash, ttlSeconds, user.id]
        );

        const hostHeader = req.get('host');
        const originBase =
          config.frontendUrl ||
          config.appBaseUrl ||
          (hostHeader ? `${req.protocol}://${hostHeader}` : `http://localhost:${config.port || 3000}`);
        const resetUrl = `${originBase.replace(/\/$/, '')}/reset-password.html?token=${encodeURIComponent(rawToken)}`;

        const mailResult = await mailer.sendPasswordResetEmail({
          to: user.email,
          name: user.name,
          resetUrl,
          ttlMinutes,
        });
        if (!mailResult || !mailResult.sent) {
          throw new AppError(
            503,
            'SMTP_NOT_CONFIGURED',
            'Email service (SMTP) is not configured. Cannot dispatch password reset email.'
          );
        }

        await recordAuditLog(pool, {
          actor: { id: user.id, email: user.email, role: user.role },
          action: 'PASSWORD_RESET_REQUESTED',
          targetType: 'user',
          targetId: user.id,
          details: { expires_in_minutes: ttlMinutes },
        });
      }

      return res.status(200).json({
        message: 'If an account matches that email address, password reset instructions have been sent.',
      });
    } catch (err) {
      return next(err);
    }
  });

  router.get('/auth/reset-password/validate', async (req, res, next) => {
    try {
      const parsed = validateResetTokenSchema.safeParse({ token: req.query.token });
      if (!parsed.success) {
        throw new AppError(
          400,
          'INVALID_OR_EXPIRED_RESET_TOKEN',
          'Invalid or expired password reset token'
        );
      }

      const tokenHash = hashResetToken(parsed.data.token);
      const checkRes = await pool.query(
        `SELECT id
         FROM users
         WHERE password_reset_token_hash = $1
           AND password_reset_expires_at > clock_timestamp()
           AND is_active = TRUE`,
        [tokenHash]
      );

      if (checkRes.rows.length === 0) {
        throw new AppError(
          400,
          'INVALID_OR_EXPIRED_RESET_TOKEN',
          'Invalid or expired password reset token'
        );
      }

      return res.status(200).json({ valid: true });
    } catch (err) {
      return next(err);
    }
  });

  router.post('/auth/reset-password', rateLimiter, async (req, res, next) => {
    try {
      const { token, password } = resetPasswordSchema.parse(req.body);
      const tokenHash = hashResetToken(token);

      await withTransaction(pool, async (client) => {
        const userRes = await client.query(
          `SELECT id, email, role, is_active,
                  (password_reset_expires_at > clock_timestamp()) AS not_expired
           FROM users
           WHERE password_reset_token_hash = $1
           FOR UPDATE`,
          [tokenHash]
        );

        if (
          userRes.rows.length === 0 ||
          !userRes.rows[0].not_expired ||
          userRes.rows[0].is_active === false
        ) {
          throw new AppError(
            400,
            'INVALID_OR_EXPIRED_RESET_TOKEN',
            'Invalid or expired password reset token'
          );
        }

        const target = userRes.rows[0];
        const passwordHash = await bcrypt.hash(password, config.bcryptRounds);

        await client.query(
          `UPDATE users
           SET password_hash = $1,
               password_reset_token_hash = NULL,
               password_reset_expires_at = NULL,
               password_changed_at = clock_timestamp(),
               token_version = token_version + 1,
               updated_at = clock_timestamp()
           WHERE id = $2`,
          [passwordHash, target.id]
        );

        await recordAuditLog(client, {
          actor: { id: target.id, email: target.email, role: target.role },
          action: 'PASSWORD_RESET_COMPLETED',
          targetType: 'user',
          targetId: target.id,
          details: { sessions_invalidated: true },
        });
      });

      return res.status(200).json({
        message: 'Your password has been reset successfully. Please log in with your new password.',
      });
    } catch (err) {
      return next(err);
    }
  });

  router.get('/auth/me', requireAuth(config.jwtSecret, pool), async (req, res, next) => {
    try {
      const result = await pool.query(
        `SELECT id, email, name, role, is_active, avatar_url, created_at
         FROM users
         WHERE id = $1`,
        [req.user.id]
      );
      if (result.rows.length === 0) {
        throw new AppError(401, 'UNAUTHORIZED', 'User account no longer exists');
      }
      return res.status(200).json({ user: result.rows[0] });
    } catch (err) {
      return next(err);
    }
  });

  return router;
}

module.exports = { createAuthRouter, hashResetToken };
