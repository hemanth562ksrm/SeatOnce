const jwt = require('jsonwebtoken');
const { z } = require('zod');
const { AppError } = require('./errorHandler');

const ALL_ROLES = ['SUPER_ADMIN', 'ADMIN', 'ORGANIZER', 'SUPPORT_STAFF', 'USER'];
const PRIVILEGED_ROLES = ['SUPER_ADMIN', 'ADMIN', 'ORGANIZER', 'SUPPORT_STAFF'];
const EVENT_MANAGEMENT_ROLES = ['SUPER_ADMIN', 'ADMIN', 'ORGANIZER'];
const STAFF_ROLES = ['SUPER_ADMIN', 'ADMIN', 'SUPPORT_STAFF'];

const subUuidSchema = z.string().uuid();
const roleSchema = z.enum(ALL_ROLES);

function isPlatformAdminRole(role) {
  return role === 'SUPER_ADMIN' || role === 'ADMIN';
}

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
          'SELECT id, email, name, role, is_active, token_version FROM users WHERE id = $1',
          [payload.sub]
        );
        if (userRes.rows.length === 0) {
          return next(
            new AppError(401, 'UNAUTHORIZED', 'Session is no longer valid — please log in again')
          );
        }
        const row = userRes.rows[0];
        if (row.is_active === false) {
          return next(
            new AppError(403, 'ACCOUNT_DEACTIVATED', 'Your account has been deactivated by an administrator')
          );
        }
        const tokenVersion = Number.isInteger(payload.tv) ? payload.tv : 1;
        if (tokenVersion !== (row.token_version || 1)) {
          return next(
            new AppError(401, 'SESSION_INVALIDATED', 'Session invalidated after password reset — please log in again')
          );
        }
        req.user = {
          id: row.id,
          email: row.email,
          name: row.name,
          role: row.role,
          is_active: row.is_active,
          token_version: row.token_version || 1,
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
      is_active: true,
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

module.exports = {
  ALL_ROLES,
  PRIVILEGED_ROLES,
  EVENT_MANAGEMENT_ROLES,
  STAFF_ROLES,
  roleSchema,
  isPlatformAdminRole,
  requireAuth,
  requireRole,
};
