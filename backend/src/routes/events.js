const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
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
  updateSeatCategoriesForOrganiser,
} = require('../services/adminService');
const { requireRole, isPlatformAdminRole, EVENT_MANAGEMENT_ROLES } = require('../middleware/auth');
const { recordAuditLog } = require('../services/auditService');
const { AppError } = require('../middleware/errorHandler');

const uuidSchema = z.string().uuid('Invalid event ID');

const EVENT_CATEGORIES = [
  'General',
  'Music',
  'Sports',
  'Technology',
  'Education',
  'Entertainment',
  'Food',
  'Culture',
  'Art',
  'Business',
];

const SEAT_TIER_NAMES = ['Platinum', 'Gold', 'Silver', 'General', 'Student'];

const eventNameSchema = z
  .string()
  .trim()
  .min(3, 'Event name must be at least 3 characters')
  .max(100, 'Event name must be at most 100 characters');

const optionalTextSchema = (minLen, maxLen, label) =>
  z
    .union([z.string(), z.null()])
    .optional()
    .transform((val) => {
      if (val === undefined) return undefined;
      if (val === null) return null;
      const trimmed = val.trim();
      return trimmed === '' ? null : trimmed;
    })
    .refine(
      (val) => val === undefined || val === null || (val.length >= minLen && val.length <= maxLen),
      { message: `${label} must be between ${minLen} and ${maxLen} characters` }
    );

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
      if (/^\/(images|uploads)\/[a-zA-Z0-9._/-]+$/.test(val) && !val.includes('..')) {
        return true;
      }
      try {
        const parsed = new URL(val);
        return parsed.protocol === 'http:' || parsed.protocol === 'https:';
      } catch {
        return false;
      }
    },
    { message: 'Image URL must be a valid http://, https://, or /images/ path (max 500 chars)' }
  );

const optionalDateSchema = (label) =>
  z
    .union([z.string(), z.null()])
    .optional()
    .transform((val) => {
      if (val === undefined) return undefined;
      if (val === null) return null;
      const trimmed = val.trim();
      return trimmed === '' ? null : trimmed;
    })
    .refine((val) => val === undefined || val === null || !Number.isNaN(Date.parse(val)), {
      message: `${label} must be a valid date/time`,
    })
    .transform((val) => {
      if (val === undefined || val === null) return val;
      return new Date(val).toISOString();
    });

const seatTierSchema = z.object({
  name: z.enum(SEAT_TIER_NAMES),
  price_cents: z.number().int().min(0).max(100000000),
  color: z.string().trim().max(32).optional(),
});

const categorySchema = z
  .string()
  .trim()
  .refine((v) => EVENT_CATEGORIES.some((c) => c.toLowerCase() === v.toLowerCase()), {
    message: `Category must be one of: ${EVENT_CATEGORIES.join(', ')}`,
  })
  .transform((v) => EVENT_CATEGORIES.find((c) => c.toLowerCase() === v.toLowerCase()));

const createEventSchema = z.object({
  name: eventNameSchema,
  capacity: z.number().int().min(1).max(100000),
  category: categorySchema.optional(),
  description: optionalTextSchema(3, 2000, 'Description'),
  venue: optionalTextSchema(2, 160, 'Venue'),
  image_url: optionalImageUrlSchema,
  event_date: optionalDateSchema('Event date'),
  end_date: optionalDateSchema('End date'),
  location: optionalTextSchema(2, 120, 'Location'),
  is_published: z.boolean().optional(),
  base_price_cents: z.number().int().min(0).max(100000000).optional(),
  seat_tiers: z.array(seatTierSchema).max(5).optional(),
});

const updateEventSchema = z
  .object({
    name: eventNameSchema.optional(),
    capacity: z.number().int().min(1).max(100000).optional(),
    category: categorySchema.optional(),
    description: optionalTextSchema(3, 2000, 'Description'),
    venue: optionalTextSchema(2, 160, 'Venue'),
    image_url: optionalImageUrlSchema,
    event_date: optionalDateSchema('Event date'),
    end_date: optionalDateSchema('End date'),
    location: optionalTextSchema(2, 120, 'Location'),
    is_published: z.boolean().optional(),
    base_price_cents: z.number().int().min(0).max(100000000).optional(),
    seat_tiers: z.array(seatTierSchema).max(5).optional(),
  })
  .refine(
    (data) => Object.values(data).some((v) => v !== undefined),
    { message: 'Provide at least one field to update' }
  );

const uploadSchema = z.object({
  dataUrl: z.string().min(20).max(4 * 1024 * 1024),
  filename: z.string().max(120).optional(),
});

function detectImageExtension(buf) {
  if (buf.length >= 8 && buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47) {
    return 'png';
  }
  if (buf.length >= 3 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) {
    return 'jpg';
  }
  if (
    buf.length >= 12 &&
    buf.toString('ascii', 0, 4) === 'RIFF' &&
    buf.toString('ascii', 8, 12) === 'WEBP'
  ) {
    return 'webp';
  }
  return null;
}

