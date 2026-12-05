/**
 * Audit logging service for privileged platform operations.
 */

async function recordAuditLog(
  dbClient,
  { actor = null, action, targetType = null, targetId = null, details = {} }
) {
  await dbClient.query(
    `INSERT INTO audit_logs (actor_id, actor_email, actor_role, action, target_type, target_id, details)
     VALUES ($1, $2, $3, $4, $5, $6, $7::jsonb)`,
    [
      actor?.id || null,
      actor?.email || null,
      actor?.role || null,
      action,
      targetType,
      targetId ? String(targetId) : null,
      JSON.stringify(details || {}),
    ]
  );
}

async function listAuditLogs(
  pool,
  { action = null, actorRole = null, q = null, page = 1, limit = 25 } = {}
) {
  const params = [];
  const conditions = [];
  let idx = 1;

  if (action) {
    params.push(action);
    conditions.push(`action = $${idx++}`);
  }
  if (actorRole) {
    params.push(actorRole);
    conditions.push(`actor_role = $${idx++}`);
  }
  if (q) {
    params.push(`%${q.trim()}%`);
    conditions.push(
      `(COALESCE(actor_email, '') ILIKE $${idx} OR action ILIKE $${idx} OR COALESCE(target_id, '') ILIKE $${idx})`
    );
    idx++;
  }

  const whereSql = conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '';
  const safeLimit = Math.min(100, Math.max(1, limit));
  const safePage = Math.max(1, page);
  const offset = (safePage - 1) * safeLimit;

  const [countRes, rowsRes] = await Promise.all([
    pool.query(`SELECT COUNT(*)::int AS total FROM audit_logs ${whereSql}`, params),
    pool.query(
      `SELECT id, actor_id, actor_email, actor_role, action, target_type, target_id, details, created_at
       FROM audit_logs
       ${whereSql}
       ORDER BY created_at DESC, id DESC
       LIMIT $${idx} OFFSET $${idx + 1}`,
      [...params, safeLimit, offset]
    ),
  ]);

  return {
    logs: rowsRes.rows,
    total: countRes.rows[0]?.total || 0,
    page: safePage,
    limit: safeLimit,
  };
}

module.exports = {
  recordAuditLog,
  listAuditLogs,
};
