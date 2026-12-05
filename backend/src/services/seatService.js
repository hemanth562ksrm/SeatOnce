const { withTransaction } = require('../db');
const { AppError } = require('../middleware/errorHandler');
const { isPlatformAdminRole } = require('../middleware/auth');
const { recordAuditLog } = require('./auditService');

const DEFAULT_SEATS_PER_ROW = 10;

const TIER_COLORS = {
  Platinum: '#7c3aed',
  Gold: '#d97706',
  Silver: '#64748b',
  General: '#16a34a',
  Student: '#0284c7',
};

function getSeatsPerRowForCapacity(capacity) {
  return capacity > 300 ? 20 : DEFAULT_SEATS_PER_ROW;
}

/**
 * Ensures seat_categories rows exist for an event and assigns seats proportionally
 * across tiers from front rows backward.
 */
async function syncEventSeatCategories(dbClient, eventId, capacity, { seatTiers = null, basePriceCents = 0 } = {}) {
  const tiers =
    Array.isArray(seatTiers) && seatTiers.length > 0
      ? seatTiers.map((t, idx) => ({
          name: t.name,
          price_cents: Number.isInteger(t.price_cents) ? t.price_cents : 0,
          color: t.color || TIER_COLORS[t.name] || '#16a34a',
          sort_order: idx + 1,
        }))
      : [
          {
            name: 'General',
            price_cents: Number.isInteger(basePriceCents) ? basePriceCents : 0,
            color: TIER_COLORS.General,
            sort_order: 1,
          },
        ];

  // Clear old unused categories only when explicit tiers provided; upsert supplied tiers
  const tierMap = new Map();
  for (const tier of tiers) {
    const res = await dbClient.query(
      `INSERT INTO seat_categories (event_id, name, price_cents, color, sort_order)
       VALUES ($1, $2, $3, $4, $5)
       ON CONFLICT (event_id, name) DO UPDATE
         SET price_cents = EXCLUDED.price_cents,
             color = EXCLUDED.color,
             sort_order = EXCLUDED.sort_order
       RETURNING id, name, price_cents, color, sort_order`,
      [eventId, tier.name, tier.price_cents, tier.color, tier.sort_order]
    );
    tierMap.set(tier.name, res.rows[0]);
  }

  // Assign each seat to a tier proportionally by seat_index
  const orderedTiers = tiers.map((t) => tierMap.get(t.name));
  if (orderedTiers.length === 1) {
    const single = orderedTiers[0];
    await dbClient.query(
      `UPDATE seats
       SET category_id = $2, category_name = $3, price_cents = $4
       WHERE event_id = $1`,
      [eventId, single.id, single.name, single.price_cents]
    );
    return orderedTiers;
  }

  // Proportional bands: Platinum (front ~15%), Gold (~25%), Silver (~30%), rest General/Student
  const weights = orderedTiers.map((t, idx) => {
    if (orderedTiers.length === 2) return idx === 0 ? 0.35 : 0.65;
    if (orderedTiers.length === 3) return [0.2, 0.35, 0.45][idx];
    if (orderedTiers.length === 4) return [0.15, 0.25, 0.3, 0.3][idx];
    return [0.12, 0.2, 0.25, 0.28, 0.15][idx] || 1 / orderedTiers.length;
  });

  let cursor = 1;
  for (let i = 0; i < orderedTiers.length; i++) {
    const tier = orderedTiers[i];
    const isLast = i === orderedTiers.length - 1;
    const bandCount = isLast
      ? Math.max(0, capacity - cursor + 1)
      : Math.max(1, Math.round(capacity * weights[i]));
    const endIdx = isLast ? capacity : Math.min(capacity, cursor + bandCount - 1);
    if (cursor <= endIdx) {
      await dbClient.query(
        `UPDATE seats
         SET category_id = $2, category_name = $3, price_cents = $4
         WHERE event_id = $1 AND seat_index BETWEEN $5 AND $6`,
        [eventId, tier.id, tier.name, tier.price_cents, cursor, endIdx]
      );
      cursor = endIdx + 1;
    }
  }

  return orderedTiers;
}

/**
 * Generates deterministic theatre seat rows (A1..A10, B1..B10, ... or 20/row for stadiums)
 * and assigns seat categories/prices cleanly.
 */
