const { createPool } = require('../src/db');
const { createTestPool, resetDb } = require('./helpers/dbHelper');
const { migrate } = require('../src/migrate');

describe('Schema and migrations', () => {
  let pool;

  beforeAll(async () => {
    pool = createTestPool(10);
  });

  afterAll(async () => {
    await pool.end();
  });

  beforeEach(async () => {
    await resetDb(pool);
  });

  test('migrate is idempotent and records schema_migrations', async () => {
    await migrate(pool);
    await migrate(pool);

    const res = await pool.query('SELECT version FROM schema_migrations ORDER BY version');
    expect(res.rows.map((r) => r.version)).toEqual(
      expect.arrayContaining([
        '001_initial_schema.sql',
        '002_add_user_roles.sql',
        '003_add_event_metadata.sql',
        '004_add_theatre_seats.sql',
        '005_platform_upgrade.sql',
        '006_five_role_rbac.sql',
        '007_password_reset.sql',
      ])
    );
  });

  test('required tables and indexes exist', async () => {
    const tables = await pool.query(`
      SELECT tablename
      FROM pg_tables
      WHERE schemaname = 'public'
    `);
    const names = tables.rows.map((r) => r.tablename);
    expect(names).toEqual(
      expect.arrayContaining([
        'users',
        'events',
        'seat_categories',
        'seats',
        'reservations',
        'reservation_seats',
        'idempotency_keys',
        'notifications',
        'audit_logs',
        'platform_settings',
        'support_tickets',
        'schema_migrations',
      ])
    );

    const indexes = await pool.query(`
      SELECT indexname
      FROM pg_indexes
      WHERE schemaname = 'public' AND tablename = 'reservations'
    `);
    const idxNames = indexes.rows.map((r) => r.indexname);
    expect(idxNames).toEqual(
      expect.arrayContaining(['idx_reservations_event_status_expires', 'idx_reservations_user_id'])
    );
  });

  test('DB constraints enforce lower-case email, positive capacity, positive seats, valid status', async () => {
    await expect(
      pool.query(
        "INSERT INTO users (email, password_hash, name) VALUES ('Upper@Example.com', 'hash', 'Alice')"
      )
    ).rejects.toThrow();

    await expect(
      pool.query(
        "INSERT INTO users (email, password_hash, name, role) VALUES ('badrole@example.com', 'hash', 'Bad', 'SUPERADMIN')"
      )
    ).rejects.toThrow();

    const uRes = await pool.query(
      "INSERT INTO users (email, password_hash, name) VALUES ('alice@example.com', 'hash', 'Alice') RETURNING id"
    );
    const userId = uRes.rows[0].id;

    await expect(
      pool.query('INSERT INTO events (name, capacity, organiser_id) VALUES ($1, $2, $3)', [
        'Bad Event',
        0,
        userId,
      ])
    ).rejects.toThrow();

    const eRes = await pool.query(
      'INSERT INTO events (name, capacity, organiser_id) VALUES ($1, $2, $3) RETURNING id',
      ['Good Event', 5, userId]
    );
    const eventId = eRes.rows[0].id;

    await expect(
      pool.query(
        `INSERT INTO reservations (event_id, user_id, seats, status, expires_at)
         VALUES ($1, $2, 0, 'held', clock_timestamp() + interval '60 seconds')`,
        [eventId, userId]
      )
    ).rejects.toThrow();

    await expect(
      pool.query(
        `INSERT INTO reservations (event_id, user_id, seats, status, expires_at)
         VALUES ($1, $2, 1, 'unknown', clock_timestamp() + interval '60 seconds')`,
        [eventId, userId]
      )
    ).rejects.toThrow();
  });

  test('fresh empty PostgreSQL database runs all 001..007 migrations cleanly and idempotently', async () => {
    const adminUrl = new URL(process.env.TEST_DATABASE_URL);
    const freshDbName = `seatonce_fresh_${Date.now()}`;
    const adminTargetUrl = new URL(adminUrl.toString());
    adminTargetUrl.pathname = '/postgres';

    const maintenancePool = createPool(adminTargetUrl.toString(), 2);
    let freshPool = null;
    try {
      await maintenancePool.query(`CREATE DATABASE ${freshDbName}`);
      const freshUrl = new URL(adminUrl.toString());
      freshUrl.pathname = `/${freshDbName}`;
      freshPool = createPool(freshUrl.toString(), 5);

      await migrate(freshPool);
      await migrate(freshPool);

      const migRes = await freshPool.query('SELECT version FROM schema_migrations ORDER BY version');
      expect(migRes.rows.map((r) => r.version)).toEqual([
        '001_initial_schema.sql',
        '002_add_user_roles.sql',
        '003_add_event_metadata.sql',
        '004_add_theatre_seats.sql',
        '005_platform_upgrade.sql',
        '006_five_role_rbac.sql',
        '007_password_reset.sql',
      ]);

      const tablesRes = await freshPool.query(
        "SELECT tablename FROM pg_tables WHERE schemaname = 'public' ORDER BY tablename"
      );
      expect(tablesRes.rows.map((r) => r.tablename)).toEqual(
        expect.arrayContaining([
          'users',
          'events',
          'seat_categories',
          'seats',
          'reservations',
          'reservation_seats',
          'idempotency_keys',
          'notifications',
          'audit_logs',
          'platform_settings',
          'support_tickets',
          'schema_migrations',
        ])
      );
    } finally {
      if (freshPool) await freshPool.end();
      await maintenancePool.query(
        `SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE datname = $1 AND pid <> pg_backend_pid()`,
        [freshDbName]
      );
      await maintenancePool.query(`DROP DATABASE IF EXISTS ${freshDbName}`);
      await maintenancePool.end();
    }
  });
});
