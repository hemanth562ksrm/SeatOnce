const request = require('supertest');
const jwt = require('jsonwebtoken');
const {
  createTestPool,
  resetDb,
  buildTestApp,
  signupUser,
  signupAdmin,
  signupWithRole,
  createEvent,
} = require('./helpers/dbHelper');

describe('Five-role RBAC (SUPER_ADMIN, ADMIN, ORGANIZER, SUPPORT_STAFF, USER)', () => {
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

  test('Public signup always forces role=USER and ignores role escalation attempts', async () => {
    for (const attemptedRole of ['SUPER_ADMIN', 'ADMIN', 'ORGANIZER', 'SUPPORT_STAFF']) {
      const res = await request(app).post('/auth/signup').send({
        email: `escalate-${attemptedRole.toLowerCase()}@example.com`,
        password: 'Password123',
        name: 'Attacker',
        role: attemptedRole,
        id: '00000000-0000-0000-0000-000000000001',
      });

      expect(res.status).toBe(201);
      expect(res.body.user.role).toBe('USER');
      expect(res.body.user.id).not.toBe('00000000-0000-0000-0000-000000000001');

      const decoded = jwt.verify(res.body.token, config.jwtSecret);
      expect(decoded.role).toBe('USER');
    }
  });

  test('Admin invite signup enforces ADMIN_INVITE_CODE', async () => {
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

  test('Tampered JWT or invalid role claim is rejected with 401', async () => {
    const user = await signupUser(app, 1);
    const forgedToken = jwt.sign(
      { sub: user.user.id, email: user.user.email, role: 'ROOT_HACKER' },
      config.jwtSecret
    );
    const res = await request(app)
      .get('/events')
      .set('Authorization', `Bearer ${forgedToken}`);
    expect(res.status).toBe(401);
  });

  test('SUPER_ADMIN full governance: create/edit/deactivate admins, assign roles, settings & audit logs', async () => {
    const superAdmin = await signupWithRole(app, pool, 'SUPER_ADMIN', 1, 'sa');
    const admin = await signupAdmin(app, pool, 1, 'adm');
    const regularUser = await signupUser(app, 1, 'u');

    // Only SUPER_ADMIN can create privileged accounts via /api/admin/users
    const createStaff = await request(app)
      .post('/api/admin/users')
      .set('Authorization', `Bearer ${superAdmin.token}`)
      .send({
        name: 'Support Lead',
        email: 'support1@example.com',
        password: 'Password123',
        role: 'SUPPORT_STAFF',
      });
    expect(createStaff.status).toBe(201);
    expect(createStaff.body.user.role).toBe('SUPPORT_STAFF');

    // ADMIN cannot create accounts, touch audit logs, or edit platform settings
    expect(
      (
        await request(app)
          .post('/api/admin/users')
          .set('Authorization', `Bearer ${admin.token}`)
          .send({
            name: 'Sneaky',
            email: 'sneaky@example.com',
            password: 'Password123',
            role: 'ADMIN',
          })
      ).status
    ).toBe(403);

    expect(
      (
        await request(app)
          .get('/api/admin/audit-logs')
          .set('Authorization', `Bearer ${admin.token}`)
      ).status
    ).toBe(403);

    expect(
      (
        await request(app)
          .put('/api/admin/settings')
          .set('Authorization', `Bearer ${admin.token}`)
          .send({ site_name: 'Hacked' })
      ).status
    ).toBe(403);

    // ADMIN cannot modify SUPER_ADMIN account or escalate any user's role
    expect(
      (
        await request(app)
          .patch(`/api/admin/users/${superAdmin.user.id}`)
          .set('Authorization', `Bearer ${admin.token}`)
          .send({ is_active: false })
      ).status
    ).toBe(403);

    expect(
      (
        await request(app)
          .patch(`/api/admin/users/${regularUser.user.id}`)
          .set('Authorization', `Bearer ${admin.token}`)
          .send({ role: 'SUPER_ADMIN' })
      ).status
    ).toBe(403);

    // ADMIN can deactivate normal USER customer
    const deactUser = await request(app)
      .patch(`/api/admin/users/${regularUser.user.id}`)
      .set('Authorization', `Bearer ${admin.token}`)
      .send({ is_active: false });
    expect(deactUser.status).toBe(200);
    expect(deactUser.body.user.is_active).toBe(false);

    // Deactivated USER is immediately rejected on existing token AND on login
    expect(
      (
        await request(app)
          .get('/api/events')
          .set('Authorization', `Bearer ${regularUser.token}`)
      ).status
    ).toBe(403);

    expect(
      (
        await request(app).post('/api/auth/login').send({
          email: regularUser.user.email,
          password: 'Password123',
        })
      ).status
    ).toBe(403);

    // SUPER_ADMIN assigns role ORGANIZER and reactivates, edits platform settings, reads audit logs
    const promoteRes = await request(app)
      .patch(`/api/admin/users/${regularUser.user.id}`)
      .set('Authorization', `Bearer ${superAdmin.token}`)
      .send({ role: 'ORGANIZER', is_active: true });
    expect(promoteRes.status).toBe(200);
    expect(promoteRes.body.user.role).toBe('ORGANIZER');

    const settingsRes = await request(app)
      .put('/api/admin/settings')
      .set('Authorization', `Bearer ${superAdmin.token}`)
      .send({ site_name: 'SeatOnce Enterprise', support_email: 'help@seatonce.demo' });
    expect(settingsRes.status).toBe(200);
    expect(settingsRes.body.settings.site_name).toBe('SeatOnce Enterprise');

    const auditRes = await request(app)
      .get('/api/admin/audit-logs')
      .set('Authorization', `Bearer ${superAdmin.token}`);
    expect(auditRes.status).toBe(200);
    expect(auditRes.body.logs.map((l) => l.action)).toEqual(
      expect.arrayContaining(['USER_CREATED', 'USER_STATUS_CHANGED', 'ROLE_CHANGED', 'SETTINGS_UPDATED'])
    );
  });

  test('ORGANIZER strict event ownership vs ADMIN / SUPER_ADMIN platform event management', async () => {
    const superAdmin = await signupWithRole(app, pool, 'SUPER_ADMIN', 1, 'sa');
    const admin = await signupAdmin(app, pool, 1, 'adm');
    const orgA = await signupWithRole(app, pool, 'ORGANIZER', 1, 'orgA');
    const orgB = await signupWithRole(app, pool, 'ORGANIZER', 2, 'orgB');
    const user = await signupUser(app, 1);

    const eventA = await createEvent(app, orgA.token, 'Organizer A Show', 10);
    const eventB = await createEvent(app, orgB.token, 'Organizer B Workshop', 8);

    const hold = await request(app)
      .post(`/api/events/${eventA.id}/holds`)
      .set('Authorization', `Bearer ${user.token}`)
      .send({ seat_ids: ['A1', 'A2'] });
    expect(hold.status).toBe(201);

    // ORGANIZER B cannot edit, delete, reconcile, manage seats/categories, view reservations, or cancel on Event A
    expect(
      (
        await request(app)
          .patch(`/api/events/${eventA.id}`)
          .set('Authorization', `Bearer ${orgB.token}`)
          .send({ name: 'Hijacked' })
      ).status
    ).toBe(403);
    expect(
      (
        await request(app)
          .delete(`/api/events/${eventA.id}`)
          .set('Authorization', `Bearer ${orgB.token}`)
      ).status
    ).toBe(403);
    expect(
      (
        await request(app)
          .get(`/api/events/${eventA.id}/reconcile`)
          .set('Authorization', `Bearer ${orgB.token}`)
      ).status
    ).toBe(403);
    expect(
      (
        await request(app)
          .put(`/api/events/${eventA.id}/seat-categories`)
          .set('Authorization', `Bearer ${orgB.token}`)
          .send({ seat_tiers: [{ name: 'General', price_cents: 500 }] })
      ).status
    ).toBe(403);
    expect(
      (
        await request(app)
          .patch(`/api/events/${eventA.id}/seats/A3`)
          .set('Authorization', `Bearer ${orgB.token}`)
          .send({ is_disabled: true })
      ).status
    ).toBe(403);
    expect(
      (
        await request(app)
          .get(`/api/admin/events/${eventA.id}/reservations`)
          .set('Authorization', `Bearer ${orgB.token}`)
      ).status
    ).toBe(403);
    expect(
      (
        await request(app)
          .post(`/api/admin/bookings/${hold.body.id}/cancel`)
          .set('Authorization', `Bearer ${orgB.token}`)
      ).status
    ).toBe(403);

    // ORGANIZER cannot access platform users, customers, audit logs, or settings
    expect((await request(app).get('/api/admin/users').set('Authorization', `Bearer ${orgA.token}`)).status).toBe(403);
    expect((await request(app).get('/api/admin/customers').set('Authorization', `Bearer ${orgA.token}`)).status).toBe(403);
    expect((await request(app).get('/api/admin/audit-logs').set('Authorization', `Bearer ${orgA.token}`)).status).toBe(403);

    // ORGANIZER A sees ONLY Event A in /api/admin/events & /api/admin/bookings
    const listA = await request(app)
      .get('/api/admin/events')
      .set('Authorization', `Bearer ${orgA.token}`);
    expect(listA.status).toBe(200);
    expect(listA.body.events.map((e) => e.id)).toEqual([eventA.id]);

    const bookingsA = await request(app)
      .get('/api/admin/bookings')
      .set('Authorization', `Bearer ${orgA.token}`);
    expect(bookingsA.status).toBe(200);
    expect(bookingsA.body.total).toBe(1);

    // ORGANIZER B sees ONLY Event B and 0 bookings from Event A
    const listB = await request(app)
      .get('/api/admin/events')
      .set('Authorization', `Bearer ${orgB.token}`);
    expect(listB.body.events.map((e) => e.id)).toEqual([eventB.id]);
    const bookingsB = await request(app)
      .get('/api/admin/bookings')
      .set('Authorization', `Bearer ${orgB.token}`);
    expect(bookingsB.body.total).toBe(0);

    // ORGANIZER A manages own seat categories & disables seat A3
    const catA = await request(app)
      .put(`/api/events/${eventA.id}/seat-categories`)
      .set('Authorization', `Bearer ${orgA.token}`)
      .send({
        seat_tiers: [
          { name: 'Platinum', price_cents: 250000 },
          { name: 'General', price_cents: 100000 },
        ],
      });
    expect(catA.status).toBe(200);

    // ADMIN and SUPER_ADMIN can manage platform events across organizers
    const adminEditA = await request(app)
      .patch(`/api/events/${eventA.id}`)
      .set('Authorization', `Bearer ${admin.token}`)
      .send({ location: 'Hyderabad Arena' });
    expect(adminEditA.status).toBe(200);
    expect(adminEditA.body.location).toBe('Hyderabad Arena');

    const superDash = await request(app)
      .get('/api/admin/dashboard')
      .set('Authorization', `Bearer ${superAdmin.token}`);
    expect(superDash.status).toBe(200);
    expect(superDash.body.kpis.total_events).toBe(2);
  });

  test('SUPPORT_STAFF permissions: support desk & booking lookup allowed; prices, admin & settings blocked', async () => {
    const admin = await signupAdmin(app, pool, 1, 'adm');
    const support = await signupWithRole(app, pool, 'SUPPORT_STAFF', 1, 'sup');
    const alice = await signupUser(app, 1, 'alice');
    const bob = await signupUser(app, 2, 'bob');

    const event = await createEvent(app, admin.token, 'Support Test Concert', 10);
    const hold = await request(app)
      .post(`/api/events/${event.id}/holds`)
      .set('Authorization', `Bearer ${alice.token}`)
      .send({ seat_ids: ['A1'] });
    await request(app)
      .post(`/api/reservations/${hold.body.id}/confirm`)
      .set('Authorization', `Bearer ${alice.token}`)
      .set('Idempotency-Key', 'sup-confirm-1');

    // Alice raises a support ticket
    const ticketRes = await request(app)
      .post('/api/support/tickets')
      .set('Authorization', `Bearer ${alice.token}`)
      .send({
        reservation_id: hold.body.id,
        subject: 'Need to release seat A1',
        message: 'Plans changed, please help cancel booking.',
      });
    expect(ticketRes.status).toBe(201);

    // Bob cannot view Alice's ticket or Alice's booking, nor modify support tickets
    const bobTickets = await request(app)
      .get('/api/support/tickets')
      .set('Authorization', `Bearer ${bob.token}`);
    expect(bobTickets.body.tickets).toHaveLength(0);
    expect((await request(app).get(`/api/reservations/${hold.body.id}`).set('Authorization', `Bearer ${bob.token}`)).status).toBe(404);
    expect(
      (
        await request(app)
          .patch(`/api/support/tickets/${ticketRes.body.ticket.id}`)
          .set('Authorization', `Bearer ${bob.token}`)
          .send({ status: 'resolved' })
      ).status
    ).toBe(403);

    // SUPPORT_STAFF can view customers, bookings, and resolve support tickets + assist cancellation
    expect((await request(app).get('/api/admin/bookings').set('Authorization', `Bearer ${support.token}`)).status).toBe(200);
    expect((await request(app).get('/api/admin/customers').set('Authorization', `Bearer ${support.token}`)).status).toBe(200);
    expect((await request(app).get('/api/admin/users').set('Authorization', `Bearer ${support.token}`)).status).toBe(200);
    expect((await request(app).get('/api/support/tickets').set('Authorization', `Bearer ${support.token}`)).body.tickets).toHaveLength(1);

    const resolveTicket = await request(app)
      .patch(`/api/support/tickets/${ticketRes.body.ticket.id}`)
      .set('Authorization', `Bearer ${support.token}`)
      .send({ status: 'resolved', staff_notes: 'Cancelled reservation as requested', assign_to_me: true });
    expect(resolveTicket.status).toBe(200);
    expect(resolveTicket.body.ticket.status).toBe('resolved');

    const supportCancel = await request(app)
      .post(`/api/admin/bookings/${hold.body.id}/cancel`)
      .set('Authorization', `Bearer ${support.token}`);
    expect(supportCancel.status).toBe(200);
    expect(supportCancel.body.status).toBe('cancelled');

    // SUPPORT_STAFF is STRICTLY FORBIDDEN (403) from events, prices, analytics, users/admin creation, audit logs & settings
    expect(
      (
        await request(app)
          .post('/api/events')
          .set('Authorization', `Bearer ${support.token}`)
          .send({ name: 'Unauthorized', capacity: 10 })
      ).status
    ).toBe(403);
    expect(
      (
        await request(app)
          .put(`/api/events/${event.id}/seat-categories`)
          .set('Authorization', `Bearer ${support.token}`)
          .send({ seat_tiers: [{ name: 'General', price_cents: 100 }] })
      ).status
    ).toBe(403);
    expect(
      (
        await request(app)
          .patch(`/api/events/${event.id}/seats/A2`)
          .set('Authorization', `Bearer ${support.token}`)
          .send({ is_disabled: true })
      ).status
    ).toBe(403);
    expect((await request(app).get('/api/admin/analytics').set('Authorization', `Bearer ${support.token}`)).status).toBe(403);
    expect((await request(app).get('/api/admin/dashboard').set('Authorization', `Bearer ${support.token}`)).status).toBe(403);
    expect(
      (
        await request(app)
          .patch(`/api/admin/users/${alice.user.id}`)
          .set('Authorization', `Bearer ${support.token}`)
          .send({ is_active: false })
      ).status
    ).toBe(403);
    expect((await request(app).get('/api/admin/audit-logs').set('Authorization', `Bearer ${support.token}`)).status).toBe(403);
    expect((await request(app).get('/api/admin/settings').set('Authorization', `Bearer ${support.token}`)).status).toBe(403);
  });

  test('Normal USER blocked from all privileged admin/support endpoints and private drafts', async () => {
    const admin = await signupAdmin(app, pool, 1);
    const user = await signupUser(app, 1);

    const draft = await request(app)
      .post('/api/events')
      .set('Authorization', `Bearer ${admin.token}`)
      .send({ name: 'Draft Only Event', capacity: 10, is_published: false });
    expect(draft.status).toBe(201);

    // USER cannot view unpublished draft event
    expect((await request(app).get(`/api/events/${draft.body.id}`).set('Authorization', `Bearer ${user.token}`)).status).toBe(404);

    // USER gets 403 on all privileged endpoints
    for (const [method, url] of [
      ['get', '/api/admin/dashboard'],
      ['get', '/api/admin/events'],
      ['get', '/api/admin/bookings'],
      ['get', '/api/admin/customers'],
      ['get', '/api/admin/users'],
      ['get', '/api/admin/analytics'],
      ['get', '/api/admin/audit-logs'],
      ['get', '/api/admin/settings'],
      ['post', '/api/events'],
    ]) {
      const r = await request(app)[method](url).set('Authorization', `Bearer ${user.token}`).send({});
      expect(r.status).toBe(403);
    }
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

    const tooSmall = await request(app)
      .patch(`/events/${event.id}`)
      .set('Authorization', `Bearer ${admin.token}`)
      .send({ capacity: 3 });
    expect(tooSmall.status).toBe(409);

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
      confirmed: 4,
      available: 2,
      balanced: true,
    });

    const delFail = await request(app)
      .delete(`/events/${event.id}`)
      .set('Authorization', `Bearer ${admin.token}`);
    expect(delFail.status).toBe(409);

    const emptyEvent = await createEvent(app, admin.token, 'Empty Workshop', 5);
    const delOk = await request(app)
      .delete(`/events/${emptyEvent.id}`)
      .set('Authorization', `Bearer ${admin.token}`);
    expect(delOk.status).toBe(200);
  });
});
