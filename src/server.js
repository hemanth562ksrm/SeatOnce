require('dotenv').config();
const { loadConfig } = require('./config');
const { createPool } = require('./db');
const { migrate } = require('./migrate');
const { createApp } = require('./app');
const { startSweeper } = require('./services/sweeper');

async function start() {
  const config = loadConfig(process.env);
  const pool = createPool(config.databaseUrl, config.pgPoolMax);

  await migrate(pool);

  const app = createApp({ pool, config });
  const sweeper = startSweeper(pool, config.sweeperIntervalMs);

  const server = app.listen(config.port, () => {
    console.log(`SeatOnce listening on port ${config.port}`);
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
  console.error('Failed to start SeatOnce:', err);
  process.exit(1);
});
