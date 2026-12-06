const { Pool } = require('pg');

function isLocalDatabaseUrl(connectionString) {
  try {
    const url = new URL(connectionString);
    const host = url.hostname.toLowerCase();
    return host === 'localhost' || host === '127.0.0.1' || host === '::1';
  } catch {
    return false;
  }
}

function shouldUseSsl(connectionString) {
  if (process.env.PG_SSL === 'false') return false;
  if (process.env.PG_SSL === 'true') return true;
  if (!connectionString) return false;
  try {
    const url = new URL(connectionString);
    const sslmode = (url.searchParams.get('sslmode') || '').toLowerCase();
    if (sslmode === 'disable') return false;
    if (sslmode === 'require' || sslmode === 'no-verify' || sslmode === 'verify-ca' || sslmode === 'verify-full') {
      return true;
    }
    return !isLocalDatabaseUrl(connectionString);
  } catch {
    return false;
  }
}

function describeConnectionTarget(connectionString) {
  try {
    const u = new URL(connectionString);
    return `${u.hostname}${u.port ? `:${u.port}` : ''}${u.pathname || ''}`;
  } catch {
    return 'PostgreSQL';
  }
}

function createPool(connectionString = process.env.DATABASE_URL, max = Number(process.env.PG_POOL_MAX) || 25) {
  if (!connectionString) {
    throw new Error('DATABASE_URL is required to create Postgres pool');
  }

  const ssl = shouldUseSsl(connectionString) ? { rejectUnauthorized: false } : false;

  const pool = new Pool({
    connectionString,
    max,
    idleTimeoutMillis: 30000,
    connectionTimeoutMillis: 10000,
    ssl,
  });

  // Prevent unhandled idle client errors (common during managed cloud Postgres restarts) from crashing Node
  pool.on('error', (err) => {
    console.error('[DB] Unexpected PostgreSQL pool error:', err && err.message ? err.message : err);
  });

  return pool;
}

async function verifyDatabaseConnection(pool, connectionString = process.env.DATABASE_URL) {
  const target = describeConnectionTarget(connectionString);
  try {
    await pool.query('SELECT 1');
    console.log(`[DB] Connected to PostgreSQL (${target})`);
  } catch (err) {
    console.error(
      `[DB] Failed to connect to PostgreSQL (${target}):`,
      err && err.code ? `${err.code} - ${err.message}` : err && err.message ? err.message : err
    );
    if (err && /does not support SSL/i.test(err.message || '')) {
      console.error('[DB] Hint: Target server disabled TLS. Set PG_SSL=false or append ?sslmode=disable.');
    }
    throw err;
  }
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

module.exports = {
  createPool,
  withTransaction,
  shouldUseSsl,
  isLocalDatabaseUrl,
  verifyDatabaseConnection,
};
