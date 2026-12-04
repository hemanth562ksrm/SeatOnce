const { withTransaction } = require('../db');
const { AppError } = require('../middleware/errorHandler');
const { getEventAvailability } = require('./eventQueries');
const { expireStaleHoldsForEvent, generateSeatsForEvent } = require('./seatService');

/**
 * Updates an event's name and/or capacity for its organizer.
 * Locks the event row FOR UPDATE and prevents reducing capacity below active seats in use.
 */
async function updateEventForOrganiser(pool, { eventId, organiserId, name, capacity, image_url, event_date, location }) {
  return withTransaction(pool, async (client) => {
    const evRes = await client.query(
      'SELECT id, name, capacity, organiser_id, image_url, event_date, location, created_at FROM events WHERE id = $1 FOR UPDATE',
      [eventId]
    );

    if (evRes.rows.length === 0) {
      throw new AppError(404, 'EVENT_NOT_FOUND', 'Event not found');
    }

    const current = evRes.rows[0];
    if (current.organiser_id !== organiserId) {
      throw new AppError(403, 'FORBIDDEN', 'You can only manage events you organize');
    }

    const timeRes = await client.query('SELECT clock_timestamp()::text AS now_ts');
    const nowTs = timeRes.rows[0].now_ts;
    await expireStaleHoldsForEvent(client, eventId, nowTs);

    if (capacity !== undefined) {
      const availability = await getEventAvailability(client, eventId, nowTs);
      if (capacity < availability.seats_in_use) {
        throw new AppError(
          409,
          'CAPACITY_BELOW_IN_USE',
          `Cannot set capacity (${capacity}) below current confirmed and held seats (${availability.seats_in_use})`
        );
      }

      if (capacity < current.capacity) {
        // Ensure no active hold or booking sits on a seat beyond the new capacity
        const activeTailRes = await client.query(
          `SELECT s.seat_code
           FROM seats s
           JOIN reservation_seats rs ON rs.seat_id = s.id
           WHERE s.event_id = $1
             AND s.seat_index > $2
             AND (rs.status = 'confirmed' OR (rs.status = 'held' AND rs.expires_at > $3::timestamptz))`,
          [eventId, capacity, nowTs]
        );
        if (activeTailRes.rows.length > 0) {
          throw new AppError(
            409,
            'CAPACITY_BELOW_IN_USE',
            `Cannot reduce capacity while tail seats (${activeTailRes.rows.map((r) => r.seat_code).join(', ')}) are held or booked`
          );
        }
      }
    }

    const nextName = name !== undefined ? name : current.name;
    const nextCapacity = capacity !== undefined ? capacity : current.capacity;
    const nextImageUrl = image_url !== undefined ? image_url : current.image_url;
    const nextEventDate = event_date !== undefined ? event_date : current.event_date;
    const nextLocation = location !== undefined ? location : current.location;

    await client.query(
      'UPDATE events SET name = $1, capacity = $2, image_url = $3, event_date = $4, location = $5 WHERE id = $6',
      [nextName, nextCapacity, nextImageUrl, nextEventDate, nextLocation, eventId]
    );

    if (nextCapacity > current.capacity) {
      await generateSeatsForEvent(client, eventId, nextCapacity, {
        startIndex: current.capacity + 1,
      });
    } else if (nextCapacity < current.capacity) {
      await client.query(
        `DELETE FROM reservation_seats
         WHERE seat_id IN (
           SELECT id FROM seats WHERE event_id = $1 AND seat_index > $2
         )`,
        [eventId, nextCapacity]
      );
      await client.query(
        'DELETE FROM seats WHERE event_id = $1 AND seat_index > $2',
        [eventId, nextCapacity]
      );
    }

    const updated = await getEventAvailability(client, eventId, nowTs);
    return {
      ...updated,
      balanced:
        updated.available === updated.capacity - updated.active_holds - updated.confirmed &&
        updated.available >= 0 &&
        updated.active_holds >= 0 &&
        updated.confirmed >= 0,
    };
  });
}

/**
 * Deletes an event owned by the organizer only if no reservations exist on it.
 */
async function deleteEventForOrganiser(pool, { eventId, organiserId }) {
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

    const resCheck = await client.query(
      'SELECT EXISTS(SELECT 1 FROM reservations WHERE event_id = $1) AS has_reservations',
      [eventId]
    );

    if (resCheck.rows[0].has_reservations) {
      throw new AppError(
        409,
        'EVENT_HAS_RESERVATIONS',
        'Cannot delete an event that already has reservations'
      );
    }

    await client.query('DELETE FROM events WHERE id = $1 AND organiser_id = $2', [
      eventId,
      organiserId,
    ]);

    return { deleted: true, id: eventId };
  });
}