async function generateSeatsForEvent(
  dbClient,
  eventId,
  capacity,
  {
    seatsPerRow = getSeatsPerRowForCapacity(capacity),
    startIndex = 1,
    seatTiers = null,
    basePriceCents = 0,
  } = {}
) {
  if (capacity >= startIndex) {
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

  await syncEventSeatCategories(dbClient, eventId, capacity, {
    seatTiers,
    basePriceCents,
  });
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
async function getEventSeatMap(dbClient, { eventId, callerUserId, nowTs = null, category = null }) {
  const evRes = await dbClient.query('SELECT id, capacity FROM events WHERE id = $1', [eventId]);
  if (evRes.rows.length === 0) return null;

  const [catRes, result] = await Promise.all([
    dbClient.query(
      `WITH t AS (SELECT COALESCE($2::timestamptz, clock_timestamp()) AS now_ts)
       SELECT
         sc.id,
         sc.name,
         sc.price_cents,
         sc.color,
         sc.sort_order,
         COUNT(s.id)::int AS total_seats,
         COUNT(s.id) FILTER (
           WHERE s.is_disabled = FALSE
             AND NOT EXISTS (
               SELECT 1 FROM reservation_seats rs
               WHERE rs.seat_id = s.id
                 AND (rs.status = 'confirmed' OR (rs.status = 'held' AND rs.expires_at > t.now_ts))
             )
         )::int AS available_seats
       FROM seat_categories sc
       CROSS JOIN t
       LEFT JOIN seats s ON s.category_id = sc.id
       WHERE sc.event_id = $1
       GROUP BY sc.id, t.now_ts
       ORDER BY sc.sort_order ASC, sc.name ASC`,
      [eventId, nowTs]
    ),
    dbClient.query(
      `WITH t AS (
         SELECT COALESCE($3::timestamptz, clock_timestamp()) AS now_ts
       )
       SELECT
         s.id,
         s.seat_code,
         s.row_label,
         s.seat_number,
         s.seat_index,
         s.category_name,
         s.price_cents,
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
         AND ($4::text IS NULL OR s.category_name = $4)
       ORDER BY s.seat_index ASC`,
      [eventId, callerUserId, nowTs, category || null]
    ),
  ]);

  const serverTime = result.rows[0]?.server_time || new Date().toISOString();
  return {
    event_id: evRes.rows[0].id,
    capacity: evRes.rows[0].capacity,
    server_time: serverTime,
    seat_categories: catRes.rows,
    seats: result.rows.map((row) => ({
      id: row.id,
      seat_code: row.seat_code,
      row_label: row.row_label,
      seat_number: row.seat_number,
      seat_index: row.seat_index,
      category_name: row.category_name,
      price_cents: row.price_cents,
      status: row.status,
      reservation_id: row.reservation_id,
      expires_at: row.expires_at,
    })),
  };
}

/**
 * Allows a platform admin (SUPER_ADMIN / ADMIN) or event-owning ORGANIZER
 * to enable or disable a specific seat.
 */
async function setSeatDisabledForOrganiser(pool, { eventId, organiserId, actor = null, seatCode, isDisabled }) {
  const actorId = actor?.id || organiserId;
  const actorRole = actor?.role || 'ORGANIZER';

  return withTransaction(pool, async (client) => {
    const evRes = await client.query(
      'SELECT id, organiser_id FROM events WHERE id = $1 FOR UPDATE',
      [eventId]
    );
    if (evRes.rows.length === 0) {
      throw new AppError(404, 'EVENT_NOT_FOUND', 'Event not found');
    }
    if (!isPlatformAdminRole(actorRole) && evRes.rows[0].organiser_id !== actorId) {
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
       RETURNING id, seat_code, row_label, seat_number, seat_index, category_name, price_cents, is_disabled`,
      [Boolean(isDisabled), seat.id]
    );

    if (actor) {
      await recordAuditLog(client, {
        actor,
        action: 'SEAT_STATUS_CHANGED',
        targetType: 'seat',
        targetId: `${eventId}:${seatCode}`,
        details: { is_disabled: Boolean(isDisabled) },
      });
    }
    return updated.rows[0];
  });
}

module.exports = {
  DEFAULT_SEATS_PER_ROW,
  TIER_COLORS,
  getSeatsPerRowForCapacity,
  syncEventSeatCategories,
  generateSeatsForEvent,
  expireStaleHoldsForEvent,
  getEventSeatMap,
  setSeatDisabledForOrganiser,
};
