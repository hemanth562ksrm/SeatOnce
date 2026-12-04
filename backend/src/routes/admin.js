const express = require('express');
const { z } = require('zod');
const { requireRole } = require('../middleware/auth');
const {
  listOrganiserEventsWithStats,
  getOrganiserEventReservations,
} = require('../services/adminService');

const uuidSchema = z.string().uuid('Invalid event ID');

function createAdminRouter(pool) {
  const router = express.Router();

  router.use('/admin/events', requireRole('ADMIN'));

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

  return router;
}

module.exports = { createAdminRouter };
