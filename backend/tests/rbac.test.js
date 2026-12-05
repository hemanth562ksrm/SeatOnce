const request = require('supertest');
const jwt = require('jsonwebtoken');
const {
  createTestPool,
  resetDb,
  buildTestApp,
  signupUser,
  signupAdmin,
  createEvent,
} = require('./helpers/dbHelper');

describe('Role-based access control (ADMIN vs USER) and organizer ownership', () => {
  let pool;
  let app;
  let config;

  beforeAll(() => {
    pool = createTestPool(25);
    ({ app, config } = buildTestApp(pool, { ADMIN_INVITE_CODE: 'secret-invite-123' }));
  });

  afterAll(async () => {
    await pool.end();
  });

  beforeEach(async () => {
    await resetDb(pool);
  });

  test('Public signup always forces role=USER and ignores role/id in request body', async () => {
    const res = await request(app).post('/auth/signup').send({
      email: 'escalate@example.com',
      password: 'Password123',
      name: 'Attacker',
      role: 'ADMIN',
      id: '00000000-0000-0000-0000-000000000001',
    });

    expect(res.status).toBe(201);
    expect(res.body.user.role).toBe('USER');
    expect(res.body.user.id).not.toBe('00000000-0000-0000-0000-000000000001');

    const decoded = jwt.verify(res.body.token, config.jwtSecret);
    expect(decoded.role).toBe('USER');
  });

  test('Admin signup requires matching ADMIN_INVITE_CODE and refuses invalid/disabled codes', async () => {
    const bad = await request(app).post('/auth/admin/signup').send({
      email: 'badadmin@example.com',
      password: 'Password123',
      name: 'Bad Admin',
      inviteCode: 'wrong-code',
    });
    expect(bad.status).toBe(403);

    const ok = await request(app).post('/auth/admin/signup').send({
      email: 'goodadmin@example.com',
      password: 'Password123',
      name: 'Good Admin',
      inviteCode: 'secret-invite-123',
    });
    expect(ok.status).toBe(201);
    expect(ok.body.user.role).toBe('ADMIN');

    const { app: disabledApp } = buildTestApp(pool, { ADMIN_INVITE_CODE: '' });
    const disabledRes = await request(disabledApp).post('/auth/admin/signup').send({
      email: 'any@example.com',
      password: 'Password123',
      name: 'Disabled',
      inviteCode: 'secret-invite-123',
    });
    expect(disabledRes.status).toBe(403);
  });

  test('Normal USER is forbidden (403) from all admin endpoints', async () => {
    const admin = await signupAdmin(app, pool, 1);
    const user = await signupUser(app, 1);
    const event = await createEvent(app, admin.token, 'Admin Show', 10);

    const createRes = await request(app)
      .post('/events')
      .set('Authorization', `Bearer ${user.token}`)
      .send({ name: 'Sneaky Event', capacity: 5 });
    expect(createRes.status).toBe(403);

    const patchRes = await request(app)
      .patch(`/events/${event.id}`)
      .set('Authorization', `Bearer ${user.token}`)
      .send({ name: 'Hacked Name' });
    expect(patchRes.status).toBe(403);

    const deleteRes = await request(app)
      .delete(`/events/${event.id}`)
      .set('Authorization', `Bearer ${user.token}`);
    expect(deleteRes.status).toBe(403);

    const recRes = await request(app)
      .get(`/events/${event.id}/reconcile`)
      .set('Authorization', `Bearer ${user.token}`);
    expect(recRes.status).toBe(403);

    const adminList = await request(app)
      .get('/admin/events')
      .set('Authorization', `Bearer ${user.token}`);
    expect(adminList.status).toBe(403);

    const adminReservations = await request(app)
      .get(`/admin/events/${event.id}/reservations`)
      .set('Authorization', `Bearer ${user.token}`);
    expect(adminReservations.status).toBe(403);
  });

  test('Organizers can only manage and view reservations/reconcile for their own events', async () => {
    const adminA = await signupAdmin(app, pool, 1, 'orgA');
    const adminB = await signupAdmin(app, pool, 2, 'orgB');
    const user = await signupUser(app, 1);

    const eventA = await createEvent(app, adminA.token, 'Admin A Concert', 10);
    const eventB = await createEvent(app, adminB.token, 'Admin B Workshop', 8);

    const hold = await request(app)
      .post(`/events/${eventA.id}/hold`)
      .set('Authorization', `Bearer ${user.token}`)
      .send({ seats: 2 });
    expect(hold.status).toBe(201);

    // Admin B cannot edit, delete, reconcile, or inspect Admin A's event
    const patchB = await request(app)
      .patch(`/events/${eventA.id}`)
      .set('Authorization', `Bearer ${adminB.token}`)
      .send({ name: 'Hijacked' });
    expect(patchB.status).toBe(403);

    const delB = await request(app)
      .delete(`/events/${eventA.id}`)
      .set('Authorization', `Bearer ${adminB.token}`);
    expect(delB.status).toBe(403);

    const recB = await request(app)
      .get(`/events/${eventA.id}/reconcile`)
      .set('Authorization', `Bearer ${adminB.token}`);
    expect(recB.status).toBe(403);

    const resB = await request(app)
      .get(`/admin/events/${eventA.id}/reservations`)
      .set('Authorization', `Bearer ${adminB.token}`);
    expect(resB.status).toBe(403);

    // Admin A sees ONLY eventA in /admin/events and sees the hold in reservations
    const listA = await request(app)
      .get('/admin/events')
      .set('Authorization', `Bearer ${adminA.token}`);
    expect(listA.status).toBe(200);
    expect(listA.body.events.map((e) => e.id)).toEqual([eventA.id]);
    expect(listA.body.summary).toMatchObject({
      total_events: 1,
      total_capacity: 10,
      total_active_holds: 2,
      total_confirmed: 0,
      total_available: 8,
    });

    const reservationsA = await request(app)
      .get(`/admin/events/${eventA.id}/reservations`)
      .set('Authorization', `Bearer ${adminA.token}`);
    expect(reservationsA.status).toBe(200);
    expect(reservationsA.body.reservations).toHaveLength(1);
    expect(reservationsA.body.reservations[0].user_email).toBe(user.user.email);
    expect(reservationsA.body.event.balanced).toBe(true);

    // Admin B sees ONLY eventB
    const listB = await request(app)
      .get('/admin/events')
      .set('Authorization', `Bearer ${adminB.token}`);
    expect(listB.status).toBe(200);
    expect(listB.body.events.map((e) => e.id)).toEqual([eventB.id]);
  });

  test('Admin capacity edits cannot reduce below seats in use and delete requires zero reservations', async () => {
    const admin = await signupAdmin(app, pool, 1);
    const user = await signupUser(app, 1);
    const event = await createEvent(app, admin.token, 'Editable Bus', 10);

    const hold = await request(app)
      .post(`/events/${event.id}/hold`)
      .set('Authorization', `Bearer ${user.token}`)
      .send({ seats: 4 });
    await request(app)
      .post(`/holds/${hold.body.id}/confirm`)
      .set('Authorization', `Bearer ${user.token}`)
      .set('Idempotency-Key', 'edit-cap-key');

    // Cannot reduce below 4 confirmed seats
    const tooSmall = await request(app)
      .patch(`/events/${event.id}`)
      .set('Authorization', `Bearer ${admin.token}`)
      .send({ capacity: 3 });
    expect(tooSmall.status).toBe(409);

    // Can reduce to 6 (>= 4) and rename + update image_url / location
    const okEdit = await request(app)
      .patch(`/events/${event.id}`)
      .set('Authorization', `Bearer ${admin.token}`)
      .send({
        name: 'Renamed Bus',
        capacity: 6,
        image_url: 'https://images.unsplash.com/photo-1544620347-c4fd4a3d5957?w=800',
        location: 'Bengaluru Terminal',
      });
    expect(okEdit.status).toBe(200);
    expect(okEdit.body).toMatchObject({
      name: 'Renamed Bus',
      capacity: 6,
      image_url: 'https://images.unsplash.com/photo-1544620347-c4fd4a3d5957?w=800',
      location: 'Bengaluru Terminal',
      confirmed: 4,
      available: 2,
      balanced: true,
    });

    // Cannot delete an event with reservations
    const delFail = await request(app)
      .delete(`/events/${event.id}`)
      .set('Authorization', `Bearer ${admin.token}`);
    expect(delFail.status).toBe(409);

    // Can delete an empty event
    const emptyEvent = await createEvent(app, admin.token, 'Empty Workshop', 5);
    const delOk = await request(app)
      .delete(`/events/${emptyEvent.id}`)
      .set('Authorization', `Bearer ${admin.token}`);
    expect(delOk.status).toBe(200);
  });

  test('Tampered JWT or invalid role claim is rejected with 401', async () => {
    const user = await signupUser(app, 1);
    const forgedToken = jwt.sign(
      { sub: user.user.id, email: user.user.email, role: 'SUPERADMIN' },
      config.jwtSecret
    );
    const res = await request(app)
      .get('/events')
      .set('Authorization', `Bearer ${forgedToken}`);
    expect(res.status).toBe(401);
  });

  test('Complete RBAC matrix: admin seat/category/booking/user management vs user isolation', async () => {
    const adminA = await signupAdmin(app, pool, 1, 'rbacadminA');
    const adminB = await signupAdmin(app, pool, 2, 'rbacadminB');
    const userA = await signupUser(app, 1, 'rbacuserA');
    const userB = await signupUser(app, 2, 'rbacuserB');

    const event = await createEvent(app, adminA.token, 'RBAC Arena', 12);

    // Unauthenticated blocked everywhere
    expect((await request(app).get('/api/admin/users')).status).toBe(401);
    expect((await request(app).get('/api/admin/dashboard')).status).toBe(401);

    // USER is forbidden (403) from all admin & organizer endpoints
    expect((await request(app).get('/api/admin/users').set('Authorization', `Bearer ${userA.token}`)).status).toBe(403);
    expect((await request(app).get('/api/admin/customers').set('Authorization', `Bearer ${userA.token}`)).status).toBe(403);
    expect((await request(app).get('/api/admin/bookings').set('Authorization', `Bearer ${userA.token}`)).status).toBe(403);
    expect((await request(app).get('/api/admin/analytics').set('Authorization', `Bearer ${userA.token}`)).status).toBe(403);
    expect(
      (await request(app)
        .patch(`/api/events/${event.id}/seats/A1`)
        .set('Authorization', `Bearer ${userA.token}`)
        .send({ is_disabled: true })).status
    ).toBe(403);
    expect(
      (await request(app)
        .put(`/api/events/${event.id}/seat-categories`)
        .set('Authorization', `Bearer ${userA.token}`)
        .send({ seat_tiers: [{ name: 'Platinum', price_cents: 50000 }] })).status
    ).toBe(403);
    expect(
      (await request(app)
        .post('/api/events/upload-image')
        .set('Authorization', `Bearer ${userA.token}`)
        .send({ dataUrl: 'data:image/png;base64,AA==' })).status
    ).toBe(403);

    // Admin A updates seat categories & disables seat B2; Admin B gets 403
    const catOk = await request(app)
      .put(`/api/events/${event.id}/seat-categories`)
      .set('Authorization', `Bearer ${adminA.token}`)
      .send({
        seat_tiers: [
          { name: 'Platinum', price_cents: 250000 },
          { name: 'General', price_cents: 100000 },
        ],
      });
    expect(catOk.status).toBe(200);
    expect(catOk.body.seat_categories).toHaveLength(2);

    const catForbidden = await request(app)
      .put(`/api/events/${event.id}/seat-categories`)
      .set('Authorization', `Bearer ${adminB.token}`)
      .send({ seat_tiers: [{ name: 'General', price_cents: 500 }] });
    expect(catForbidden.status).toBe(403);

    // User A holds & confirms seat A1
    const holdA = await request(app)
      .post(`/api/events/${event.id}/holds`)
      .set('Authorization', `Bearer ${userA.token}`)
      .send({ seat_ids: ['A1'] });
    expect(holdA.status).toBe(201);

    await request(app)
      .post(`/api/reservations/${holdA.body.id}/confirm`)
      .set('Authorization', `Bearer ${userA.token}`)
      .set('Idempotency-Key', 'rbac-confirm-1');

    // User B cannot view, confirm, or cancel User A's booking
    expect((await request(app).get(`/api/reservations/${holdA.body.id}`).set('Authorization', `Bearer ${userB.token}`)).status).toBe(404);
    expect((await request(app).post(`/api/reservations/${holdA.body.id}/cancel`).set('Authorization', `Bearer ${userB.token}`)).status).toBe(404);

    // Admin B cannot cancel booking on Admin A's event; USER cannot call admin cancel
    expect((await request(app).post(`/api/admin/bookings/${holdA.body.id}/cancel`).set('Authorization', `Bearer ${userA.token}`)).status).toBe(403);
    expect((await request(app).post(`/api/admin/bookings/${holdA.body.id}/cancel`).set('Authorization', `Bearer ${adminB.token}`)).status).toBe(403);

    // Admin A cancels booking on Admin A's event -> succeeds and frees seat A1
    const adminCancelOk = await request(app)
      .post(`/api/admin/bookings/${holdA.body.id}/cancel`)
      .set('Authorization', `Bearer ${adminA.token}`);
    expect(adminCancelOk.status).toBe(200);
    expect(adminCancelOk.body.status).toBe('cancelled');

    const availAfter = await request(app)
      .get(`/api/events/${event.id}`)
      .set('Authorization', `Bearer ${userB.token}`);
    expect(availAfter.body.available).toBe(12);

    // Admin sees users & platform statistics without password hashes
    const usersRes = await request(app)
      .get('/api/admin/users')
      .set('Authorization', `Bearer ${adminA.token}`);
    expect(usersRes.status).toBe(200);
    expect(usersRes.body.platform_stats.total_users).toBe(4);
    expect(usersRes.body.platform_stats.admin_count).toBe(2);
    expect(usersRes.body.platform_stats.user_count).toBe(2);
    for (const u of usersRes.body.users) {
      expect(u.password_hash).toBeUndefined();
    }
  });
});
