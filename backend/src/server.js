require('dotenv').config();
const { loadConfig } = require('./config');
const { createPool, verifyDatabaseConnection } = require('./db');
const { migrate } = require('./migrate');
const { createApp } = require('./app');
const { startSweeper } = require('./services/sweeper');

async function start() {
  const config = loadConfig(process.env);
  const pool = createPool(config.databaseUrl, config.pgPoolMax);

  await verifyDatabaseConnection(pool, config.databaseUrl);
  await migrate(pool);
  console.log('[MIGRATE] PostgreSQL schema verified and up to date');

  const app = createApp({ pool, config });
  const sweeper = startSweeper(pool, config.sweeperIntervalMs);

  const server = app.listen(config.port, '0.0.0.0', () => {
    console.log(`SeatOnce listening on 0.0.0.0:${config.port}`);
  });

  const shutdown = async () => {
    sweeper.stop();
    if (typeof server.closeIdleConnections === 'function') {
      server.closeIdleConnections();
    }
    server.close(async () => {
      await pool.end();
      process.exit(0);
    });
  };

  process.on('SIGTERM', shutdown);
  process.on('SIGINT', shutdown);
}

start().catch((err) => {
  console.error('Failed to start SeatOnce:', err && err.message ? err.message : err);
  process.exit(1);
});
