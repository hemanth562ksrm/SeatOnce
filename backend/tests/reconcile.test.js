const request = require('supertest');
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

describe('My bookings and reconcile endpoints', () => {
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

  test('GET /me/reservations returns only caller reservations with live status and remaining TTL', async () => {
    const { app: shortApp } = buildTestApp(pool, { HOLD_TTL_SECONDS: '0.3' });
    const admin = await signupAdmin(shortApp, pool, 1);
    const userA = await signupUser(shortApp, 1, 'mya_');
    const userB = await signupUser(shortApp, 2, 'myb_');
    const event = await createEvent(shortApp, admin.token, 'Showcase', 10);

    const holdA1 = await request(shortApp)
      .post(`/events/${event.id}/hold`)
      .set('Authorization', `Bearer ${userA.token}`)
      .send({ seats: 2 });
    const holdB = await request(shortApp)
      .post(`/events/${event.id}/hold`)
      .set('Authorization', `Bearer ${userB.token}`)
      .send({ seats: 3 });

    await sleep(350);

    // Create a second active hold for userA with standard TTL app
    const holdA2 = await request(app)
      .post(`/events/${event.id}/hold`)
      .set('Authorization', `Bearer ${userA.token}`)
      .send({ seats: 1 });

    const myResA = await request(app)
      .get('/me/reservations')
      .set('Authorization', `Bearer ${userA.token}`);
    expect(myResA.status).toBe(200);
    expect(myResA.body.reservations).toHaveLength(2);
    for (const r of myResA.body.reservations) {
      expect(r.user_id).toBe(userA.user.id);
      expect(r.id).not.toBe(holdB.body.id);
    }

    const byId = Object.fromEntries(myResA.body.reservations.map((r) => [r.id, r]));
    expect(byId[holdA1.body.id].status).toBe('expired');
    expect(byId[holdA1.body.id].remaining_ttl_seconds).toBe(0);
    expect(byId[holdA2.body.id].status).toBe('held');
    expect(byId[holdA2.body.id].remaining_ttl_seconds).toBeGreaterThan(0);
  });

  test('GET /events/:id/reconcile balances across hold, confirm, cancel, and expiry', async () => {
    const admin = await signupAdmin(app, pool, 1);
    const user = await signupUser(app, 1);
    const event = await createEvent(app, admin.token, 'Reconcile Show', 10);

    const h1 = await request(app)
      .post(`/events/${event.id}/hold`)
      .set('Authorization', `Bearer ${user.token}`)
      .send({ seats: 3 });
    const h2 = await request(app)
      .post(`/events/${event.id}/hold`)
      .set('Authorization', `Bearer ${user.token}`)
      .send({ seats: 4 });

    await request(app)
      .post(`/holds/${h1.body.id}/confirm`)
      .set('Authorization', `Bearer ${user.token}`)
      .set('Idempotency-Key', 'rec-1');

    let rec = await request(app)
      .get(`/events/${event.id}/reconcile`)
      .set('Authorization', `Bearer ${admin.token}`);
    expect(rec.status).toBe(200);
    expect(rec.body).toMatchObject({
      capacity: 10,
      active_holds: 4,
      confirmed: 3,
      available: 3,
      balanced: true,
    });

    await request(app)
      .post(`/reservations/${h2.body.id}/cancel`)
      .set('Authorization', `Bearer ${user.token}`);

    rec = await request(app)
      .get(`/events/${event.id}/reconcile`)
      .set('Authorization', `Bearer ${admin.token}`);
    expect(rec.body).toMatchObject({
      capacity: 10,
      active_holds: 0,
      confirmed: 3,
      available: 7,
      balanced: true,
    });
  });
});
