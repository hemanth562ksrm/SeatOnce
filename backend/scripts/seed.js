require('dotenv').config();
const crypto = require('crypto');
const bcrypt = require('bcrypt');
const { createPool } = require('../src/db');
const { migrate } = require('../src/migrate');

const DEMO_ORGANISER_EMAIL = 'organiser@seatonce.demo';
const DEMO_ORGANISER_NAME = 'SeatOnce Demo Organiser';

const DEMO_EVENTS = [
  { name: 'Indie Rock Night - Hyderabad', capacity: 10 },
  { name: 'Full-Stack Workshop', capacity: 5 },
  { name: 'Tirupati to Bengaluru Night Bus', capacity: 40 },
  { name: 'Last Seat Challenge', capacity: 1 },
];

async function seed(pool) {
  await migrate(pool);

  // Create or look up demo organiser with an unusable random password hash
  const unusableSecret = `!unusable-${crypto.randomBytes(32).toString('hex')}`;
  const passwordHash = await bcrypt.hash(unusableSecret, Number(process.env.BCRYPT_ROUNDS) || 10);

  const userRes = await pool.query(
    `INSERT INTO users (email, password_hash, name, role)
     VALUES ($1, $2, $3, 'ADMIN')
     ON CONFLICT (email) DO UPDATE SET name = EXCLUDED.name, role = 'ADMIN'
     RETURNING id, email, role`,
    [DEMO_ORGANISER_EMAIL, passwordHash, DEMO_ORGANISER_NAME]
  );
  const organiserId = userRes.rows[0].id;

  const existingRes = await pool.query('SELECT name FROM events');
  const existingNames = new Set(existingRes.rows.map((r) => r.name));

  let created = 0;
  let skipped = 0;

  for (const ev of DEMO_EVENTS) {
    if (existingNames.has(ev.name)) {
      console.log(`[SKIP] "${ev.name}" already exists`);
      skipped++;
      continue;
    }

    await pool.query(
      'INSERT INTO events (name, capacity, organiser_id) VALUES ($1, $2, $3)',
      [ev.name, ev.capacity, organiserId]
    );
    console.log(`[SEED] Created "${ev.name}" (capacity=${ev.capacity})`);
    created++;
  }

  console.log(`Seed complete: created=${created}, skipped=${skipped}`);
}

if (require.main === module) {
  const pool = createPool(process.env.DATABASE_URL);
  seed(pool)
    .then(() => pool.end())
    .catch(async (err) => {
      console.error('Seed failed:', err);
      await pool.end().catch(() => {});
      process.exit(1);
    });
}

module.exports = { seed, DEMO_EVENTS };
