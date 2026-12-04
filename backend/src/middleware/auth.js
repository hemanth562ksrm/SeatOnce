const jwt = require('jsonwebtoken');
const { z } = require('zod');
const { AppError } = require('./errorHandler');

const subUuidSchema = z.string().uuid();
const roleSchema = z.enum(['ADMIN', 'USER']);

function requireAuth(jwtSecret) {
  return (req, res, next) => {
    const header = req.headers.authorization;
    if (!header) {
      return next(new AppError(401, 'UNAUTHORIZED', 'Missing Authorization header'));
    }

    const match = /^Bearer\s+(.+)$/i.exec(header);
    if (!match) {
      return next(new AppError(401, 'UNAUTHORIZED', 'Invalid Authorization header format'));
    }

    const token = match[1].trim();
    try {
      const payload = jwt.verify(token, jwtSecret, { algorithms: ['HS256'] });
      if (
        !payload ||
        !subUuidSchema.safeParse(payload.sub).success ||
        !roleSchema.safeParse(payload.role).success
      ) {
        return next(new AppError(401, 'UNAUTHORIZED', 'Invalid token payload'));
      }
      req.user = {
        id: payload.sub,
        email: payload.email,
        name: payload.name,
        role: payload.role,
      };
      return next();
    } catch {
      return next(new AppError(401, 'UNAUTHORIZED', 'Invalid or expired token'));
    }
  };
}

function requireRole(...allowedRoles) {
  return (req, res, next) => {
    if (!req.user || !allowedRoles.includes(req.user.role)) {
      return next(new AppError(403, 'FORBIDDEN', 'Insufficient permissions for this resource'));
    }
    return next();
  };
}

module.exports = { requireAuth, requireRole };
