const path = require('path');
const express = require('express');
const { createHealthRouter } = require('./routes/health');
const { createAuthRouter } = require('./routes/auth');
const { createEventsRouter } = require('./routes/events');
const { createAdminRouter } = require('./routes/admin');
const { createReservationsRouter } = require('./routes/reservations');
const { requireAuth } = require('./middleware/auth');
const { errorHandler } = require('./middleware/errorHandler');

const API_PREFIXES = [
  '/health',
  '/auth',
  '/admin/events',
  '/events',
  '/holds',
  '/reservations',
  '/me',
];

function isApiPath(reqPath) {
  return API_PREFIXES.some(
    (prefix) => reqPath === prefix || reqPath.startsWith(`${prefix}/`)
  );
}

function createApp({ pool, config }) {
  const app = express();
  const frontendDir = path.join(__dirname, '..', '..', 'frontend');

  app.use(express.json({ limit: '100kb' }));

  // Unauthenticated API routes: health, signup, login (API takes precedence)
  app.use(createHealthRouter(pool));
  app.use(createAuthRouter(pool, config));

  // Protected API routes (events, holds, reservations, me)
  const protectedApi = express.Router();
  protectedApi.use((req, res, next) => {
    if (!isApiPath(req.path)) {
      return next('router');
    }
    // Allow direct browser navigation to /events to fall through to frontend/events.html
    if (
      req.method === 'GET' &&
      req.path === '/events' &&
      !req.headers.authorization &&
      (req.get('accept') || '').includes('text/html')
    ) {
      return next('router');
    }
    return next();
  });
  protectedApi.use(requireAuth(config.jwtSecret));
  protectedApi.use(createAdminRouter(pool));
  protectedApi.use(createEventsRouter(pool, config));
  protectedApi.use(createReservationsRouter(pool));
  app.use(protectedApi);

  // Serve multi-page frontend assets from ../frontend with .html extension resolution
  app.use(express.static(frontendDir, { extensions: ['html'] }));

  // Unknown non-API GET requests return frontend/404.html with status 404
  app.use((req, res) => {
    if (req.method === 'GET' && !isApiPath(req.path)) {
      return res.status(404).sendFile(path.join(frontendDir, '404.html'));
    }
    return res.status(404).json({ error: 'Route not found', code: 'NOT_FOUND' });
  });

  app.use(errorHandler);

  return app;
}

module.exports = { createApp };
