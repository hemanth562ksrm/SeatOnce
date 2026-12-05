require('dotenv').config();
const crypto = require('crypto');
const bcrypt = require('bcrypt');
const { createPool } = require('../src/db');
const { migrate } = require('../src/migrate');
const { generateSeatsForEvent } = require('../src/services/seatService');

const DEMO_ORGANISER_EMAIL = 'organiser@seatonce.demo';
const DEMO_ORGANISER_NAME = 'SeatOnce Demo Organiser';

function futureIso(daysAhead, hour = 18, minute = 30, durationHours = 3) {
  const start = new Date(Date.now() + daysAhead * 24 * 60 * 60 * 1000);
  start.setUTCHours(hour - 5, minute - 30, 0, 0); // approximate IST wall time cleanly
  const end = new Date(start.getTime() + durationHours * 60 * 60 * 1000);
  return {
    event_date: start.toISOString(),
    end_date: end.toISOString(),
  };
}

function buildDemoEvents() {
  return [
    {
      name: 'Sunburn Music Festival',
      category: 'Music',
      location: 'Hyderabad',
      venue: 'Gachibowli Outdoor Grounds, Hyderabad',
      capacity: 5000,
      description: 'A large electronic music festival featuring DJs and live performances. [Demo Event]',
      image_url: '/images/covers/music.svg',
      ...futureIso(14, 17, 0, 6),
      base_price_cents: 99900,
      seat_tiers: [
        { name: 'Platinum', price_cents: 349900 },
        { name: 'Gold', price_cents: 249900 },
        { name: 'Silver', price_cents: 149900 },
        { name: 'General', price_cents: 99900 },
      ],
    },
    {
      name: 'Rhythm & Beats Concert',
      category: 'Music',
      location: 'Bengaluru',
      venue: 'Palace Grounds Open Arena, Bengaluru',
      capacity: 3000,
      description: 'An energetic live music concert with popular performers. [Demo Event]',
      image_url: '/images/covers/music.svg',
      ...futureIso(18, 19, 0, 4),
      base_price_cents: 79900,
      seat_tiers: [
        { name: 'Platinum', price_cents: 299900 },
        { name: 'Gold', price_cents: 199900 },
        { name: 'Silver', price_cents: 129900 },
        { name: 'General', price_cents: 79900 },
      ],
    },
    {
      name: 'Telugu Music Night',
      category: 'Music',
      location: 'Vijayawada',
      venue: 'IGMC Stadium Lawns, Vijayawada',
      capacity: 2000,
      description: 'A live Telugu music experience with singers and a band. [Demo Event]',
      image_url: '/images/covers/music.svg',
      ...futureIso(22, 18, 30, 3.5),
      base_price_cents: 49900,
      seat_tiers: [
        { name: 'Platinum', price_cents: 199900 },
        { name: 'Gold', price_cents: 129900 },
        { name: 'Silver', price_cents: 79900 },
        { name: 'General', price_cents: 49900 },
      ],
    },
    {
      name: 'Comedy Night Live',
      category: 'Entertainment',
      location: 'Hyderabad',
      venue: 'Shilpakala Vedika Auditorium, Hyderabad',
      capacity: 1000,
      description: 'An evening of stand-up comedy and entertainment. [Demo Event]',
      image_url: '/images/covers/entertainment.svg',
      ...futureIso(10, 20, 0, 2.5),
      base_price_cents: 49900,
      seat_tiers: [
        { name: 'Platinum', price_cents: 149900 },
        { name: 'Gold', price_cents: 99900 },
        { name: 'General', price_cents: 49900 },
      ],
    },
    {
      name: 'Cricket Championship',
      category: 'Sports',
      location: 'Hyderabad',
      venue: 'Rajiv Gandhi International Stadium, Hyderabad',
      capacity: 10000,
      description: 'A thrilling cricket event for sports fans. [Demo Event]',
      image_url: '/images/covers/sports.svg',
      ...futureIso(26, 15, 0, 5),
      base_price_cents: 50000,
      seat_tiers: [
        { name: 'Platinum', price_cents: 350000 },
        { name: 'Gold', price_cents: 200000 },
        { name: 'Silver', price_cents: 100000 },
        { name: 'General', price_cents: 50000 },
        { name: 'Student', price_cents: 35000 },
      ],
    },
    {
      name: 'Football Champions Cup',
      category: 'Sports',
      location: 'Chennai',
      venue: 'Jawaharlal Nehru Stadium, Chennai',
      capacity: 4000,
      description: 'A competitive football tournament. [Demo Event]',
      image_url: '/images/covers/sports.svg',
      ...futureIso(30, 17, 30, 3),
      base_price_cents: 40000,
      seat_tiers: [
        { name: 'Platinum', price_cents: 180000 },
        { name: 'Gold', price_cents: 100000 },
        { name: 'Silver', price_cents: 60000 },
        { name: 'General', price_cents: 40000 },
      ],
    },
    {
      name: 'Badminton Open Tournament',
      category: 'Sports',
      location: 'Bengaluru',
      venue: 'Kanteerava Indoor Stadium, Bengaluru',
      capacity: 1500,
      description: 'A badminton tournament featuring talented players. [Demo Event]',
      image_url: '/images/covers/sports.svg',
      ...futureIso(34, 10, 0, 7),
      base_price_cents: 30000,
      seat_tiers: [
        { name: 'Platinum', price_cents: 120000 },
        { name: 'Gold', price_cents: 70000 },
        { name: 'General', price_cents: 30000 },
        { name: 'Student', price_cents: 20000 },
      ],
    },
    {
      name: 'AI and Machine Learning Summit',
      category: 'Technology',
      location: 'Bengaluru',
      venue: 'BIEC Convention Centre, Bengaluru',
      capacity: 1500,
      description: 'Explore artificial intelligence, machine learning and emerging technologies. [Demo Event]',
      image_url: '/images/covers/technology.svg',
      ...futureIso(16, 9, 30, 8),
      base_price_cents: 149900,
      seat_tiers: [
        { name: 'Platinum', price_cents: 499900 },
        { name: 'Gold', price_cents: 299900 },
        { name: 'General', price_cents: 149900 },
        { name: 'Student', price_cents: 79900 },
      ],
    },
    {
      name: 'Web Development Workshop',
      category: 'Education',
      location: 'Hyderabad',
      venue: 'T-Hub Phase 2 Innovation Hall, Hyderabad',
      capacity: 500,
      description: 'A practical workshop covering modern web development. [Demo Event]',
      image_url: '/images/covers/education.svg',
      ...futureIso(12, 10, 0, 6),
      base_price_cents: 49900,
      seat_tiers: [
        { name: 'Gold', price_cents: 99900 },
        { name: 'General', price_cents: 49900 },
        { name: 'Student', price_cents: 29900 },
      ],
    },
    {
      name: 'Startup Innovation Expo',
      category: 'Business',
      location: 'Visakhapatnam',
      venue: 'Andhra Pradesh MedTech Expo Hall, Visakhapatnam',
      capacity: 1200,
      description: 'An event for entrepreneurs, startups and technology innovators. [Demo Event]',
      image_url: '/images/covers/business.svg',
      ...futureIso(28, 9, 30, 7),
      base_price_cents: 69900,
      seat_tiers: [
        { name: 'Platinum', price_cents: 249900 },
        { name: 'Gold', price_cents: 149900 },
        { name: 'General', price_cents: 69900 },
        { name: 'Student', price_cents: 39900 },
      ],
    },
    {
      name: 'Cyber Security Conference',
      category: 'Technology',
      location: 'Chennai',
      venue: 'Chennai Trade Centre Hall B, Chennai',
      capacity: 1000,
      description: 'Learn about cybersecurity, ethical hacking and digital protection. [Demo Event]',
      image_url: '/images/covers/technology.svg',
      ...futureIso(38, 9, 0, 8),
      base_price_cents: 119900,
      seat_tiers: [
        { name: 'Platinum', price_cents: 349900 },
        { name: 'Gold', price_cents: 199900 },
        { name: 'General', price_cents: 119900 },
        { name: 'Student', price_cents: 59900 },
      ],
    },
    {
      name: 'Food and Culinary Festival',
      category: 'Food',
      location: 'Hyderabad',
      venue: 'Necklace Road Peoples Plaza, Hyderabad',
      capacity: 2500,
      description: 'Discover regional cuisines, street food and culinary experiences. [Demo Event]',
      image_url: '/images/covers/food.svg',
      ...futureIso(20, 12, 0, 9),
      base_price_cents: 29900,
      seat_tiers: [
        { name: 'Platinum', price_cents: 99900 },
        { name: 'Gold', price_cents: 59900 },
        { name: 'General', price_cents: 29900 },
      ],
    },
    {
      name: 'Traditional Cultural Festival',
      category: 'Culture',
      location: 'Tirupati',
      venue: 'Mahati Auditorium Grounds, Tirupati',
      capacity: 3000,
      description: 'Celebrate traditional art, music, dance and culture. [Demo Event]',
      image_url: '/images/covers/culture.svg',
      ...futureIso(42, 17, 0, 4),
      base_price_cents: 25000,
      seat_tiers: [
        { name: 'Platinum', price_cents: 100000 },
        { name: 'Gold', price_cents: 60000 },
        { name: 'General', price_cents: 25000 },
      ],
    },
    {
      name: 'Modern Art Exhibition',
      category: 'Art',
      location: 'Bengaluru',
      venue: 'National Gallery Wing, Bengaluru',
      capacity: 1000,
      description: 'Explore contemporary artwork and creative exhibitions. [Demo Event]',
      image_url: '/images/covers/art.svg',
      ...futureIso(24, 11, 0, 7),
      base_price_cents: 35000,
      seat_tiers: [
        { name: 'Platinum', price_cents: 95000 },
        { name: 'General', price_cents: 35000 },
        { name: 'Student', price_cents: 20000 },
      ],
    },
    {
      name: 'College Fest 2027',
      category: 'Education',
      location: 'Kadapa',
      venue: 'YSR University Main Amphitheatre, Kadapa',
      capacity: 2000,
      description: 'A student festival featuring technical competitions, cultural events and entertainment. [Demo Event]',
      image_url: '/images/covers/college.svg',
      event_date: '2027-02-14T10:00:00+05:30',
      end_date: '2027-02-14T21:00:00+05:30',
      base_price_cents: 19900,
      seat_tiers: [
        { name: 'Gold', price_cents: 49900 },
        { name: 'General', price_cents: 29900 },
        { name: 'Student', price_cents: 19900 },
      ],
    },
  ];
}

