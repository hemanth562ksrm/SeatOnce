const { withTransaction } = require('../db');
const { AppError } = require('../middleware/errorHandler');
const { getEventAvailability } = require('./eventQueries');
const {
  expireStaleHoldsForEvent,
  generateSeatsForEvent,
  syncEventSeatCategories,
} = require('./seatService');
const { createNotification } = require('./notificationService');

/**
 * Updates an event's metadata, capacity, and optional pricing tiers for its organizer.
 * Locks the event row FOR UPDATE and prevents reducing capacity below active seats in use.
 */
async function updateEventForOrganiser(
  pool,
  {
    eventId,
    organiserId,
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

    // Notify active hold/confirmed ticket holders if details changed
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
     LEFT JOIN reservations r ON r.event_id = e.id
     WHERE e.organiser_id = $1
     GROUP BY e.id, t.now_ts
     ORDER BY e.created_at DESC, e.id ASC`,
    [organiserId]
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
 * Organizer dashboard KPIs and recent bookings.
 */
async function getOrganiserDashboard(pool, organiserId) {
  const { events, summary } = await listOrganiserEventsWithStats(pool, organiserId);
  const nowMs = Date.now();
  const upcomingEvents = events.filter(
    (e) => e.event_date && Date.parse(e.event_date) >= nowMs
  ).length;
  const totalBookings = events.reduce((sum, e) => sum + e.confirmed_bookings, 0);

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
     WHERE e.organiser_id = $1
     ORDER BY r.created_at DESC
     LIMIT 8`,
    [organiserId]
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
 * Searchable, filterable, paginated bookings for events organized by caller.
 */
async function listOrganiserBookings(
  pool,
  organiserId,
  { eventId = null, status = null, q = null, from = null, to = null, page = 1, limit = 20 } = {}
) {
  const params = [organiserId];
  const conditions = ['e.organiser_id = $1'];
  let idx = 2;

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

  const whereSql = conditions.join(' AND ');
  const countRes = await pool.query(
    `WITH t AS (SELECT clock_timestamp() AS now_ts)
     SELECT COUNT(*)::int AS total
     FROM reservations r
     CROSS JOIN t
     JOIN events e ON e.id = r.event_id
     JOIN users u ON u.id = r.user_id
     WHERE ${whereSql}`,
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
     WHERE ${whereSql}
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
 * Distinct customers who have held or booked on the organizer's events.
 */
async function listOrganiserCustomers(pool, organiserId, { q = null } = {}) {
  const params = [organiserId];
  let qCond = '';
  if (q) {
    params.push(`%${q.trim()}%`);
    qCond = `AND (u.name ILIKE $2 OR u.email ILIKE $2)`;
  }

  const res = await pool.query(
    `SELECT
       u.id,
       u.name,
       u.email,
       COUNT(r.id)::int AS total_reservations,
       COUNT(r.id) FILTER (WHERE r.status = 'confirmed')::int AS confirmed_bookings,
       COALESCE(SUM(r.seats) FILTER (WHERE r.status = 'confirmed'), 0)::int AS seats_booked,
       COALESCE(SUM(r.total_amount_cents) FILTER (WHERE r.status = 'confirmed'), 0)::bigint AS booking_value_cents,
       MAX(r.created_at) AS last_activity_at
     FROM users u
     JOIN reservations r ON r.user_id = u.id
     JOIN events e ON e.id = r.event_id
     WHERE e.organiser_id = $1 ${qCond}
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
 * Real SQL analytics & financial booking value summaries for organizer events.
 */
async function getOrganiserAnalytics(pool, organiserId, { from = null, to = null } = {}) {
  const dateFilterParams = [organiserId];
  let dateCond = '';
  let idx = 2;
  if (from) {
    dateFilterParams.push(from);
    dateCond += ` AND r.created_at >= $${idx++}::timestamptz`;
  }
  if (to) {
    dateFilterParams.push(to);
    dateCond += ` AND r.created_at <= $${idx++}::timestamptz`;
  }

  const [weeklyRes, monthlyRes, statusRes, popularityRes, categoryRes, financialRes] =
    await Promise.all([
      pool.query(
        `SELECT
           to_char(date_trunc('week', r.confirmed_at), 'YYYY-MM-DD') AS label,
           COALESCE(SUM(r.seats), 0)::int AS tickets_sold,
           COALESCE(SUM(r.total_amount_cents), 0)::bigint AS booking_value_cents
         FROM reservations r
         JOIN events e ON e.id = r.event_id
         WHERE e.organiser_id = $1
           AND r.status = 'confirmed'
           AND r.confirmed_at IS NOT NULL ${dateCond}
         GROUP BY 1
         ORDER BY 1 ASC
         LIMIT 12`,
        dateFilterParams
      ),
      pool.query(
        `SELECT
           to_char(date_trunc('month', r.confirmed_at), 'YYYY-MM') AS label,
           COALESCE(SUM(r.seats), 0)::int AS tickets_sold,
           COALESCE(SUM(r.total_amount_cents), 0)::bigint AS booking_value_cents
         FROM reservations r
         JOIN events e ON e.id = r.event_id
         WHERE e.organiser_id = $1
           AND r.status = 'confirmed'
           AND r.confirmed_at IS NOT NULL ${dateCond}
         GROUP BY 1
         ORDER BY 1 ASC`,
        dateFilterParams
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
         WHERE e.organiser_id = $1 ${dateCond}
         GROUP BY 1`,
        dateFilterParams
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
         WHERE e.organiser_id = $1
         GROUP BY e.id, t.now_ts
         ORDER BY (COALESCE(SUM(r.seats) FILTER (WHERE r.status = 'confirmed'), 0)) DESC, e.capacity DESC
         LIMIT 10`,
        [organiserId]
      ),
      pool.query(
        `SELECT
           e.category,
           COUNT(DISTINCT e.id)::int AS event_count,
           COALESCE(SUM(e.capacity), 0)::int AS total_capacity
         FROM events e
         WHERE e.organiser_id = $1
         GROUP BY e.category
         ORDER BY event_count DESC, e.category ASC`,
        [organiserId]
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
         WHERE e.organiser_id = $1 ${dateCond}`,
        dateFilterParams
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

  const { summary } = await listOrganiserEventsWithStats(pool, organiserId);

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
 * Allows an ADMIN organizer to cancel an active hold or confirmed booking
 * belonging to an event they organize. Preserves strict lock order.
 */
async function cancelReservationForOrganiser(pool, { reservationId, organiserId }) {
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
  if (preRes.rows[0].organiser_id !== organiserId) {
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
    if (eventRes.rows[0].organiser_id !== organiserId) {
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
        title: 'Reservation cancelled by organizer',
        message: `Your reservation for ${seatIds.join(', ')} on "${eventName}" was cancelled by the event organizer.`,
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
 * Updates seat categories & prices for an organizer-owned event.
 */
async function updateSeatCategoriesForOrganiser(pool, { eventId, organiserId, seatTiers }) {
  return withTransaction(pool, async (client) => {
    const evRes = await client.query(
      'SELECT id, capacity, organiser_id, base_price_cents FROM events WHERE id = $1 FOR UPDATE',
      [eventId]
    );
    if (evRes.rows.length === 0) {
      throw new AppError(404, 'EVENT_NOT_FOUND', 'Event not found');
    }
    if (evRes.rows[0].organiser_id !== organiserId) {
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

    return getEventAvailability(client, eventId);
  });
}

/**
 * Lists all platform users (excluding sensitive password hashes) plus aggregate
 * platform-wide statistics for ADMIN oversight.
 */
async function listPlatformUsersWithStats(pool, { q = null, role = null } = {}) {
  const params = [];
  const conditions = [];
  let idx = 1;

  if (q) {
    params.push(`%${q.trim()}%`);
    conditions.push(`(u.name ILIKE $${idx} OR u.email ILIKE $${idx})`);
    idx++;
  }
  if (role === 'ADMIN' || role === 'USER') {
    params.push(role);
    conditions.push(`u.role = $${idx++}`);
  }
  const whereSql = conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '';

  const [usersRes, userStatsRes, eventStatsRes] = await Promise.all([
    pool.query(
      `WITH t AS (SELECT clock_timestamp() AS now_ts)
       SELECT
         u.id,
         u.name,
         u.email,
         u.role,
         u.created_at,
         COUNT(r.id)::int AS total_reservations,
         COUNT(r.id) FILTER (WHERE r.status = 'confirmed')::int AS confirmed_bookings,
         COUNT(r.id) FILTER (WHERE r.status = 'held' AND r.expires_at > t.now_ts)::int AS active_holds
       FROM users u
       CROSS JOIN t
       LEFT JOIN reservations r ON r.user_id = u.id
       ${whereSql}
       GROUP BY u.id, t.now_ts
       ORDER BY u.created_at DESC, u.email ASC`,
      params
    ),
    pool.query(
      `SELECT
         COUNT(*)::int AS total_users,
         COUNT(*) FILTER (WHERE role = 'ADMIN')::int AS admin_count,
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
  ]);

  const capRes = await pool.query(
    `SELECT COALESCE(SUM(capacity), 0)::bigint AS total_capacity FROM events`
  );
  const uStats = userStatsRes.rows[0] || { total_users: 0, admin_count: 0, user_count: 0 };
  const eStats = eventStatsRes.rows[0] || {
    total_events: 0,
    published_events: 0,
    total_confirmed_tickets: 0,
    total_active_holds: 0,
  };
  const totalCapacity = Number(capRes.rows[0]?.total_capacity || 0);
  const availableSeats = Math.max(
    0,
    totalCapacity - (eStats.total_confirmed_tickets || 0) - (eStats.total_active_holds || 0)
  );

  return {
    users: usersRes.rows,
    platform_stats: {
      total_users: uStats.total_users,
      admin_count: uStats.admin_count,
      user_count: uStats.user_count,
      total_events: eStats.total_events,
      published_events: eStats.published_events,
      total_capacity: totalCapacity,
      total_confirmed_tickets: eStats.total_confirmed_tickets,
      total_active_holds: eStats.total_active_holds,
      total_available_seats: availableSeats,
    },
  };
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
};
