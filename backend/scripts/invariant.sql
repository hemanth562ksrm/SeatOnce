-- SeatOnce Invariant Check
-- Returns ZERO rows when all events satisfy:
--   confirmed + active_held <= capacity
WITH t AS (
  SELECT clock_timestamp() AS now_ts
)
SELECT
  e.id,
  e.name,
  e.capacity,
  COALESCE(SUM(r.seats) FILTER (WHERE r.status = 'confirmed'), 0)::int AS confirmed,
  COALESCE(SUM(r.seats) FILTER (WHERE r.status = 'held' AND r.expires_at > t.now_ts), 0)::int AS held
FROM events e
CROSS JOIN t
LEFT JOIN reservations r ON r.event_id = e.id
GROUP BY e.id, e.name, e.capacity, t.now_ts
HAVING COALESCE(SUM(r.seats) FILTER (WHERE r.status = 'confirmed'), 0)
     + COALESCE(SUM(r.seats) FILTER (WHERE r.status = 'held' AND r.expires_at > t.now_ts), 0)
     > e.capacity;
