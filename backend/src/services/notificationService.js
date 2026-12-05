/**
 * Database-backed in-app notifications service.
 * Never claims external email/SMS delivery.
 */

async function createNotification(
  dbClient,
  { userId, eventId = null, reservationId = null, type, title, message }
) {
  const result = await dbClient.query(
    `INSERT INTO notifications (user_id, event_id, reservation_id, type, title, message)
     VALUES ($1, $2, $3, $4, $5, $6)
     RETURNING id, user_id, event_id, reservation_id, type, title, message, is_read, created_at`,
    [userId, eventId, reservationId, type, title, message]
  );
  return result.rows[0];
}

/**
 * Generates idempotent hold expiry warning notifications for active holds expiring soon (<= 45s)
 * and returns the caller's notification list + unread count.
 */
async function listUserNotifications(pool, userId, { limit = 30 } = {}) {
  // Opportunistic warning generation for holds within 45s of expiry
  await pool.query(
    `WITH t AS (SELECT clock_timestamp() AS now_ts)
     INSERT INTO notifications (user_id, event_id, reservation_id, type, title, message)
     SELECT
       r.user_id,
       r.event_id,
       r.id,
       'hold_expiry_warning',
       'Hold expiring soon',
       'Your seat hold for "' || e.name || '" expires in less than 45 seconds. Confirm soon before seats release.'
     FROM reservations r
     CROSS JOIN t
     JOIN events e ON e.id = r.event_id
     WHERE r.user_id = $1
       AND r.status = 'held'
       AND r.expires_at > t.now_ts
       AND r.expires_at <= t.now_ts + interval '45 seconds'
       AND NOT EXISTS (
         SELECT 1 FROM notifications n
         WHERE n.reservation_id = r.id
           AND n.type = 'hold_expiry_warning'
       )`,
    [userId]
  );

  const [listRes, countRes] = await Promise.all([
    pool.query(
      `SELECT id, user_id, event_id, reservation_id, type, title, message, is_read, created_at
       FROM notifications
       WHERE user_id = $1
       ORDER BY created_at DESC
       LIMIT $2`,
      [userId, limit]
    ),
    pool.query(
      `SELECT COUNT(*)::int AS unread_count
       FROM notifications
       WHERE user_id = $1 AND is_read = FALSE`,
      [userId]
    ),
  ]);

  return {
    unread_count: countRes.rows[0]?.unread_count || 0,
    notifications: listRes.rows,
  };
}

async function markNotificationRead(pool, { notificationId, userId }) {
  const res = await pool.query(
    `UPDATE notifications
     SET is_read = TRUE
     WHERE id = $1 AND user_id = $2
     RETURNING id, is_read`,
    [notificationId, userId]
  );
  return res.rows[0] || null;
}

async function markAllNotificationsRead(pool, userId) {
  await pool.query(
    `UPDATE notifications SET is_read = TRUE WHERE user_id = $1 AND is_read = FALSE`,
    [userId]
  );
  return { unread_count: 0 };
}

module.exports = {
  createNotification,
  listUserNotifications,
  markNotificationRead,
  markAllNotificationsRead,
};
