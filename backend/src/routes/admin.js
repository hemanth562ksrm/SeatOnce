const express = require('express');
const { z } = require('zod');
const { requireRole } = require('../middleware/auth');
const {
  listOrganiserEventsWithStats,
  getOrganiserEventReservations,
  getOrganiserDashboard,
  listOrganiserBookings,
  listOrganiserCustomers,
  getOrganiserAnalytics,
  cancelReservationForOrganiser,
  listPlatformUsersWithStats,
} = require('../services/adminService');

const uuidSchema = z.string().uuid('Invalid event ID');

function createAdminRouter(pool) {
  const router = express.Router();

  router.use('/admin', requireRole('ADMIN'));

  router.get('/admin/dashboard', async (req, res, next) => {
    try {
      const data = await getOrganiserDashboard(pool, req.user.id);
      return res.status(200).json(data);
    } catch (err) {
      return next(err);
    }
  });

  router.get('/admin/events', async (req, res, next) => {
    try {
      const data = await listOrganiserEventsWithStats(pool, req.user.id);
      return res.status(200).json(data);
    } catch (err) {
      return next(err);
    }
  });

  router.get('/admin/events/:id/reservations', async (req, res, next) => {
    try {
      const eventId = uuidSchema.parse(req.params.id);
      const data = await getOrganiserEventReservations(pool, {
        eventId,
        organiserId: req.user.id,
      });
      return res.status(200).json(data);
    } catch (err) {
      return next(err);
    }
  });

  router.get('/admin/bookings', async (req, res, next) => {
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

      const data = await listOrganiserBookings(pool, req.user.id, {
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
  });

  router.get('/admin/customers', async (req, res, next) => {
    try {
      const q = typeof req.query.q === 'string' ? req.query.q : null;
      const data = await listOrganiserCustomers(pool, req.user.id, { q });
      return res.status(200).json(data);
    } catch (err) {
      return next(err);
    }
  });

  router.get('/admin/users', async (req, res, next) => {
    try {
      const q = typeof req.query.q === 'string' ? req.query.q : null;
      const role = req.query.role === 'ADMIN' || req.query.role === 'USER' ? req.query.role : null;
      const data = await listPlatformUsersWithStats(pool, { q, role });
      return res.status(200).json(data);
    } catch (err) {
      return next(err);
    }
  });

  async function handleAdminCancel(req, res, next) {
    try {
      const reservationId = uuidSchema.parse(req.params.id);
      const updated = await cancelReservationForOrganiser(pool, {
        reservationId,
        organiserId: req.user.id,
      });
      return res.status(200).json(updated);
    } catch (err) {
      return next(err);
    }
  }

  router.post('/admin/bookings/:id/cancel', handleAdminCancel);
  router.post('/admin/reservations/:id/cancel', handleAdminCancel);

  router.get('/admin/analytics', async (req, res, next) => {
    try {
      const query = z
        .object({
          from: z.string().optional(),
          to: z.string().optional(),
        })
        .parse(req.query);

      const data = await getOrganiserAnalytics(pool, req.user.id, {
        from: query.from || null,
        to: query.to || null,
      });
      return res.status(200).json(data);
    } catch (err) {
      return next(err);
    }
  });

  return router;
}

module.exports = { createAdminRouter };
