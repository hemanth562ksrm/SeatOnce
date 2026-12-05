const crypto = require('crypto');
const { withTransaction } = require('../db');
const { AppError } = require('../middleware/errorHandler');
const { getEventAvailability } = require('./eventQueries');
const { expireStaleHoldsForEvent } = require('./seatService');
const { createNotification } = require('./notificationService');

/**
 * Atomically creates a seat hold for an event.
 * Lock order: events row (FOR UPDATE) -> read clock_timestamp() -> expire stale holds ->
 *             check derived availability -> lock specific/available seats FOR UPDATE ->
 *             insert reservation + reservation_seats -> create notification.
 */
async function createHold(pool, { eventId, userId, seats, seatIds = null, ttlSeconds }) {
  return withTransaction(pool, async (client) => {
    const eventRes = await client.query(
      'SELECT id, name, capacity FROM events WHERE id = $1 FOR UPDATE',
      [eventId]
    );

    if (eventRes.rows.length === 0) {
      throw new AppError(404, 'EVENT_NOT_FOUND', 'Event not found');
    }

    const event = eventRes.rows[0];
    const requestedCodes = seatIds ? seatIds.map((s) => s.trim().toUpperCase()) : null;
    const requestedCount = requestedCodes ? requestedCodes.length : seats;

    if (requestedCount > event.capacity) {
      throw new AppError(
        400,
        'SEATS_EXCEED_CAPACITY',
        `Requested seats (${requestedCount}) exceed event capacity (${event.capacity})`
      );
    }

    // Read clock_timestamp() ONCE after acquiring the event row lock
    const timeRes = await client.query('SELECT clock_timestamp()::text AS now_ts');
    const nowTs = timeRes.rows[0].now_ts;

    // Lazily mark expired holds on this event so seat uniqueness constraints stay clear without a sweeper
    await expireStaleHoldsForEvent(client, eventId, nowTs);

    const availability = await getEventAvailability(client, eventId, nowTs);
    if (availability.available < requestedCount) {
      throw new AppError(
        409,
        'SOLD_OUT',
        `Not enough seats available (requested ${requestedCount}, available ${availability.available})`
      );
    }

    let allocatedSeats;
    if (requestedCodes) {
      const seatRowsRes = await client.query(
        `SELECT id, seat_code, category_name, price_cents, is_disabled
         FROM seats
         WHERE event_id = $1 AND seat_code = ANY($2::text[])
         ORDER BY seat_index ASC
         FOR UPDATE`,
        [eventId, requestedCodes]
      );

      if (seatRowsRes.rows.length !== requestedCodes.length) {
        const found = new Set(seatRowsRes.rows.map((r) => r.seat_code));
        const missing = requestedCodes.filter((c) => !found.has(c));
        throw new AppError(400, 'INVALID_SEAT', `Unknown seat ID(s): ${missing.join(', ')}`);
      }

      const disabled = seatRowsRes.rows.filter((r) => r.is_disabled).map((r) => r.seat_code);
      if (disabled.length > 0) {
        throw new AppError(409, 'SEAT_UNAVAILABLE', `Seat(s) disabled: ${disabled.join(', ')}`);
      }

      const seatUuids = seatRowsRes.rows.map((r) => r.id);
      const conflictRes = await client.query(
        `SELECT s.seat_code
         FROM reservation_seats rs
         JOIN seats s ON s.id = rs.seat_id
         WHERE rs.seat_id = ANY($1::uuid[])
           AND (rs.status = 'confirmed' OR (rs.status = 'held' AND rs.expires_at > $2::timestamptz))`,
        [seatUuids, nowTs]
      );

      if (conflictRes.rows.length > 0) {
        const taken = conflictRes.rows.map((r) => r.seat_code).join(', ');
        throw new AppError(409, 'SEAT_TAKEN', `Seat(s) already held or booked: ${taken}`);
      }

      allocatedSeats = seatRowsRes.rows;
    } else {
      const freeRes = await client.query(
        `SELECT s.id, s.seat_code, s.category_name, s.price_cents
         FROM seats s
         WHERE s.event_id = $1
           AND s.is_disabled = FALSE
           AND NOT EXISTS (
             SELECT 1 FROM reservation_seats rs
             WHERE rs.seat_id = s.id
               AND (rs.status = 'confirmed' OR (rs.status = 'held' AND rs.expires_at > $2::timestamptz))
           )
         ORDER BY s.seat_index ASC
         LIMIT $3
         FOR UPDATE OF s`,
        [eventId, nowTs, seats]
      );

      if (freeRes.rows.length < seats) {
        throw new AppError(
          409,
          'SOLD_OUT',
          `Not enough seats available (requested ${seats}, available ${freeRes.rows.length})`
        );
      }
      allocatedSeats = freeRes.rows;
    }

    const totalAmountCents = allocatedSeats.reduce((sum, s) => sum + (s.price_cents || 0), 0);
    const reservationId = crypto.randomUUID();
    const bookingCode = `SO-${reservationId.replace(/-/g, '').slice(0, 8).toUpperCase()}`;

    let insertRes;
    try {
      insertRes = await client.query(
        `INSERT INTO reservations (id, event_id, user_id, seats, status, expires_at, created_at, total_amount_cents, booking_code)
         VALUES ($1, $2, $3, $4, 'held', $5::timestamptz + make_interval(secs => $6), $5::timestamptz, $7, $8)
         RETURNING id, event_id, user_id, seats, status, expires_at, created_at, total_amount_cents, booking_code, $5::timestamptz AS server_time`,
        [
          reservationId,
          eventId,
          userId,
          allocatedSeats.length,
          nowTs,
          ttlSeconds,
          totalAmountCents,
          bookingCode,
        ]
      );
    } catch (err) {
      if (err && err.code === '23503' && err.constraint === 'reservations_user_id_fkey') {
        throw new AppError(401, 'UNAUTHORIZED', 'Session is no longer valid — please log in again');
      }
      throw err;
    }

    const row = insertRes.rows[0];

    try {
      await client.query(
        `INSERT INTO reservation_seats (reservation_id, event_id, seat_id, status, expires_at, price_cents)
         SELECT $1, $2, u.seat_id, 'held', $4::timestamptz, u.price_cents
         FROM unnest($3::uuid[], $5::int[]) AS u(seat_id, price_cents)`,
        [
          row.id,
          eventId,
          allocatedSeats.map((s) => s.id),
          row.expires_at,
          allocatedSeats.map((s) => s.price_cents || 0),
        ]
      );
    } catch (err) {
      if (err && err.code === '23505') {
        throw new AppError(409, 'SEAT_TAKEN', 'One or more selected seats were just taken');
      }
      throw err;
    }

    const seatCodes = allocatedSeats.map((s) => s.seat_code);
    await createNotification(client, {
      userId,
      eventId,
      reservationId: row.id,
      type: 'hold_created',
      title: 'Temporary seat hold active',
      message: `Held seat(s) ${seatCodes.join(', ')} for "${event.name}". Confirm within ${Math.round(ttlSeconds / 60)} minute(s).`,
    });

    return {
      id: row.id,
      booking_code: row.booking_code,
      event_id: row.event_id,
      user_id: row.user_id,
      seats: row.seats,
      seat_ids: seatCodes,
      seat_details: allocatedSeats.map((s) => ({
        seat_code: s.seat_code,
        category_name: s.category_name || 'General',
        price_cents: s.price_cents || 0,
      })),
      total_amount_cents: row.total_amount_cents,
      status: row.status,
      expires_at: row.expires_at,
      created_at: row.created_at,
      ttl_seconds: ttlSeconds,
      server_time: row.server_time,
    };
  });
}

module.exports = { createHold };
