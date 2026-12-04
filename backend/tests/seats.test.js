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

describe('Interactive theatre seat allocation and concurrency', () => {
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

  test('Creating an event generates A/B/C theatre seat layout with unique seat codes', async () => {
    const admin = await signupAdmin(app, pool, 1);
    const user = await signupUser(app, 1);
    const event = await createEvent(app, admin.token, 'Theatre Screening', 25);

    const seatsRes = await request(app)
      .get(`/events/${event.id}/seats`)
      .set('Authorization', `Bearer ${user.token}`);
    expect(seatsRes.status).toBe(200);
    expect(seatsRes.body.capacity).toBe(25);
    expect(seatsRes.body.max_per_hold).toBe(10);
    expect(seatsRes.body.seats).toHaveLength(25);
    expect(seatsRes.body.seats[0]).toMatchObject({
      seat_code: 'A1',
      row_label: 'A',
      seat_number: 1,
      status: 'available',
    });
    expect(seatsRes.body.seats[9].seat_code).toBe('A10');
    expect(seatsRes.body.seats[10].seat_code).toBe('B1');
    expect(seatsRes.body.seats[24].seat_code).toBe('C5');
  });

  test('20 concurrent users attempting to hold the same seat A1: exactly 1 succeeds', async () => {
    const admin = await signupAdmin(app, pool, 1);
    const users = await Promise.all(
      Array.from({ length: 20 }, (_, i) => signupUser(app, i, 'seatrace_'))
    );
    const event = await createEvent(app, admin.token, 'Seat Race', 10);

    const results = await Promise.all(
      users.map((u) =>
        request(app)
          .post(`/events/${event.id}/hold`)
          .set('Authorization', `Bearer ${u.token}`)
          .send({ seat_ids: ['A1'] })
      )
    );

    const created = results.filter((r) => r.status === 201);
    const conflicts = results.filter((r) => r.status === 409);
    expect(created).toHaveLength(1);
    expect(conflicts).toHaveLength(19);
    expect(created[0].body.seat_ids).toEqual(['A1']);

    const winner = users.find((u) => u.user.id === created[0].body.user_id);
    const loser = users.find((u) => u.user.id !== created[0].body.user_id);

    const winnerMap = await request(app)
      .get(`/events/${event.id}/seats`)
      .set('Authorization', `Bearer ${winner.token}`);
    expect(winnerMap.body.seats[0].status).toBe('held_by_me');
    expect(winnerMap.body.seats[0].reservation_id).toBe(created[0].body.id);

    const loserMap = await request(app)
      .get(`/events/${event.id}/seats`)
      .set('Authorization', `Bearer ${loser.token}`);
    expect(loserMap.body.seats[0].status).toBe('held_by_other');
    expect(loserMap.body.seats[0].reservation_id).toBeNull();
    expect(loserMap.body.seats[0].expires_at).toBeNull();
  });

  test('Overlapping multi-seat concurrent requests never double-assign shared seat A2', async () => {
    const admin = await signupAdmin(app, pool, 1);
    const users = await Promise.all(
      Array.from({ length: 20 }, (_, i) => signupUser(app, i, 'overlap_'))
    );
    const event = await createEvent(app, admin.token, 'Overlap Test', 10);

    const results = await Promise.all(
      users.map((u, idx) =>
        request(app)
          .post(`/events/${event.id}/hold`)
          .set('Authorization', `Bearer ${u.token}`)
          .send({ seat_ids: idx % 2 === 0 ? ['A1', 'A2'] : ['A2', 'A3'] })
      )
    );

    const created = results.filter((r) => r.status === 201);
    expect(created).toHaveLength(1);

    const rec = await request(app)
      .get(`/events/${event.id}/reconcile`)
      .set('Authorization', `Bearer ${admin.token}`);
    expect(rec.body).toMatchObject({
      capacity: 10,
      active_holds: 2,
      confirmed: 0,
      available: 8,
      balanced: true,
    });
  });

  test('Confirm, idempotent retry, and cancel preserve and release exact seat_ids', async () => {
    const admin = await signupAdmin(app, pool, 1);
    const userA = await signupUser(app, 1, 'sa_');
    const userB = await signupUser(app, 2, 'sb_');
    const event = await createEvent(app, admin.token, 'Seat Lifecycle', 12);

    const holdRes = await request(app)
      .post(`/events/${event.id}/hold`)
      .set('Authorization', `Bearer ${userA.token}`)
      .send({ seat_ids: ['B2', 'A4'] });
    expect(holdRes.status).toBe(201);
    expect(holdRes.body.seat_ids).toEqual(['A4', 'B2']);

    const [c1, c2] = await Promise.all([
      request(app)
        .post(`/holds/${holdRes.body.id}/confirm`)
        .set('Authorization', `Bearer ${userA.token}`)
        .set('Idempotency-Key', 'seat-confirm-1'),
      request(app)
        .post(`/holds/${holdRes.body.id}/confirm`)
        .set('Authorization', `Bearer ${userA.token}`)
        .set('Idempotency-Key', 'seat-confirm-1'),
    ]);
    expect(c1.status).toBe(200);
    expect(c1.body).toEqual(c2.body);
    expect(c1.body.seat_ids).toEqual(['A4', 'B2']);

    const mapAfterConfirm = await request(app)
      .get(`/events/${event.id}/seats`)
      .set('Authorization', `Bearer ${userB.token}`);
    const byCode = Object.fromEntries(mapAfterConfirm.body.seats.map((s) => [s.seat_code, s]));
    expect(byCode.A4.status).toBe('booked');
    expect(byCode.B2.status).toBe('booked');

    const cancelRes = await request(app)
      .post(`/reservations/${holdRes.body.id}/cancel`)
      .set('Authorization', `Bearer ${userA.token}`);
    expect(cancelRes.status).toBe(200);
    expect(cancelRes.body.seat_ids).toEqual(['A4', 'B2']);

    // User B can now hold A4
    const bHold = await request(app)
      .post(`/events/${event.id}/hold`)
      .set('Authorization', `Bearer ${userB.token}`)
      .send({ seat_ids: ['A4'] });
    expect(bHold.status).toBe(201);
  });

  test('Expired hold releases specific seat A1 with no sweeper running', async () => {
    const { app: shortApp } = buildTestApp(pool, { HOLD_TTL_SECONDS: '0.25' });
    const admin = await signupAdmin(shortApp, pool, 1);
    const userA = await signupUser(shortApp, 1, 'sea_');
    const userB = await signupUser(shortApp, 2, 'seb_');
    const event = await createEvent(shortApp, admin.token, 'Seat Expiry', 5);

    const h1 = await request(shortApp)
      .post(`/events/${event.id}/hold`)
      .set('Authorization', `Bearer ${userA.token}`)
      .send({ seat_ids: ['A1'] });
    expect(h1.status).toBe(201);

    await sleep(350);

    const h2 = await request(shortApp)
      .post(`/events/${event.id}/hold`)
      .set('Authorization', `Bearer ${userB.token}`)
      .send({ seat_ids: ['A1'] });
    expect(h2.status).toBe(201);

    const lateConfirm = await request(shortApp)
      .post(`/holds/${h1.body.id}/confirm`)
      .set('Authorization', `Bearer ${userA.token}`)
      .set('Idempotency-Key', 'expired-seat-key');
    expect(lateConfirm.status).toBe(410);
  });

  test('Enforces MAX_PER_HOLD, rejects duplicates/unknowns, supports disabled seats, and enforces DB unique constraint', async () => {
    const admin = await signupAdmin(app, pool, 1);
    const user = await signupUser(app, 1);
    const event = await createEvent(app, admin.token, 'Seat Rules', 15);

    // > MAX_PER_HOLD (11 seats) -> 400
    const tooMany = await request(app)
      .post(`/events/${event.id}/hold`)
      .set('Authorization', `Bearer ${user.token}`)
      .send({
        seat_ids: ['A1', 'A2', 'A3', 'A4', 'A5', 'A6', 'A7', 'A8', 'A9', 'A10', 'B1'],
      });
    expect(tooMany.status).toBe(400);

    // Duplicate -> 400
    const dup = await request(app)
      .post(`/events/${event.id}/hold`)
      .set('Authorization', `Bearer ${user.token}`)
      .send({ seat_ids: ['A1', 'A1'] });
    expect(dup.status).toBe(400);

    // Unknown seat -> 400
    const unknown = await request(app)
      .post(`/events/${event.id}/hold`)
      .set('Authorization', `Bearer ${user.token}`)
      .send({ seat_ids: ['Z99'] });
    expect(unknown.status).toBe(400);

    // Admin disables seat B5
    const disableRes = await request(app)
      .patch(`/events/${event.id}/seats/B5`)
      .set('Authorization', `Bearer ${admin.token}`)
      .send({ is_disabled: true });
    expect(disableRes.status).toBe(200);
    expect(disableRes.body.is_disabled).toBe(true);

    const disabledHold = await request(app)
      .post(`/events/${event.id}/hold`)
      .set('Authorization', `Bearer ${user.token}`)
      .send({ seat_ids: ['B5'] });
    expect(disabledHold.status).toBe(409);

    // Hold A1 and verify DB partial unique index rejects any second active reservation_seats row on A1
    const h1 = await request(app)
      .post(`/events/${event.id}/hold`)
      .set('Authorization', `Bearer ${user.token}`)
      .send({ seat_ids: ['A1'] });
    expect(h1.status).toBe(201);

    const seatRow = await pool.query(
      "SELECT id FROM seats WHERE event_id = $1 AND seat_code = 'A1'",
      [event.id]
    );
    const dummyRes = await pool.query(
      `INSERT INTO reservations (event_id, user_id, seats, status, expires_at)
       VALUES ($1, $2, 1, 'held', clock_timestamp() + interval '60 seconds')
       RETURNING id`,
      [event.id, user.user.id]
    );
    await expect(
      pool.query(
        `INSERT INTO reservation_seats (reservation_id, event_id, seat_id, status, expires_at)
         VALUES ($1, $2, $3, 'held', clock_timestamp() + interval '60 seconds')`,
        [dummyRes.rows[0].id, event.id, seatRow.rows[0].id]
      )
    ).rejects.toThrow();
  });
});
