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

  return router;
}

module.exports = { createReservationsRouter };
