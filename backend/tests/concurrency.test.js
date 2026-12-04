const request = require('supertest');
const { loadConfig } = require('../src/config');
const { sweepExpiredHolds } = require('../src/services/sweeper');
const {
  createTestPool,
  resetDb,
  buildTestApp,
  signupUser,
  signupAdmin,
  createEvent,
} = require('./helpers/dbHelper');

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

describe('Mixed concurrency chaos and lock isolation', () => {
  let pool;
  let app;

  beforeAll(() => {
    pool = createTestPool(35);
    ({ app } = buildTestApp(pool));
  });

  afterAll(async () => {
    await pool.end();
  });

  beforeEach(async () => {
    await resetDb(pool);
  });

  test('loadConfig requires DATABASE_URL and JWT_SECRET at startup', () => {
    expect(() => loadConfig({ DATABASE_URL: 'postgres://localhost/db' })).toThrow();
    expect(() => loadConfig({ JWT_SECRET: 'secret' })).toThrow();
    const cfg = loadConfig({ DATABASE_URL: 'postgres://localhost/db', JWT_SECRET: 'secret' });
    expect(cfg.holdTtlSeconds).toBe(120);
    expect(cfg.maxPerHold).toBe(10);
  });

  test('Different events never block each other under FOR UPDATE locks', async () => {
    const admin = await signupAdmin(app, pool, 1);
    const user = await signupUser(app, 1);
    const eventA = await createEvent(app, admin.token, 'Event A', 5);
    const eventB = await createEvent(app, admin.token, 'Event B', 5);

    const blocker = await pool.connect();
    await blocker.query('BEGIN');
    await blocker.query('SELECT id FROM events WHERE id = $1 FOR UPDATE', [eventA.id]);

    const holdB = await request(app)
      .post(`/events/${eventB.id}/hold`)
      .set('Authorization', `Bearer ${user.token}`)
      .send({ seats: 2 });
    expect(holdB.status).toBe(201);

    const confirmB = await request(app)
      .post(`/holds/${holdB.body.id}/confirm`)
      .set('Authorization', `Bearer ${user.token}`)
      .set('Idempotency-Key', 'event-b-ok');
    expect(confirmB.status).toBe(200);

    await blocker.query('ROLLBACK');
    blocker.release();
  });

  test('Mixed concurrent hold / confirm / cancel / expiry on one event reconciles cleanly', async () => {
    const { app: shortApp } = buildTestApp(pool, { HOLD_TTL_SECONDS: '1.5' });
    const admin = await signupAdmin(shortApp, pool, 1);
    const users = await Promise.all(
      Array.from({ length: 24 }, (_, i) => signupUser(shortApp, i, 'storm_'))
    );
    const event = await createEvent(shortApp, admin.token, 'Chaos Arena', 12);

    // Wave 1: 24 concurrent holds of sizes 1..3
    const holdResponses = await Promise.all(
      users.map((u, idx) =>
        request(shortApp)
          .post(`/events/${event.id}/hold`)
          .set('Authorization', `Bearer ${u.token}`)
          .send({ seats: (idx % 3) + 1 })
      )
    );

    const successfulHolds = holdResponses
      .map((res, idx) => ({ res, user: users[idx] }))
      .filter((item) => item.res.status === 201);

    const totalWave1Held = successfulHolds.reduce((acc, item) => acc + item.res.body.seats, 0);
    expect(totalWave1Held).toBeLessThanOrEqual(12);
    expect(totalWave1Held).toBeGreaterThan(0);

    let rec = await request(shortApp)
      .get(`/events/${event.id}/reconcile`)
      .set('Authorization', `Bearer ${admin.token}`);
    expect(rec.body.balanced).toBe(true);
    expect(rec.body.available).toBe(12 - rec.body.active_holds - rec.body.confirmed);

    // Wave 2: Concurrently confirm first half (with duplicate retries), cancel a quarter, let rest expire
    const ops = [];
    successfulHolds.forEach(({ res, user }, i) => {
      const holdId = res.body.id;
      if (i % 3 === 0) {
        // Confirm + concurrent duplicate retry
        ops.push(
          request(shortApp)
            .post(`/holds/${holdId}/confirm`)
            .set('Authorization', `Bearer ${user.token}`)
            .set('Idempotency-Key', `k-${holdId}`)
        );
        ops.push(
          request(shortApp)
            .post(`/holds/${holdId}/confirm`)
            .set('Authorization', `Bearer ${user.token}`)
            .set('Idempotency-Key', `k-${holdId}`)
        );
      } else if (i % 3 === 1) {
        // Cancel + duplicate cancel
        ops.push(
          request(shortApp)
            .post(`/reservations/${holdId}/cancel`)
            .set('Authorization', `Bearer ${user.token}`)
        );
        ops.push(
          request(shortApp)
            .post(`/reservations/${holdId}/cancel`)
            .set('Authorization', `Bearer ${user.token}`)
        );
      }
      // i % 3 === 2 left untouched to expire
    });

    // Also run sweeper and additional hold attempts concurrently during Wave 2
    ops.push(sweepExpiredHolds(pool));
    ops.push(
      request(shortApp)
        .post(`/events/${event.id}/hold`)
        .set('Authorization', `Bearer ${users[23].token}`)
        .send({ seats: 1 })
    );

    await Promise.all(ops);

    // Let any remaining unconfirmed holds expire
    await sleep(1600);
    await sweepExpiredHolds(pool);

    rec = await request(shortApp)
      .get(`/events/${event.id}/reconcile`)
      .set('Authorization', `Bearer ${admin.token}`);

    expect(rec.status).toBe(200);
    expect(rec.body.active_holds).toBe(0);
    expect(rec.body.confirmed).toBeLessThanOrEqual(12);
    expect(rec.body.available).toBe(12 - rec.body.confirmed);
    expect(rec.body.balanced).toBe(true);

    // All remaining available seats can now be booked cleanly
    if (rec.body.available > 0) {
      const fillSeats = Math.min(rec.body.available, 10);
      const finalHold = await request(shortApp)
        .post(`/events/${event.id}/hold`)
        .set('Authorization', `Bearer ${users[0].token}`)
        .send({ seats: fillSeats });
      expect(finalHold.status).toBe(201);

      const finalConfirm = await request(shortApp)
        .post(`/holds/${finalHold.body.id}/confirm`)
        .set('Authorization', `Bearer ${users[0].token}`)
        .set('Idempotency-Key', 'final-fill');
      expect(finalConfirm.status).toBe(200);

      const recAfter = await request(shortApp)
        .get(`/events/${event.id}/reconcile`)
        .set('Authorization', `Bearer ${admin.token}`);
      expect(recAfter.body.balanced).toBe(true);
      expect(recAfter.body.available).toBe(12 - recAfter.body.confirmed - recAfter.body.active_holds);
    }
  });
});
