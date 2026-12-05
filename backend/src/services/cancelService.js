const { withTransaction } = require('../db');
const { AppError } = require('../middleware/errorHandler');
const { createNotification } = require('./notificationService');

function formatReservation(row, seatRows = []) {
  return {
    id: row.id,
    booking_code: row.booking_code || `SO-${row.id.replace(/-/g, '').slice(0, 8).toUpperCase()}`,
    event_id: row.event_id,
    user_id: row.user_id,
    seats: row.seats,
    seat_ids: seatRows.map((r) => r.seat_code),
    seat_details: seatRows,
    total_amount_cents: row.total_amount_cents || 0,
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
      'SELECT id, name FROM events WHERE id = $1 FOR UPDATE',
      [eventId]
    );
    if (eventRes.rows.length === 0) {
      throw new AppError(404, 'EVENT_NOT_FOUND', 'Event not found');
    }
    const eventName = eventRes.rows[0].name;

    const timeRes = await client.query('SELECT clock_timestamp()::text AS now_ts');
    const nowTs = timeRes.rows[0].now_ts;

    const resRowResult = await client.query(
      `SELECT id, booking_code, event_id, user_id, seats, status, total_amount_cents,
              expires_at, created_at, confirmed_at, cancelled_at,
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
      `SELECT s.seat_code, s.category_name, COALESCE(rs.price_cents, s.price_cents, 0)::int AS price_cents
       FROM reservation_seats rs
       JOIN seats s ON s.id = rs.seat_id
       WHERE rs.reservation_id = $1
       ORDER BY s.seat_index ASC`,
      [reservationId]
    );
    const seatRows = seatsRes.rows;
    const seatCodes = seatRows.map((r) => r.seat_code);

    const current = resRowResult.rows[0];
    const isActive =
      current.status === 'confirmed' || (current.status === 'held' && !current.is_expired);

    if (isActive) {
      const updateRes = await client.query(
        `UPDATE reservations
         SET status = 'cancelled', cancelled_at = $3::timestamptz
         WHERE id = $1 AND user_id = $2
         RETURNING id, booking_code, event_id, user_id, seats, status, total_amount_cents, expires_at, created_at, confirmed_at, cancelled_at`,
        [reservationId, userId, nowTs]
      );
      await client.query(
        `UPDATE reservation_seats
         SET status = 'cancelled'
         WHERE reservation_id = $1`,
        [reservationId]
      );
      await createNotification(client, {
        userId,
        eventId,
        reservationId,
        type: 'booking_cancelled',
        title: 'Reservation cancelled',
        message: `Cancelled ${seatCodes.join(', ')} for "${eventName}". Seats have been released.`,
      });
      return formatReservation(updateRes.rows[0], seatRows);
    }

    if (current.status === 'held' && current.is_expired) {
      const expRes = await client.query(
        `UPDATE reservations
         SET status = 'expired'
         WHERE id = $1 AND user_id = $2
         RETURNING id, booking_code, event_id, user_id, seats, status, total_amount_cents, expires_at, created_at, confirmed_at, cancelled_at`,
        [reservationId, userId]
      );
      await client.query(
        `UPDATE reservation_seats
         SET status = 'expired'
         WHERE reservation_id = $1`,
        [reservationId]
      );
      return formatReservation(expRes.rows[0], seatRows);
    }

    return formatReservation(current, seatRows);
  });
}

module.exports = { cancelReservation };
