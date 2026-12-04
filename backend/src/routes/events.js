const express = require('express');
const { z } = require('zod');
const { queryEventsAvailability, getEventAvailability } = require('../services/eventQueries');
const { createHold } = require('../services/holdService');
const { AppError } = require('../middleware/errorHandler');

const uuidSchema = z.string().uuid('Invalid event ID');

const createEventSchema = z.object({
  name: z
    .string()
    .trim()
    .min(3, 'Event name must be at least 3 characters')
    .max(100, 'Event name must be at most 100 characters'),
  capacity: z.number().int().min(1).max(100000),
});

function createEventsRouter(pool, config) {
  const router = express.Router();

  const holdSchema = z.object({
    seats: z.number().int().min(1).max(config.maxPerHold),
  });

  router.post('/events', async (req, res, next) => {
    try {
      const { name, capacity } = createEventSchema.parse(req.body);
      const result = await pool.query(
        `INSERT INTO events (name, capacity, organiser_id)
         VALUES ($1, $2, $3)
         RETURNING id, name, capacity, organiser_id, created_at`,
        [name, capacity, req.user.id]
      );
      const event = result.rows[0];
      return res.status(201).json({
        ...event,
        active_holds: 0,
        confirmed: 0,
        seats_in_use: 0,
        available: event.capacity,
      });
    } catch (err) {
      return next(err);
    }
  });

  router.get('/events', async (req, res, next) => {
    try {
      const events = await queryEventsAvailability(pool);
      return res.status(200).json({ events });
    } catch (err) {
      return next(err);
    }
  });

  router.get('/events/:id', async (req, res, next) => {
    try {
      const eventId = uuidSchema.parse(req.params.id);
      const event = await getEventAvailability(pool, eventId);
      if (!event) {
        throw new AppError(404, 'EVENT_NOT_FOUND', 'Event not found');
      }
      return res.status(200).json(event);
    } catch (err) {
      return next(err);
    }
  });

  router.post('/events/:id/hold', async (req, res, next) => {
    try {
      const eventId = uuidSchema.parse(req.params.id);
      const { seats } = holdSchema.parse(req.body);

      const hold = await createHold(pool, {
        eventId,
        userId: req.user.id,
        seats,
        ttlSeconds: config.holdTtlSeconds,
      });

      return res.status(201).json(hold);
    } catch (err) {
      return next(err);
    }
  });

  router.get('/events/:id/reconcile', async (req, res, next) => {
    try {
      const eventId = uuidSchema.parse(req.params.id);
      const event = await getEventAvailability(pool, eventId);
      if (!event) {
        throw new AppError(404, 'EVENT_NOT_FOUND', 'Event not found');
      }

      const balanced =
        event.available === event.capacity - event.active_holds - event.confirmed &&
        event.available >= 0 &&
        event.active_holds >= 0 &&
        event.confirmed >= 0;

      return res.status(200).json({
        event_id: event.id,
        name: event.name,
        capacity: event.capacity,
        active_holds: event.active_holds,
        confirmed: event.confirmed,
        available: event.available,
        balanced,
        server_time: event.server_time,
      });
    } catch (err) {
      return next(err);
    }
  });

  return router;
}

module.exports = { createEventsRouter };
