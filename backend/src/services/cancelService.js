const { withTransaction } = require('../db');
const { AppError } = require('../middleware/errorHandler');

function formatReservation(row, seatIds = []) {
  return {
    id: row.id,
    event_id: row.event_id,
    user_id: row.user_id,
    seats: row.seats,
    seat_ids: seatIds,
    status: row.status,
    expires_at: row.expires_at,
    created_at: row.created_at,
    confirmed_at: row.confirmed_at,
    cancelled_at: row.cancelled_at,
  };
}

/**
 * Cancels an active hold or confirmed booking for its owner.
 * Lock order: events row (FOR UPDATE) -> read clock_timestamp() -> reservations row (FOR UPDATE).
 */
async function cancelReservation(pool, { reservationId, userId }) {
  const preRes = await pool.query(
    'SELECT event_id FROM reservations WHERE id = $1 AND user_id = $2',
    [reservationId, userId]
  );

  if (preRes.rows.length === 0) {
    throw new AppError(404, 'RESERVATION_NOT_FOUND', 'Reservation not found');
  }

  const eventId = preRes.rows[0].event_id;

  return withTransaction(pool, async (client) => {
    const eventRes = await client.query(
      'SELECT id FROM events WHERE id = $1 FOR UPDATE',
      [eventId]
    );
    if (eventRes.rows.length === 0) {
      throw new AppError(404, 'EVENT_NOT_FOUND', 'Event not found');
    }

    const timeRes = await client.query('SELECT clock_timestamp()::text AS now_ts');
    const nowTs = timeRes.rows[0].now_ts;

    const resRowResult = await client.query(
      `SELECT id, event_id, user_id, seats, status, expires_at, created_at, confirmed_at, cancelled_at,
              (expires_at <= $3::timestamptz) AS is_expired
       FROM reservations
       WHERE id = $1 AND user_id = $2
       FOR UPDATE`,
      [reservationId, userId, nowTs]
    );

    if (resRowResult.rows.length === 0) {
      throw new AppError(404, 'RESERVATION_NOT_FOUND', 'Reservation not found');
    }

    const seatsRes = await client.query(
      `SELECT s.seat_code
       FROM reservation_seats rs
       JOIN seats s ON s.id = rs.seat_id
       WHERE rs.reservation_id = $1
       ORDER BY s.seat_index ASC`,
      [reservationId]
    );
    const seatIds = seatsRes.rows.map((r) => r.seat_code);

    const current = resRowResult.rows[0];
    const isActive =
      current.status === 'confirmed' || (current.status === 'held' && !current.is_expired);

    if (isActive) {
      const updateRes = await client.query(
        `UPDATE reservations
         SET status = 'cancelled', cancelled_at = $3::timestamptz
         WHERE id = $1 AND user_id = $2
         RETURNING id, event_id, user_id, seats, status, expires_at, created_at, confirmed_at, cancelled_at`,
        [reservationId, userId, nowTs]
      );
      await client.query(
        `UPDATE reservation_seats
         SET status = 'cancelled'
         WHERE reservation_id = $1`,
        [reservationId]
      );
      return formatReservation(updateRes.rows[0], seatIds);
    }

    if (current.status === 'held' && current.is_expired) {
      const expRes = await client.query(
        `UPDATE reservations
         SET status = 'expired'
         WHERE id = $1 AND user_id = $2
         RETURNING id, event_id, user_id, seats, status, expires_at, created_at, confirmed_at, cancelled_at`,
        [reservationId, userId]
      );
      await client.query(
        `UPDATE reservation_seats
         SET status = 'expired'
         WHERE reservation_id = $1`,
        [reservationId]
      );
      return formatReservation(expRes.rows[0], seatIds);
    }

    return formatReservation(current, seatIds);
  });
}

module.exports = { cancelReservation };
