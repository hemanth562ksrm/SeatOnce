const path = require('path');
const express = require('express');
const { createHealthRouter } = require('./routes/health');
const { createAuthRouter } = require('./routes/auth');
const { createEventsRouter } = require('./routes/events');
const { createReservationsRouter } = require('./routes/reservations');
const { requireAuth } = require('./middleware/auth');
const { errorHandler } = require('./middleware/errorHandler');

function createApp({ pool, config }) {
  const app = express();

  app.use(express.json({ limit: '100kb' }));

  // Serve minimal vanilla HTML/JS frontend assets from ../frontend
  app.use(express.static(path.join(__dirname, '..', '..', 'frontend')));

  // Unauthenticated routes: health, signup, login
  app.use(createHealthRouter(pool));
  app.use(createAuthRouter(pool, config));

  // Protect all remaining API routes with JWT authentication
  app.use(requireAuth(config.jwtSecret));
  app.use(createEventsRouter(pool, config));
  app.use(createReservationsRouter(pool));

  app.use((req, res) => {
    res.status(404).json({ error: 'Route not found', code: 'NOT_FOUND' });
  });

  app.use(errorHandler);

  return app;
}

module.exports = { createApp };
