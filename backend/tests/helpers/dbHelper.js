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
  await pool.query(
    'TRUNCATE TABLE notifications, reservation_seats, seats, seat_categories, idempotency_keys, reservations, events, users CASCADE'
  );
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

async function signupAdmin(app, pool, idx = 1, prefix = 'admin') {
  const email = `${prefix}${idx}@example.com`;
  const password = 'Password123';
  const signup = await request(app).post('/auth/signup').send({
    email,
    password,
    name: `Admin ${idx}`,
  });
  if (signup.status !== 201) {
    throw new Error(`Admin signup failed: ${signup.status} ${JSON.stringify(signup.body)}`);
  }

  await pool.query("UPDATE users SET role = 'ADMIN' WHERE id = $1", [signup.body.user.id]);

  const login = await request(app).post('/auth/login').send({ email, password });
  if (login.status !== 200) {
    throw new Error(`Admin login failed: ${login.status} ${JSON.stringify(login.body)}`);
  }
  return login.body;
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
  signupAdmin,
  createEvent,
};
