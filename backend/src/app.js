const path = require('path');
const express = require('express');
const { createHealthRouter } = require('./routes/health');
const { createAuthRouter } = require('./routes/auth');
const { createEventsRouter } = require('./routes/events');
const { createAdminRouter } = require('./routes/admin');
const { createReservationsRouter } = require('./routes/reservations');
const { createNotificationsRouter } = require('./routes/notifications');
const { createCalendarRouter } = require('./routes/calendar');
const { createSupportRouter } = require('./routes/support');
const { requireAuth } = require('./middleware/auth');
const { errorHandler } = require('./middleware/errorHandler');
const { securityHeaders, createCorsMiddleware } = require('./middleware/security');

const API_PREFIXES = [
  '/api',
  '/health',
  '/auth',
  '/admin/events',
  '/events',
  '/holds',
  '/reservations',
  '/me',
  '/my',
  '/notifications',
  '/support',
];

function isApiPath(reqPath) {
  return API_PREFIXES.some(
    (prefix) => reqPath === prefix || reqPath.startsWith(`${prefix}/`)
  );
}

function createApp({ pool, config, emailService = null }) {
  const app = express();
  const frontendDir = path.join(__dirname, '..', '..', 'frontend');

  // Trust Render / reverse-proxy headers (X-Forwarded-For, X-Forwarded-Proto)
  app.set('trust proxy', 1);

  app.use(securityHeaders());
  app.use(
    createCorsMiddleware(
      config.corsOrigin,
      config.frontendUrl ? [config.frontendUrl] : []
    )
  );
  const defaultJson = express.json({ limit: '100kb' });
  app.use((req, res, next) => {
    if (req.path === '/events/upload-image' || req.path === '/api/events/upload-image') {
      return next();
    }
    return defaultJson(req, res, next);
  });

  const healthRouter = createHealthRouter(pool);
  const authRouter = createAuthRouter(pool, config, emailService);

  // Unauthenticated API routes on both / and /api
  app.use(healthRouter);
  app.use('/api', healthRouter);
  app.use(authRouter);
  app.use('/api', authRouter);

  // Protected API routes mounted on both / and /api
  const buildProtectedSubRouter = ({ includeCalendar = false } = {}) => {
    const r = express.Router();
    r.use(requireAuth(config.jwtSecret, pool));
    r.use(createAdminRouter(pool, config));
    r.use(createEventsRouter(pool, config));
    r.use(createReservationsRouter(pool));
    r.use(createNotificationsRouter(pool));
    r.use(createSupportRouter(pool));
    if (includeCalendar) {
      r.use(createCalendarRouter(pool));
    }
    return r;
  };

  // All /api/* endpoints strictly require auth (except /api/health & /api/auth/* handled above)
  app.use('/api', buildProtectedSubRouter({ includeCalendar: true }));

  // Legacy root API paths, preserving browser HTML fallback for GET /events
  const rootProtectedApi = express.Router();
  rootProtectedApi.use((req, res, next) => {
    if (!isApiPath(req.path) || req.path === '/api' || req.path.startsWith('/api/')) {
      return next('router');
    }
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
  rootProtectedApi.use(buildProtectedSubRouter());
  app.use(rootProtectedApi);

  // Explicit page routes where a folder shares the name (e.g. /admin -> admin.html)
  app.get('/admin', (_req, res) => res.sendFile(path.join(frontendDir, 'admin.html')));
  app.get('/admin/dashboard', (_req, res) =>
    res.sendFile(path.join(frontendDir, 'admin', 'dashboard.html'))
  );

  // Serve multi-page frontend assets from ../frontend with .html extension resolution
  app.use(express.static(frontendDir, { extensions: ['html'], redirect: false }));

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
