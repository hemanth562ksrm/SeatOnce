const request = require('supertest');
const { createTestPool, buildTestApp } = require('./helpers/dbHelper');

describe('Static frontend delivery', () => {
  let pool;
  let app;

  beforeAll(() => {
    pool = createTestPool(5);
    ({ app } = buildTestApp(pool));
  });

  afterAll(async () => {
    await pool.end();
  });

  test('Express serves all multi-page HTML files and .html extensionless routes without JWT', async () => {
    const pages = [
      ['/', 'Book limited-capacity seats'],
      ['/index.html', 'Book limited-capacity seats'],
      ['/login', 'Log in'],
      ['/login.html', 'Log in'],
      ['/signup', 'Create account'],
      ['/signup.html', 'Create account'],
      ['/forgot-password', 'Forgot Password'],
      ['/forgot-password.html', 'Forgot Password'],
      ['/reset-password', 'Reset Password'],
      ['/reset-password.html', 'Reset Password'],
      ['/events.html', 'Events'],
      ['/dashboard', 'User Dashboard'],
      ['/dashboard.html', 'User Dashboard'],
      ['/calendar', 'Event Calendar'],
      ['/calendar.html', 'Event Calendar'],
      ['/event?id=123', 'Choose your seats'],
      ['/event.html', 'Choose your seats'],
      ['/create-event', 'Create event'],
      ['/create-event.html', 'Create event'],
      ['/my-bookings', 'My bookings'],
      ['/my-bookings.html', 'My bookings'],
      ['/admin', 'Admin dashboard'],
      ['/admin.html', 'Admin dashboard'],
      ['/admin/dashboard', 'Admin dashboard'],
      ['/admin/dashboard.html', 'Admin dashboard'],
    ];

    for (const [route, expectedText] of pages) {
      const res = await request(app).get(route);
      expect(res.status).toBe(200);
      expect(res.text).toContain(expectedText);
    }

    const signupRes = await request(app).get('/signup.html');
    expect(signupRes.status).toBe(200);
    expect(signupRes.text).not.toMatch(/name=["']?role["']?/i);
    expect(signupRes.text).not.toMatch(/<select[^>]*role/i);

    // Browser navigation to /events with Accept: text/html serves events.html
    const browserEvents = await request(app).get('/events').set('Accept', 'text/html');
    expect(browserEvents.status).toBe(200);
    expect(browserEvents.text).toContain('Events');

    // API call to /events without text/html still enforces JWT (401)
    const apiEvents = await request(app).get('/events');
    expect(apiEvents.status).toBe(401);
  });

  test('Express serves CSS and JS ES modules without JWT', async () => {
    const css = await request(app).get('/css/styles.css');
    expect(css.status).toBe(200);
    expect(css.text).toContain('--primary');

    const fallbackImg = await request(app).get('/images/event-fallback.svg');
    expect(fallbackImg.status).toBe(200);
    expect(fallbackImg.headers['content-type']).toContain('image/svg+xml');
    expect(fallbackImg.body.toString('utf8')).toContain('SeatOnce Event');

    for (const script of [
      '/js/api.js',
      '/js/auth.js',
      '/js/ui.js',
      '/js/charts.js',
      '/js/calendar.js',
      '/js/countdown.js',
      '/js/index.js',
      '/js/login.js',
      '/js/forgot-password.js',
      '/js/reset-password.js',
      '/js/signup.js',
      '/js/events.js',
      '/js/event.js',
      '/js/create-event.js',
      '/js/my-bookings.js',
      '/js/admin.js',
    ]) {
      const res = await request(app).get(script);
      expect(res.status).toBe(200);
    }
  });

  test('Unknown non-API GET returns frontend/404.html with status 404', async () => {
    const res = await request(app).get('/does-not-exist');
    expect(res.status).toBe(404);
    expect(res.text).toContain('Page not found');
    expect(res.text).toContain('/events.html');

    const postRes = await request(app).post('/does-not-exist');
    expect(postRes.status).toBe(404);
    expect(postRes.body.code).toBe('NOT_FOUND');
  });
});
