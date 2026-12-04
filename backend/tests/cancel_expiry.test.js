const request = require('supertest');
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

describe('Cancel and expiry', () => {
  let pool;
  let app;

  beforeAll(() => {
    pool = createTestPool(30);
    ({ app } = buildTestApp(pool));
  });

  afterAll(async () => {
    await pool.end();
  });

  beforeEach(async () => {
    await resetDb(pool);
  });

  test('Cancelling a hold or confirmed booking twice frees seats only once', async () => {
    const admin = await signupAdmin(app, pool, 1);
    const user1 = await signupUser(app, 1);
    const user2 = await signupUser(app, 2);
    const event = await createEvent(app, admin.token, 'Workshop', 5);

    const hold = await request(app)
      .post(`/events/${event.id}/hold`)
      .set('Authorization', `Bearer ${user1.token}`)
      .send({ seats: 3 });

    const confirm = await request(app)
      .post(`/holds/${hold.body.id}/confirm`)
      .set('Authorization', `Bearer ${user1.token}`)
      .set('Idempotency-Key', 'c-1');
    expect(confirm.status).toBe(200);

    // Other user holds the remaining 2 seats
    const hold2 = await request(app)
      .post(`/events/${event.id}/hold`)
      .set('Authorization', `Bearer ${user2.token}`)
      .send({ seats: 2 });
    expect(hold2.status).toBe(201);

    // Concurrent double-cancel of user1's 3-seat confirmed booking
    const [c1, c2] = await Promise.all([
      request(app)
        .post(`/reservations/${hold.body.id}/cancel`)
        .set('Authorization', `Bearer ${user1.token}`),
      request(app)
        .post(`/reservations/${hold.body.id}/cancel`)
        .set('Authorization', `Bearer ${user1.token}`),
    ]);
    expect(c1.status).toBe(200);
    expect(c2.status).toBe(200);
    expect(c1.body.status).toBe('cancelled');
    expect(c2.body.status).toBe('cancelled');

    const evDetail = await request(app)
      .get(`/events/${event.id}`)
      .set('Authorization', `Bearer ${user1.token}`);
    expect(evDetail.body.confirmed).toBe(0);
    expect(evDetail.body.active_holds).toBe(2);
    expect(evDetail.body.available).toBe(3);

    // Cancel user2's active hold twice sequentially
    const hc1 = await request(app)
      .post(`/reservations/${hold2.body.id}/cancel`)
      .set('Authorization', `Bearer ${user2.token}`);
    const hc2 = await request(app)
      .post(`/reservations/${hold2.body.id}/cancel`)
      .set('Authorization', `Bearer ${user2.token}`);
    expect(hc1.status).toBe(200);
    expect(hc2.status).toBe(200);
    expect(hc1.body.status).toBe('cancelled');
    expect(hc2.body.status).toBe('cancelled');

    const evAfter = await request(app)
      .get(`/events/${event.id}`)
      .set('Authorization', `Bearer ${user1.token}`);
    expect(evAfter.body.available).toBe(5);
  });

  test("User B cannot cancel User A's hold or booking (404) and A's data is unchanged", async () => {
    const admin = await signupAdmin(app, pool, 1);
    const userA = await signupUser(app, 1, 'ua_');
    const userB = await signupUser(app, 2, 'ub_');
    const event = await createEvent(app, admin.token, 'Bus', 3);

    const hold = await request(app)
      .post(`/events/${event.id}/hold`)
      .set('Authorization', `Bearer ${userA.token}`)
      .send({ seats: 2 });

    const attackHold = await request(app)
      .post(`/reservations/${hold.body.id}/cancel`)
      .set('Authorization', `Bearer ${userB.token}`);
    expect(attackHold.status).toBe(404);

    await request(app)
      .post(`/holds/${hold.body.id}/confirm`)
      .set('Authorization', `Bearer ${userA.token}`)
      .set('Idempotency-Key', 'ua-confirm');

    const attackBooking = await request(app)
      .post(`/reservations/${hold.body.id}/cancel`)
      .set('Authorization', `Bearer ${userB.token}`);
    expect(attackBooking.status).toBe(404);

    const dbCheck = await pool.query('SELECT status FROM reservations WHERE id = $1', [hold.body.id]);
    expect(dbCheck.rows[0].status).toBe('confirmed');
  });

  test('Expired hold seats become bookable again with no sweeper running', async () => {
    const { app: shortApp } = buildTestApp(pool, { HOLD_TTL_SECONDS: '0.25' });
    const admin = await signupAdmin(shortApp, pool, 1);
    const userA = await signupUser(shortApp, 1, 'expa_');
    const userB = await signupUser(shortApp, 2, 'expb_');
    const event = await createEvent(shortApp, admin.token, 'Last Seat', 1);

    const holdA = await request(shortApp)
      .post(`/events/${event.id}/hold`)
      .set('Authorization', `Bearer ${userA.token}`)
      .send({ seats: 1 });
    expect(holdA.status).toBe(201);

    // Immediately sold out for userB
    const failB = await request(shortApp)
      .post(`/events/${event.id}/hold`)
      .set('Authorization', `Bearer ${userB.token}`)
      .send({ seats: 1 });
    expect(failB.status).toBe(409);

    await sleep(350);

    // No sweeper ran, yet userB can now hold the seat because availability uses expires_at > :t
    const okB = await request(shortApp)
      .post(`/events/${event.id}/hold`)
      .set('Authorization', `Bearer ${userB.token}`)
      .send({ seats: 1 });
    expect(okB.status).toBe(201);

    // Cancelling the already-expired holdA returns 200 with status 'expired'
    const cancelExpired = await request(shortApp)
      .post(`/reservations/${holdA.body.id}/cancel`)
      .set('Authorization', `Bearer ${userA.token}`);
    expect(cancelExpired.status).toBe(200);
    expect(cancelExpired.body.status).toBe('expired');
  });

  test('Sweeper marks expired holds as expired without affecting active holds or confirmed bookings', async () => {
    const { app: shortApp } = buildTestApp(pool, { HOLD_TTL_SECONDS: '0.2' });
    const admin = await signupAdmin(shortApp, pool, 1);
    const user = await signupUser(shortApp, 1, 'sw_');
    const event = await createEvent(shortApp, admin.token, 'Sweep Test', 5);

    const expiredHold = await request(shortApp)
      .post(`/events/${event.id}/hold`)
      .set('Authorization', `Bearer ${user.token}`)
      .send({ seats: 1 });
    const confirmedHold = await request(shortApp)
      .post(`/events/${event.id}/hold`)
      .set('Authorization', `Bearer ${user.token}`)
      .send({ seats: 1 });
    await request(shortApp)
      .post(`/holds/${confirmedHold.body.id}/confirm`)
      .set('Authorization', `Bearer ${user.token}`)
      .set('Idempotency-Key', 'sw-key');

    await sleep(300);

    const sweptCount = await sweepExpiredHolds(pool);
    expect(sweptCount).toBe(1);

    const rows = await pool.query(
      'SELECT id, status FROM reservations WHERE event_id = $1',
      [event.id]
    );
    const byId = Object.fromEntries(rows.rows.map((r) => [r.id, r.status]));
    expect(byId[expiredHold.body.id]).toBe('expired');
    expect(byId[confirmedHold.body.id]).toBe('confirmed');
  });
});
