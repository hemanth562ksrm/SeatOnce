const crypto = require('crypto');
const express = require('express');
const bcrypt = require('bcrypt');
const jwt = require('jsonwebtoken');
const { z } = require('zod');
const { AppError } = require('../middleware/errorHandler');
const { requireAuth } = require('../middleware/auth');
const { createAuthRateLimiter } = require('../middleware/security');

const signupSchema = z.object({
  email: z.string().trim().toLowerCase().email().max(254),
  password: z.string().min(8, 'Password must be at least 8 characters').max(128),
  name: z.string().trim().min(1, 'Name is required').max(200),
});

const adminSignupSchema = signupSchema.extend({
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

function signToken(user, jwtSecret, expiresIn = '24h') {
  return jwt.sign(
    {
      sub: user.id,
      email: user.email,
      name: user.name,
      role: user.role,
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

function createAuthRouter(pool, config) {
  const router = express.Router();
  const rateLimiter = createAuthRateLimiter({
    maxPerIp: config.authRateLimitMax || 500,
  });

  // Public signup ALWAYS assigns role='USER', never trusting any role field in req.body
  router.post('/auth/signup', rateLimiter, async (req, res, next) => {
    try {
      const { email, password, name } = signupSchema.parse(req.body);
      const passwordHash = await bcrypt.hash(password, config.bcryptRounds);

      let result;
      try {
        result = await pool.query(
          `INSERT INTO users (email, password_hash, name, role, is_active)
           VALUES ($1, $2, $3, 'USER', TRUE)
           RETURNING id, email, name, role, is_active, avatar_url, created_at`,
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
          `INSERT INTO users (email, password_hash, name, role, is_active)
           VALUES ($1, $2, $3, 'ADMIN', TRUE)
           RETURNING id, email, name, role, is_active, avatar_url, created_at`,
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
      return res.status(201).json({ token, user });
    } catch (err) {
      return next(err);
    }
  });

  router.post('/auth/login', rateLimiter, async (req, res, next) => {
    try {
      const { email, password, rememberMe } = loginSchema.parse(req.body);

      const result = await pool.query(
        `SELECT id, email, name, role, is_active, avatar_url, password_hash, created_at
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
      const token = signToken(user, config.jwtSecret, rememberMe ? '7d' : '24h');
      return res.status(200).json({ token, user });
    } catch (err) {
      return next(err);
    }
  });

  router.post('/auth/forgot-password', rateLimiter, async (req, res, next) => {
    try {
      const { email } = forgotPasswordSchema.parse(req.body);
      return res.status(200).json({
        accepted: false,
        email_configured: false,
        message: `Email delivery is not configured in this environment. No reset email was sent to ${email}; contact your SeatOnce administrator for password assistance.`,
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

module.exports = { createAuthRouter };
