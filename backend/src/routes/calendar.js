const express = require('express');
const { isPlatformAdminRole } = require('../middleware/auth');

function createCalendarRouter(pool) {
  const router = express.Router();

  router.get('/calendar', async (req, res, next) => {
    try {
      const wantsAdminScope = req.query.scope === 'admin';
      const category = typeof req.query.category === 'string' && req.query.category !== 'All'
        ? req.query.category
        : null;

      const params = [];
      const conditions = [];
      let idx = 1;

      if (wantsAdminScope && isPlatformAdminRole(req.user.role)) {
        // SUPER_ADMIN and ADMIN see all managed/platform events
      } else if (wantsAdminScope && req.user.role === 'ORGANIZER') {
        params.push(req.user.id);
        conditions.push(`e.organiser_id = $${idx++}`);
      } else {
        conditions.push(`e.is_published = TRUE`);
      }

      if (category) {
        params.push(category);
        conditions.push(`LOWER(e.category) = LOWER($${idx++})`);
      }

      const whereSql = conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '';
      const result = await pool.query(
        `WITH t AS (SELECT clock_timestamp() AS now_ts)
         SELECT
           e.id,
           e.name,
           e.category,
           e.location,
           e.venue,
           e.capacity,
           e.event_date,
           e.end_date,
           e.is_demo,
           e.is_published,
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
         ${whereSql}
         GROUP BY e.id, t.now_ts
         ORDER BY e.event_date ASC NULLS LAST, e.created_at DESC`,
        params
      );

      return res.status(200).json({ events: result.rows });
    } catch (err) {
      return next(err);
    }
  });

  return router;
}

module.exports = { createCalendarRouter };
