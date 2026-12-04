require('dotenv').config();
const assert = require('assert');
const crypto = require('crypto');

const argUrl = process.argv[2] || process.env.BASE_URL || '';
const DEFAULT_LOCAL_URL = `http://127.0.0.1:${process.env.PORT || 3000}`;

const createdEvents = []; // { id, adminToken }
const results = [];

function record(name, status, detail) {
  results.push({ name, status, detail });
  console.log(`[${status}] ${name}${detail ? ` — ${detail}` : ''}`);
}

function isLocalUrl(urlStr) {
  try {
    const u = new URL(urlStr);
    return u.hostname === 'localhost' || u.hostname === '127.0.0.1' || u.hostname === '::1';
  } catch {
    return false;
  }
}

async function jsonFetch(url, options = {}) {
  const res = await fetch(url, options);
  const body = await res.json().catch(() => ({}));
  return { status: res.status, body };
}

async function signupFresh(baseUrl, tag) {
  const email = `verify-${tag}-${Date.now()}-${crypto.randomUUID().slice(0, 8)}@example.com`;
  const password = 'VerifyPassword123!';
  const res = await jsonFetch(`${baseUrl}/auth/signup`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ name: `Verify ${tag}`, email, password }),
  });
  assert.strictEqual(res.status, 201, `Expected 201 on signup, got ${res.status}: ${JSON.stringify(res.body)}`);
  return { token: res.body.token, user: res.body.user, email, password };
}

async function getAdminAccount(baseUrl, tag, inviteCode, dbPool = null) {
  if (inviteCode) {
    const email = `verify-admin-${tag}-${Date.now()}-${crypto.randomUUID().slice(0, 8)}@example.com`;
    const password = 'VerifyAdminPassword123!';
    const res = await jsonFetch(`${baseUrl}/auth/admin/signup`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: `Admin ${tag}`, email, password, inviteCode }),
    });
    assert.strictEqual(res.status, 201, `Expected 201 on admin signup, got ${res.status}`);
    return { token: res.body.token, user: res.body.user, email, password };
  }

  if (dbPool) {
    const user = await signupFresh(baseUrl, `adm-${tag}`);
    await dbPool.query("UPDATE users SET role = 'ADMIN' WHERE id = $1", [user.user.id]);
    const login = await jsonFetch(`${baseUrl}/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: user.email, password: user.password }),
    });
    assert.strictEqual(login.status, 200);
    return { token: login.body.token, user: login.body.user, email: user.email, password: user.password };
  }

  if (process.env.ADMIN_EMAIL && process.env.ADMIN_PASSWORD) {
    const login = await jsonFetch(`${baseUrl}/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: process.env.ADMIN_EMAIL, password: process.env.ADMIN_PASSWORD }),
    });
    assert.strictEqual(login.status, 200, `Admin login failed: ${login.status}`);
    return { token: login.body.token, user: login.body.user };
  }

  throw new Error('Admin credentials unavailable (set ADMIN_INVITE_CODE, ADMIN_EMAIL/ADMIN_PASSWORD, or DATABASE_URL)');
}

