const { Pool } = require('pg');

function shouldUseSsl(connectionString) {
  if (process.env.PG_SSL === 'false') return false;
  if (process.env.PG_SSL === 'true') return true;
  if (!connectionString) return false;
  try {
    const url = new URL(connectionString);
    const host = url.hostname.toLowerCase();
    const isLocal = host === 'localhost' || host === '127.0.0.1' || host === '::1';
    if (url.searchParams.get('sslmode') === 'require') return true;
    return !isLocal && process.env.NODE_ENV === 'production';
  } catch {
    return false;
  }
}

function createPool(connectionString = process.env.DATABASE_URL, max = Number(process.env.PG_POOL_MAX) || 25) {
  if (!connectionString) {
    throw new Error('DATABASE_URL is required to create Postgres pool');
  }

  const ssl = shouldUseSsl(connectionString) ? { rejectUnauthorized: false } : false;

  return new Pool({
    connectionString,
    max,
    idleTimeoutMillis: 30000,
    connectionTimeoutMillis: 10000,
    ssl,
  });
}

/**
 * Runs a callback inside a READ COMMITTED database transaction.
 * Guarantees ROLLBACK on error and client.release() in finally.
 */
async function withTransaction(pool, fn) {
  const client = await pool.connect();
  try {
    await client.query('BEGIN ISOLATION LEVEL READ COMMITTED');
    const result = await fn(client);
    await client.query('COMMIT');
    return result;
  } catch (err) {
    try {
      await client.query('ROLLBACK');
    } catch {
      // Ignore rollback errors if connection is already broken
    }
    throw err;
  } finally {
    client.release();
  }
}

module.exports = { createPool, withTransaction };