/**
 * Lists all events organized by the caller, with live availability,
 * reconciliation check, and per-status reservation counts.
 */
async function listOrganiserEventsWithStats(pool, organiserId) {
  const result = await pool.query(
    `WITH t AS (
       SELECT clock_timestamp() AS now_ts
     )
     SELECT
       e.id,
       e.name,
       e.capacity,
       e.organiser_id,
       e.image_url,
       e.event_date,
       e.location,
       e.created_at,
       t.now_ts AS server_time,
       COALESCE(SUM(r.seats) FILTER (WHERE r.status = 'held' AND r.expires_at > t.now_ts), 0)::int AS active_holds,
       COALESCE(SUM(r.seats) FILTER (WHERE r.status = 'confirmed'), 0)::int AS confirmed,
       COALESCE(
         SUM(r.seats) FILTER (
           WHERE r.status = 'confirmed'
              OR (r.status = 'held' AND r.expires_at > t.now_ts)
         ),
         0
       )::int AS seats_in_use,
       (
         e.capacity - COALESCE(
           SUM(r.seats) FILTER (
             WHERE r.status = 'confirmed'
                OR (r.status = 'held' AND r.expires_at > t.now_ts)
           ),
           0
         )
       )::int AS available,
       COUNT(r.id) FILTER (WHERE r.status = 'confirmed')::int AS confirmed_bookings,
       COUNT(r.id) FILTER (WHERE r.status = 'held' AND r.expires_at > t.now_ts)::int AS active_hold_count,
       COUNT(r.id) FILTER (WHERE r.status = 'cancelled')::int AS cancelled_count,
       COUNT(r.id) FILTER (
         WHERE r.status = 'expired'
            OR (r.status = 'held' AND r.expires_at <= t.now_ts)
       )::int AS expired_count,
       COUNT(r.id)::int AS total_reservations
     FROM events e
     CROSS JOIN t
     LEFT JOIN reservations r ON r.event_id = e.id
     WHERE e.organiser_id = $1
     GROUP BY e.id, t.now_ts
     ORDER BY e.created_at DESC, e.id ASC`,
    [organiserId]
  );

  const events = result.rows.map((ev) => ({
    ...ev,
    balanced:
      ev.available === ev.capacity - ev.active_holds - ev.confirmed &&
      ev.available >= 0 &&
      ev.active_holds >= 0 &&
      ev.confirmed >= 0,
  }));

  const summary = events.reduce(
    (acc, ev) => {
      acc.total_events += 1;
      acc.total_capacity += ev.capacity;
      acc.total_confirmed += ev.confirmed;
      acc.total_active_holds += ev.active_holds;
      acc.total_available += ev.available;
      return acc;
    },
    {
      total_events: 0,
      total_capacity: 0,
      total_confirmed: 0,
      total_active_holds: 0,
      total_available: 0,
    }
  );

  return { events, summary };
}

/**
 * Returns reservations and booking statistics for an event owned by the caller.
 */
async function getOrganiserEventReservations(pool, { eventId, organiserId }) {
  const event = await getEventAvailability(pool, eventId);
  if (!event) {
    throw new AppError(404, 'EVENT_NOT_FOUND', 'Event not found');
  }
  if (event.organiser_id !== organiserId) {
    throw new AppError(403, 'FORBIDDEN', 'You can only view reservations for events you organize');
  }

  const resRows = await pool.query(
    `WITH t AS (SELECT clock_timestamp() AS now_ts)
     SELECT
       r.id,
       r.event_id,
       r.user_id,
       u.name AS user_name,
       u.email AS user_email,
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
     JOIN users u ON u.id = r.user_id
     WHERE r.event_id = $1
     ORDER BY r.created_at DESC, r.id ASC`,
    [eventId]
  );

  const balanced =
    event.available === event.capacity - event.active_holds - event.confirmed &&
    event.available >= 0 &&
    event.active_holds >= 0 &&
    event.confirmed >= 0;

  return {
    event: { ...event, balanced },
    reservations: resRows.rows,
  };
}

module.exports = {
  updateEventForOrganiser,
  deleteEventForOrganiser,
  listOrganiserEventsWithStats,
  getOrganiserEventReservations,
};