async function createEvent(baseUrl, adminToken, name, capacity) {
  const res = await jsonFetch(`${baseUrl}/events`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${adminToken}` },
    body: JSON.stringify({ name, capacity }),
  });
  assert.strictEqual(res.status, 201, `Expected 201 on createEvent, got ${res.status}: ${JSON.stringify(res.body)}`);
  if (baseUrl === activeBaseUrl) {
    createdEvents.push({ id: res.body.id, adminToken });
  }
  return res.body;
}

function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

let ephemeralSeq = 0;

async function startEphemeralServer({ holdTtlSeconds = 120, withSweeper = true, inviteCode = 'verify-invite-code' } = {}) {
  const seq = ++ephemeralSeq;
  const pgPort = 54341 + seq;
  const pgTag = `verify-${process.pid}-${seq}`;
  const { loadConfig } = require('../src/config');
  const { createPool } = require('../src/db');
  const { migrate } = require('../src/migrate');
  const { createApp } = require('../src/app');
  const { startSweeper } = require('../src/services/sweeper');

  let embeddedPg = null;
  let dbUrl = process.env.DATABASE_URL || process.env.TEST_DATABASE_URL;

  if (!dbUrl) {
    const path = require('path');
    const fs = require('fs');
    const { default: EmbeddedPostgres } = await import('embedded-postgres');
    const dataDir = path.join(__dirname, '..', '.embedded-pg', pgTag);
    fs.rmSync(dataDir, { recursive: true, force: true });
    embeddedPg = new EmbeddedPostgres({
      databaseDir: dataDir,
      user: 'postgres',
      password: 'password',
      port: pgPort,
      persistent: false,
      onLog: () => {},
      onError: () => {},
    });
    await embeddedPg.initialise();
    await embeddedPg.start();
    await embeddedPg.createDatabase('seatonce_verify');
    dbUrl = `postgres://postgres:password@127.0.0.1:${pgPort}/seatonce_verify`;
  }

  const config = loadConfig({
    ...process.env,
    DATABASE_URL: dbUrl,
    JWT_SECRET: process.env.JWT_SECRET || 'verify-secret-key-at-least-32-chars',
    HOLD_TTL_SECONDS: String(holdTtlSeconds),
    BCRYPT_ROUNDS: process.env.BCRYPT_ROUNDS || '4',
    PG_POOL_MAX: process.env.PG_POOL_MAX || '30',
    ADMIN_INVITE_CODE: inviteCode,
  });

  const pool = createPool(config.databaseUrl, config.pgPoolMax);
  await migrate(pool);
  const app = createApp({ pool, config });
  const sweeper = withSweeper ? startSweeper(pool, config.sweeperIntervalMs) : null;

  const server = await new Promise((resolve) => {
    const s = app.listen(0, '127.0.0.1', () => resolve(s));
  });
  const addr = server.address();
  const url = `http://127.0.0.1:${addr.port}`;

  return {
    url,
    pool,
    inviteCode,
    async stop() {
      if (sweeper) sweeper.stop();
      if (typeof server.closeIdleConnections === 'function') server.closeIdleConnections();
      await new Promise((r) => server.close(r));
      await pool.end();
      if (embeddedPg) {
        if (process.platform === 'win32') {
          const path = require('path');
          const fs = require('fs');
          const { execFileSync } = require('child_process');
          const dataDir = path.join(__dirname, '..', '.embedded-pg', pgTag);
          const pgCtl = path.join(__dirname, '..', 'node_modules', '@embedded-postgres', 'windows-x64', 'native', 'bin', 'pg_ctl.exe');
          try { execFileSync(pgCtl, ['-D', dataDir, 'stop', '-m', 'immediate'], { stdio: 'ignore', timeout: 5000 }); } catch {}
          embeddedPg.process = undefined;
          fs.rmSync(dataDir, { recursive: true, force: true });
        } else {
          await embeddedPg.stop();
        }
      }
    },
  };
}

let activeBaseUrl = '';

async function runCheck1(baseUrl, admin) {
  const users = await Promise.all(
    Array.from({ length: 100 }, (_, i) => signupFresh(baseUrl, `c1-${i}`))
  );
  const ev = await createEvent(baseUrl, admin.token, `Verify Cap1 ${Date.now()}`, 1);

  const holds = await Promise.all(
    users.map((u) =>
      jsonFetch(`${baseUrl}/events/${ev.id}/hold`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${u.token}` },
        body: JSON.stringify({ seats: 1 }),
      })
    )
  );

  const ok = holds.filter((r) => r.status === 201);
  const conflict = holds.filter((r) => r.status === 409);
  assert.strictEqual(ok.length, 1, `Expected 1 success, got ${ok.length}`);
  assert.strictEqual(conflict.length, 99, `Expected 99 x 409, got ${conflict.length}`);
  record('1. Oversell (cap=1, 100 concurrent users)', 'PASS', '1 created (201), 99 rejected (409)');
}

async function runCheck2(baseUrl, admin) {
  const users = await Promise.all(
    Array.from({ length: 60 }, (_, i) => signupFresh(baseUrl, `c10-${i}`))
  );
  const ev = await createEvent(baseUrl, admin.token, `Verify Cap10 ${Date.now()}`, 10);

  const holds = await Promise.all(
    users.map((u, idx) =>
      jsonFetch(`${baseUrl}/events/${ev.id}/hold`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${u.token}` },
        body: JSON.stringify({ seats: (idx % 3) + 1 }),
      })
    )
  );

  const ok = holds.filter((r) => r.status === 201);
  const totalSeats = ok.reduce((sum, r) => sum + r.body.seats, 0);
  const nonOkNon409 = holds.filter((r) => r.status !== 201 && r.status !== 409);
  assert.strictEqual(nonOkNon409.length, 0, `Unexpected statuses: ${JSON.stringify(nonOkNon409)}`);
  assert.ok(totalSeats <= 10 && totalSeats > 0, `Total seats held out of bounds: ${totalSeats}`);
  record('2. Oversell (cap=10, 60 mixed 1-3 seat holds)', 'PASS', `${totalSeats}/10 seats held across ${ok.length} holds`);
}

