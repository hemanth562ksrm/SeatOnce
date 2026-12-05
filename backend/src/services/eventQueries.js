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
    u.name AS organiser_name,
    e.category,
    e.description,
    e.venue,
    e.image_url,
    e.event_date,
    e.end_date,
    e.location,
    e.is_demo,
    e.is_published,
    e.base_price_cents,
    COALESCE(
      (SELECT MIN(sc.price_cents) FROM seat_categories sc WHERE sc.event_id = e.id),
      e.base_price_cents,
      0
    )::int AS starting_price_cents,
    COALESCE(
      (
        SELECT json_agg(
          json_build_object(
            'id', sc.id,
            'name', sc.name,
            'price_cents', sc.price_cents,
            'color', sc.color,
            'sort_order', sc.sort_order
          )
          ORDER BY sc.sort_order ASC, sc.name ASC
        )
        FROM seat_categories sc
        WHERE sc.event_id = e.id
      ),
      '[]'::json
    ) AS seat_categories,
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
  JOIN users u ON u.id = e.organiser_id
  LEFT JOIN reservations r ON r.event_id = e.id
  WHERE ($1::uuid IS NULL OR e.id = $1::uuid)
  GROUP BY e.id, u.name, t.now_ts
  ORDER BY e.created_at DESC, e.id ASC
`;

async function queryEventsAvailability(dbClient, { eventId = null, nowTs = null, filters = null } = {}) {
  if (!filters) {
    const result = await dbClient.query(AVAILABILITY_QUERY, [eventId, nowTs]);
    return result.rows;
  }

  const conditions = [];
  const params = [nowTs || null];
  let idx = 2;

  if (!filters.includeUnpublished) {
    conditions.push('e.is_published = TRUE');
  } else if (filters.actorRole === 'ORGANIZER' && filters.actorId) {
    params.push(filters.actorId);
    conditions.push(`(e.is_published = TRUE OR e.organiser_id = $${idx++})`);
  }

  if (filters.q) {
    params.push(`%${filters.q.trim()}%`);
    conditions.push(
      `(e.name ILIKE $${idx} OR COALESCE(e.location, '') ILIKE $${idx} OR COALESCE(e.venue, '') ILIKE $${idx} OR COALESCE(e.description, '') ILIKE $${idx} OR e.category ILIKE $${idx})`
    );
    idx++;
  }

  if (filters.category && filters.category !== 'All') {
    params.push(filters.category);
    conditions.push(`LOWER(e.category) = LOWER($${idx})`);
    idx++;
  }

  if (filters.location) {
    params.push(`%${filters.location.trim()}%`);
    conditions.push(`(COALESCE(e.location, '') ILIKE $${idx} OR COALESCE(e.venue, '') ILIKE $${idx})`);
    idx++;
  }

  if (filters.date === 'upcoming') {
    conditions.push(`(e.event_date IS NULL OR e.event_date >= t.now_ts)`);
  } else if (filters.date === 'this_week') {
    conditions.push(`e.event_date >= t.now_ts AND e.event_date <= t.now_ts + interval '7 days'`);
  } else if (filters.date === 'this_month') {
    conditions.push(`e.event_date >= t.now_ts AND e.event_date <= t.now_ts + interval '30 days'`);
  } else if (filters.date && /^\d{4}-\d{2}-\d{2}$/.test(filters.date)) {
    params.push(filters.date);
    conditions.push(`(e.event_date AT TIME ZONE 'UTC')::date = $${idx}::date`);
    idx++;
  }

  const whereClause = conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '';

  let orderClause = 'e.event_date ASC NULLS LAST, e.created_at DESC, e.id ASC';
  if (filters.sort === 'popular') {
    orderClause = 'seats_in_use DESC, e.event_date ASC NULLS LAST, e.id ASC';
  } else if (filters.sort === 'newest') {
    orderClause = 'e.created_at DESC, e.id ASC';
  } else if (filters.sort === 'price_asc') {
    orderClause = 'starting_price_cents ASC, e.event_date ASC NULLS LAST, e.id ASC';
  }

  const sql = `
    WITH t AS (
      SELECT COALESCE($1::timestamptz, clock_timestamp()) AS now_ts
    )
    SELECT
      e.id,
      e.name,
      e.capacity,
      e.organiser_id,
      u.name AS organiser_name,
      e.category,
      e.description,
      e.venue,
      e.image_url,
      e.event_date,
      e.end_date,
      e.location,
      e.is_demo,
      e.is_published,
      e.base_price_cents,
      COALESCE(
        (SELECT MIN(sc.price_cents) FROM seat_categories sc WHERE sc.event_id = e.id),
        e.base_price_cents,
        0
      )::int AS starting_price_cents,
      COALESCE(
        (
          SELECT json_agg(
            json_build_object(
              'id', sc.id,
              'name', sc.name,
              'price_cents', sc.price_cents,
              'color', sc.color,
              'sort_order', sc.sort_order
            )
            ORDER BY sc.sort_order ASC, sc.name ASC
          )
          FROM seat_categories sc
          WHERE sc.event_id = e.id
        ),
        '[]'::json
      ) AS seat_categories,
      e.created_at,
      t.now_ts AS server_time,
      COALESCE(SUM(r.seats) FILTER (WHERE r.status = 'held' AND r.expires_at > t.now_ts), 0)::int AS active_holds,
      COALESCE(SUM(r.seats) FILTER (WHERE r.status = 'confirmed'), 0)::int AS confirmed,
      COALESCE(SUM(r.seats) FILTER (WHERE r.status = 'confirmed' OR (r.status = 'held' AND r.expires_at > t.now_ts)), 0)::int AS seats_in_use,
      (e.capacity - COALESCE(SUM(r.seats) FILTER (WHERE r.status = 'confirmed' OR (r.status = 'held' AND r.expires_at > t.now_ts)), 0))::int AS available
    FROM events e
    CROSS JOIN t
    JOIN users u ON u.id = e.organiser_id
    LEFT JOIN reservations r ON r.event_id = e.id
    ${whereClause}
    GROUP BY e.id, u.name, t.now_ts
    ORDER BY ${orderClause}
  `;

  const result = await dbClient.query(sql, params);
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
