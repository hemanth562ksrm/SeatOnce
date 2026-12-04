/**
 * Shared availability query used by event list, event detail, hold capacity check,
 * and reconciliation endpoint so availability is derived identically everywhere.
 *
 * seats_in_use(event) = SUM(seats) WHERE status = 'confirmed'
 *                       OR (status = 'held' AND expires_at > :t)
 */
const AVAILABILITY_QUERY = `
  WITH t AS (
    SELECT COALESCE($2::timestamptz, clock_timestamp()) AS now_ts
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
    COALESCE(
      SUM(r.seats) FILTER (WHERE r.status = 'held' AND r.expires_at > t.now_ts),
      0
    )::int AS active_holds,
    COALESCE(
      SUM(r.seats) FILTER (WHERE r.status = 'confirmed'),
      0
    )::int AS confirmed,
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
    )::int AS available
  FROM events e
  CROSS JOIN t
  LEFT JOIN reservations r ON r.event_id = e.id
  WHERE ($1::uuid IS NULL OR e.id = $1::uuid)
  GROUP BY e.id, t.now_ts
  ORDER BY e.created_at DESC, e.id ASC
`;

async function queryEventsAvailability(dbClient, { eventId = null, nowTs = null } = {}) {
  const result = await dbClient.query(AVAILABILITY_QUERY, [eventId, nowTs]);
  return result.rows;
}

async function getEventAvailability(dbClient, eventId, nowTs = null) {
  const rows = await queryEventsAvailability(dbClient, { eventId, nowTs });
  return rows[0] || null;
}

module.exports = {
  AVAILABILITY_QUERY,
  queryEventsAvailability,
  getEventAvailability,
};