async function runCheck3(baseUrl, admin) {
  const u = await signupFresh(baseUrl, 'idem');
  const ev = await createEvent(baseUrl, admin.token, `Verify Idempotency ${Date.now()}`, 5);
  const authH = { 'Content-Type': 'application/json', Authorization: `Bearer ${u.token}` };

  const h1 = await jsonFetch(`${baseUrl}/events/${ev.id}/hold`, {
    method: 'POST',
    headers: authH,
    body: JSON.stringify({ seats: 2 }),
  });
  const h2 = await jsonFetch(`${baseUrl}/events/${ev.id}/hold`, {
    method: 'POST',
    headers: authH,
    body: JSON.stringify({ seats: 1 }),
  });
  assert.strictEqual(h1.status, 201);
  assert.strictEqual(h2.status, 201);

  const missing = await jsonFetch(`${baseUrl}/holds/${h1.body.id}/confirm`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${u.token}` },
  });
  assert.strictEqual(missing.status, 400, `Expected 400 for missing key, got ${missing.status}`);

  const key = `verify-idem-${crypto.randomUUID()}`;
  const parallel = await Promise.all(
    Array.from({ length: 20 }, () =>
      jsonFetch(`${baseUrl}/holds/${h1.body.id}/confirm`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${u.token}`, 'Idempotency-Key': key },
      })
    )
  );
  for (const r of parallel) {
    assert.strictEqual(r.status, 200, `Expected 200 on parallel confirm, got ${r.status}`);
    assert.deepStrictEqual(r.body, parallel[0].body, 'Parallel confirm responses must match');
  }

  const reuse = await jsonFetch(`${baseUrl}/holds/${h2.body.id}/confirm`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${u.token}`, 'Idempotency-Key': key },
  });
  assert.strictEqual(reuse.status, 422, `Expected 422 on key reuse for different hold, got ${reuse.status}`);

  const evDetail = await jsonFetch(`${baseUrl}/events/${ev.id}`, {
    headers: { Authorization: `Bearer ${u.token}` },
  });
  assert.strictEqual(evDetail.body.confirmed, 2);
  assert.strictEqual(evDetail.body.active_holds, 1);

  record('3. Idempotency (20 parallel confirms, 422 reuse, 400 missing)', 'PASS', 'All 20 responses identical, reuse=422, missing=400');
}

async function runCheck4(baseUrl, admin) {
  const userA = await signupFresh(baseUrl, 'authA');
  const userB = await signupFresh(baseUrl, 'authB');
  const ev = await createEvent(baseUrl, admin.token, `Verify Auth ${Date.now()}`, 5);

  // Also assert normal USER cannot call admin endpoints (403)
  const userCreate = await jsonFetch(`${baseUrl}/events`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${userA.token}` },
    body: JSON.stringify({ name: 'Unauthorized Event', capacity: 5 }),
  });
  assert.strictEqual(userCreate.status, 403, `Expected 403 for USER POST /events, got ${userCreate.status}`);

  const userAdminList = await jsonFetch(`${baseUrl}/admin/events`, {
    headers: { Authorization: `Bearer ${userA.token}` },
  });
  assert.strictEqual(userAdminList.status, 403, `Expected 403 for USER GET /admin/events, got ${userAdminList.status}`);

  const holdA = await jsonFetch(`${baseUrl}/events/${ev.id}/hold`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${userA.token}` },
    body: JSON.stringify({ seats: 2 }),
  });
  assert.strictEqual(holdA.status, 201);

  const bConfirm = await jsonFetch(`${baseUrl}/holds/${holdA.body.id}/confirm`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${userB.token}`, 'Idempotency-Key': crypto.randomUUID() },
  });
  assert.ok([403, 404].includes(bConfirm.status), `Expected 403/404, got ${bConfirm.status}`);

  const bCancelHold = await jsonFetch(`${baseUrl}/reservations/${holdA.body.id}/cancel`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${userB.token}` },
  });
  assert.ok([403, 404].includes(bCancelHold.status), `Expected 403/404, got ${bCancelHold.status}`);

  const aConfirm = await jsonFetch(`${baseUrl}/holds/${holdA.body.id}/confirm`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${userA.token}`, 'Idempotency-Key': crypto.randomUUID() },
  });
  assert.strictEqual(aConfirm.status, 200);

  const bCancelBooking = await jsonFetch(`${baseUrl}/reservations/${holdA.body.id}/cancel`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${userB.token}` },
  });
  assert.ok([403, 404].includes(bCancelBooking.status), `Expected 403/404, got ${bCancelBooking.status}`);

  const aMine = await jsonFetch(`${baseUrl}/me/reservations`, {
    headers: { Authorization: `Bearer ${userA.token}` },
  });
  const bMine = await jsonFetch(`${baseUrl}/me/reservations`, {
    headers: { Authorization: `Bearer ${userB.token}` },
  });
  assert.strictEqual(aMine.body.reservations.length, 1);
  assert.strictEqual(aMine.body.reservations[0].status, 'confirmed');
  assert.strictEqual(
    bMine.body.reservations.some((r) => r.id === holdA.body.id),
    false,
    "User B's bookings must never contain User A's reservation"
  );

  record('4. Authorisation (RBAC + cross-user confirm/cancel/list)', 'PASS', 'USER admin calls=403, cross-user=404, A intact, B isolated');
}

async function runCheck5(baseUrl, admin) {
  const probeUser = await signupFresh(baseUrl, 'ttlprobe');
  const probeEv = await createEvent(baseUrl, admin.token, `Verify TTL Probe ${Date.now()}`, 1);
  const probeHold = await jsonFetch(`${baseUrl}/events/${probeEv.id}/hold`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${probeUser.token}` },
    body: JSON.stringify({ seats: 1 }),
  });
  assert.strictEqual(probeHold.status, 201);

  let targetUrl = baseUrl;
  let targetAdmin = admin;
  let tempServer = null;

  if (probeHold.body.ttl_seconds > 3) {
    if (!isLocalUrl(baseUrl)) {
      record(
        '5. Expiry (lazy expiry without sweeper)',
        'SKIP',
        `Remote TTL is ${probeHold.body.ttl_seconds}s and cannot be overridden remotely`
      );
      return;
    }
    await jsonFetch(`${baseUrl}/reservations/${probeHold.body.id}/cancel`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${probeUser.token}` },
    });

    tempServer = await startEphemeralServer({ holdTtlSeconds: 0.5, withSweeper: false });
    targetUrl = tempServer.url;
    targetAdmin = await getAdminAccount(targetUrl, 'exp', tempServer.inviteCode, tempServer.pool);
  }

  try {
    const u1 = await signupFresh(targetUrl, 'exp1');
    const u2 = await signupFresh(targetUrl, 'exp2');
    const ev = await createEvent(targetUrl, targetAdmin.token, `Verify Expiry ${Date.now()}`, 2);

    const h1 = await jsonFetch(`${targetUrl}/events/${ev.id}/hold`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${u1.token}` },
      body: JSON.stringify({ seats: 2 }),
    });
    assert.strictEqual(h1.status, 201);

    const waitMs = Math.ceil(h1.body.ttl_seconds * 1000) + 200;
    await sleep(waitMs);

    const h2 = await jsonFetch(`${targetUrl}/events/${ev.id}/hold`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${u2.token}` },
      body: JSON.stringify({ seats: 2 }),
    });
    assert.strictEqual(h2.status, 201, `Expected second user to hold expired seats, got ${h2.status}`);

    const lateConfirm = await jsonFetch(`${targetUrl}/holds/${h1.body.id}/confirm`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${u1.token}`, 'Idempotency-Key': crypto.randomUUID() },
    });
    assert.strictEqual(lateConfirm.status, 410, `Expected 410 on expired hold confirm, got ${lateConfirm.status}`);

    const rec = await jsonFetch(`${targetUrl}/events/${ev.id}/reconcile`, {
      headers: { Authorization: `Bearer ${targetAdmin.token}` },
    });
    assert.strictEqual(rec.status, 200);
    assert.strictEqual(rec.body.balanced, true);

    record(
      '5. Expiry (no sweeper, short TTL)',
      'PASS',
      `Expired after ${h1.body.ttl_seconds}s: second user re-held seats, expired confirm=410`
    );
  } finally {
    if (tempServer) await tempServer.stop();
  }
}

