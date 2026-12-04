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

describe('Idempotent hold confirmation', () => {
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

  test('Missing Idempotency-Key returns 400', async () => {
    const admin = await signupAdmin(app, pool, 1);
    const user = await signupUser(app, 1);
    const event = await createEvent(app, admin.token, 'Show', 5);
    const holdRes = await request(app)
      .post(`/events/${event.id}/hold`)
      .set('Authorization', `Bearer ${user.token}`)
      .send({ seats: 2 });

    const res = await request(app)
      .post(`/holds/${holdRes.body.id}/confirm`)
      .set('Authorization', `Bearer ${user.token}`);
    expect(res.status).toBe(400);
  });

  test('20 parallel confirms with the same key return identical 200 responses and create 1 booking', async () => {
    const admin = await signupAdmin(app, pool, 1);
    const user = await signupUser(app, 1);
    const event = await createEvent(app, admin.token, 'Concert', 5);
    const holdRes = await request(app)
      .post(`/events/${event.id}/hold`)
      .set('Authorization', `Bearer ${user.token}`)
      .send({ seats: 3 });
    expect(holdRes.status).toBe(201);

    const key = 'idem-confirm-key-1';
    const responses = await Promise.all(
      Array.from({ length: 20 }, () =>
        request(app)
          .post(`/holds/${holdRes.body.id}/confirm`)
          .set('Authorization', `Bearer ${user.token}`)
          .set('Idempotency-Key', key)
      )
    );

    for (const r of responses) {
      expect(r.status).toBe(200);
      expect(r.body).toEqual(responses[0].body);
      expect(r.body.status).toBe('confirmed');
      expect(r.body.seats).toBe(3);
    }

    const dbRes = await pool.query(
      "SELECT COUNT(*)::int AS cnt FROM reservations WHERE event_id = $1 AND status = 'confirmed'",
      [event.id]
    );
    expect(dbRes.rows[0].cnt).toBe(1);

    const evRes = await request(app)
      .get(`/events/${event.id}`)
      .set('Authorization', `Bearer ${user.token}`);
    expect(evRes.body.confirmed).toBe(3);
    expect(evRes.body.active_holds).toBe(0);
    expect(evRes.body.available).toBe(2);
  });

  test('Same Idempotency-Key reused for a different hold returns 422', async () => {
    const admin = await signupAdmin(app, pool, 1);
    const user = await signupUser(app, 1);
    const event1 = await createEvent(app, admin.token, 'Event 1', 5);
    const event2 = await createEvent(app, admin.token, 'Event 2', 5);

    const hold1 = await request(app)
      .post(`/events/${event1.id}/hold`)
      .set('Authorization', `Bearer ${user.token}`)
      .send({ seats: 1 });
    const hold2 = await request(app)
      .post(`/events/${event2.id}/hold`)
      .set('Authorization', `Bearer ${user.token}`)
      .send({ seats: 1 });

    const first = await request(app)
      .post(`/holds/${hold1.body.id}/confirm`)
      .set('Authorization', `Bearer ${user.token}`)
      .set('Idempotency-Key', 'shared-key');
    expect(first.status).toBe(200);

    const reuse = await request(app)
      .post(`/holds/${hold2.body.id}/confirm`)
      .set('Authorization', `Bearer ${user.token}`)
      .set('Idempotency-Key', 'shared-key');
    expect(reuse.status).toBe(422);

    // Concurrent cross-event reuse with a fresh key: one succeeds (200), one gets 422
    const hold3 = await request(app)
      .post(`/events/${event1.id}/hold`)
      .set('Authorization', `Bearer ${user.token}`)
      .send({ seats: 1 });
    const hold4 = await request(app)
      .post(`/events/${event2.id}/hold`)
      .set('Authorization', `Bearer ${user.token}`)
      .send({ seats: 1 });

    const [r3, r4] = await Promise.all([
      request(app)
        .post(`/holds/${hold3.body.id}/confirm`)
        .set('Authorization', `Bearer ${user.token}`)
        .set('Idempotency-Key', 'race-key'),
      request(app)
        .post(`/holds/${hold4.body.id}/confirm`)
        .set('Authorization', `Bearer ${user.token}`)
        .set('Idempotency-Key', 'race-key'),
    ]);
    const statuses = [r3.status, r4.status].sort();
    expect(statuses).toEqual([200, 422]);
  });

  test('Confirming an already confirmed hold with a different key returns 409', async () => {
    const admin = await signupAdmin(app, pool, 1);
    const user = await signupUser(app, 1);
    const event = await createEvent(app, admin.token, 'Event', 5);
    const hold = await request(app)
      .post(`/events/${event.id}/hold`)
      .set('Authorization', `Bearer ${user.token}`)
      .send({ seats: 1 });

    const ok = await request(app)
      .post(`/holds/${hold.body.id}/confirm`)
      .set('Authorization', `Bearer ${user.token}`)
      .set('Idempotency-Key', 'key-a');
    expect(ok.status).toBe(200);

    const conflict = await request(app)
      .post(`/holds/${hold.body.id}/confirm`)
      .set('Authorization', `Bearer ${user.token}`)
      .set('Idempotency-Key', 'key-b');
    expect(conflict.status).toBe(409);
  });

  test('Cancelling a confirmed booking keeps it cancelled on same-key confirm retry and rejects new key with 409', async () => {
    const admin = await signupAdmin(app, pool, 1);
    const user = await signupUser(app, 1);
    const event = await createEvent(app, admin.token, 'Cancel After Confirm', 5);
    const hold = await request(app)
      .post(`/events/${event.id}/hold`)
      .set('Authorization', `Bearer ${user.token}`)
      .send({ seats: 2 });

    const confirmed = await request(app)
      .post(`/holds/${hold.body.id}/confirm`)
      .set('Authorization', `Bearer ${user.token}`)
      .set('Idempotency-Key', 'orig-key');
    expect(confirmed.status).toBe(200);

    const cancelled = await request(app)
      .post(`/reservations/${hold.body.id}/cancel`)
      .set('Authorization', `Bearer ${user.token}`);
    expect(cancelled.status).toBe(200);
    expect(cancelled.body.status).toBe('cancelled');

    const replay = await request(app)
      .post(`/holds/${hold.body.id}/confirm`)
      .set('Authorization', `Bearer ${user.token}`)
      .set('Idempotency-Key', 'orig-key');
    expect(replay.status).toBe(200);
    expect(replay.body).toEqual(confirmed.body);

    const newKey = await request(app)
      .post(`/holds/${hold.body.id}/confirm`)
      .set('Authorization', `Bearer ${user.token}`)
      .set('Idempotency-Key', 'new-key');
    expect(newKey.status).toBe(409);

    const dbRow = await pool.query('SELECT status FROM reservations WHERE id = $1', [hold.body.id]);
    expect(dbRow.rows[0].status).toBe('cancelled');
  });

  test("User B cannot confirm User A's hold (404) and A's hold stays intact", async () => {
    const admin = await signupAdmin(app, pool, 1);
    const userA = await signupUser(app, 1, 'a_');
    const userB = await signupUser(app, 2, 'b_');
    const event = await createEvent(app, admin.token, 'Private', 2);

    const hold = await request(app)
      .post(`/events/${event.id}/hold`)
      .set('Authorization', `Bearer ${userA.token}`)
      .send({ seats: 1 });

    const attack = await request(app)
      .post(`/holds/${hold.body.id}/confirm`)
      .set('Authorization', `Bearer ${userB.token}`)
      .set('Idempotency-Key', 'attacker-key');
    expect(attack.status).toBe(404);

    const check = await pool.query('SELECT status FROM reservations WHERE id = $1', [hold.body.id]);
    expect(check.rows[0].status).toBe('held');
  });

  test('Expired hold returns 410 on confirm even with no sweeper running', async () => {
    const { app: shortApp } = buildTestApp(pool, { HOLD_TTL_SECONDS: '0.2' });
    const admin = await signupAdmin(shortApp, pool, 1);
    const user = await signupUser(shortApp, 1);
    const event = await createEvent(shortApp, admin.token, 'Flash', 1);

    const hold = await request(shortApp)
      .post(`/events/${event.id}/hold`)
      .set('Authorization', `Bearer ${user.token}`)
      .send({ seats: 1 });
    expect(hold.status).toBe(201);

    await sleep(350);

    const confirmRes = await request(shortApp)
      .post(`/holds/${hold.body.id}/confirm`)
      .set('Authorization', `Bearer ${user.token}`)
      .set('Idempotency-Key', 'late-key');
    expect(confirmRes.status).toBe(410);
  });

  test('Confirm starting before expiry that acquires event lock after expiry is rejected with 410', async () => {
    const { app: shortApp } = buildTestApp(pool, { HOLD_TTL_SECONDS: '0.4' });
    const admin = await signupAdmin(shortApp, pool, 1);
    const user = await signupUser(shortApp, 1);
    const event = await createEvent(shortApp, admin.token, 'Lock Race', 1);

    const hold = await request(shortApp)
      .post(`/events/${event.id}/hold`)
      .set('Authorization', `Bearer ${user.token}`)
      .send({ seats: 1 });
    expect(hold.status).toBe(201);

    // Hold an external FOR UPDATE lock on the event row before expiry
    const blocker = await pool.connect();
    await blocker.query('BEGIN');
    await blocker.query('SELECT id FROM events WHERE id = $1 FOR UPDATE', [event.id]);

    // Start confirm BEFORE expiry; it will block waiting for the event lock
    const confirmPromise = request(shortApp)
      .post(`/holds/${hold.body.id}/confirm`)
      .set('Authorization', `Bearer ${user.token}`)
      .set('Idempotency-Key', 'lock-wait-key');

    // Wait until the hold TTL has definitely elapsed
    await sleep(550);

    // Release the event lock so confirm proceeds and reads clock_timestamp() after lock acquisition
    await blocker.query('COMMIT');
    blocker.release();

    const confirmRes = await confirmPromise;
    expect(confirmRes.status).toBe(410);
  });
});
