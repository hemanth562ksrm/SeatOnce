const path = require('path');
const fs = require('fs');
const EmbeddedPostgres = require('embedded-postgres').default;
const { createPool } = require('../../src/db');
const { migrate } = require('../../src/migrate');

module.exports = async function globalSetup() {
  require('dotenv').config();

  if (!process.env.TEST_DATABASE_URL) {
    const dbDir = path.join(__dirname, '..', '..', '.embedded-pg');
    const dataDir = path.join(dbDir, 'data');
    fs.rmSync(dataDir, { recursive: true, force: true });
    fs.mkdirSync(dbDir, { recursive: true });

    const port = 54339;
    const pg = new EmbeddedPostgres({
      databaseDir: dataDir,
      user: 'postgres',
      password: 'password',
      port,
      persistent: true,
      onLog: () => {},
      onError: () => {},
    });

    await pg.initialise();
    await pg.start();
    await pg.createDatabase('seatonce_test');

    globalThis.__EMBEDDED_PG__ = pg;
    globalThis.__EMBEDDED_PG_DATA_DIR__ = dataDir;
    process.env.TEST_DATABASE_URL = `postgres://postgres:password@127.0.0.1:${port}/seatonce_test`;
  }

  process.env.DATABASE_URL = process.env.TEST_DATABASE_URL;
  process.env.JWT_SECRET = process.env.JWT_SECRET || 'test-jwt-secret-at-least-32-chars';
  process.env.BCRYPT_ROUNDS = process.env.BCRYPT_ROUNDS || '4';
  process.env.PG_POOL_MAX = process.env.PG_POOL_MAX || '30';

  const pool = createPool(process.env.TEST_DATABASE_URL, 10);
  try {
    await migrate(pool);
  } finally {
    await pool.end();
  }
};
