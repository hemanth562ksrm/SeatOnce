const crypto = require('crypto');
const express = require('express');
const { z } = require('zod');
const { AppError } = require('../middleware/errorHandler');
const { hashResetToken } = require('./auth');
const {
  ALL_ROLES,
  EVENT_MANAGEMENT_ROLES,
  STAFF_ROLES,
  requireRole,
} = require('../middleware/auth');
const {
  listOrganiserEventsWithStats,
  getOrganiserEventReservations,
  getOrganiserDashboard,
  listOrganiserBookings,
  listOrganiserCustomers,
  getOrganiserAnalytics,
  cancelReservationForOrganiser,
  listPlatformUsersWithStats,
  createPlatformUser,
  updatePlatformUser,
  getPlatformSettings,
  updatePlatformSettings,
} = require('../services/adminService');
const { listAuditLogs, recordAuditLog } = require('../services/auditService');

const uuidSchema = z.string().uuid('Invalid ID');

const createUserSchema = z.object({
  email: z.string().trim().toLowerCase().email().max(254),
  password: z.string().min(8, 'Password must be at least 8 characters').max(128),
  name: z.string().trim().min(1, 'Name is required').max(200),
  role: z.enum(ALL_ROLES).default('USER'),
});

const updateUserSchema = z
  .object({
    name: z.string().trim().min(1).max(200).optional(),
    role: z.enum(ALL_ROLES).optional(),
    is_active: z.boolean().optional(),
  })
  .refine((d) => Object.values(d).some((v) => v !== undefined), {
    message: 'Provide at least one field to update',
  });

const settingsSchema = z.object({
  site_name: z.string().trim().min(2).max(80).optional(),
  support_email: z.string().trim().email().max(254).optional(),
  maintenance_mode: z.boolean().optional(),
  default_hold_ttl_seconds: z.number().int().min(10).max(3600).optional(),
  default_max_per_hold: z.number().int().min(1).max(50).optional(),
});

