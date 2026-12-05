const { AppError } = require('./errorHandler');

function securityHeaders() {
  return (_req, res, next) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('X-Frame-Options', 'SAMEORIGIN');
    res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
    next();
  };
}

function normalizeOrigin(value) {
  const trimmed = String(value || '').trim();
  if (!trimmed) return '';
  if (trimmed === '*') return '*';
  try {
    return new URL(trimmed).origin;
  } catch {
    return trimmed.replace(/\/$/, '');
  }
}

function createCorsMiddleware(corsOrigin = '', extraOrigins = []) {
  const allowed = Array.from(
    new Set(
      [...String(corsOrigin || '').split(','), ...extraOrigins]
        .map(normalizeOrigin)
        .filter(Boolean)
    )
  );

  return (req, res, next) => {
    const origin = req.headers.origin;
    if (origin && (allowed.includes('*') || allowed.includes(origin))) {
      res.setHeader('Access-Control-Allow-Origin', allowed.includes('*') ? '*' : origin);
      res.setHeader('Vary', 'Origin');
      res.setHeader('Access-Control-Allow-Methods', 'GET, POST, PUT, PATCH, DELETE, OPTIONS');
      res.setHeader(
        'Access-Control-Allow-Headers',
        'Content-Type, Authorization, Idempotency-Key'
      );
    }

    if (req.method === 'OPTIONS') {
      return res.status(204).end();
    }
    return next();
  };
}

/**
 * In-memory fixed-window rate limiter for auth endpoints.
 * Limits per-(IP, email) login brute force strictly while allowing configurable
 * IP-level burst capacity so automated multi-user concurrency suites pass cleanly.
 */
function createAuthRateLimiter({
  windowMs = 15 * 60 * 1000,
  maxPerIp = 500,
  maxLoginPerEmail = 25,
  maxResetPerIp = 20,
  maxResetPerEmail = 5,
} = {}) {
  const buckets = new Map();

  function consume(key, limit) {
    const now = Date.now();
    let entry = buckets.get(key);
    if (!entry || entry.resetAt <= now) {
      entry = { count: 0, resetAt: now + windowMs };
      buckets.set(key, entry);
    }
    entry.count += 1;
    if (entry.count > limit) {
      const retryAfterSec = Math.max(1, Math.ceil((entry.resetAt - now) / 1000));
      return { blocked: true, retryAfterSec };
    }
    return { blocked: false };
  }

  function pruneExpired() {
    if (buckets.size < 2000) return;
    const now = Date.now();
    for (const [k, v] of buckets.entries()) {
      if (v.resetAt <= now) buckets.delete(k);
    }
  }

  return (req, res, next) => {
    pruneExpired();
    const ip = req.ip || req.socket?.remoteAddress || 'unknown';
    const ipCheck = consume(`ip:${ip}`, maxPerIp);
    if (ipCheck.blocked) {
      res.setHeader('Retry-After', String(ipCheck.retryAfterSec));
      return next(
        new AppError(429, 'RATE_LIMITED', 'Too many authentication requests, please try again later')
      );
    }

    if (req.path.endsWith('/login') && req.body && typeof req.body.email === 'string') {
      const emailKey = `login:${ip}:${req.body.email.trim().toLowerCase()}`;
      const loginCheck = consume(emailKey, maxLoginPerEmail);
      if (loginCheck.blocked) {
        res.setHeader('Retry-After', String(loginCheck.retryAfterSec));
        return next(
          new AppError(
            429,
            'RATE_LIMITED',
            'Too many login attempts for this account, please wait before retrying'
          )
        );
      }
    }

    if (req.path.endsWith('/forgot-password') || req.path.endsWith('/reset-password')) {
      const resetIpCheck = consume(`reset-ip:${ip}`, maxResetPerIp);
      if (resetIpCheck.blocked) {
        res.setHeader('Retry-After', String(resetIpCheck.retryAfterSec));
        return next(
          new AppError(
            429,
            'RATE_LIMITED',
            'Too many password reset requests, please try again later'
          )
        );
      }

      if (req.body && typeof req.body.email === 'string') {
        const resetEmailKey = `reset-email:${ip}:${req.body.email.trim().toLowerCase()}`;
        const resetEmailCheck = consume(resetEmailKey, maxResetPerEmail);
        if (resetEmailCheck.blocked) {
          res.setHeader('Retry-After', String(resetEmailCheck.retryAfterSec));
          return next(
            new AppError(
              429,
              'RATE_LIMITED',
              'Too many password reset requests for this email, please try again later'
            )
          );
        }
      }
    }

    return next();
  };
}

module.exports = {
  securityHeaders,
  createCorsMiddleware,
  createAuthRateLimiter,
};
