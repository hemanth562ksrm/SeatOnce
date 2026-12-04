const express = require('express');
const { z } = require('zod');
const { withTransaction } = require('../db');
const { queryEventsAvailability, getEventAvailability } = require('../services/eventQueries');
const { createHold } = require('../services/holdService');
const {
  generateSeatsForEvent,
  getEventSeatMap,
  setSeatDisabledForOrganiser,
} = require('../services/seatService');
const {
  updateEventForOrganiser,
  deleteEventForOrganiser,
} = require('../services/adminService');
const { requireRole } = require('../middleware/auth');
const { AppError } = require('../middleware/errorHandler');

const uuidSchema = z.string().uuid('Invalid event ID');

const eventNameSchema = z
  .string()
  .trim()
  .min(3, 'Event name must be at least 3 characters')
  .max(100, 'Event name must be at most 100 characters');

const optionalImageUrlSchema = z
  .union([z.string(), z.null()])
  .optional()
  .transform((val) => {
    if (val === undefined) return undefined;
    if (val === null) return null;
    const trimmed = val.trim();
    return trimmed === '' ? null : trimmed;
  })
  .refine(
    (val) => {
      if (val === undefined || val === null) return true;
      if (val.length > 500) return false;
      try {
        const parsed = new URL(val);
        return parsed.protocol === 'http:' || parsed.protocol === 'https:';
      } catch {
        return false;
      }
    },
    { message: 'Image URL must be a valid http:// or https:// URL (max 500 characters)' }
  );

const optionalLocationSchema = z
  .union([z.string(), z.null()])
  .optional()
  .transform((val) => {
    if (val === undefined) return undefined;
    if (val === null) return null;
    const trimmed = val.trim();
    return trimmed === '' ? null : trimmed;
  })
  .refine((val) => val === undefined || val === null || (val.length >= 2 && val.length <= 120), {
    message: 'Location must be between 2 and 120 characters',
  });

const optionalEventDateSchema = z
  .union([z.string(), z.null()])
  .optional()
  .transform((val) => {
    if (val === undefined) return undefined;
    if (val === null) return null;
    const trimmed = val.trim();
    return trimmed === '' ? null : trimmed;
  })
  .refine((val) => val === undefined || val === null || !Number.isNaN(Date.parse(val)), {
    message: 'Event date must be a valid date/time',
  })
  .transform((val) => {
    if (val === undefined || val === null) return val;
    return new Date(val).toISOString();
  });

const createEventSchema = z.object({
  name: eventNameSchema,
  capacity: z.number().int().min(1).max(100000),
  image_url: optionalImageUrlSchema,
  event_date: optionalEventDateSchema,
  location: optionalLocationSchema,
});

const updateEventSchema = z
  .object({
    name: eventNameSchema.optional(),
    capacity: z.number().int().min(1).max(100000).optional(),
    image_url: optionalImageUrlSchema,
    event_date: optionalEventDateSchema,
    location: optionalLocationSchema,
  })
  .refine(
    (data) =>
      data.name !== undefined ||
      data.capacity !== undefined ||
      data.image_url !== undefined ||
      data.event_date !== undefined ||
      data.location !== undefined,
    {
      message: 'Provide at least one field to update',
    }
  );