async function runCheck6(baseUrl, admin) {
  const u1 = await signupFresh(baseUrl, 'dc1');
  const u2 = await signupFresh(baseUrl, 'dc2');
  const ev = await createEvent(baseUrl, admin.token, `Verify Double Cancel ${Date.now()}`, 5);

  const h1 = await jsonFetch(`${baseUrl}/events/${ev.id}/hold`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${u1.token}` },
    body: JSON.stringify({ seats: 3 }),
  });
  const h2 = await jsonFetch(`${baseUrl}/events/${ev.id}/hold`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${u2.token}` },
    body: JSON.stringify({ seats: 2 }),
  });
  assert.strictEqual(h1.status, 201);
  assert.strictEqual(h2.status, 201);

  const conf = await jsonFetch(`${baseUrl}/holds/${h1.body.id}/confirm`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${u1.token}`, 'Idempotency-Key': crypto.randomUUID() },
  });
  assert.strictEqual(conf.status, 200);

  const c1 = await jsonFetch(`${baseUrl}/reservations/${h1.body.id}/cancel`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${u1.token}` },
  });
  const c2 = await jsonFetch(`${baseUrl}/reservations/${h1.body.id}/cancel`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${u1.token}` },
  });
  assert.strictEqual(c1.status, 200);
  assert.strictEqual(c2.status, 200);

  const rec = await jsonFetch(`${baseUrl}/events/${ev.id}/reconcile`, {
    headers: { Authorization: `Bearer ${admin.token}` },
  });
  assert.strictEqual(rec.body.confirmed, 0);
  assert.strictEqual(rec.body.active_holds, 2);
  assert.strictEqual(rec.body.available, 3);
  assert.strictEqual(rec.body.balanced, true);

  record('6. Double cancel frees seats only once', 'PASS', 'Available=3 (capacity 5 - active_holds 2)');
}

async function runCheck7(baseUrl) {
  for (const { id, adminToken } of createdEvents) {
    const [detail, rec] = await Promise.all([
      jsonFetch(`${baseUrl}/events/${id}`, { headers: { Authorization: `Bearer ${adminToken}` } }),
      jsonFetch(`${baseUrl}/events/${id}/reconcile`, { headers: { Authorization: `Bearer ${adminToken}` } }),
    ]);
    assert.strictEqual(detail.status, 200);
    assert.strictEqual(rec.status, 200);
    assert.strictEqual(rec.body.balanced, true, `Event ${id} unbalanced`);
    assert.strictEqual(
      rec.body.available,
      rec.body.capacity - rec.body.active_holds - rec.body.confirmed
    );
    assert.strictEqual(detail.body.available, rec.body.available);
    assert.strictEqual(detail.body.active_holds, rec.body.active_holds);
    assert.strictEqual(detail.body.confirmed, rec.body.confirmed);
  }
  record(
    '7. Reconciliation across all created events',
    'PASS',
    `${createdEvents.length} events checked; /events/:id matches /reconcile and balanced=true`
  );
}

async function main() {
  let ownedServer = null;
  let localPool = null;
  let inviteCode = process.env.ADMIN_INVITE_CODE || '';
  let baseUrl = (argUrl || DEFAULT_LOCAL_URL).replace(/\/+$/, '');

  if (!argUrl) {
    try {
      const h = await jsonFetch(`${baseUrl}/health`);
      if (h.status !== 200) throw new Error('not healthy');
    } catch {
      ownedServer = await startEphemeralServer({ holdTtlSeconds: 120, withSweeper: true });
      baseUrl = ownedServer.url;
      inviteCode = ownedServer.inviteCode;
      localPool = ownedServer.pool;
      console.log(`Started ephemeral verification server at ${baseUrl}`);
    }
  } else {
    const h = await jsonFetch(`${baseUrl}/health`);
    if (h.status !== 200) {
      throw new Error(`Target health check failed at ${baseUrl}/health (status ${h.status})`);
    }
  }

  if (!localPool && isLocalUrl(baseUrl) && process.env.DATABASE_URL) {
    const { createPool } = require('../src/db');
    localPool = createPool(process.env.DATABASE_URL, 2);
  }

  activeBaseUrl = baseUrl;
  console.log(`Verifying SeatOnce guarantees against ${baseUrl}\n`);

  const admin = await getAdminAccount(baseUrl, 'main', inviteCode, localPool);
  const checks = [
    (url) => runCheck1(url, admin),
    (url) => runCheck2(url, admin),
    (url) => runCheck3(url, admin),
    (url) => runCheck4(url, admin),
    (url) => runCheck5(url, admin),
    (url) => runCheck6(url, admin),
    (url) => runCheck7(url),
  ];
  let failed = false;

  try {
    for (let i = 0; i < checks.length; i++) {
      try {
        await checks[i](baseUrl);
      } catch (err) {
        failed = true;
        record(`Check ${i + 1}`, 'FAIL', err.message);
      }
    }
  } finally {
    if (localPool && !ownedServer) await localPool.end();
    if (ownedServer) await ownedServer.stop();
  }

  console.log('\nSummary:', results.map((r) => `${r.status}`).join(', '));
  if (failed) process.exit(1);
}

main().catch((err) => {
  console.error('[FAIL] Fatal error:', err.message);
  process.exit(1);
});
