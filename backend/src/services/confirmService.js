const { withTransaction } = require('../db');
const { AppError } = require('../middleware/errorHandler');
const { createNotification } = require('./notificationService');

class IdempotencyConflictRollback extends Error {
  constructor() {
    super('Idempotency key conflict during insert');
  }
}

/**
 * Confirms a seat hold idempotently.
 *
 * Lock order:
 * 1. Pre-check ownership (WHERE id = $1 AND user_id = $2) to discover event_id.
 * 2. BEGIN READ COMMITTED -> SELECT event FOR UPDATE -> read clock_timestamp() ONCE (:t).
 * 3. Inside event lock, check idempotency_keys(user_id, key).
 * 4. SELECT reservation FOR UPDATE -> re-check ownership, status='held', expires_at > :t.
 * 5. UPDATE reservation to 'confirmed', INSERT idempotency_keys (ON CONFLICT handled), COMMIT.
 */
async function confirmHold(pool, { holdId, userId, idempotencyKey }) {
  const preRes = await pool.query(
    'SELECT event_id FROM reservations WHERE id = $1 AND user_id = $2',
    [holdId, userId]
  );

  if (preRes.rows.length === 0) {
    throw new AppError(404, 'HOLD_NOT_FOUND', 'Hold not found');
  }

  const eventId = preRes.rows[0].event_id;

  try {
    return await withTransaction(pool, async (client) => {
      // Lock event row first (global lock order: events -> reservations)
      const eventRes = await client.query(
        'SELECT id, name FROM events WHERE id = $1 FOR UPDATE',
        [eventId]
      );
      if (eventRes.rows.length === 0) {
        throw new AppError(404, 'EVENT_NOT_FOUND', 'Event not found');
      }
      const eventName = eventRes.rows[0].name;

      // Read clock_timestamp() ONCE after acquiring the event row lock
      const timeRes = await client.query('SELECT clock_timestamp()::text AS now_ts');
      const nowTs = timeRes.rows[0].now_ts;

      // Check idempotency key inside the event lock
      const idemRes = await client.query(
        `SELECT reservation_id, response_json
         FROM idempotency_keys
         WHERE user_id = $1 AND key = $2`,
        [userId, idempotencyKey]
      );

      if (idemRes.rows.length > 0) {
        const existing = idemRes.rows[0];
        if (existing.reservation_id !== holdId) {
          throw new AppError(
            422,
            'IDEMPOTENCY_KEY_REUSED',
            'Idempotency-Key was already used for a different hold'
          );
        }
        return existing.response_json;
      }

      // Lock reservation row FOR UPDATE and re-check ownership, status, and expiry
      const resRowResult = await client.query(
        `SELECT id, event_id, user_id, seats, status, expires_at, created_at, confirmed_at, cancelled_at,
                total_amount_cents, booking_code,
                (expires_at <= $3::timestamptz) AS is_expired
         FROM reservations
         WHERE id = $1 AND user_id = $2
         FOR UPDATE`,
        [holdId, userId, nowTs]
      );

      if (resRowResult.rows.length === 0) {
        throw new AppError(404, 'HOLD_NOT_FOUND', 'Hold not found');
      }

      const current = resRowResult.rows[0];
      if (current.status === 'expired' || (current.status === 'held' && current.is_expired)) {
        throw new AppError(410, 'HOLD_EXPIRED', 'Hold has expired');
      }

      if (current.status !== 'held') {
        throw new AppError(
          409,
          'HOLD_STATE_CONFLICT',
          `Hold cannot be confirmed because its status is '${current.status}'`
        );
      }

      const bookingCode =
        current.booking_code || `SO-${current.id.replace(/-/g, '').slice(0, 8).toUpperCase()}`;

      const updateRes = await client.query(
        `UPDATE reservations
         SET status = 'confirmed',
             confirmed_at = $3::timestamptz,
             booking_code = COALESCE(booking_code, $4)
         WHERE id = $1 AND user_id = $2
         RETURNING id, event_id, user_id, seats, status, expires_at, created_at, confirmed_at, cancelled_at,
                   total_amount_cents, booking_code`,
        [holdId, userId, nowTs, bookingCode]
      );

      await client.query(
        `UPDATE reservation_seats
         SET status = 'confirmed'
         WHERE reservation_id = $1`,
        [holdId]
      );

      const seatsRes = await client.query(
        `SELECT s.seat_code, s.category_name, COALESCE(rs.price_cents, s.price_cents, 0)::int AS price_cents
         FROM reservation_seats rs
         JOIN seats s ON s.id = rs.seat_id
         WHERE rs.reservation_id = $1
         ORDER BY s.seat_index ASC`,
        [holdId]
      );

      const updated = updateRes.rows[0];
      const seatCodes = seatsRes.rows.map((r) => r.seat_code);
      const responseBody = JSON.parse(
        JSON.stringify({
          id: updated.id,
          booking_code: updated.booking_code || bookingCode,
          event_id: updated.event_id,
          user_id: updated.user_id,
          seats: updated.seats,
          seat_ids: seatCodes,
          seat_details: seatsRes.rows,
          total_amount_cents: updated.total_amount_cents || 0,
          payment_status: 'booking_only',
          status: updated.status,
          expires_at: updated.expires_at,
          created_at: updated.created_at,
          confirmed_at: updated.confirmed_at,
          cancelled_at: updated.cancelled_at,
        })
      );

      const insertIdemRes = await client.query(
        `INSERT INTO idempotency_keys (user_id, key, reservation_id, response_json, created_at)
         VALUES ($1, $2, $3, $4::jsonb, $5::timestamptz)
         ON CONFLICT (user_id, key) DO NOTHING
         RETURNING reservation_id`,
        [userId, idempotencyKey, holdId, JSON.stringify(responseBody), nowTs]
      );

      if (insertIdemRes.rows.length === 0) {
        throw new IdempotencyConflictRollback();
      }

      await createNotification(client, {
        userId,
        eventId,
        reservationId: holdId,
        type: 'booking_confirmed',
        title: 'Booking confirmed',
        message: `Confirmed seat(s) ${seatCodes.join(', ')} (${updated.booking_code || bookingCode}) for "${eventName}".`,
      });

      return responseBody;
    });
  } catch (err) {
    if (err instanceof IdempotencyConflictRollback) {
      const winnerRes = await pool.query(
        `SELECT reservation_id, response_json
         FROM idempotency_keys
         WHERE user_id = $1 AND key = $2`,
        [userId, idempotencyKey]
      );
      if (winnerRes.rows.length > 0) {
        const winner = winnerRes.rows[0];
        if (winner.reservation_id !== holdId) {
          throw new AppError(
            422,
            'IDEMPOTENCY_KEY_REUSED',
            'Idempotency-Key was already used for a different hold'
          );
        }
        return winner.response_json;
      }
    }
    throw err;
  }
}

module.exports = { confirmHold };
