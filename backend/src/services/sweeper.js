/**
 * Housekeeping sweeper for expired holds.
 * Correctness never depends on this sweeper (lazy expiry via expires_at > :t
 * in availability and confirm queries guarantees correctness even if asleep).
 */
async function sweepExpiredHolds(pool) {
  const result = await pool.query(
    `WITH expired AS (
       UPDATE reservations
       SET status = 'expired'
       WHERE status = 'held' AND expires_at <= clock_timestamp()
       RETURNING id
     ),
     seat_updates AS (
       UPDATE reservation_seats
       SET status = 'expired'
       WHERE reservation_id IN (SELECT id FROM expired)
     )
     SELECT COUNT(*)::int AS count FROM expired`
  );
  return result.rows[0]?.count || 0;
}

function startSweeper(pool, intervalMs = 12000) {
  let running = false;

  const timer = setInterval(async () => {
    if (running) return;
    running = true;
    try {
      await sweepExpiredHolds(pool);
    } catch (err) {
      console.error('Expiry sweeper error:', err.message);
    } finally {
      running = false;
    }
  }, intervalMs);

  if (typeof timer.unref === 'function') {
    timer.unref();
  }

  return {
    stop() {
      clearInterval(timer);
    },
  };
}

module.exports = { sweepExpiredHolds, startSweeper };