const DEMO_EVENTS = buildDemoEvents();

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

  const existingRes = await pool.query(
    'SELECT id, name, category, description, venue, image_url, event_date, end_date, location FROM events'
  );
  const existingByName = new Map(existingRes.rows.map((r) => [r.name, r]));

  let created = 0;
  let skipped = 0;
  const eventsToSeed = buildDemoEvents();

  for (const ev of eventsToSeed) {
    const existing = existingByName.get(ev.name);
    if (existing) {
      await pool.query(
        `UPDATE events
         SET category = COALESCE(NULLIF(category, 'General'), $2),
             description = COALESCE(description, $3),
             venue = COALESCE(venue, $4),
             image_url = COALESCE(image_url, $5),
             event_date = COALESCE(event_date, $6),
             end_date = COALESCE(end_date, $7),
             location = COALESCE(location, $8),
             is_demo = TRUE
         WHERE id = $1`,
        [
          existing.id,
          ev.category,
          ev.description,
          ev.venue,
          ev.image_url,
          ev.event_date,
          ev.end_date,
          ev.location,
        ]
      );
      await generateSeatsForEvent(pool, existing.id, ev.capacity, {
        seatTiers: ev.seat_tiers,
        basePriceCents: ev.base_price_cents,
      });
      console.log(`[SKIP] "${ev.name}" already exists`);
      skipped++;
      continue;
    }

    const inserted = await pool.query(
      `INSERT INTO events (
         name, capacity, organiser_id, category, description, venue,
         image_url, event_date, end_date, location, is_demo, is_published, base_price_cents
       )
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, TRUE, TRUE, $11)
       RETURNING id`,
      [
        ev.name,
        ev.capacity,
        organiserId,
        ev.category,
        ev.description,
        ev.venue,
        ev.image_url,
        ev.event_date,
        ev.end_date,
        ev.location,
        ev.base_price_cents,
      ]
    );
    await generateSeatsForEvent(pool, inserted.rows[0].id, ev.capacity, {
      seatTiers: ev.seat_tiers,
      basePriceCents: ev.base_price_cents,
    });
    console.log(`[SEED] Created "${ev.name}" (capacity=${ev.capacity}, category=${ev.category})`);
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

module.exports = { seed, DEMO_EVENTS, buildDemoEvents };
