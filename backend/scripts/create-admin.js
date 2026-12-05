require('dotenv').config();
const bcrypt = require('bcrypt');
const { z } = require('zod');
const { createPool } = require('../src/db');
const { migrate } = require('../src/migrate');

const schema = z.object({
  email: z.string().trim().toLowerCase().email(),
  password: z.string().min(8).max(128),
  name: z.string().trim().min(1).max(200),
  role: z.enum(['SUPER_ADMIN', 'ADMIN', 'ORGANIZER', 'SUPPORT_STAFF', 'USER']).default('ADMIN'),
});

async function main() {
  const email = process.argv[2] || process.env.ADMIN_EMAIL;
  const password = process.argv[3] || process.env.ADMIN_PASSWORD;
  const name = process.argv[4] || process.env.ADMIN_NAME || 'SeatOnce Admin';
  const role = process.argv[5] || process.env.ADMIN_ROLE || 'ADMIN';

  const parsed = schema.safeParse({ email, password, name, role });
  if (!parsed.success) {
    console.error('Usage: npm run create-admin -- <email> <password(min 8)> [name] [role]');
    process.exit(1);
  }

  const pool = createPool(process.env.DATABASE_URL);
  try {
    await migrate(pool);
    const rounds = Number(process.env.BCRYPT_ROUNDS) || 10;
    const hash = await bcrypt.hash(parsed.data.password, rounds);

    const res = await pool.query(
      `INSERT INTO users (email, password_hash, name, role, is_active)
       VALUES ($1, $2, $3, $4, TRUE)
       ON CONFLICT (email) DO UPDATE
         SET password_hash = EXCLUDED.password_hash,
             name = EXCLUDED.name,
             role = EXCLUDED.role,
             is_active = TRUE
       RETURNING id, email, name, role, is_active`,
      [parsed.data.email, hash, parsed.data.name, parsed.data.role]
    );
    console.log('Admin account ready:', res.rows[0]);
  } finally {
    await pool.end();
  }
}

main().catch((err) => {
  console.error('Failed to create admin:', err.message);
  process.exit(1);
});
