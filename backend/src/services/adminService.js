const bcrypt = require('bcrypt');
const { withTransaction } = require('../db');
const { AppError } = require('../middleware/errorHandler');
const { isPlatformAdminRole } = require('../middleware/auth');
const { getEventAvailability } = require('./eventQueries');
const {
  expireStaleHoldsForEvent,
  generateSeatsForEvent,
  syncEventSeatCategories,
} = require('./seatService');
const { createNotification } = require('./notificationService');
const { recordAuditLog } = require('./auditService');

function canManageTargetEvent(actorRole, actorId, eventOrganiserId) {
  if (isPlatformAdminRole(actorRole)) return true;
  if (actorRole === 'ORGANIZER' && eventOrganiserId === actorId) return true;
  return false;
}

/**
 * Updates an event's metadata, capacity, and optional pricing tiers.
 * SUPER_ADMIN / ADMIN can manage any event; ORGANIZER only their own.
 */
async function updateEventForOrganiser(
  pool,
  {
    eventId,
    organiserId,
    actor = null,
    name,
    capacity,
    category,
    description,
    venue,
    image_url,
    event_date,
    end_date,
    location,
    is_published,
    base_price_cents,
    seat_tiers,
  }
) {
  const actorId = actor?.id || organiserId;
  const actorRole = actor?.role || 'ORGANIZER';

  return withTransaction(pool, async (client) => {
    const evRes = await client.query(
      `SELECT id, name, capacity, organiser_id, category, description, venue,
              image_url, event_date, end_date, location, is_published, base_price_cents, created_at
       FROM events
       WHERE id = $1
       FOR UPDATE`,
      [eventId]
    );

    if (evRes.rows.length === 0) {
      throw new AppError(404, 'EVENT_NOT_FOUND', 'Event not found');
    }

    const current = evRes.rows[0];
    if (!canManageTargetEvent(actorRole, actorId, current.organiser_id)) {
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
    const nextCategory = category !== undefined ? category : current.category;
    const nextDescription = description !== undefined ? description : current.description;
    const nextVenue = venue !== undefined ? venue : current.venue;
    const nextImageUrl = image_url !== undefined ? image_url : current.image_url;
    const nextEventDate = event_date !== undefined ? event_date : current.event_date;
    const nextEndDate = end_date !== undefined ? end_date : current.end_date;
    const nextLocation = location !== undefined ? location : current.location;
    const nextPublished = is_published !== undefined ? is_published : current.is_published;
    const nextBasePrice = base_price_cents !== undefined ? base_price_cents : current.base_price_cents;

    await client.query(
      `UPDATE events
       SET name = $1,
           capacity = $2,
           category = $3,
           description = $4,
           venue = $5,
           image_url = $6,
           event_date = $7,
           end_date = $8,
           location = $9,
           is_published = $10,
           base_price_cents = $11
       WHERE id = $12`,
      [
        nextName,
        nextCapacity,
        nextCategory,
        nextDescription,
        nextVenue,
        nextImageUrl,
        nextEventDate,
        nextEndDate,
        nextLocation,
        nextPublished,
        nextBasePrice,
        eventId,
      ]
    );

    if (nextCapacity > current.capacity) {
      await generateSeatsForEvent(client, eventId, nextCapacity, {
        startIndex: current.capacity + 1,
        seatTiers,
        basePriceCents: nextBasePrice,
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
      if (seat_tiers !== undefined || base_price_cents !== undefined) {
        await syncEventSeatCategories(client, eventId, nextCapacity, {
          seatTiers,
          basePriceCents: nextBasePrice,
        });
      }
    } else if (seat_tiers !== undefined || base_price_cents !== undefined) {
      await syncEventSeatCategories(client, eventId, nextCapacity, {
        seatTiers,
        basePriceCents: nextBasePrice,
      });
    }

    const detailsChanged =
      nextName !== current.name ||
      nextLocation !== current.location ||
      nextVenue !== current.venue ||
      String(nextEventDate || '') !== String(current.event_date || '');

    if (detailsChanged) {
      await client.query(
        `INSERT INTO notifications (user_id, event_id, type, title, message)
         SELECT DISTINCT
           r.user_id,
           $1::uuid,
           'event_updated',
           'Event updated',
           'Details for "' || $2::text || '" have been updated by the organizer.'
         FROM reservations r
         WHERE r.event_id = $1::uuid
           AND (r.status = 'confirmed' OR (r.status = 'held' AND r.expires_at > $3::timestamptz))`,
        [eventId, nextName, nowTs]
      );
    }

    if (actor) {
      await recordAuditLog(client, {
        actor,
        action: 'EVENT_UPDATED',
        targetType: 'event',
        targetId: eventId,
        details: { name: nextName, capacity: nextCapacity },
      });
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
 * Deletes an event only if caller is authorized and no reservations exist on it.
 */
async function deleteEventForOrganiser(pool, { eventId, organiserId, actor = null }) {
  const actorId = actor?.id || organiserId;
  const actorRole = actor?.role || 'ORGANIZER';

  return withTransaction(pool, async (client) => {
    const evRes = await client.query(
      'SELECT id, name, organiser_id FROM events WHERE id = $1 FOR UPDATE',
      [eventId]
    );

    if (evRes.rows.length === 0) {
      throw new AppError(404, 'EVENT_NOT_FOUND', 'Event not found');
    }

    if (!canManageTargetEvent(actorRole, actorId, evRes.rows[0].organiser_id)) {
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

    await client.query('DELETE FROM events WHERE id = $1', [eventId]);

    if (actor) {
      await recordAuditLog(client, {
        actor,
        action: 'EVENT_DELETED',
        targetType: 'event',
        targetId: eventId,
        details: { name: evRes.rows[0].name },
      });
    }

    return { deleted: true, id: eventId };
  });
}

/**
 * Lists events for SUPER_ADMIN / ADMIN (platform-wide) or ORGANIZER (own events only).
 */
async function listOrganiserEventsWithStats(pool, actorIdOrUser, actorRoleArg = null) {
  const actorId = typeof actorIdOrUser === 'object' ? actorIdOrUser.id : actorIdOrUser;
  const actorRole = typeof actorIdOrUser === 'object' ? actorIdOrUser.role : (actorRoleArg || 'ORGANIZER');

  const isGlobal = isPlatformAdminRole(actorRole);
  const params = isGlobal ? [] : [actorId];
  const whereClause = isGlobal ? '' : 'WHERE e.organiser_id = $1';

  const result = await pool.query(
    `WITH t AS (
       SELECT clock_timestamp() AS now_ts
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
       COALESCE(SUM(r.total_amount_cents) FILTER (WHERE r.status = 'confirmed'), 0)::bigint AS confirmed_booking_value_cents,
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
     JOIN users u ON u.id = e.organiser_id
     LEFT JOIN reservations r ON r.event_id = e.id
     ${whereClause}
     GROUP BY e.id, u.name, t.now_ts
     ORDER BY e.created_at DESC, e.id ASC`,
    params
  );

  const events = result.rows.map((ev) => ({
    ...ev,
    confirmed_booking_value_cents: Number(ev.confirmed_booking_value_cents || 0),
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
      acc.total_confirmed_value_cents += ev.confirmed_booking_value_cents;
      return acc;
    },
    {
      total_events: 0,
      total_capacity: 0,
      total_confirmed: 0,
      total_active_holds: 0,
      total_available: 0,
      total_confirmed_value_cents: 0,
    }
  );

  return { events, summary };
}

/**
 * Returns reservations for an event. ORGANIZER restricted to own events.
 */
async function getOrganiserEventReservations(pool, { eventId, organiserId, actor = null }) {
  const actorId = actor?.id || organiserId;
  const actorRole = actor?.role || 'ORGANIZER';

  const event = await getEventAvailability(pool, eventId);
  if (!event) {
    throw new AppError(404, 'EVENT_NOT_FOUND', 'Event not found');
  }
  const allowed =
    isPlatformAdminRole(actorRole) ||
    actorRole === 'SUPPORT_STAFF' ||
    (actorRole === 'ORGANIZER' && event.organiser_id === actorId);
  if (!allowed) {
    throw new AppError(403, 'FORBIDDEN', 'You can only view reservations for events you organize');
  }

  const resRows = await pool.query(
    `WITH t AS (SELECT clock_timestamp() AS now_ts)
     SELECT
       r.id,
       COALESCE(r.booking_code, 'SO-' || upper(substr(replace(r.id::text, '-', ''), 1, 8))) AS booking_code,
       r.event_id,
       r.user_id,
       u.name AS user_name,
       u.email AS user_email,
       r.seats,
       COALESCE(r.total_amount_cents, 0)::int AS total_amount_cents,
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

/**
 * Dashboard KPIs and recent bookings (platform-wide for SUPER_ADMIN/ADMIN, own events for ORGANIZER).
 */
async function getOrganiserDashboard(pool, actor) {
  const actorId = typeof actor === 'object' ? actor.id : actor;
  const actorRole = typeof actor === 'object' ? actor.role : 'ADMIN';

  const { events, summary } = await listOrganiserEventsWithStats(pool, actorId, actorRole);
  const nowMs = Date.now();
  const upcomingEvents = events.filter(
    (e) => e.event_date && Date.parse(e.event_date) >= nowMs
  ).length;
  const totalBookings = events.reduce((sum, e) => sum + e.confirmed_bookings, 0);

  const isGlobal = isPlatformAdminRole(actorRole);
  const params = isGlobal ? [] : [actorId];
  const whereClause = isGlobal ? '' : 'WHERE e.organiser_id = $1';

  const recentRes = await pool.query(
    `WITH t AS (SELECT clock_timestamp() AS now_ts)
     SELECT
       r.id,
       COALESCE(r.booking_code, 'SO-' || upper(substr(replace(r.id::text, '-', ''), 1, 8))) AS booking_code,
       r.event_id,
       e.name AS event_name,
       u.name AS customer_name,
       u.email AS customer_email,
       r.seats,
       COALESCE(r.total_amount_cents, 0)::int AS total_amount_cents,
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
       r.created_at,
       r.confirmed_at
     FROM reservations r
     CROSS JOIN t
     JOIN events e ON e.id = r.event_id
     JOIN users u ON u.id = r.user_id
     ${whereClause}
     ORDER BY r.created_at DESC
     LIMIT 8`,
    params
  );

  return {
    kpis: {
      total_events: summary.total_events,
      upcoming_events: upcomingEvents,
      total_bookings: totalBookings,
      tickets_sold: summary.total_confirmed,
      active_holds: summary.total_active_holds,
      available_seats: summary.total_available,
      total_capacity: summary.total_capacity,
      confirmed_booking_value_cents: summary.total_confirmed_value_cents,
      is_payment_connected: false,
      value_label: 'Confirmed Booking Value (online payment gateway not connected)',
    },
    recent_bookings: recentRes.rows,
  };
}

/**
 * Searchable, filterable, paginated bookings.
 * SUPER_ADMIN / ADMIN / SUPPORT_STAFF see platform bookings; ORGANIZER sees own event bookings only.
 */
async function listOrganiserBookings(
  pool,
  actor,
  { eventId = null, status = null, q = null, from = null, to = null, page = 1, limit = 20 } = {}
) {
  const actorId = typeof actor === 'object' ? actor.id : actor;
  const actorRole = typeof actor === 'object' ? actor.role : 'ADMIN';

  const params = [];
  const conditions = [];
  let idx = 1;

  if (actorRole === 'ORGANIZER') {
    params.push(actorId);
    conditions.push(`e.organiser_id = $${idx++}`);
  }

  if (eventId) {
    params.push(eventId);
    conditions.push(`r.event_id = $${idx++}`);
  }
  if (q) {
    params.push(`%${q.trim()}%`);
    conditions.push(
      `(u.name ILIKE $${idx} OR u.email ILIKE $${idx} OR e.name ILIKE $${idx} OR COALESCE(r.booking_code, '') ILIKE $${idx} OR r.id::text ILIKE $${idx})`
    );
    idx++;
  }
  if (status === 'held') {
    conditions.push(`r.status = 'held' AND r.expires_at > t.now_ts`);
  } else if (status === 'expired') {
    conditions.push(`(r.status = 'expired' OR (r.status = 'held' AND r.expires_at <= t.now_ts))`);
  } else if (status === 'confirmed' || status === 'cancelled') {
    params.push(status);
    conditions.push(`r.status = $${idx++}`);
  }
  if (from) {
    params.push(from);
    conditions.push(`r.created_at >= $${idx++}::timestamptz`);
  }
  if (to) {
    params.push(to);
    conditions.push(`r.created_at <= $${idx++}::timestamptz`);
  }

  const whereSql = conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '';
  const countRes = await pool.query(
    `WITH t AS (SELECT clock_timestamp() AS now_ts)
     SELECT COUNT(*)::int AS total
     FROM reservations r
     CROSS JOIN t
     JOIN events e ON e.id = r.event_id
     JOIN users u ON u.id = r.user_id
     ${whereSql}`,
    params
  );

  const safeLimit = Math.min(100, Math.max(1, limit));
  const safePage = Math.max(1, page);
  const offset = (safePage - 1) * safeLimit;
  params.push(safeLimit, offset);

  const rowsRes = await pool.query(
    `WITH t AS (SELECT clock_timestamp() AS now_ts)
     SELECT
       r.id,
       COALESCE(r.booking_code, 'SO-' || upper(substr(replace(r.id::text, '-', ''), 1, 8))) AS booking_code,
       r.event_id,
       e.name AS event_name,
       e.category AS event_category,
       e.event_date,
       r.user_id,
       u.name AS customer_name,
       u.email AS customer_email,
       r.seats,
       COALESCE(r.total_amount_cents, 0)::int AS total_amount_cents,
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
       r.expires_at,
       r.created_at,
       r.confirmed_at,
       r.cancelled_at
     FROM reservations r
     CROSS JOIN t
     JOIN events e ON e.id = r.event_id
     JOIN users u ON u.id = r.user_id
     ${whereSql}
     ORDER BY r.created_at DESC, r.id ASC
     LIMIT $${idx} OFFSET $${idx + 1}`,
    params
  );

  return {
    bookings: rowsRes.rows,
    total: countRes.rows[0]?.total || 0,
    page: safePage,
    limit: safeLimit,
  };
}

/**
 * Distinct customers with reservations (for SUPER_ADMIN, ADMIN, SUPPORT_STAFF).
 */
async function listOrganiserCustomers(pool, _actor, { q = null } = {}) {
  const params = [];
  let whereSql = '';
  if (q) {
    params.push(`%${q.trim()}%`);
    whereSql = `WHERE (u.name ILIKE $1 OR u.email ILIKE $1)`;
  }

  const res = await pool.query(
    `SELECT
       u.id,
       u.name,
       u.email,
       u.role,
       u.is_active,
       COUNT(r.id)::int AS total_reservations,
       COUNT(r.id) FILTER (WHERE r.status = 'confirmed')::int AS confirmed_bookings,
       COALESCE(SUM(r.seats) FILTER (WHERE r.status = 'confirmed'), 0)::int AS seats_booked,
       COALESCE(SUM(r.total_amount_cents) FILTER (WHERE r.status = 'confirmed'), 0)::bigint AS booking_value_cents,
       MAX(r.created_at) AS last_activity_at
     FROM users u
     JOIN reservations r ON r.user_id = u.id
     JOIN events e ON e.id = r.event_id
     ${whereSql}
     GROUP BY u.id
     ORDER BY last_activity_at DESC`,
    params
  );

  return {
    customers: res.rows.map((c) => ({
      ...c,
      booking_value_cents: Number(c.booking_value_cents || 0),
    })),
  };
}

/**
 * Real SQL analytics & financial booking value summaries.
 * Platform-wide for SUPER_ADMIN / ADMIN; scoped to own events for ORGANIZER.
 */
async function getOrganiserAnalytics(pool, actor, { from = null, to = null } = {}) {
  const actorId = typeof actor === 'object' ? actor.id : actor;
  const actorRole = typeof actor === 'object' ? actor.role : 'ADMIN';
  const isGlobal = isPlatformAdminRole(actorRole);

  const resParams = [];
  const resConds = [];
  let idx = 1;
  if (!isGlobal) {
    resParams.push(actorId);
    resConds.push(`e.organiser_id = $${idx++}`);
  }
  if (from) {
    resParams.push(from);
    resConds.push(`r.created_at >= $${idx++}::timestamptz`);
  }
  if (to) {
    resParams.push(to);
    resConds.push(`r.created_at <= $${idx++}::timestamptz`);
  }
  const baseResWhere = resConds.length > 0 ? `WHERE ${resConds.join(' AND ')}` : '';
  const confirmedWhere = resConds.length > 0
    ? `WHERE ${resConds.join(' AND ')} AND r.status = 'confirmed' AND r.confirmed_at IS NOT NULL`
    : `WHERE r.status = 'confirmed' AND r.confirmed_at IS NOT NULL`;

  const evParams = isGlobal ? [] : [actorId];
  const evWhere = isGlobal ? '' : 'WHERE e.organiser_id = $1';

  const [weeklyRes, monthlyRes, statusRes, popularityRes, categoryRes, financialRes] =
    await Promise.all([
      pool.query(
        `SELECT
           to_char(date_trunc('week', r.confirmed_at), 'YYYY-MM-DD') AS label,
           COALESCE(SUM(r.seats), 0)::int AS tickets_sold,
           COALESCE(SUM(r.total_amount_cents), 0)::bigint AS booking_value_cents
         FROM reservations r
         JOIN events e ON e.id = r.event_id
         ${confirmedWhere}
         GROUP BY 1
         ORDER BY 1 ASC
         LIMIT 12`,
        resParams
      ),
      pool.query(
        `SELECT
           to_char(date_trunc('month', r.confirmed_at), 'YYYY-MM') AS label,
           COALESCE(SUM(r.seats), 0)::int AS tickets_sold,
           COALESCE(SUM(r.total_amount_cents), 0)::bigint AS booking_value_cents
         FROM reservations r
         JOIN events e ON e.id = r.event_id
         ${confirmedWhere}
         GROUP BY 1
         ORDER BY 1 ASC`,
        resParams
      ),
      pool.query(
        `WITH t AS (SELECT clock_timestamp() AS now_ts)
         SELECT
           CASE
             WHEN r.status = 'held' AND r.expires_at <= t.now_ts THEN 'expired'
             ELSE r.status
           END AS status,
           COUNT(r.id)::int AS count
         FROM reservations r
         CROSS JOIN t
         JOIN events e ON e.id = r.event_id
         ${baseResWhere}
         GROUP BY 1`,
        resParams
      ),
      pool.query(
        `WITH t AS (SELECT clock_timestamp() AS now_ts)
         SELECT
           e.id,
           e.name,
           e.category,
           e.capacity,
           COALESCE(SUM(r.seats) FILTER (WHERE r.status = 'confirmed'), 0)::int AS confirmed_seats,
           COALESCE(SUM(r.seats) FILTER (WHERE r.status = 'held' AND r.expires_at > t.now_ts), 0)::int AS held_seats,
           COALESCE(SUM(r.total_amount_cents) FILTER (WHERE r.status = 'confirmed'), 0)::bigint AS booking_value_cents
         FROM events e
         CROSS JOIN t
         LEFT JOIN reservations r ON r.event_id = e.id
         ${evWhere}
         GROUP BY e.id, t.now_ts
         ORDER BY (COALESCE(SUM(r.seats) FILTER (WHERE r.status = 'confirmed'), 0)) DESC, e.capacity DESC
         LIMIT 10`,
        evParams
      ),
      pool.query(
        `SELECT
           e.category,
           COUNT(DISTINCT e.id)::int AS event_count,
           COALESCE(SUM(e.capacity), 0)::int AS total_capacity
         FROM events e
         ${evWhere}
         GROUP BY e.category
         ORDER BY event_count DESC, e.category ASC`,
        evParams
      ),
      pool.query(
        `WITH t AS (SELECT clock_timestamp() AS now_ts)
         SELECT
           COUNT(r.id)::int AS total_reservations,
           COUNT(r.id) FILTER (WHERE r.status = 'confirmed')::int AS confirmed_bookings,
           COALESCE(SUM(r.seats) FILTER (WHERE r.status = 'confirmed'), 0)::int AS tickets_sold,
           COALESCE(SUM(r.total_amount_cents) FILTER (WHERE r.status = 'confirmed'), 0)::bigint AS total_booking_value_cents
         FROM reservations r
         CROSS JOIN t
         JOIN events e ON e.id = r.event_id
         ${baseResWhere}`,
        resParams
      ),
    ]);

  const totals = financialRes.rows[0] || {
    total_reservations: 0,
    confirmed_bookings: 0,
    tickets_sold: 0,
    total_booking_value_cents: 0,
  };
  const totalValueCents = Number(totals.total_booking_value_cents || 0);
  const avgBookingValueCents =
    totals.confirmed_bookings > 0 ? Math.round(totalValueCents / totals.confirmed_bookings) : 0;
  const conversionRatePct =
    totals.total_reservations > 0
      ? Number(((totals.confirmed_bookings / totals.total_reservations) * 100).toFixed(1))
      : null;

  const { summary } = await listOrganiserEventsWithStats(pool, actorId, actorRole);

  return {
    is_payment_connected: false,
    financial_disclaimer:
      'Figures represent confirmed booking value derived from ticket prices. No live payment gateway is integrated.',
    weekly_ticket_sales: weeklyRes.rows.map((r) => ({
      ...r,
      booking_value_cents: Number(r.booking_value_cents || 0),
    })),
    monthly_booking_value: monthlyRes.rows.map((r) => ({
      ...r,
      booking_value_cents: Number(r.booking_value_cents || 0),
    })),
    booking_status: statusRes.rows,
    event_popularity: popularityRes.rows.map((r) => ({
      ...r,
      booking_value_cents: Number(r.booking_value_cents || 0),
    })),
    seat_occupancy: {
      confirmed: summary.total_confirmed,
      held: summary.total_active_holds,
      available: summary.total_available,
      capacity: summary.total_capacity,
    },
    category_distribution: categoryRes.rows,
    financial_summary: {
      total_confirmed_value_cents: totalValueCents,
      tickets_sold: totals.tickets_sold,
      confirmed_bookings: totals.confirmed_bookings,
      average_booking_value_cents: avgBookingValueCents,
      conversion_rate_pct: conversionRatePct,
      revenue_by_event: popularityRes.rows.map((r) => ({
        event_id: r.id,
        event_name: r.name,
        category: r.category,
        tickets_sold: r.confirmed_seats,
        booking_value_cents: Number(r.booking_value_cents || 0),
      })),
      revenue_by_month: monthlyRes.rows.map((r) => ({
        month: r.label,
        tickets_sold: r.tickets_sold,
        booking_value_cents: Number(r.booking_value_cents || 0),
      })),
    },
  };
}

/**
 * Cancels an active hold or confirmed booking.
 * SUPER_ADMIN, ADMIN, SUPPORT_STAFF can cancel any; ORGANIZER only on their own events.
 */
async function cancelReservationForOrganiser(pool, { reservationId, organiserId, actor = null }) {
  const actorId = actor?.id || organiserId;
  const actorRole = actor?.role || 'ORGANIZER';
  const canGlobalCancel = isPlatformAdminRole(actorRole) || actorRole === 'SUPPORT_STAFF';

  const preRes = await pool.query(
    `SELECT r.event_id, e.organiser_id
     FROM reservations r
     JOIN events e ON e.id = r.event_id
     WHERE r.id = $1`,
    [reservationId]
  );

  if (preRes.rows.length === 0) {
    throw new AppError(404, 'RESERVATION_NOT_FOUND', 'Reservation not found');
  }
  if (!canGlobalCancel && preRes.rows[0].organiser_id !== actorId) {
    throw new AppError(403, 'FORBIDDEN', 'You can only manage bookings for events you organize');
  }

  const eventId = preRes.rows[0].event_id;

  return withTransaction(pool, async (client) => {
    const eventRes = await client.query(
      'SELECT id, name, organiser_id FROM events WHERE id = $1 FOR UPDATE',
      [eventId]
    );
    if (eventRes.rows.length === 0) {
      throw new AppError(404, 'EVENT_NOT_FOUND', 'Event not found');
    }
    if (!canGlobalCancel && eventRes.rows[0].organiser_id !== actorId) {
      throw new AppError(403, 'FORBIDDEN', 'You can only manage bookings for events you organize');
    }
    const eventName = eventRes.rows[0].name;

    const timeRes = await client.query('SELECT clock_timestamp()::text AS now_ts');
    const nowTs = timeRes.rows[0].now_ts;

    const resRowResult = await client.query(
      `SELECT id, booking_code, event_id, user_id, seats, status, total_amount_cents,
              expires_at, created_at, confirmed_at, cancelled_at,
              (expires_at <= $2::timestamptz) AS is_expired
       FROM reservations
       WHERE id = $1
       FOR UPDATE`,
      [reservationId, nowTs]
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
         SET status = 'cancelled', cancelled_at = $2::timestamptz
         WHERE id = $1
         RETURNING id, booking_code, event_id, user_id, seats, status, total_amount_cents,
                   expires_at, created_at, confirmed_at, cancelled_at`,
        [reservationId, nowTs]
      );
      await client.query(
        `UPDATE reservation_seats SET status = 'cancelled' WHERE reservation_id = $1`,
        [reservationId]
      );
      await createNotification(client, {
        userId: current.user_id,
        eventId,
        reservationId,
        type: 'booking_cancelled',
        title: `Reservation cancelled (${actorRole.replace('_', ' ')})`,
        message: `Your reservation for ${seatIds.join(', ')} on "${eventName}" was cancelled.`,
      });
      await recordAuditLog(client, {
        actor: actor || { id: actorId, role: actorRole },
        action: 'BOOKING_CANCELLED_BY_STAFF',
        targetType: 'reservation',
        targetId: reservationId,
        details: { event_id: eventId, seat_ids: seatIds },
      });
      return { ...updateRes.rows[0], seat_ids: seatIds };
    }

    if (current.status === 'held' && current.is_expired) {
      const expRes = await client.query(
        `UPDATE reservations
         SET status = 'expired'
         WHERE id = $1
         RETURNING id, booking_code, event_id, user_id, seats, status, total_amount_cents,
                   expires_at, created_at, confirmed_at, cancelled_at`,
        [reservationId]
      );
      await client.query(
        `UPDATE reservation_seats SET status = 'expired' WHERE reservation_id = $1`,
        [reservationId]
      );
      return { ...expRes.rows[0], seat_ids: seatIds };
    }

    return { ...current, seat_ids: seatIds };
  });
}

/**
 * Updates seat categories & prices. SUPER_ADMIN / ADMIN any event; ORGANIZER own event only.
 */
async function updateSeatCategoriesForOrganiser(
  pool,
  { eventId, organiserId, actor = null, seatTiers }
) {
  const actorId = actor?.id || organiserId;
  const actorRole = actor?.role || 'ORGANIZER';

  return withTransaction(pool, async (client) => {
    const evRes = await client.query(
      'SELECT id, capacity, organiser_id, base_price_cents FROM events WHERE id = $1 FOR UPDATE',
      [eventId]
    );
    if (evRes.rows.length === 0) {
      throw new AppError(404, 'EVENT_NOT_FOUND', 'Event not found');
    }
    if (!canManageTargetEvent(actorRole, actorId, evRes.rows[0].organiser_id)) {
      throw new AppError(403, 'FORBIDDEN', 'You can only manage events you organize');
    }

    const basePrice =
      seatTiers.length > 0
        ? Math.min(...seatTiers.map((t) => t.price_cents))
        : evRes.rows[0].base_price_cents;

    await client.query('UPDATE events SET base_price_cents = $1 WHERE id = $2', [basePrice, eventId]);
    await syncEventSeatCategories(client, eventId, evRes.rows[0].capacity, {
      seatTiers,
      basePriceCents: basePrice,
    });

    if (actor) {
      await recordAuditLog(client, {
        actor,
        action: 'SEAT_CATEGORIES_UPDATED',
        targetType: 'event',
        targetId: eventId,
        details: { seat_tiers: seatTiers },
      });
    }

    return getEventAvailability(client, eventId);
  });
}

/**
 * Lists all platform users (excluding password hashes) plus aggregate platform stats.
 */
async function listPlatformUsersWithStats(pool, { q = null, email = null, role = null } = {}) {
  const params = [];
  const conditions = [];
  let idx = 1;

  if (q) {
    params.push(`%${q.trim()}%`);
    conditions.push(`(u.name ILIKE $${idx} OR u.email ILIKE $${idx})`);
    idx++;
  }
  let exactEmailParamIdx = null;
  if (email) {
    const cleaned = email.trim().toLowerCase();
    params.push(`%${cleaned}%`);
    conditions.push(`u.email ILIKE $${idx}`);
    idx++;
    params.push(cleaned);
    exactEmailParamIdx = idx;
    idx++;
  }
  if (role) {
    params.push(role);
    conditions.push(`u.role = $${idx++}`);
  }
  const whereSql = conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '';
  const orderSql = exactEmailParamIdx
    ? `ORDER BY (LOWER(u.email) = $${exactEmailParamIdx}) DESC, u.created_at DESC, u.email ASC`
    : 'ORDER BY u.created_at DESC, u.email ASC';

  const [usersRes, userStatsRes, eventStatsRes, capRes] = await Promise.all([
    pool.query(
      `WITH t AS (SELECT clock_timestamp() AS now_ts)
       SELECT
         u.id,
         u.name,
         u.email,
         u.role,
         u.is_active,
         u.created_at,
         COUNT(r.id)::int AS total_reservations,
         COUNT(r.id) FILTER (WHERE r.status = 'confirmed')::int AS confirmed_bookings,
         COUNT(r.id) FILTER (WHERE r.status = 'held' AND r.expires_at > t.now_ts)::int AS active_holds
       FROM users u
       CROSS JOIN t
       LEFT JOIN reservations r ON r.user_id = u.id
       ${whereSql}
       GROUP BY u.id, t.now_ts
       ${orderSql}`,
      params
    ),
    pool.query(
      `SELECT
         COUNT(*)::int AS total_users,
         COUNT(*) FILTER (WHERE role = 'SUPER_ADMIN')::int AS super_admin_count,
         COUNT(*) FILTER (WHERE role = 'ADMIN')::int AS admin_count,
         COUNT(*) FILTER (WHERE role = 'ORGANIZER')::int AS organizer_count,
         COUNT(*) FILTER (WHERE role = 'SUPPORT_STAFF')::int AS support_staff_count,
         COUNT(*) FILTER (WHERE role = 'USER')::int AS user_count
       FROM users`
    ),
    pool.query(
      `WITH t AS (SELECT clock_timestamp() AS now_ts)
       SELECT
         COUNT(DISTINCT e.id)::int AS total_events,
         COUNT(DISTINCT e.id) FILTER (WHERE e.is_published = TRUE)::int AS published_events,
         COALESCE(SUM(r.seats) FILTER (WHERE r.status = 'confirmed'), 0)::int AS total_confirmed_tickets,
         COALESCE(SUM(r.seats) FILTER (WHERE r.status = 'held' AND r.expires_at > t.now_ts), 0)::int AS total_active_holds
       FROM events e
       CROSS JOIN t
       LEFT JOIN reservations r ON r.event_id = e.id`
    ),
    pool.query(`SELECT COALESCE(SUM(capacity), 0)::bigint AS total_capacity FROM events`),
  ]);

  const uStats = userStatsRes.rows[0] || {};
  const eStats = eventStatsRes.rows[0] || {};
  const totalCapacity = Number(capRes.rows[0]?.total_capacity || 0);
  const availableSeats = Math.max(
    0,
    totalCapacity - (eStats.total_confirmed_tickets || 0) - (eStats.total_active_holds || 0)
  );

  return {
    users: usersRes.rows,
    platform_stats: {
      total_users: uStats.total_users || 0,
      super_admin_count: uStats.super_admin_count || 0,
      admin_count: uStats.admin_count || 0,
      organizer_count: uStats.organizer_count || 0,
      support_staff_count: uStats.support_staff_count || 0,
      user_count: uStats.user_count || 0,
      total_events: eStats.total_events || 0,
      published_events: eStats.published_events || 0,
      total_capacity: totalCapacity,
      total_confirmed_tickets: eStats.total_confirmed_tickets || 0,
      total_active_holds: eStats.total_active_holds || 0,
      total_available_seats: availableSeats,
    },
  };
}

/**
 * SUPER_ADMIN exclusive: create any account role directly.
 */
async function createPlatformUser(pool, { actor, email, password, name, role, bcryptRounds }) {
  if (!actor || actor.role !== 'SUPER_ADMIN') {
    throw new AppError(403, 'FORBIDDEN', 'Only SUPER_ADMIN can create privileged or managed accounts');
  }

  const passwordHash = await bcrypt.hash(password, bcryptRounds);
  try {
    const res = await pool.query(
      `INSERT INTO users (email, password_hash, name, role, is_active)
       VALUES ($1, $2, $3, $4, TRUE)
       RETURNING id, email, name, role, is_active, created_at`,
      [email, passwordHash, name, role]
    );
    const created = res.rows[0];
    await recordAuditLog(pool, {
      actor,
      action: 'USER_CREATED',
      targetType: 'user',
      targetId: created.id,
      details: { email: created.email, role: created.role },
    });
    return created;
  } catch (err) {
    if (err && err.code === '23505') {
      throw new AppError(409, 'EMAIL_EXISTS', 'An account with this email already exists');
    }
    throw err;
  }
}

/**
 * Updates user name, active flag, or role.
 * - SUPER_ADMIN: can update name, is_active, or assign/revoke roles (cannot deactivate self).
 * - ADMIN: can ONLY update customer (role='USER') name/is_active; NEVER SUPER_ADMIN/ADMIN/role changes.
 */
async function updatePlatformUser(pool, { actor, targetUserId, name, role, is_active }) {
  return withTransaction(pool, async (client) => {
    const existingRes = await client.query(
      'SELECT id, email, name, role, is_active, created_at FROM users WHERE id = $1 FOR UPDATE',
      [targetUserId]
    );
    if (existingRes.rows.length === 0) {
      throw new AppError(404, 'USER_NOT_FOUND', 'User not found');
    }
    const target = existingRes.rows[0];

    if (actor.role !== 'SUPER_ADMIN') {
      if (actor.role !== 'ADMIN') {
        throw new AppError(403, 'FORBIDDEN', 'Insufficient permissions to modify accounts');
      }
      if (role !== undefined) {
        throw new AppError(403, 'FORBIDDEN', 'Only SUPER_ADMIN can assign or revoke roles');
      }
      if (target.role !== 'USER') {
        throw new AppError(
          403,
          'FORBIDDEN',
          'ADMIN cannot modify SUPER_ADMIN, ADMIN, or staff accounts'
        );
      }
    }

    if (target.id === actor.id && role !== undefined) {
      throw new AppError(403, 'FORBIDDEN', 'You cannot change your own role');
    }
    if (target.id === actor.id && is_active === false) {
      throw new AppError(400, 'INVALID_OPERATION', 'You cannot deactivate your own account');
    }

    const nextName = name !== undefined ? name : target.name;
    const nextRole = role !== undefined ? role : target.role;
    const nextActive = is_active !== undefined ? is_active : target.is_active;

    const updated = await client.query(
      `UPDATE users
       SET name = $1, role = $2, is_active = $3, updated_at = clock_timestamp()
       WHERE id = $4
       RETURNING id, email, name, role, is_active, created_at, updated_at`,
      [nextName, nextRole, nextActive, targetUserId]
    );

    const action =
      nextRole !== target.role
        ? 'ROLE_CHANGED'
        : nextActive !== target.is_active
          ? 'USER_STATUS_CHANGED'
          : 'USER_UPDATED';

    await recordAuditLog(client, {
      actor,
      action,
      targetType: 'user',
      targetId: targetUserId,
      details: {
        target_email: target.email,
        previous_role: target.role,
        next_role: nextRole,
        previous_active: target.is_active,
        next_active: nextActive,
      },
    });

    return updated.rows[0];
  });
}

async function getPlatformSettings(pool) {
  const res = await pool.query(
    `SELECT key, site_name, support_email, maintenance_mode,
            default_hold_ttl_seconds, default_max_per_hold, updated_by, updated_at
     FROM platform_settings
     WHERE key = 'global'`
  );
  return res.rows[0];
}

async function updatePlatformSettings(
  pool,
  { actor, site_name, support_email, maintenance_mode, default_hold_ttl_seconds, default_max_per_hold }
) {
  const current = await getPlatformSettings(pool);
  const nextSite = site_name !== undefined ? site_name : current.site_name;
  const nextEmail = support_email !== undefined ? support_email : current.support_email;
  const nextMaint = maintenance_mode !== undefined ? maintenance_mode : current.maintenance_mode;
  const nextTtl =
    default_hold_ttl_seconds !== undefined
      ? default_hold_ttl_seconds
      : current.default_hold_ttl_seconds;
  const nextMax =
    default_max_per_hold !== undefined ? default_max_per_hold : current.default_max_per_hold;

  const updated = await pool.query(
    `UPDATE platform_settings
     SET site_name = $1,
         support_email = $2,
         maintenance_mode = $3,
         default_hold_ttl_seconds = $4,
         default_max_per_hold = $5,
         updated_by = $6,
         updated_at = clock_timestamp()
     WHERE key = 'global'
     RETURNING key, site_name, support_email, maintenance_mode,
               default_hold_ttl_seconds, default_max_per_hold, updated_by, updated_at`,
    [nextSite, nextEmail, nextMaint, nextTtl, nextMax, actor.id]
  );

  await recordAuditLog(pool, {
    actor,
    action: 'SETTINGS_UPDATED',
    targetType: 'platform_settings',
    targetId: 'global',
    details: { site_name: nextSite, maintenance_mode: nextMaint },
  });

  return updated.rows[0];
}

module.exports = {
  updateEventForOrganiser,
  deleteEventForOrganiser,
  listOrganiserEventsWithStats,
  getOrganiserEventReservations,
  getOrganiserDashboard,
  listOrganiserBookings,
  listOrganiserCustomers,
  getOrganiserAnalytics,
  cancelReservationForOrganiser,
  updateSeatCategoriesForOrganiser,
  listPlatformUsersWithStats,
  createPlatformUser,
  updatePlatformUser,
  getPlatformSettings,
  updatePlatformSettings,
};
