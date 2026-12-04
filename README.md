# SeatOnce

**SeatOnce** is a concurrency-safe limited-capacity event seat reservation system built with Node.js 20, Express, and PostgreSQL (`pg` with plain SQL — no ORM).

Its design priority is strict correctness under concurrent load: **zero oversell, deterministic hold expiry, idempotent booking confirmation, owner-only access, and exact reconciliation by construction.**

---

## Folder Structure

```text
SeatOnce/
  backend/          # Express API, PostgreSQL migrations, services, tests, loadtest
    migrations/
    scripts/
    src/
    tests/
    .env.example
    package.json
    package-lock.json
  frontend/         # Vanilla HTML/CSS/JS UI served by Express
    index.html
    app.js
    styles.css
  package.json      # Convenience root scripts delegating to backend/
  render.yaml       # Render Blueprint (uses cd backend && npm ci / npm start)
  README.md
  PROMPTS.md
```

---

## Architecture Overview

- **Express API & Static UI** (`backend/src/app.js`, `backend/src/server.js`, `frontend/`): Serves the REST API and a minimal vanilla HTML/JS frontend resolved from `__dirname` (`../../frontend`). Every API route except `GET /health`, `POST /auth/signup`, and `POST /auth/login` requires a valid JWT Bearer token.
- **Plain SQL & Explicit Locking** (`backend/src/db.js`, `backend/src/services/`): Transactions run at PostgreSQL `READ COMMITTED` isolation with explicit row-level `FOR UPDATE` locks and a strict global lock order (`events` -> `reservations`).
- **Derived Availability**: Seat availability is never stored as a mutable counter. It is always computed from `reservations` rows (`status = 'confirmed'` or active `status = 'held' AND expires_at > :t`).
- **Automatic Migrations** (`backend/src/migrate.js`, `backend/migrations/`): SQL migrations are tracked in `schema_migrations` and applied idempotently on startup under a PostgreSQL advisory lock.
- **Housekeeping Expiry Sweeper** (`backend/src/services/sweeper.js`): Periodically marks expired holds as `'expired'`, while correctness relies solely on lazy timestamp checks so sleeping/restarting instances never oversell.

---

## Database Schema

Defined in [001_initial_schema.sql](backend/migrations/001_initial_schema.sql) and [002_add_user_roles.sql](backend/migrations/002_add_user_roles.sql):

- `users(id, email UNIQUE CHECK (email = lower(email)), password_hash, name, role IN ('ADMIN','USER') DEFAULT 'USER', created_at)`
- `events(id, name, capacity CHECK (capacity > 0 AND capacity <= 100000), organiser_id, created_at)`
- `reservations(id, event_id, user_id, seats CHECK (seats > 0), status IN ('held','confirmed','cancelled','expired'), expires_at, created_at, confirmed_at, cancelled_at)`
- `idempotency_keys(user_id, key, reservation_id, response_json, created_at, PRIMARY KEY (user_id, key))`
- `schema_migrations(version PRIMARY KEY, applied_at)`
- Indexes:
  - `idx_reservations_event_status_expires` on `reservations(event_id, status, expires_at)`
  - `idx_reservations_user_id` on `reservations(user_id)`

---

## How Guarantees G1–G5 Are Enforced

### Concurrency, Lock Order, and the `clock_timestamp()` Rule

1. **Global Lock Order (`events` -> `reservations`)**: Every write transaction (`createHold`, `confirmHold`, `cancelReservation`) locks the parent `events` row (`SELECT ... FROM events WHERE id = $1 FOR UPDATE`) **before** locking any `reservations` row. This serializes concurrent modifications to the same event, eliminates deadlocks between endpoints, and keeps different events completely unblocked from one another.
2. **Why `clock_timestamp()` After Lock Acquisition**: In PostgreSQL, `now()` returns the transaction start timestamp. If Transaction B blocks waiting on Transaction A's `FOR UPDATE` lock on the event row, `now()` inside Transaction B is stale by the entire wait time. Instead, every transaction acquires the event row lock first, then runs `SELECT clock_timestamp()::text AS now_ts` **once** and passes that exact `:t` timestamp to all expiry comparisons and `expires_at` / `confirmed_at` / `cancelled_at` writes. The app server clock is never used.
3. **`READ COMMITTED` + Re-check**: Combined with row locks, `READ COMMITTED` ensures that once a transaction acquires a row lock, it evaluates the latest committed state of that row (so a `confirm` that waited past expiry sees `expires_at <= :t` or `status = 'expired'` and returns `410`).

### Guarantee-to-Code Mapping

