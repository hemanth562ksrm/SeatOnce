const request = require('supertest');
const { createPool } = require('../../src/db');
const { loadConfig } = require('../../src/config');
const { createApp } = require('../../src/app');

function getTestConfig(overrides = {}) {
  return loadConfig({
    ...process.env,
    DATABASE_URL: process.env.TEST_DATABASE_URL,
    JWT_SECRET: process.env.JWT_SECRET || 'test-jwt-secret-at-least-32-chars',
    BCRYPT_ROUNDS: process.env.BCRYPT_ROUNDS || '4',
    HOLD_TTL_SECONDS: process.env.HOLD_TTL_SECONDS || '120',
    MAX_PER_HOLD: process.env.MAX_PER_HOLD || '10',
    PG_POOL_MAX: process.env.PG_POOL_MAX || '30',
    ...overrides,
  });
}

function createTestPool(max = 30) {
  return createPool(process.env.TEST_DATABASE_URL, max);
}

async function resetDb(pool) {
  await pool.query('TRUNCATE TABLE idempotency_keys, reservations, events, users CASCADE');
}

function buildTestApp(pool, configOverrides = {}) {
  const config = getTestConfig(configOverrides);
  const app = createApp({ pool, config });
  return { app, config };
}

async function signupUser(app, idx, prefix = 'user') {
  const email = `${prefix}${idx}@example.com`;
  const res = await request(app).post('/auth/signup').send({
    email,
    password: 'Password123',
    name: `User ${idx}`,
  });
  if (res.status !== 201) {
    throw new Error(`Signup failed: ${res.status} ${JSON.stringify(res.body)}`);
  }
  return res.body;
}

async function createEvent(app, token, name = 'Concert', capacity = 10) {
  const res = await request(app)
    .post('/events')
    .set('Authorization', `Bearer ${token}`)
    .send({ name, capacity });
  if (res.status !== 201) {
    throw new Error(`Create event failed: ${res.status} ${JSON.stringify(res.body)}`);
  }
  return res.body;
}

module.exports = {
  getTestConfig,
  createTestPool,
  resetDb,
  buildTestApp,
  signupUser,
  createEvent,
};
