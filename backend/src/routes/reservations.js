const express = require('express');
const { z } = require('zod');
const { confirmHold } = require('../services/confirmService');
const { cancelReservation } = require('../services/cancelService');
const { AppError } = require('../middleware/errorHandler');

const uuidSchema = z.string().uuid('Invalid reservation ID');

function createReservationsRouter(pool) {
  const router = express.Router();

  router.post('/holds/:id/confirm', async (req, res, next) => {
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
  });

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

  router.get('/me/reservations', async (req, res, next) => {
    try {
      const result = await pool.query(
        `WITH t AS (SELECT clock_timestamp() AS now_ts)
         SELECT
           r.id,
           r.event_id,
           e.name AS event_name,
           r.user_id,
           r.seats,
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
  });

  return router;
}

module.exports = { createReservationsRouter };
