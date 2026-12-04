require('dotenv').config();
const crypto = require('crypto');
const bcrypt = require('bcrypt');
const { createPool } = require('../src/db');
const { migrate } = require('../src/migrate');
const { generateSeatsForEvent } = require('../src/services/seatService');

const DEMO_ORGANISER_EMAIL = 'organiser@seatonce.demo';
const DEMO_ORGANISER_NAME = 'SeatOnce Demo Organiser';

const DEMO_EVENTS = [
  {
    name: 'Indie Rock Night - Hyderabad',
    capacity: 10,
    event_date: '2026-12-18T19:30:00+05:30',
    location: 'Shilpakala Vedika, Hyderabad',
    image_url: 'https://images.unsplash.com/photo-1501281668745-f7f57925c3b4?auto=format&fit=crop&w=900&q=80',
  },
  {
    name: 'Full-Stack Workshop',
    capacity: 5,
    event_date: '2026-12-20T10:00:00+05:30',
    location: 'T-Hub Phase 2, HITEC City',
    image_url: 'https://images.unsplash.com/photo-1517245386807-bb43f82c33c4?auto=format&fit=crop&w=900&q=80',
  },
  {
    name: 'Tirupati to Bengaluru Night Bus',
    capacity: 40,
    event_date: '2026-12-22T22:15:00+05:30',
    location: 'Tirupati Central Bus Stand',
    image_url: 'https://images.unsplash.com/photo-1544620347-c4fd4a3d5957?auto=format&fit=crop&w=900&q=80',
  },
  {
    name: 'Last Seat Challenge',
    capacity: 1,
    event_date: '2026-12-24T18:00:00+05:30',
    location: 'SeatOnce Live Stage',
    image_url: 'https://images.unsplash.com/photo-1492684223066-81342ee5ff30?auto=format&fit=crop&w=900&q=80',
  },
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

  const existingRes = await pool.query('SELECT id, name, image_url, event_date, location FROM events');
  const existingByName = new Map(existingRes.rows.map((r) => [r.name, r]));

  let created = 0;
  let skipped = 0;

  for (const ev of DEMO_EVENTS) {
    const existing = existingByName.get(ev.name);
    if (existing) {
      if (!existing.image_url || !existing.event_date || !existing.location) {
        await pool.query(
          `UPDATE events
           SET image_url = COALESCE(image_url, $2),
               event_date = COALESCE(event_date, $3),
               location = COALESCE(location, $4)
           WHERE id = $1`,
          [existing.id, ev.image_url, ev.event_date, ev.location]
        );
      }
      await generateSeatsForEvent(pool, existing.id, ev.capacity);
      console.log(`[SKIP] "${ev.name}" already exists`);
      skipped++;
      continue;
    }

    const inserted = await pool.query(
      `INSERT INTO events (name, capacity, organiser_id, image_url, event_date, location)
       VALUES ($1, $2, $3, $4, $5, $6)
       RETURNING id`,
      [ev.name, ev.capacity, organiserId, ev.image_url, ev.event_date, ev.location]
    );
    await generateSeatsForEvent(pool, inserted.rows[0].id, ev.capacity);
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
