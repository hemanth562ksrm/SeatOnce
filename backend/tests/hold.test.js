const request = require('supertest');
const {
  createTestPool,
  resetDb,
  buildTestApp,
  signupUser,
  signupAdmin,
  createEvent,
} = require('./helpers/dbHelper');

describe('Events and concurrent seat holds', () => {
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

  test('Validation rejects invalid capacities, invalid event names, and invalid seat counts', async () => {
    const admin = await signupAdmin(app, pool, 1);
    const { token } = await signupUser(app, 1);

    for (const badName of ['', '  ', 'T', 'AB', 'x'.repeat(101)]) {
      const res = await request(app)
        .post('/events')
        .set('Authorization', `Bearer ${admin.token}`)
        .send({ name: badName, capacity: 10 });
      expect(res.status).toBe(400);
    }

    for (const badCap of [0, -5, 1.5, '10', null, 100001, 999999999]) {
      const res = await request(app)
        .post('/events')
        .set('Authorization', `Bearer ${admin.token}`)
        .send({ name: 'Bad Event', capacity: badCap });
      expect(res.status).toBe(400);
    }

    for (const badUrl of ['not-a-url', 'javascript:alert(1)', 'data:text/html,hi', 'ftp://example.com/a.jpg']) {
      const res = await request(app)
        .post('/events')
        .set('Authorization', `Bearer ${admin.token}`)
        .send({ name: 'Bad Image Event', capacity: 10, image_url: badUrl });
      expect(res.status).toBe(400);
    }

    const okMetadata = await request(app)
      .post('/events')
      .set('Authorization', `Bearer ${admin.token}`)
      .send({
        name: 'Metadata Concert',
        capacity: 12,
        image_url: 'https://images.unsplash.com/photo-1501281668745-f7f57925c3b4?w=800',
        event_date: '2026-12-20T19:00:00Z',
        location: 'Hyderabad Arena',
      });
    expect(okMetadata.status).toBe(201);
    expect(okMetadata.body.image_url).toBe('https://images.unsplash.com/photo-1501281668745-f7f57925c3b4?w=800');
    expect(okMetadata.body.location).toBe('Hyderabad Arena');
    expect(okMetadata.body.event_date).toBeTruthy();

    const event = await createEvent(app, admin.token, 'Small Workshop', 3);

    for (const badSeats of [0, -1, 1.5, 'abc', '2', null, 11, 999999999]) {
      const res = await request(app)
        .post(`/events/${event.id}/hold`)
        .set('Authorization', `Bearer ${token}`)
        .send({ seats: badSeats });
      expect(res.status).toBe(400);
    }

    // Valid integer within MAX_PER_HOLD (10) but exceeding event capacity (3)
    const tooMany = await request(app)
      .post(`/events/${event.id}/hold`)
      .set('Authorization', `Bearer ${token}`)
      .send({ seats: 4 });
    expect(tooMany.status).toBe(400);
  });

  test('Capacity-1 event with 100 concurrent holds from 100 different users: exactly 1 succeeds', async () => {
    const admin = await signupAdmin(app, pool, 1);
    const users = await Promise.all(
      Array.from({ length: 100 }, (_, i) => signupUser(app, i, 'c1_'))
    );
    const event = await createEvent(app, admin.token, 'Single Seat VIP', 1);

    const results = await Promise.all(
      users.map((u) =>
        request(app)
          .post(`/events/${event.id}/hold`)
          .set('Authorization', `Bearer ${u.token}`)
          .send({ seats: 1 })
      )
    );

    const created = results.filter((r) => r.status === 201);
    const soldOut = results.filter((r) => r.status === 409);

    expect(created).toHaveLength(1);
    expect(soldOut).toHaveLength(99);
    expect(created[0].body.ttl_seconds).toBe(120);
    expect(created[0].body.server_time).toBeDefined();

    const detail = await request(app)
      .get(`/events/${event.id}`)
      .set('Authorization', `Bearer ${users[0].token}`);
    expect(detail.status).toBe(200);
    expect(detail.body.available).toBe(0);
    expect(detail.body.active_holds).toBe(1);
  });

  test('Capacity-10 event with 50 concurrent 1-seat holds: exactly 10 succeed', async () => {
    const admin = await signupAdmin(app, pool, 1);
    const users = await Promise.all(
      Array.from({ length: 50 }, (_, i) => signupUser(app, i, 'c10_'))
    );
    const event = await createEvent(app, admin.token, 'Bus Trip', 10);

    const results = await Promise.all(
      users.map((u) =>
        request(app)
          .post(`/events/${event.id}/hold`)
          .set('Authorization', `Bearer ${u.token}`)
          .send({ seats: 1 })
      )
    );

    const created = results.filter((r) => r.status === 201);
    const soldOut = results.filter((r) => r.status === 409);

    expect(created).toHaveLength(10);
    expect(soldOut).toHaveLength(40);
  });

  test('Mixed concurrent hold sizes: seats in use never exceeds capacity', async () => {
    const admin = await signupAdmin(app, pool, 1);
    const users = await Promise.all(
      Array.from({ length: 30 }, (_, i) => signupUser(app, i, 'mix_'))
    );
    const event = await createEvent(app, admin.token, 'Workshop', 15);
    const sizes = [1, 2, 3, 4, 5, 2, 3, 1, 4, 2, 5, 3, 1, 2, 4, 3, 2, 1, 5, 3, 2, 4, 1, 3, 2, 1, 4, 2, 3, 5];

    const results = await Promise.all(
      users.map((u, idx) =>
        request(app)
          .post(`/events/${event.id}/hold`)
          .set('Authorization', `Bearer ${u.token}`)
          .send({ seats: sizes[idx] })
      )
    );

    const created = results.filter((r) => r.status === 201);
    const conflicts = results.filter((r) => r.status === 409);
    expect(created.length + conflicts.length).toBe(30);

    const totalHeld = created.reduce((sum, r) => sum + r.body.seats, 0);
    expect(totalHeld).toBeLessThanOrEqual(15);
    expect(totalHeld).toBeGreaterThan(0);

    const listRes = await request(app)
      .get('/events')
      .set('Authorization', `Bearer ${users[0].token}`);
    expect(listRes.status).toBe(200);
    expect(listRes.body.events[0].seats_in_use).toBe(totalHeld);
    expect(listRes.body.events[0].available).toBe(15 - totalHeld);
  });
});
