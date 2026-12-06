const request = require('supertest');
const {
  createTestPool,
  resetDb,
  buildTestApp,
  signupUser,
  signupAdmin,
  signupWithRole,
} = require('./helpers/dbHelper');
const { shouldUseSsl, verifyDatabaseConnection } = require('../src/db');
const { loadConfig } = require('../src/config');

describe('SeatOnce Platform Upgrade — API, Categories, Notifications, Calendar & Analytics', () => {
  let pool;
  let app;

  beforeAll(() => {
    pool = createTestPool(20);
    ({ app } = buildTestApp(pool));
  });

  afterAll(async () => {
    await pool.end();
  });

  beforeEach(async () => {
    await resetDb(pool);
  });

  test('/api/auth/me, /api/auth/forgot-password, and /api/my/profile work safely', async () => {
    const user = await signupUser(app, 1);

    const meRes = await request(app)
      .get('/api/auth/me')
      .set('Authorization', `Bearer ${user.token}`);
    expect(meRes.status).toBe(200);
    expect(meRes.body.user.email).toBe(user.user.email);
    expect(meRes.body.user.role).toBe('USER');

    const forgotRes = await request(app)
      .post('/api/auth/forgot-password')
      .send({ email: user.user.email });
    expect(forgotRes.status).toBe(503);
    expect(forgotRes.body.code).toBe('SMTP_NOT_CONFIGURED');

    const patchRes = await request(app)
      .patch('/api/my/profile')
      .set('Authorization', `Bearer ${user.token}`)
      .send({ name: 'Updated Name', role: 'ADMIN' });
    expect(patchRes.status).toBe(200);
    expect(patchRes.body.user.name).toBe('Updated Name');
    expect(patchRes.body.user.role).toBe('USER');
  });

  test('Seat tiers, hold pricing, confirm booking code, notifications & reservation ownership', async () => {
    const admin = await signupAdmin(app, pool, 1);
    const alice = await signupUser(app, 1, 'alice');
    const bob = await signupUser(app, 2, 'bob');

    const createRes = await request(app)
      .post('/api/events')
      .set('Authorization', `Bearer ${admin.token}`)
      .send({
        name: 'Tiered Tech Summit',
        category: 'Technology',
        capacity: 20,
        location: 'Bengaluru',
        venue: 'BIEC Hall',
        event_date: '2027-03-10T10:00:00Z',
        seat_tiers: [
          { name: 'Platinum', price_cents: 300000 },
          { name: 'General', price_cents: 100000 },
        ],
      });
    expect(createRes.status).toBe(201);
    expect(createRes.body.starting_price_cents).toBe(100000);
    const evId = createRes.body.id;

    // Seat map returns Platinum front seats and General back seats
    const seatMap = await request(app)
      .get(`/api/events/${evId}/seats`)
      .set('Authorization', `Bearer ${alice.token}`);
    expect(seatMap.status).toBe(200);
    const a1 = seatMap.body.seats.find((s) => s.seat_code === 'A1');
    const b10 = seatMap.body.seats.find((s) => s.seat_code === 'B10');
    expect(a1.category_name).toBe('Platinum');
    expect(a1.price_cents).toBe(300000);
    expect(b10.category_name).toBe('General');
    expect(b10.price_cents).toBe(100000);

    // Hold 1 Platinum + 1 General seat
    const holdRes = await request(app)
      .post(`/api/events/${evId}/holds`)
      .set('Authorization', `Bearer ${alice.token}`)
      .send({ seat_ids: ['A1', 'B10'] });
    expect(holdRes.status).toBe(201);
    expect(holdRes.body.total_amount_cents).toBe(400000);
    expect(holdRes.body.booking_code).toMatch(/^SO-[A-F0-9]{8}$/);

    // Bob cannot view Alice's reservation
    const bobRead = await request(app)
      .get(`/api/reservations/${holdRes.body.id}`)
      .set('Authorization', `Bearer ${bob.token}`);
    expect(bobRead.status).toBe(404);

    // Confirm Alice's hold
    const confirmRes = await request(app)
      .post(`/api/reservations/${holdRes.body.id}/confirm`)
      .set('Authorization', `Bearer ${alice.token}`)
      .set('Idempotency-Key', 'idem-platform-1');
    expect(confirmRes.status).toBe(200);
    expect(confirmRes.body.total_amount_cents).toBe(400000);
    expect(confirmRes.body.payment_status).toBe('booking_only');

    // Alice received real DB notifications for hold + confirm
    const notifRes = await request(app)
      .get('/api/notifications')
      .set('Authorization', `Bearer ${alice.token}`);
    expect(notifRes.status).toBe(200);
    expect(notifRes.body.unread_count).toBeGreaterThanOrEqual(2);
    expect(notifRes.body.notifications.map((n) => n.type)).toEqual(
      expect.arrayContaining(['hold_created', 'booking_confirmed'])
    );

    const markAllRes = await request(app)
      .post('/api/notifications/read-all')
      .set('Authorization', `Bearer ${alice.token}`);
    expect(markAllRes.status).toBe(200);
    expect(markAllRes.body.unread_count).toBe(0);
  });

  test('Catalog filtering, calendar, image upload validation, and admin analytics/bookings/customers', async () => {
    const admin1 = await signupAdmin(app, pool, 1, 'org1');
    const org2 = await signupWithRole(app, pool, 'ORGANIZER', 2, 'org2');
    const buyer = await signupUser(app, 1, 'buyer');

    await request(app)
      .post('/api/events')
      .set('Authorization', `Bearer ${admin1.token}`)
      .send({
        name: 'Music Night Vizag',
        category: 'Music',
        capacity: 15,
        location: 'Visakhapatnam',
        event_date: '2027-04-12T18:00:00Z',
        base_price_cents: 50000,
      });

    const sportsRes = await request(app)
      .post('/api/events')
      .set('Authorization', `Bearer ${admin1.token}`)
      .send({
        name: 'Cricket Cup Hyderabad',
        category: 'Sports',
        capacity: 25,
        location: 'Hyderabad',
        event_date: '2027-05-01T15:00:00Z',
        base_price_cents: 80000,
      });
    const cricketId = sportsRes.body.id;

    // Buyer confirms 2 seats on Cricket Cup
    const hold = await request(app)
      .post(`/api/events/${cricketId}/holds`)
      .set('Authorization', `Bearer ${buyer.token}`)
      .send({ seat_ids: ['A1', 'A2'] });
    await request(app)
      .post(`/api/reservations/${hold.body.id}/confirm`)
      .set('Authorization', `Bearer ${buyer.token}`)
      .set('Idempotency-Key', 'cricket-1');

    // Catalog filter by category=Sports
    const catList = await request(app)
      .get('/api/events?category=Sports')
      .set('Authorization', `Bearer ${buyer.token}`);
    expect(catList.status).toBe(200);
    expect(catList.body.events).toHaveLength(1);
    expect(catList.body.events[0].name).toBe('Cricket Cup Hyderabad');

    // Calendar returns events
    const calRes = await request(app)
      .get('/api/calendar')
      .set('Authorization', `Bearer ${buyer.token}`);
    expect(calRes.status).toBe(200);
    expect(calRes.body.events.length).toBe(2);

    // Admin1 dashboard, bookings, customers, analytics reflect real DB figures
    const dashRes = await request(app)
      .get('/api/admin/dashboard')
      .set('Authorization', `Bearer ${admin1.token}`);
    expect(dashRes.status).toBe(200);
    expect(dashRes.body.kpis.total_events).toBe(2);
    expect(dashRes.body.kpis.tickets_sold).toBe(2);
    expect(dashRes.body.kpis.confirmed_booking_value_cents).toBe(160000);
    expect(dashRes.body.kpis.is_payment_connected).toBe(false);

    const bookingsRes = await request(app)
      .get('/api/admin/bookings?status=confirmed')
      .set('Authorization', `Bearer ${admin1.token}`);
    expect(bookingsRes.status).toBe(200);
    expect(bookingsRes.body.total).toBe(1);
    expect(bookingsRes.body.bookings[0].seat_ids).toEqual(['A1', 'A2']);

    const custRes = await request(app)
      .get('/api/admin/customers')
      .set('Authorization', `Bearer ${admin1.token}`);
    expect(custRes.status).toBe(200);
    expect(custRes.body.customers).toHaveLength(1);
    expect(custRes.body.customers[0].booking_value_cents).toBe(160000);

    const analyticsRes = await request(app)
      .get('/api/admin/analytics')
      .set('Authorization', `Bearer ${admin1.token}`);
    expect(analyticsRes.status).toBe(200);
    expect(analyticsRes.body.financial_summary.tickets_sold).toBe(2);
    expect(analyticsRes.body.is_payment_connected).toBe(false);

    // Isolated ORGANIZER cannot see another organizer's events in organizer dashboard
    const org2Dash = await request(app)
      .get('/api/admin/dashboard')
      .set('Authorization', `Bearer ${org2.token}`);
    expect(org2Dash.status).toBe(200);
    expect(org2Dash.body.kpis.total_events).toBe(0);

    // Normal buyer gets 403 on all admin routes
    const userDash = await request(app)
      .get('/api/admin/dashboard')
      .set('Authorization', `Bearer ${buyer.token}`);
    expect(userDash.status).toBe(403);

    // Image upload validation rejects invalid fake dataUrl
    const badUpload = await request(app)
      .post('/api/events/upload-image')
      .set('Authorization', `Bearer ${admin1.token}`)
      .send({ dataUrl: 'data:image/png;base64,aGVsbG8=' });
    expect(badUpload.status).toBe(400);
  });

  test('Production deployment readiness: trust proxy, CORS FRONTEND_URL, SSL detection, and DB verification', async () => {
    const { app: prodApp } = buildTestApp(pool, {
      FRONTEND_URL: 'https://seatonce.onrender.com',
      CORS_ORIGIN: 'https://custom.seatonce.example',
    });

    expect(prodApp.get('trust proxy')).toBe(1);

    // Allowed FRONTEND_URL origin receives CORS headers
    const allowedRes = await request(prodApp)
      .get('/api/health')
      .set('Origin', 'https://seatonce.onrender.com');
    expect(allowedRes.status).toBe(200);
    expect(allowedRes.headers['access-control-allow-origin']).toBe('https://seatonce.onrender.com');

    // Allowed explicit CORS_ORIGIN receives CORS headers
    const corsRes = await request(prodApp)
      .options('/api/events')
      .set('Origin', 'https://custom.seatonce.example');
    expect(corsRes.status).toBe(204);
    expect(corsRes.headers['access-control-allow-origin']).toBe('https://custom.seatonce.example');

    // Disallowed third-party origin does not receive Access-Control-Allow-Origin
    const blockedCors = await request(prodApp)
      .get('/api/health')
      .set('Origin', 'https://evil.example.com');
    expect(blockedCors.status).toBe(200);
    expect(blockedCors.headers['access-control-allow-origin']).toBeUndefined();

    // verifyDatabaseConnection succeeds on active Postgres pool
    await expect(verifyDatabaseConnection(pool, process.env.TEST_DATABASE_URL)).resolves.toBeUndefined();

    // shouldUseSsl handles production and local remote Render DB URLs vs localhost
    const prevEnv = process.env.NODE_ENV;
    const prevSsl = process.env.PG_SSL;
    try {
      delete process.env.PG_SSL;
      process.env.NODE_ENV = 'production';
      expect(shouldUseSsl('postgres://seatonce:pass@dpg-abc-a/seatonce')).toBe(true);
      expect(shouldUseSsl('postgres://seatonce:pass@dpg-abc-a.singapore-postgres.render.com/seatonce')).toBe(true);
      expect(shouldUseSsl('postgres://postgres:password@localhost:5432/seatonce')).toBe(false);

      // Even in development (e.g. local CLI against Render External DB URL), remote hosts use SSL unless disabled
      process.env.NODE_ENV = 'development';
      expect(shouldUseSsl('postgres://seatonce:pass@dpg-abc-a.singapore-postgres.render.com/seatonce')).toBe(true);
      expect(shouldUseSsl('postgres://seatonce:pass@dpg-abc-a.singapore-postgres.render.com/seatonce?sslmode=disable')).toBe(false);
      expect(shouldUseSsl('postgres://postgres:password@127.0.0.1:54340/seatonce_live')).toBe(false);

      expect(() =>
        loadConfig({
          NODE_ENV: 'production',
          DATABASE_URL: 'postgres://postgres:password@localhost:5432/seatonce',
          JWT_SECRET: 'production-secret-at-least-32-characters',
        })
      ).toThrow(/localhost|127\.0\.0\.1/i);

      const validProdCfg = loadConfig({
        NODE_ENV: 'production',
        DATABASE_URL: 'postgres://seatonce:pass@dpg-abc-a.singapore-postgres.render.com/seatonce',
        JWT_SECRET: 'production-secret-at-least-32-characters',
      });
      expect(validProdCfg.databaseUrl).toContain('render.com');
    } finally {
      process.env.NODE_ENV = prevEnv;
      if (prevSsl !== undefined) process.env.PG_SSL = prevSsl;
    }
  });
});
