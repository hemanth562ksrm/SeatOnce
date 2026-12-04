const { withTransaction } = require('../db');
const { AppError } = require('../middleware/errorHandler');
const { getEventAvailability } = require('./eventQueries');

/**
 * Atomically creates a seat hold for an event.
 * Lock order: events row (FOR UPDATE) -> read clock_timestamp() -> check derived availability -> insert hold.
 */
async function createHold(pool, { eventId, userId, seats, ttlSeconds }) {
  return withTransaction(pool, async (client) => {
    const eventRes = await client.query(
      'SELECT id, capacity FROM events WHERE id = $1 FOR UPDATE',
      [eventId]
    );

    if (eventRes.rows.length === 0) {
      throw new AppError(404, 'EVENT_NOT_FOUND', 'Event not found');
    }

    const event = eventRes.rows[0];
    if (seats > event.capacity) {
      throw new AppError(
        400,
        'SEATS_EXCEED_CAPACITY',
        `Requested seats (${seats}) exceed event capacity (${event.capacity})`
      );
    }

    // Read clock_timestamp() ONCE after acquiring the event row lock
    const timeRes = await client.query('SELECT clock_timestamp()::text AS now_ts');
    const nowTs = timeRes.rows[0].now_ts;

    const availability = await getEventAvailability(client, eventId, nowTs);
    if (availability.available < seats) {
      throw new AppError(
        409,
        'SOLD_OUT',
        `Not enough seats available (requested ${seats}, available ${availability.available})`
      );
    }

    const insertRes = await client.query(
      `INSERT INTO reservations (event_id, user_id, seats, status, expires_at, created_at)
       VALUES ($1, $2, $3, 'held', $4::timestamptz + make_interval(secs => $5), $4::timestamptz)
       RETURNING id, event_id, user_id, seats, status, expires_at, created_at, $4::timestamptz AS server_time`,
      [eventId, userId, seats, nowTs, ttlSeconds]
    );

    const row = insertRes.rows[0];
    return {
      id: row.id,
      event_id: row.event_id,
      user_id: row.user_id,
      seats: row.seats,
      status: row.status,
      expires_at: row.expires_at,
      created_at: row.created_at,
      ttl_seconds: ttlSeconds,
      server_time: row.server_time,
    };
  });
}

module.exports = { createHold };
