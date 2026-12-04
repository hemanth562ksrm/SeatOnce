const jwt = require('jsonwebtoken');
const { AppError } = require('./errorHandler');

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
      const payload = jwt.verify(token, jwtSecret);
      if (!payload || typeof payload.sub !== 'string') {
        return next(new AppError(401, 'UNAUTHORIZED', 'Invalid token payload'));
      }
      req.user = {
        id: payload.sub,
        email: payload.email,
        name: payload.name,
      };
      return next();
    } catch {
      return next(new AppError(401, 'UNAUTHORIZED', 'Invalid or expired token'));
    }
  };
}

module.exports = { requireAuth };
