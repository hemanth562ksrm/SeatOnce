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

  test('Express serves index.html, app.js, and styles.css without JWT', async () => {
    const html = await request(app).get('/');
    expect(html.status).toBe(200);
    expect(html.text).toContain('SeatOnce');

    const js = await request(app).get('/app.js');
    expect(js.status).toBe(200);
    expect(js.text).toContain('Idempotency-Key');

    const css = await request(app).get('/styles.css');
    expect(css.status).toBe(200);
  });
});