| Guarantee | Description | File | Function(s) |
| :--- | :--- | :--- | :--- |
| **G1** | No oversell under concurrent holds | `backend/src/services/holdService.js`<br>`backend/src/services/eventQueries.js` | `createHold`<br>`getEventAvailability` |
| **G2** | Lazy expiry (correct without sweeper) + housekeeping sweeper | `backend/src/services/eventQueries.js`<br>`backend/src/services/confirmService.js`<br>`backend/src/services/sweeper.js` | `queryEventsAvailability`<br>`confirmHold`<br>`sweepExpiredHolds`, `startSweeper` |
| **G3** | Idempotent hold confirmation & key-reuse protection | `backend/src/services/confirmService.js`<br>`backend/src/routes/reservations.js` | `confirmHold`<br>`POST /holds/:id/confirm` handler |
| **G4** | Owner-only access & double-cancel safety | `backend/src/middleware/auth.js`<br>`backend/src/services/confirmService.js`<br>`backend/src/services/cancelService.js`<br>`backend/src/routes/reservations.js` | `requireAuth`, `requireRole`<br>`confirmHold`<br>`cancelReservation`<br>`GET /me/reservations` handler |
| **G5** | Exact reconciliation (`available = capacity - active_holds - confirmed`) | `backend/src/services/eventQueries.js`<br>`backend/src/routes/events.js` | `queryEventsAvailability`, `getEventAvailability`<br>`GET /events/:id/reconcile` handler |
| **RBAC** | `ADMIN` vs `USER` role enforcement & organizer-only event management | `backend/src/middleware/auth.js`<br>`backend/src/routes/auth.js`<br>`backend/src/services/adminService.js`<br>`backend/src/routes/admin.js` | `requireRole`<br>`POST /auth/signup`, `POST /auth/admin/signup`<br>`updateEventForOrganiser`, `deleteEventForOrganiser`, `listOrganiserEventsWithStats`, `getOrganiserEventReservations`<br>`createAdminRouter` |

---

## Environment Variables

See `backend/.env.example`:

| Variable | Required | Default | Description |
| :--- | :--- | :--- | :--- |
| `DATABASE_URL` | Yes (app) | — | PostgreSQL connection string |
| `TEST_DATABASE_URL` | No* | — | PostgreSQL connection string for `npm test` (*falls back to local `embedded-postgres` if unset) |
| `JWT_SECRET` | Yes | — | HMAC secret for signing/verifying JWTs (app fails fast on startup if missing) |
| `HOLD_TTL_SECONDS` | No | `120` | Hold expiration TTL in seconds |
| `MAX_PER_HOLD` | No | `10` | Maximum seats allowed in a single hold request |
| `BCRYPT_ROUNDS` | No | `10` | Bcrypt cost factor (set low like `4` in tests) |
| `PORT` | No | `3000` | HTTP server port |
| `SWEEPER_INTERVAL_MS` | No | `12000` | Background sweeper interval in ms |
| `PG_POOL_MAX` | No | `25` | Maximum PostgreSQL pool connections |
| `ADMIN_INVITE_CODE` | No | `""` | Optional secret required for `POST /auth/admin/signup` (disabled when blank) |

---

## Local Setup & Migrations

```bash
cd backend
cp .env.example .env
# Edit backend/.env with your DATABASE_URL and JWT_SECRET
npm install
npm run migrate   # optional; migrations also run automatically on startup
npm run create-admin -- admin@example.com Password123 "Site Admin"
npm run seed      # optional; idempotently seeds demo events (never runs on startup)
npm start
```

Open `http://localhost:3000` for the multi-page frontend UI.

---

## Testing & Load Testing

### Automated Tests

Runs Jest + Supertest against real PostgreSQL (`TEST_DATABASE_URL` if set, otherwise an isolated `embedded-postgres` PostgreSQL 16 instance):

```bash
cd backend
npm test
# or from repo root:
npm test
```

### Load Test (`autocannon`)

Run against a local or deployed URL (verifies throughput and checks `/events/:id/reconcile` for zero oversell afterward):

```bash
cd backend
npm run loadtest http://localhost:3000
# or from repo root:
npm run loadtest -- http://localhost:3000
# or against Render:
npm run loadtest https://your-service.onrender.com
```

Optional env overrides: `LOADTEST_CONNECTIONS` (default `25`), `LOADTEST_DURATION` (default `10`), `LOADTEST_CAPACITY` (default `200`).

---

## How to Test the Guarantees

Run the live concurrency and correctness proof script (`backend/scripts/verify.js`) against localhost (or pass a deployed `BASE_URL` argument):

```bash
cd backend
npm run verify
# or against a deployed URL:
npm run verify https://your-service.onrender.com
```

Sample output observed against `http://127.0.0.1:3000`:

```text
> seatonce@1.0.0 verify
> node scripts/verify.js

Verifying SeatOnce guarantees against http://127.0.0.1:3000

[PASS] 1. Oversell (cap=1, 100 concurrent users) — 1 created (201), 99 rejected (409)
[PASS] 2. Oversell (cap=10, 60 mixed 1-3 seat holds) — 10/10 seats held across 6 holds
[PASS] 3. Idempotency (20 parallel confirms, 422 reuse, 400 missing) — All 20 responses identical, reuse=422, missing=400
[PASS] 4. Authorisation (RBAC + cross-user confirm/cancel/list) — USER admin calls=403, cross-user=404, A intact, B isolated
[PASS] 5. Expiry (no sweeper, short TTL) — Expired after 0.5s: second user re-held seats, expired confirm=410
[PASS] 6. Double cancel frees seats only once — Available=3 (capacity 5 - active_holds 2)
[PASS] 7. Reconciliation across all created events — 6 events checked; /events/:id matches /reconcile and balanced=true

Summary: PASS, PASS, PASS, PASS, PASS, PASS, PASS
```