function createAdminRouter(pool, config = { bcryptRounds: 10 }) {
  const router = express.Router();

  // Dashboard & managed events: SUPER_ADMIN, ADMIN, ORGANIZER (SUPPORT_STAFF & USER forbidden)
  router.get(
    '/admin/dashboard',
    requireRole(...EVENT_MANAGEMENT_ROLES),
    async (req, res, next) => {
      try {
        const data = await getOrganiserDashboard(pool, req.user);
        return res.status(200).json(data);
      } catch (err) {
        return next(err);
      }
    }
  );

  router.get(
    '/admin/events',
    requireRole(...EVENT_MANAGEMENT_ROLES),
    async (req, res, next) => {
      try {
        const data = await listOrganiserEventsWithStats(pool, req.user);
        return res.status(200).json(data);
      } catch (err) {
        return next(err);
      }
    }
  );

  router.get(
    '/admin/events/:id/reservations',
    requireRole('SUPER_ADMIN', 'ADMIN', 'ORGANIZER', 'SUPPORT_STAFF'),
    async (req, res, next) => {
      try {
        const eventId = uuidSchema.parse(req.params.id);
        const data = await getOrganiserEventReservations(pool, {
          eventId,
          organiserId: req.user.id,
          actor: req.user,
        });
        return res.status(200).json(data);
      } catch (err) {
        return next(err);
      }
    }
  );

  // Bookings search & cancellation: SUPER_ADMIN, ADMIN, ORGANIZER (own events), SUPPORT_STAFF
  router.get(
    '/admin/bookings',
    requireRole('SUPER_ADMIN', 'ADMIN', 'ORGANIZER', 'SUPPORT_STAFF'),
    async (req, res, next) => {
      try {
        const query = z
          .object({
            event_id: z.string().uuid().optional(),
            status: z.enum(['held', 'confirmed', 'cancelled', 'expired']).optional(),
            q: z.string().max(100).optional(),
            from: z.string().optional(),
            to: z.string().optional(),
            page: z.coerce.number().int().min(1).default(1),
            limit: z.coerce.number().int().min(1).max(100).default(20),
          })
          .parse(req.query);

        const data = await listOrganiserBookings(pool, req.user, {
          eventId: query.event_id || null,
          status: query.status || null,
          q: query.q || null,
          from: query.from || null,
          to: query.to || null,
          page: query.page,
          limit: query.limit,
        });
        return res.status(200).json(data);
      } catch (err) {
        return next(err);
      }
    }
  );

  async function handleAdminCancel(req, res, next) {
    try {
      const reservationId = uuidSchema.parse(req.params.id);
      const updated = await cancelReservationForOrganiser(pool, {
        reservationId,
        organiserId: req.user.id,
        actor: req.user,
      });
      return res.status(200).json(updated);
    } catch (err) {
      return next(err);
    }
  }

  router.post(
    '/admin/bookings/:id/cancel',
    requireRole('SUPER_ADMIN', 'ADMIN', 'ORGANIZER', 'SUPPORT_STAFF'),
    handleAdminCancel
  );
  router.post(
    '/admin/reservations/:id/cancel',
    requireRole('SUPER_ADMIN', 'ADMIN', 'ORGANIZER', 'SUPPORT_STAFF'),
    handleAdminCancel
  );

  // Customer & User visibility: SUPER_ADMIN, ADMIN, SUPPORT_STAFF (ORGANIZER & USER forbidden)
  router.get(
    '/admin/customers',
    requireRole(...STAFF_ROLES),
    async (req, res, next) => {
      try {
        const q = typeof req.query.q === 'string' ? req.query.q : null;
        const data = await listOrganiserCustomers(pool, req.user, { q });
        return res.status(200).json(data);
      } catch (err) {
        return next(err);
      }
    }
  );

  router.get(
    '/admin/users',
    requireRole(...STAFF_ROLES),
    async (req, res, next) => {
      try {
        const q = typeof req.query.q === 'string' && req.query.q.trim() ? req.query.q.trim() : null;
        const email =
          typeof req.query.email === 'string' && req.query.email.trim()
            ? req.query.email.trim()
            : null;
        const role = ALL_ROLES.includes(req.query.role) ? req.query.role : null;
        const data = await listPlatformUsersWithStats(pool, { q, email, role });
        return res.status(200).json(data);
      } catch (err) {
        return next(err);
      }
    }
  );

  // Create any account role: STRICTLY SUPER_ADMIN only
  router.post(
    '/admin/users',
    requireRole('SUPER_ADMIN'),
    async (req, res, next) => {
      try {
        const payload = createUserSchema.parse(req.body);
        const created = await createPlatformUser(pool, {
          actor: req.user,
          ...payload,
          bcryptRounds: config.bcryptRounds || 10,
        });
        return res.status(201).json({ user: created });
      } catch (err) {
        return next(err);
      }
    }
  );

  // Update user / assign-revoke roles:
  // SUPER_ADMIN can edit any account & role; ADMIN can edit only USER customers (never role/ADMIN/SUPER_ADMIN)
  router.patch(
    '/admin/users/:id',
    requireRole('SUPER_ADMIN', 'ADMIN'),
    async (req, res, next) => {
      try {
        const targetUserId = uuidSchema.parse(req.params.id);
        const data = updateUserSchema.parse(req.body);
        const updated = await updatePlatformUser(pool, {
          actor: req.user,
          targetUserId,
          ...data,
        });
        return res.status(200).json({ user: updated });
      } catch (err) {
        return next(err);
      }
    }
  );

  // Generate single-use password reset link for an active user: STRICTLY SUPER_ADMIN only
  router.post(
    '/admin/users/:id/reset-link',
    requireRole('SUPER_ADMIN'),
    async (req, res, next) => {
      try {
        const targetUserId = uuidSchema.parse(req.params.id);
        if (targetUserId === req.user.id) {
          throw new AppError(403, 'FORBIDDEN', 'Use Forgot Password or change password cleanly; cannot issue admin reset link for self');
        }
        const userRes = await pool.query(
          'SELECT id, email, name, role, is_active FROM users WHERE id = $1',
          [targetUserId]
        );
        if (userRes.rows.length === 0) {
          throw new AppError(404, 'USER_NOT_FOUND', 'User not found');
        }
        const target = userRes.rows[0];
        if (target.is_active === false) {
          throw new AppError(400, 'INVALID_OPERATION', 'Cannot issue reset link for a deactivated account');
        }

        const ttlMinutes = config.resetTokenTtlMinutes || 15;
        const ttlSeconds = Math.max(60, Math.round(ttlMinutes * 60));
        const rawToken = crypto.randomBytes(32).toString('hex');
        const tokenHash = hashResetToken(rawToken);

        await pool.query(
          `UPDATE users
           SET password_reset_token_hash = $1,
               password_reset_expires_at = clock_timestamp() + make_interval(secs => $2)
           WHERE id = $3`,
          [tokenHash, ttlSeconds, target.id]
        );

        const hostHeader = req.get('host');
        const originBase =
          config.frontendUrl ||
          config.appBaseUrl ||
          (hostHeader ? `${req.protocol}://${hostHeader}` : `http://localhost:${config.port || 3000}`);
        const resetUrl = `${originBase.replace(/\/$/, '')}/reset-password.html?token=${encodeURIComponent(rawToken)}`;

        await recordAuditLog(pool, {
          actor: req.user,
          action: 'ADMIN_RESET_LINK_GENERATED',
          targetType: 'user',
          targetId: target.id,
          details: { target_email: target.email, expires_in_minutes: ttlMinutes },
        });

        return res.status(200).json({
          user_id: target.id,
          user_email: target.email,
          reset_url: resetUrl,
          expires_in_minutes: ttlMinutes,
        });
      } catch (err) {
        return next(err);
      }
    }
  );

  // Analytics & financial reports: SUPER_ADMIN, ADMIN, ORGANIZER (SUPPORT_STAFF & USER forbidden)
  router.get(
    '/admin/analytics',
    requireRole(...EVENT_MANAGEMENT_ROLES),
    async (req, res, next) => {
      try {
        const query = z
          .object({
            from: z.string().optional(),
            to: z.string().optional(),
          })
          .parse(req.query);

        const data = await getOrganiserAnalytics(pool, req.user, {
          from: query.from || null,
          to: query.to || null,
        });
        return res.status(200).json(data);
      } catch (err) {
        return next(err);
      }
    }
  );

  // Audit Logs: STRICTLY SUPER_ADMIN only
  router.get(
    '/admin/audit-logs',
    requireRole('SUPER_ADMIN'),
    async (req, res, next) => {
      try {
        const query = z
          .object({
            action: z.string().max(80).optional(),
            actor_role: z.enum(ALL_ROLES).optional(),
            q: z.string().max(100).optional(),
            page: z.coerce.number().int().min(1).default(1),
            limit: z.coerce.number().int().min(1).max(100).default(25),
          })
          .parse(req.query);

        const data = await listAuditLogs(pool, {
          action: query.action || null,
          actorRole: query.actor_role || null,
          q: query.q || null,
          page: query.page,
          limit: query.limit,
        });
        return res.status(200).json(data);
      } catch (err) {
        return next(err);
      }
    }
  );

  // Platform Settings: STRICTLY SUPER_ADMIN only
  router.get(
    '/admin/settings',
    requireRole('SUPER_ADMIN'),
    async (_req, res, next) => {
      try {
        const settings = await getPlatformSettings(pool);
        return res.status(200).json({ settings });
      } catch (err) {
        return next(err);
      }
    }
  );

  router.put(
    '/admin/settings',
    requireRole('SUPER_ADMIN'),
    async (req, res, next) => {
      try {
        const data = settingsSchema.parse(req.body);
        const settings = await updatePlatformSettings(pool, {
          actor: req.user,
          ...data,
        });
        return res.status(200).json({ settings });
      } catch (err) {
        return next(err);
      }
    }
  );

  return router;
}

module.exports = { createAdminRouter };
