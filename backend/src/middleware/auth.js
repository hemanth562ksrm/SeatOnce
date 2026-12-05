const jwt = require('jsonwebtoken');
const { z } = require('zod');
const { AppError } = require('./errorHandler');

const subUuidSchema = z.string().uuid();
const roleSchema = z.enum(['ADMIN', 'USER']);

function requireAuth(jwtSecret, pool = null) {
  return async (req, _res, next) => {
    const header = req.headers.authorization;
    if (!header) {
      return next(new AppError(401, 'UNAUTHORIZED', 'Missing Authorization header'));
    }

    const match = /^Bearer\s+(.+)$/i.exec(header);
    if (!match) {
      return next(new AppError(401, 'UNAUTHORIZED', 'Invalid Authorization header format'));
    }

    const token = match[1].trim();
    let payload;
    try {
      payload = jwt.verify(token, jwtSecret, { algorithms: ['HS256'] });
    } catch {
      return next(new AppError(401, 'UNAUTHORIZED', 'Invalid or expired token'));
    }

    if (
      !payload ||
      !subUuidSchema.safeParse(payload.sub).success ||
      !roleSchema.safeParse(payload.role).success
    ) {
      return next(new AppError(401, 'UNAUTHORIZED', 'Invalid token payload'));
    }

    if (pool) {
      try {
        const userRes = await pool.query(
          'SELECT id, email, name, role FROM users WHERE id = $1',
          [payload.sub]
        );
        if (userRes.rows.length === 0) {
          return next(
            new AppError(401, 'UNAUTHORIZED', 'Session is no longer valid — please log in again')
          );
        }
        const row = userRes.rows[0];
        req.user = {
          id: row.id,
          email: row.email,
          name: row.name,
          role: row.role,
        };
        return next();
      } catch (err) {
        return next(err);
      }
    }

    req.user = {
      id: payload.sub,
      email: payload.email,
      name: payload.name,
      role: payload.role,
    };
    return next();
  };
}

function requireRole(...allowedRoles) {
  return (req, _res, next) => {
    if (!req.user || !allowedRoles.includes(req.user.role)) {
      return next(new AppError(403, 'FORBIDDEN', 'Insufficient permissions for this resource'));
    }
    return next();
  };
}

module.exports = { requireAuth, requireRole };
