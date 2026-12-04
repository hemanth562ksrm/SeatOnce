const { withTransaction } = require('../db');
const { AppError } = require('../middleware/errorHandler');

const DEFAULT_SEATS_PER_ROW = 10;

/**
 * Generates deterministic theatre seat rows (A1..A10, B1..B10, ...) for an event.
 */
async function generateSeatsForEvent(
  dbClient,
  eventId,
  capacity,
  { seatsPerRow = DEFAULT_SEATS_PER_ROW, startIndex = 1 } = {}
) {
  if (capacity < startIndex) return;
  await dbClient.query(
    `INSERT INTO seats (event_id, seat_code, row_label, seat_number, seat_index)
     SELECT
       $1,
       seatonce_row_label((gs - 1) / $4) || (((gs - 1) % $4) + 1)::text,
       seatonce_row_label((gs - 1) / $4),
       ((gs - 1) % $4) + 1,
       gs
     FROM generate_series($3::int, $2::int) AS gs
     ON CONFLICT (event_id, seat_index) DO NOTHING`,
    [eventId, capacity, startIndex, seatsPerRow]
  );
}

/**
 * Lazily transitions expired holds for an event to 'expired' in both
 * reservations and reservation_seats using the locked transaction's :t timestamp.
 */
async function expireStaleHoldsForEvent(client, eventId, nowTs) {
  await client.query(
    `UPDATE reservations
     SET status = 'expired'
     WHERE event_id = $1 AND status = 'held' AND expires_at <= $2::timestamptz`,
    [eventId, nowTs]
  );
  await client.query(
    `UPDATE reservation_seats
     SET status = 'expired'
     WHERE event_id = $1 AND status = 'held' AND expires_at <= $2::timestamptz`,
    [eventId, nowTs]
  );
}

/**
 * Fetches seat-level availability derived from PostgreSQL reservation_seats.
 * Never exposes another user's reservation_id or expires_at.
 */
async function getEventSeatMap(dbClient, { eventId, callerUserId, nowTs = null }) {
  const evRes = await dbClient.query('SELECT id, capacity FROM events WHERE id = $1', [eventId]);
  if (evRes.rows.length === 0) return null;

  const result = await dbClient.query(
    `WITH t AS (
       SELECT COALESCE($3::timestamptz, clock_timestamp()) AS now_ts
     )
     SELECT
       s.id,
       s.seat_code,
       s.row_label,
       s.seat_number,
       s.seat_index,
       s.is_disabled,
       CASE
         WHEN s.is_disabled THEN 'disabled'
         WHEN rs.status = 'confirmed' THEN 'booked'
         WHEN rs.status = 'held' AND rs.expires_at > t.now_ts AND r.user_id = $2 THEN 'held_by_me'
         WHEN rs.status = 'held' AND rs.expires_at > t.now_ts THEN 'held_by_other'
         ELSE 'available'
       END AS status,
       CASE
         WHEN rs.status = 'held' AND rs.expires_at > t.now_ts AND r.user_id = $2 THEN r.id
         ELSE NULL
       END AS reservation_id,
       CASE
         WHEN rs.status = 'held' AND rs.expires_at > t.now_ts AND r.user_id = $2 THEN rs.expires_at
         ELSE NULL
       END AS expires_at,
       t.now_ts AS server_time
     FROM seats s
     CROSS JOIN t
     LEFT JOIN reservation_seats rs
       ON rs.seat_id = s.id
      AND (rs.status = 'confirmed' OR (rs.status = 'held' AND rs.expires_at > t.now_ts))
     LEFT JOIN reservations r ON r.id = rs.reservation_id
     WHERE s.event_id = $1
     ORDER BY s.seat_index ASC`,
    [eventId, callerUserId, nowTs]
  );

  const serverTime = result.rows[0]?.server_time || new Date().toISOString();
  return {
    event_id: evRes.rows[0].id,
    capacity: evRes.rows[0].capacity,
    server_time: serverTime,
    seats: result.rows.map((row) => ({
      id: row.id,
      seat_code: row.seat_code,
      row_label: row.row_label,
      seat_number: row.seat_number,
      seat_index: row.seat_index,
      status: row.status,
      reservation_id: row.reservation_id,
      expires_at: row.expires_at,
    })),
  };
}

/**
 * Allows an organizer to enable or disable a specific seat on their event.
 */
async function setSeatDisabledForOrganiser(pool, { eventId, organiserId, seatCode, isDisabled }) {
  return withTransaction(pool, async (client) => {
    const evRes = await client.query(
      'SELECT id, organiser_id FROM events WHERE id = $1 FOR UPDATE',
      [eventId]
    );
    if (evRes.rows.length === 0) {
      throw new AppError(404, 'EVENT_NOT_FOUND', 'Event not found');
    }
    if (evRes.rows[0].organiser_id !== organiserId) {
      throw new AppError(403, 'FORBIDDEN', 'You can only manage events you organize');
    }

    const timeRes = await client.query('SELECT clock_timestamp()::text AS now_ts');
    const nowTs = timeRes.rows[0].now_ts;
    await expireStaleHoldsForEvent(client, eventId, nowTs);

    const seatRes = await client.query(
      'SELECT id, seat_code, is_disabled FROM seats WHERE event_id = $1 AND seat_code = $2 FOR UPDATE',
      [eventId, seatCode]
    );
    if (seatRes.rows.length === 0) {
      throw new AppError(404, 'SEAT_NOT_FOUND', `Seat ${seatCode} not found`);
    }

    const seat = seatRes.rows[0];
    if (isDisabled) {
      const activeRes = await client.query(
        `SELECT 1
         FROM reservation_seats
         WHERE seat_id = $1
           AND (status = 'confirmed' OR (status = 'held' AND expires_at > $2::timestamptz))`,
        [seat.id, nowTs]
      );
      if (activeRes.rows.length > 0) {
        throw new AppError(
          409,
          'SEAT_IN_USE',
          `Cannot disable seat ${seatCode} while it is held or booked`
        );
      }
    }

    const updated = await client.query(
      `UPDATE seats SET is_disabled = $1
       WHERE id = $2
       RETURNING id, seat_code, row_label, seat_number, seat_index, is_disabled`,
      [Boolean(isDisabled), seat.id]
    );
    return updated.rows[0];
  });
}

module.exports = {
  DEFAULT_SEATS_PER_ROW,
  generateSeatsForEvent,
  expireStaleHoldsForEvent,
  getEventSeatMap,
  setSeatDisabledForOrganiser,
};
