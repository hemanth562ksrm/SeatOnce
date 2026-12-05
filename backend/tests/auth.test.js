const jwt = require('jsonwebtoken');
const bcrypt = require('bcrypt');
const request = require('supertest');
const { createTestPool, resetDb, buildTestApp } = require('./helpers/dbHelper');

describe('Auth and health endpoints', () => {
  let pool;
  let app;
  let config;

  beforeAll(async () => {
    pool = createTestPool(25);
    ({ app, config } = buildTestApp(pool));
  });

  afterAll(async () => {
    await pool.end();
  });

  beforeEach(async () => {
    await resetDb(pool);
  });

  test('GET /health returns 200 without auth', async () => {
    const res = await request(app).get('/health');
    expect(res.status).toBe(200);
    expect(res.body.status).toBe('ok');
    expect(res.body.db).toBe('up');
    expect(res.body.server_time).toBeDefined();
  });

  test('POST /auth/signup lowercases email, hashes password, returns JWT, and rejects duplicates', async () => {
    const res = await request(app).post('/auth/signup').send({
      email: '  Alice@Example.COM ',
      password: 'Password123',
      confirmPassword: 'Password123',
      name: 'Alice',
      role: 'ADMIN',
    });

    expect(res.status).toBe(201);
    expect(res.body.token).toEqual(expect.any(String));
    expect(res.body.user.email).toBe('alice@example.com');
    expect(res.body.user.role).toBe('USER');
    expect(res.body.user.password_hash).toBeUndefined();

    const dbRow = await pool.query('SELECT password_hash, role FROM users WHERE id = $1', [res.body.user.id]);
    expect(dbRow.rows[0].role).toBe('USER');
    expect(dbRow.rows[0].password_hash).not.toBe('Password123');
    expect(await bcrypt.compare('Password123', dbRow.rows[0].password_hash)).toBe(true);

    const decoded = jwt.verify(res.body.token, config.jwtSecret);
    expect(decoded.sub).toBe(res.body.user.id);
    expect(decoded.role).toBe('USER');

    const dup = await request(app).post('/auth/signup').send({
      email: 'alice@example.com',
      password: 'Password123',
      confirmPassword: 'Password123',
      name: 'Alice Two',
    });
    expect(dup.status).toBe(409);
  });

  test('POST /auth/signup rejects mismatched confirmPassword, weak passwords, and invalid emails', async () => {
    const mismatch = await request(app).post('/auth/signup').send({
      email: 'bob@example.com',
      password: 'Password123',
      confirmPassword: 'DifferentPassword123',
      name: 'Bob',
    });
    expect(mismatch.status).toBe(400);

    const weakPw = await request(app).post('/auth/signup').send({
      email: 'bob@example.com',
      password: 'lettersonlypassword',
      confirmPassword: 'lettersonlypassword',
      name: 'Bob',
    });
    expect(weakPw.status).toBe(400);

    const shortPw = await request(app).post('/auth/signup').send({
      email: 'bob@example.com',
      password: 'short',
      name: 'Bob',
    });
    expect(shortPw.status).toBe(400);

    const badEmail = await request(app).post('/auth/signup').send({
      email: 'not-an-email',
      password: 'Password123',
      name: 'Bob',
    });
    expect(badEmail.status).toBe(400);
  });

  test('POST /auth/login validates password and handles case-insensitive email', async () => {
    await request(app).post('/auth/signup').send({
      email: 'carol@example.com',
      password: 'StrongPassword1',
      name: 'Carol',
    });

    const ok = await request(app).post('/auth/login').send({
      email: 'CAROL@EXAMPLE.COM',
      password: 'StrongPassword1',
    });
    expect(ok.status).toBe(200);
    expect(ok.body.token).toEqual(expect.any(String));

    const wrong = await request(app).post('/auth/login').send({
      email: 'carol@example.com',
      password: 'WrongPassword',
    });
    expect(wrong.status).toBe(401);
  });

  test('Protected routes reject missing, invalid, or expired JWT with 401', async () => {
    const noToken = await request(app).get('/events');
    expect(noToken.status).toBe(401);

    const badToken = await request(app)
      .get('/me/reservations')
      .set('Authorization', 'Bearer not.a.jwt');
    expect(badToken.status).toBe(401);

    const expiredToken = jwt.sign(
      { sub: '00000000-0000-0000-0000-000000000001', role: 'USER', tv: 1 },
      config.jwtSecret,
      { expiresIn: -10 }
    );
    const expiredRes = await request(app)
      .get('/api/auth/me')
      .set('Authorization', `Bearer ${expiredToken}`);
    expect(expiredRes.status).toBe(401);
  });

  test('Valid JWT for a deleted or missing DB user returns 401 instead of 500 on hold', async () => {
    const signup = await request(app).post('/auth/signup').send({
      email: 'ghost@example.com',
      password: 'Password123',
      name: 'Ghost',
    });
    expect(signup.status).toBe(201);

    await pool.query('DELETE FROM users WHERE id = $1', [signup.body.user.id]);

    const res = await request(app)
      .post('/api/events/00000000-0000-0000-0000-000000000001/holds')
      .set('Authorization', `Bearer ${signup.body.token}`)
      .send({ seat_ids: ['A1'] });
    expect(res.status).toBe(401);
  });
});