You can also run the database invariant query directly against PostgreSQL (`psql "$DATABASE_URL" -f backend/scripts/invariant.sql`), which returns **0 rows** when every event satisfies `confirmed + active_held <= capacity`.

---

## API Reference

All endpoints except `/health`, `/auth/signup`, and `/auth/login` require `Authorization: Bearer <token>`.

### `GET /health`
```bash
curl http://localhost:3000/health
```

### `POST /auth/signup`
```bash
curl -X POST http://localhost:3000/auth/signup \
  -H "Content-Type: application/json" \
  -d '{"email":"alice@example.com","password":"Password123","name":"Alice"}'
```

### `POST /auth/login`
```bash
curl -X POST http://localhost:3000/auth/login \
  -H "Content-Type: application/json" \
  -d '{"email":"alice@example.com","password":"Password123"}'
```

### `POST /events` *(ADMIN only)*
```bash
curl -X POST http://localhost:3000/events \
  -H "Authorization: Bearer $ADMIN_TOKEN" \
  -H "Content-Type: application/json" \
  -d '{"name":"City Bus 9AM","capacity":40}'
```

### `PATCH /events/:id` and `DELETE /events/:id` *(ADMIN + organizer only)*
```bash
curl -X PATCH http://localhost:3000/events/$EVENT_ID \
  -H "Authorization: Bearer $ADMIN_TOKEN" \
  -H "Content-Type: application/json" \
  -d '{"name":"City Bus 10AM","capacity":45}'

curl -X DELETE http://localhost:3000/events/$EVENT_ID \
  -H "Authorization: Bearer $ADMIN_TOKEN"
```

### `GET /admin/events` and `GET /admin/events/:id/reservations` *(ADMIN + organizer only)*
```bash
curl http://localhost:3000/admin/events -H "Authorization: Bearer $ADMIN_TOKEN"
curl http://localhost:3000/admin/events/$EVENT_ID/reservations -H "Authorization: Bearer $ADMIN_TOKEN"
```

### `GET /events` and `GET /events/:id`
```bash
curl http://localhost:3000/events -H "Authorization: Bearer $TOKEN"
curl http://localhost:3000/events/$EVENT_ID -H "Authorization: Bearer $TOKEN"
```

### `POST /events/:id/hold`
```bash
curl -X POST http://localhost:3000/events/$EVENT_ID/hold \
  -H "Authorization: Bearer $TOKEN" \
  -H "Content-Type: application/json" \
  -d '{"seats":2}'
```

### `POST /holds/:id/confirm`
Requires `Idempotency-Key` header:
```bash
curl -X POST http://localhost:3000/holds/$HOLD_ID/confirm \
  -H "Authorization: Bearer $TOKEN" \
  -H "Idempotency-Key: 550e8400-e29b-41d4-a716-446655440000"
```

### `POST /reservations/:id/cancel`
```bash
curl -X POST http://localhost:3000/reservations/$RESERVATION_ID/cancel \
  -H "Authorization: Bearer $TOKEN"
```

### `GET /me/reservations`
```bash
curl http://localhost:3000/me/reservations -H "Authorization: Bearer $TOKEN"
```

### `GET /events/:id/reconcile`
```bash
curl http://localhost:3000/events/$EVENT_ID/reconcile -H "Authorization: Bearer $TOKEN"
```

---

## Deploying to Render

This repository includes a `render.yaml` Blueprint for Render (1 Node.js Web Service + 1 Render PostgreSQL database).

1. Push this private repository to GitHub/GitLab.
2. In the Render Dashboard, click **New + -> Blueprint** and connect the repository.
3. Render reads `render.yaml`, provisions `seatonce-db` (PostgreSQL) and `seatonce` (Web Service), generates `JWT_SECRET`, and injects `DATABASE_URL`.
4. Alternatively, create a **PostgreSQL** instance and a **Web Service** manually (leave **Root Directory** empty so `../frontend` is accessible at runtime):
   - **Build Command**: `cd backend && npm ci`
   - **Start Command**: `cd backend && npm start`
   - **Health Check Path**: `/health`
   - **Environment Variables**: `DATABASE_URL`, `JWT_SECRET`, `NODE_ENV=production`, `HOLD_TTL_SECONDS=120`, `MAX_PER_HOLD=10`, `BCRYPT_ROUNDS=10`, `PG_POOL_MAX=25`.
5. Migrations run automatically on startup before the HTTP server starts listening.