function createEventsRouter(pool, config) {
  const router = express.Router();

  const holdSchema = z
    .object({
      seats: z.number().int().min(1).max(config.maxPerHold).optional(),
      seat_ids: z
        .array(z.string().trim().min(2).max(16))
        .min(1, 'Select at least 1 seat')
        .max(config.maxPerHold, `You can hold at most ${config.maxPerHold} seats at once`)
        .optional(),
    })
    .superRefine((val, ctx) => {
      if (val.seats === undefined && val.seat_ids === undefined) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          message: 'Provide seat_ids or seats',
        });
      }
      if (val.seat_ids !== undefined) {
        const normalized = val.seat_ids.map((s) => s.toUpperCase());
        if (new Set(normalized).size !== normalized.length) {
          ctx.addIssue({
            code: z.ZodIssueCode.custom,
            message: 'Duplicate seat IDs are not allowed',
          });
        }
        if (val.seats !== undefined && val.seats !== normalized.length) {
          ctx.addIssue({
            code: z.ZodIssueCode.custom,
            message: 'seats count must match seat_ids length',
          });
        }
      }
    });

  // ADMIN only: create event + generate theatre seats transactionally
  router.post('/events', requireRole('ADMIN'), async (req, res, next) => {
    try {
      const { name, capacity, image_url, event_date, location } = createEventSchema.parse(req.body);
      const event = await withTransaction(pool, async (client) => {
        const result = await client.query(
          `INSERT INTO events (name, capacity, organiser_id, image_url, event_date, location)
           VALUES ($1, $2, $3, $4, $5, $6)
           RETURNING id, name, capacity, organiser_id, image_url, event_date, location, created_at`,
          [name, capacity, req.user.id, image_url ?? null, event_date ?? null, location ?? null]
        );
        const created = result.rows[0];
        await generateSeatsForEvent(client, created.id, created.capacity);
        return created;
      });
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

  // ADMIN + organizer only: update event metadata or capacity
  router.patch('/events/:id', requireRole('ADMIN'), async (req, res, next) => {
    try {
      const eventId = uuidSchema.parse(req.params.id);
      const { name, capacity, image_url, event_date, location } = updateEventSchema.parse(req.body);

      const updated = await updateEventForOrganiser(pool, {
        eventId,
        organiserId: req.user.id,
        name,
        capacity,
        image_url,
        event_date,
        location,
      });
      return res.status(200).json(updated);
    } catch (err) {
      return next(err);
    }
  });

  // ADMIN + organizer only: delete event if it has no reservations
  router.delete('/events/:id', requireRole('ADMIN'), async (req, res, next) => {
    try {
      const eventId = uuidSchema.parse(req.params.id);
      const result = await deleteEventForOrganiser(pool, {
        eventId,
        organiserId: req.user.id,
      });
      return res.status(200).json(result);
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

  router.get('/events/:id/seats', async (req, res, next) => {
    try {
      const eventId = uuidSchema.parse(req.params.id);
      const seatMap = await getEventSeatMap(pool, {
        eventId,
        callerUserId: req.user.id,
      });
      if (!seatMap) {
        throw new AppError(404, 'EVENT_NOT_FOUND', 'Event not found');
      }
      return res.status(200).json({
        ...seatMap,
        max_per_hold: config.maxPerHold,
      });
    } catch (err) {
      return next(err);
    }
  });

  router.patch('/events/:id/seats/:seatCode', requireRole('ADMIN'), async (req, res, next) => {
    try {
      const eventId = uuidSchema.parse(req.params.id);
      const seatCode = z.string().trim().min(2).max(16).parse(req.params.seatCode).toUpperCase();
      const { is_disabled } = z.object({ is_disabled: z.boolean() }).parse(req.body);

      const updated = await setSeatDisabledForOrganiser(pool, {
        eventId,
        organiserId: req.user.id,
        seatCode,
        isDisabled: is_disabled,
      });
      return res.status(200).json(updated);
    } catch (err) {
      return next(err);
    }
  });

  router.post('/events/:id/hold', async (req, res, next) => {
    try {
      const eventId = uuidSchema.parse(req.params.id);
      const { seats, seat_ids } = holdSchema.parse(req.body);

      const hold = await createHold(pool, {
        eventId,
        userId: req.user.id,
        seats,
        seatIds: seat_ids || null,
        ttlSeconds: config.holdTtlSeconds,
      });

      return res.status(201).json(hold);
    } catch (err) {
      return next(err);
    }
  });

  // ADMIN + organizer only: reconcile report for an event they organize
  router.get('/events/:id/reconcile', requireRole('ADMIN'), async (req, res, next) => {
    try {
      const eventId = uuidSchema.parse(req.params.id);
      const event = await getEventAvailability(pool, eventId);
      if (!event) {
        throw new AppError(404, 'EVENT_NOT_FOUND', 'Event not found');
      }
      if (event.organiser_id !== req.user.id) {
        throw new AppError(403, 'FORBIDDEN', 'You can only reconcile events you organize');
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