function createEventsRouter(pool, config) {
  const router = express.Router();
  const uploadsDir = path.join(__dirname, '..', '..', '..', 'frontend', 'uploads');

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

  // SUPER_ADMIN, ADMIN, or ORGANIZER: upload an event cover image (PNG / JPEG / WebP up to 2MB decoded)
  router.post(
    '/events/upload-image',
    requireRole(...EVENT_MANAGEMENT_ROLES),
    express.json({ limit: '4mb' }),
    async (req, res, next) => {
      try {
        const { dataUrl } = uploadSchema.parse(req.body);
        const match = /^data:image\/(png|jpeg|jpg|webp);base64,([A-Za-z0-9+/=]+)$/i.exec(dataUrl);
        if (!match) {
          throw new AppError(400, 'INVALID_IMAGE', 'Only PNG, JPEG, or WebP base64 images are supported');
        }
        const buf = Buffer.from(match[2], 'base64');
        if (buf.length === 0 || buf.length > 2 * 1024 * 1024) {
          throw new AppError(400, 'IMAGE_TOO_LARGE', 'Image size must be between 1 byte and 2 MB');
        }
        const ext = detectImageExtension(buf);
        if (!ext) {
          throw new AppError(400, 'INVALID_IMAGE', 'Image file signature does not match PNG, JPEG, or WebP');
        }
        await fs.promises.mkdir(uploadsDir, { recursive: true });
        const fileName = `${crypto.randomUUID()}.${ext}`;
        await fs.promises.writeFile(path.join(uploadsDir, fileName), buf);
        return res.status(201).json({ image_url: `/uploads/${fileName}` });
      } catch (err) {
        return next(err);
      }
    }
  );

  // SUPER_ADMIN, ADMIN, or ORGANIZER: create event + generate theatre seats & tiers transactionally
  router.post('/events', requireRole(...EVENT_MANAGEMENT_ROLES), async (req, res, next) => {
    try {
      const payload = createEventSchema.parse(req.body);
      const {
        name,
        capacity,
        category,
        description,
        venue,
        image_url,
        event_date,
        end_date,
        location,
        is_published,
        base_price_cents,
        seat_tiers,
      } = payload;

      const resolvedBasePrice =
        base_price_cents !== undefined
          ? base_price_cents
          : seat_tiers && seat_tiers.length > 0
            ? Math.min(...seat_tiers.map((t) => t.price_cents))
            : 0;

      const event = await withTransaction(pool, async (client) => {
        const result = await client.query(
          `INSERT INTO events (
             name, capacity, organiser_id, category, description, venue,
             image_url, event_date, end_date, location, is_published, base_price_cents
           )
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12)
           RETURNING id, name, capacity, organiser_id, category, description, venue,
                     image_url, event_date, end_date, location, is_demo, is_published,
                     base_price_cents, created_at`,
          [
            name,
            capacity,
            req.user.id,
            category || 'General',
            description ?? null,
            venue ?? null,
            image_url ?? null,
            event_date ?? null,
            end_date ?? null,
            location ?? null,
            is_published !== undefined ? is_published : true,
            resolvedBasePrice,
          ]
        );
        const created = result.rows[0];
        await generateSeatsForEvent(client, created.id, created.capacity, {
          seatTiers: seat_tiers || null,
          basePriceCents: resolvedBasePrice,
        });
        await recordAuditLog(client, {
          actor: req.user,
          action: 'EVENT_CREATED',
          targetType: 'event',
          targetId: created.id,
          details: { name: created.name, capacity: created.capacity },
        });
        return getEventAvailability(client, created.id);
      });

      return res.status(201).json(event);
    } catch (err) {
      return next(err);
    }
  });

  async function handleUpdateEvent(req, res, next) {
    try {
      const eventId = uuidSchema.parse(req.params.id);
      const data = updateEventSchema.parse(req.body);

      const updated = await updateEventForOrganiser(pool, {
        eventId,
        organiserId: req.user.id,
        actor: req.user,
        ...data,
      });
      return res.status(200).json(updated);
    } catch (err) {
      return next(err);
    }
  }

  router.patch('/events/:id', requireRole(...EVENT_MANAGEMENT_ROLES), handleUpdateEvent);
  router.put('/events/:id', requireRole(...EVENT_MANAGEMENT_ROLES), handleUpdateEvent);

  router.delete('/events/:id', requireRole(...EVENT_MANAGEMENT_ROLES), async (req, res, next) => {
    try {
      const eventId = uuidSchema.parse(req.params.id);
      const result = await deleteEventForOrganiser(pool, {
        eventId,
        organiserId: req.user.id,
        actor: req.user,
      });
      return res.status(200).json(result);
    } catch (err) {
      return next(err);
    }
  });

  router.get('/events', async (req, res, next) => {
    try {
      const hasQueryFilters =
        req.query.q !== undefined ||
        req.query.category !== undefined ||
        req.query.location !== undefined ||
        req.query.date !== undefined ||
        req.query.sort !== undefined ||
        req.query.page !== undefined ||
        req.query.limit !== undefined;

      if (!hasQueryFilters) {
        const events = await queryEventsAvailability(pool);
        return res.status(200).json({ events, total: events.length, categories: EVENT_CATEGORIES });
      }

      const filters = {
        q: typeof req.query.q === 'string' ? req.query.q : null,
        category: typeof req.query.category === 'string' ? req.query.category : null,
        location: typeof req.query.location === 'string' ? req.query.location : null,
        date: typeof req.query.date === 'string' ? req.query.date : null,
        sort: typeof req.query.sort === 'string' ? req.query.sort : 'upcoming',
        includeUnpublished:
          EVENT_MANAGEMENT_ROLES.includes(req.user.role) &&
          req.query.include_unpublished === 'true',
        actorRole: req.user.role,
        actorId: req.user.id,
      };

      const allMatching = await queryEventsAvailability(pool, { filters });
      const total = allMatching.length;
      const limit = req.query.limit ? Math.min(100, Math.max(1, Number(req.query.limit) || 12)) : total || 12;
      const page = req.query.page ? Math.max(1, Number(req.query.page) || 1) : 1;
      const offset = (page - 1) * limit;
      const paged = req.query.limit || req.query.page ? allMatching.slice(offset, offset + limit) : allMatching;

      const locations = Array.from(
        new Set(allMatching.map((e) => e.location).filter(Boolean))
      ).sort();

      return res.status(200).json({
        events: paged,
        total,
        page,
        limit,
        categories: EVENT_CATEGORIES,
        locations,
      });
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
      if (
        event.is_published === false &&
        !isPlatformAdminRole(req.user.role) &&
        !(req.user.role === 'ORGANIZER' && event.organiser_id === req.user.id)
      ) {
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
      const event = await getEventAvailability(pool, eventId);
      if (
        !event ||
        (event.is_published === false &&
          !isPlatformAdminRole(req.user.role) &&
          !(req.user.role === 'ORGANIZER' && event.organiser_id === req.user.id))
      ) {
        throw new AppError(404, 'EVENT_NOT_FOUND', 'Event not found');
      }
      const category = typeof req.query.category === 'string' && req.query.category !== 'All'
        ? req.query.category
        : null;
      const seatMap = await getEventSeatMap(pool, {
        eventId,
        callerUserId: req.user.id,
        category,
      });
      if (!seatMap) {
        throw new AppError(404, 'EVENT_NOT_FOUND', 'Event not found');
      }
      return res.status(200).json({
        ...seatMap,
        max_per_hold: config.maxPerHold,
        hold_ttl_seconds: config.holdTtlSeconds,
      });
    } catch (err) {
      return next(err);
    }
  });

  router.put('/events/:id/seat-categories', requireRole(...EVENT_MANAGEMENT_ROLES), async (req, res, next) => {
    try {
      const eventId = uuidSchema.parse(req.params.id);
      const { seat_tiers } = z
        .object({
          seat_tiers: z.array(seatTierSchema).min(1, 'Provide at least one seat category').max(5),
        })
        .parse(req.body);

      const updated = await updateSeatCategoriesForOrganiser(pool, {
        eventId,
        organiserId: req.user.id,
        actor: req.user,
        seatTiers: seat_tiers,
      });
      return res.status(200).json(updated);
    } catch (err) {
      return next(err);
    }
  });

  router.patch('/events/:id/seats/:seatCode', requireRole(...EVENT_MANAGEMENT_ROLES), async (req, res, next) => {
    try {
      const eventId = uuidSchema.parse(req.params.id);
      const seatCode = z.string().trim().min(2).max(16).parse(req.params.seatCode).toUpperCase();
      const { is_disabled } = z.object({ is_disabled: z.boolean() }).parse(req.body);

      const updated = await setSeatDisabledForOrganiser(pool, {
        eventId,
        organiserId: req.user.id,
        actor: req.user,
        seatCode,
        isDisabled: is_disabled,
      });
      return res.status(200).json(updated);
    } catch (err) {
      return next(err);
    }
  });

  async function handleHoldCreate(req, res, next) {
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
  }

  router.post('/events/:id/hold', handleHoldCreate);
  router.post('/events/:id/holds', handleHoldCreate);

  router.get('/events/:id/reconcile', requireRole(...EVENT_MANAGEMENT_ROLES), async (req, res, next) => {
    try {
      const eventId = uuidSchema.parse(req.params.id);
      const event = await getEventAvailability(pool, eventId);
      if (!event) {
        throw new AppError(404, 'EVENT_NOT_FOUND', 'Event not found');
      }
      if (!isPlatformAdminRole(req.user.role) && event.organiser_id !== req.user.id) {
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

module.exports = { createEventsRouter, EVENT_CATEGORIES, SEAT_TIER_NAMES };
