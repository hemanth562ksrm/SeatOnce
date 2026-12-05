const express = require('express');
const { z } = require('zod');
const { confirmHold } = require('../services/confirmService');
const { cancelReservation } = require('../services/cancelService');
const { AppError } = require('../middleware/errorHandler');
const { STAFF_ROLES } = require('../middleware/auth');

const uuidSchema = z.string().uuid('Invalid reservation ID');

function createReservationsRouter(pool) {
  const router = express.Router();

  async function handleConfirm(req, res, next) {
    try {
      const rawKey = req.get('Idempotency-Key');
      const idempotencyKey = typeof rawKey === 'string' ? rawKey.trim() : '';
      if (!idempotencyKey || idempotencyKey.length > 256) {
        throw new AppError(
          400,
          'MISSING_IDEMPOTENCY_KEY',
          'Idempotency-Key header is required (1-256 characters)'
        );
      }

      const holdId = uuidSchema.parse(req.params.id);
      const booking = await confirmHold(pool, {
        holdId,
        userId: req.user.id,
        idempotencyKey,
      });

      return res.status(200).json(booking);
    } catch (err) {
      return next(err);
    }
  }

  router.post('/holds/:id/confirm', handleConfirm);
  router.post('/reservations/:id/confirm', handleConfirm);

  router.post('/reservations/:id/cancel', async (req, res, next) => {
    try {
      const reservationId = uuidSchema.parse(req.params.id);
      const reservation = await cancelReservation(pool, {
        reservationId,
        userId: req.user.id,
      });

      return res.status(200).json(reservation);
    } catch (err) {
      return next(err);
    }
  });

  // View a single reservation (only owner or event organiser ADMIN)
  router.get('/reservations/:id', async (req, res, next) => {
    try {
      const reservationId = uuidSchema.parse(req.params.id);
      const result = await pool.query(
        `WITH t AS (SELECT clock_timestamp() AS now_ts)
         SELECT
           r.id,
           COALESCE(r.booking_code, 'SO-' || upper(substr(replace(r.id::text, '-', ''), 1, 8))) AS booking_code,
           r.event_id,
           e.name AS event_name,
           e.category AS event_category,
           e.image_url AS event_image_url,
           e.event_date,
           e.end_date,
           e.venue,
           e.location,
           e.organiser_id,
           r.user_id,
           u.name AS customer_name,
           u.email AS customer_email,
           r.seats,
           COALESCE(r.total_amount_cents, 0)::int AS total_amount_cents,
           COALESCE(
             ARRAY(
               SELECT s.seat_code
               FROM reservation_seats rs
               JOIN seats s ON s.id = rs.seat_id
               WHERE rs.reservation_id = r.id
               ORDER BY s.seat_index ASC
             ),
             '{}'
           ) AS seat_ids,
           COALESCE(
             (
               SELECT json_agg(
                 json_build_object(
                   'seat_code', s.seat_code,
                   'category_name', s.category_name,
                   'price_cents', COALESCE(rs.price_cents, s.price_cents, 0)::int
                 )
                 ORDER BY s.seat_index ASC
               )
               FROM reservation_seats rs
               JOIN seats s ON s.id = rs.seat_id
               WHERE rs.reservation_id = r.id
             ),
             '[]'::json
           ) AS seat_details,
           CASE
             WHEN r.status = 'held' AND r.expires_at <= t.now_ts THEN 'expired'
             ELSE r.status
           END AS status,
           CASE
             WHEN r.status = 'held' AND r.expires_at > t.now_ts
               THEN GREATEST(0, ROUND(EXTRACT(EPOCH FROM (r.expires_at - t.now_ts))::numeric, 3))::float
             ELSE 0
           END AS remaining_ttl_seconds,
           r.expires_at,
           r.created_at,
           r.confirmed_at,
           r.cancelled_at,
           t.now_ts AS server_time
         FROM reservations r
         CROSS JOIN t
         JOIN events e ON e.id = r.event_id
         JOIN users u ON u.id = r.user_id
         WHERE r.id = $1`,
        [reservationId]
      );

      if (result.rows.length === 0) {
        throw new AppError(404, 'RESERVATION_NOT_FOUND', 'Reservation not found');
      }

      const row = result.rows[0];
      const isOwner = row.user_id === req.user.id;
      const isStaff = STAFF_ROLES.includes(req.user.role);
      const isEventOrganiser = req.user.role === 'ORGANIZER' && row.organiser_id === req.user.id;
      if (!isOwner && !isStaff && !isEventOrganiser) {
        throw new AppError(404, 'RESERVATION_NOT_FOUND', 'Reservation not found');
      }

      delete row.organiser_id;
      return res.status(200).json(row);
    } catch (err) {
      return next(err);
    }
  });

  async function handleListMyReservations(req, res, next) {
    try {
      const result = await pool.query(
        `WITH t AS (SELECT clock_timestamp() AS now_ts)
         SELECT
           r.id,
           COALESCE(r.booking_code, 'SO-' || upper(substr(replace(r.id::text, '-', ''), 1, 8))) AS booking_code,
           r.event_id,
           e.name AS event_name,
           e.category AS event_category,
           e.image_url AS event_image_url,
           e.event_date,
           e.end_date,
           e.venue,
           e.location,
           r.user_id,
           r.seats,
           COALESCE(r.total_amount_cents, 0)::int AS total_amount_cents,
           COALESCE(
             ARRAY(
               SELECT s.seat_code
               FROM reservation_seats rs
               JOIN seats s ON s.id = rs.seat_id
               WHERE rs.reservation_id = r.id
               ORDER BY s.seat_index ASC
             ),
             '{}'
           ) AS seat_ids,
           COALESCE(
             (
               SELECT json_agg(
                 json_build_object(
                   'seat_code', s.seat_code,
                   'category_name', s.category_name,
                   'price_cents', COALESCE(rs.price_cents, s.price_cents, 0)::int
                 )
                 ORDER BY s.seat_index ASC
               )
               FROM reservation_seats rs
               JOIN seats s ON s.id = rs.seat_id
               WHERE rs.reservation_id = r.id
             ),
             '[]'::json
           ) AS seat_details,
           CASE
             WHEN r.status = 'held' AND r.expires_at <= t.now_ts THEN 'expired'
             ELSE r.status
           END AS status,
           CASE
             WHEN r.status = 'held' AND r.expires_at > t.now_ts
               THEN GREATEST(0, ROUND(EXTRACT(EPOCH FROM (r.expires_at - t.now_ts))::numeric, 3))::float
             ELSE 0
           END AS remaining_ttl_seconds,
           r.expires_at,
           r.created_at,
           r.confirmed_at,
           r.cancelled_at,
           t.now_ts AS server_time
         FROM reservations r
         CROSS JOIN t
         JOIN events e ON e.id = r.event_id
         WHERE r.user_id = $1
         ORDER BY r.created_at DESC, r.id ASC`,
        [req.user.id]
      );

      return res.status(200).json({ reservations: result.rows });
    } catch (err) {
      return next(err);
    }
  }

  router.get('/me/reservations', handleListMyReservations);
  router.get('/my/reservations', handleListMyReservations);

  router.get('/my/profile', async (req, res, next) => {
    try {
      const [userRes, statsRes] = await Promise.all([
        pool.query(
          `SELECT id, email, name, role, avatar_url, created_at
           FROM users WHERE id = $1`,
          [req.user.id]
        ),
        pool.query(
          `WITH t AS (SELECT clock_timestamp() AS now_ts)
           SELECT
             COUNT(*)::int AS total_reservations,
             COUNT(*) FILTER (WHERE status = 'confirmed')::int AS confirmed_count,
             COUNT(*) FILTER (WHERE status = 'held' AND expires_at > t.now_ts)::int AS active_hold_count,
             COUNT(*) FILTER (WHERE status = 'cancelled')::int AS cancelled_count
           FROM reservations, t
           WHERE user_id = $1`,
          [req.user.id]
        ),
      ]);

      if (userRes.rows.length === 0) {
        throw new AppError(404, 'USER_NOT_FOUND', 'User not found');
      }
      return res.status(200).json({
        user: userRes.rows[0],
        stats: statsRes.rows[0],
      });
    } catch (err) {
      return next(err);
    }
  });

  router.patch('/my/profile', async (req, res, next) => {
    try {
      const { name } = z
        .object({
          name: z.string().trim().min(1, 'Name is required').max(200),
        })
        .parse(req.body);

      const updated = await pool.query(
        `UPDATE users
         SET name = $1, updated_at = clock_timestamp()
         WHERE id = $2
         RETURNING id, email, name, role, avatar_url, created_at`,
        [name, req.user.id]
      );
      return res.status(200).json({ user: updated.rows[0] });
    } catch (err) {
      return next(err);
    }
  });

  return router;
}

module.exports = { createReservationsRouter };
