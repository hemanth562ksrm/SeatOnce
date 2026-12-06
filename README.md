SeatOnce project link:  https://seatonce.onrender.com

# SeatOnce — Event Booking & Management Platform

**SeatOnce** is a concurrency-safe, full-stack event booking and organizer management platform built with **Node.js 20+**, **Express**, and **PostgreSQL** (`pg` with parameterized plain SQL — no ORM), paired with a responsive white-and-orange SaaS frontend (`#F47B35` primary accent, dark navy text, Chart.js analytics with Canvas fallback).

Its foundation guarantees strict correctness under concurrent load: **zero oversell, deterministic individual seat locks, 2-minute (`120s`) server-synced hold expiry, idempotent confirmation, role-based access control, and exact reconciliation.**

---

## Key Features

### User Experience
- **Dedicated User Dashboard (`/dashboard`) & Event Catalog (`/events`)**: Filter events by keyword, category (`Music`, `Sports`, `Technology`, `Education`, `Entertainment`, `Food`, `Culture`, `Art`, `Business`), city/location, date range, and sort order (`Soonest`, `Most Popular`, `Lowest Price`, `Recently Added`).
- **Event Details & Ticket Tiers (`/event?id=...`)**: Full banner imagery (with SVG category covers & fallback), description, venue, start/end times, organizer details, seat categories (`Platinum`, `Gold`, `Silver`, `General`, `Student`), and live availability.
- **Interactive Theatre / Stadium Seat Selection**: Row-and-seat grid (`A1`, `A2`, ..., `B1`) with zoom controls, tier tabs, row pagination for stadium capacities up to 10,000 seats, and clear status colors (**Green**: Available, **Blue**: Selected by you, **Yellow**: Active hold, **Red**: Booked, **Grey**: Disabled).
- **Atomic Holds & Downloadable Tickets**: 2-minute (`120s`) server-synced countdown (`#active-hold-card` highlighted in yellow), idempotent confirmation (`Idempotency-Key`), booking codes (`SO-...`), and downloadable HTML reservation passes.
- **My Bookings (`/my-bookings`) & Calendar (`/calendar`)**: Manage active holds, view booking details, download confirmed tickets, cancel reservations, and browse scheduled events on an interactive monthly calendar.
- **In-App Notifications**: Database-backed notifications for hold creation, hold expiry warnings (`<= 45s`), booking confirmations, cancellations, and organizer event updates.

### Admin Experience (`/admin/dashboard` & `/admin`)
- **Responsive SaaS Sidebar & Topbar**: Dashboard, Events, Add New Event, Bookings, Seat Management, Customers, Calendar, Analytics, Financial Reports, Settings, and Logout.
- **Real PostgreSQL KPIs & Analytics Charts**: Total Events, Total Bookings, Tickets Sold, Available Seats, Confirmed Booking Value *(explicitly disclosed as reservation value without live payment gateway integration)*, and Upcoming Events, plus Chart.js charts for weekly sales, monthly booking value, status breakdown, popularity, occupancy, and category distribution.
- **Event, Image & Seat Management**: Create/edit/delete organizer events, upload cover images (PNG/JPEG/WebP up to 2 MB) or use URLs, configure ticket price tiers, and toggle individual seat availability (`PATCH /api/events/:id/seats/:seatCode`).

---

## Folder Structure

```text
SeatOnce/
  backend/
    migrations/       # 001..005 idempotent SQL migrations tracked in schema_migrations
    scripts/          # seed.js (15 demo events), verify.js, create-admin.js, loadtest.js, invariant.sql
    src/
      middleware/     # JWT auth + requireRole, security headers, CORS, auth rate limiter, errorHandler
      routes/         # auth, events, reservations, admin, notifications, calendar, health (mounted on / and /api)
      services/       # eventQueries, seatService, holdService, confirmService, cancelService, adminService, notificationService, sweeper
    tests/            # Jest + Supertest suites against real PostgreSQL
    .env.example
    package.json
  frontend/
    admin/            # dashboard.html
    css/              # styles.css (SaaS design tokens & responsive layouts)
    images/covers/    # Bespoke category SVG artwork + event-fallback.svg
    js/               # api, auth, ui, charts, countdown, calendar, events, event, my-bookings, admin, login, signup
    uploads/          # Admin-uploaded event cover images (gitignored runtime files)
    *.html            # index, login, signup, dashboard, events, event, my-bookings, calendar, admin, create-event, 404
  render.yaml         # Render Blueprint (Node Web Service + Render PostgreSQL)
  README.md
```

---

## Database Schema

Managed automatically on startup via `backend/migrations/001`–`005` (`schema_migrations` table):
- `users(id, email UNIQUE CHECK (email = lower(email)), password_hash, name, role IN ('ADMIN','USER'), avatar_url, created_at, updated_at)`
- `events(id, name, capacity, organiser_id, category, description, venue, image_url, event_date, end_date, location, is_demo, is_published, base_price_cents, created_at)`
- `seat_categories(id, event_id, name IN ('Platinum','Gold','Silver','General','Student'), price_cents, color, sort_order, created_at)`
- `seats(id, event_id, seat_code, row_label, seat_number, seat_index, category_id, category_name, price_cents, is_disabled, created_at)`
- `reservations(id, booking_code, event_id, user_id, seats, total_amount_cents, status IN ('held','confirmed','cancelled','expired'), expires_at, created_at, confirmed_at, cancelled_at)`
- `reservation_seats(reservation_id, event_id, seat_id, status, expires_at, price_cents)` — protected by partial unique index `idx_reservation_seats_active_unique ON reservation_seats (seat_id) WHERE status IN ('held', 'confirmed')`
- `idempotency_keys(user_id, key, reservation_id, response_json, created_at)`
- `notifications(id, user_id, event_id, reservation_id, type, title, message, is_read, created_at)`

---

## Environment Variables

See `backend/.env.example`:

| Variable | Required | Default | Description |
| :--- | :--- | :--- | :--- |
| `DATABASE_URL` | Yes | — | PostgreSQL connection string |
| `TEST_DATABASE_URL` | No* | — | PostgreSQL URL for `npm test` (*falls back to `embedded-postgres` if unset) |
| `JWT_SECRET` | Yes | — | HMAC signing secret |
| `HOLD_TTL_SECONDS` | No | `120` | Temporary hold lifetime in seconds (2 minutes) |
| `MAX_PER_HOLD` | No | `10` | Maximum seats per hold request |
| `BCRYPT_ROUNDS` | No | `10` | Bcrypt cost factor |
| `PORT` | No | `3000` | HTTP port |
| `SWEEPER_INTERVAL_MS` | No | `12000` | Housekeeping sweeper interval |
| `PG_POOL_MAX` | No | `25` | PostgreSQL pool max size |
| `ADMIN_INVITE_CODE` | No | `""` | Optional invite secret for `/api/auth/admin/signup` |
| `CORS_ORIGIN` | No | `""` | Optional comma-separated allowed CORS origins |
| `AUTH_RATE_LIMIT_MAX` | No | `500` | Auth requests per IP per 15-minute window |

---

## Local Setup, Seeding & Running

```bash
cd backend
cp .env.example .env
# Edit backend/.env with DATABASE_URL and JWT_SECRET
npm install
npm run migrate                                     # optional; runs automatically on startup
npm run create-admin -- admin@seatonce.demo AdminPass123! "SeatOnce Admin"
npm run seed                                        # idempotently seeds 15 future-dated demo events
npm start
```

Open `http://localhost:3000`. Note: Normal signup (`POST /api/auth/signup`) always creates `role='USER'`. Demo seed events are flagged `is_demo = true` with future dates.

---

## Automated Tests & Verification

```bash
cd backend
npm test                         # 11 Jest + Supertest suites against real PostgreSQL
npm run verify                   # Live concurrency, idempotency, expiry & reconciliation proof
npm run loadtest http://localhost:3000
```

---

## API Reference (`/api/*`)

All `/api/*` endpoints except `/api/health`, `/api/auth/signup`, `/api/auth/login`, `/api/auth/admin/signup`, and `/api/auth/forgot-password` require `Authorization: Bearer <token>`. (Legacy root aliases such as `/events`, `/holds/:id/confirm`, `/me/reservations` are preserved for backward compatibility.)

- **Auth**: `POST /api/auth/signup`, `POST /api/auth/login`, `POST /api/auth/forgot-password`, `GET /api/auth/me`
- **Events**: `GET /api/events`, `GET /api/events/:id`, `POST /api/events` *(ADMIN)*, `PUT /api/events/:id` *(ADMIN)*, `PATCH /api/events/:id` *(ADMIN)*, `DELETE /api/events/:id` *(ADMIN)*, `POST /api/events/upload-image` *(ADMIN)*, `GET /api/events/:id/reconcile` *(ADMIN)*
- **Seats & Reservations**: `GET /api/events/:id/seats`, `PATCH /api/events/:id/seats/:seatCode` *(ADMIN)*, `POST /api/events/:id/holds`, `GET /api/reservations/:id`, `POST /api/reservations/:id/confirm` *(requires `Idempotency-Key`)*, `POST /api/reservations/:id/cancel`
- **User**: `GET /api/my/reservations`, `GET /api/my/profile`, `PATCH /api/my/profile`
- **Notifications & Calendar**: `GET /api/notifications`, `POST /api/notifications/:id/read`, `POST /api/notifications/read-all`, `GET /api/calendar`
- **Admin**: `GET /api/admin/dashboard`, `GET /api/admin/events`, `GET /api/admin/events/:id/reservations`, `GET /api/admin/bookings`, `GET /api/admin/customers`, `GET /api/admin/analytics`

---

## Render Deployment

`render.yaml` provisions a PostgreSQL instance (`seatonce-db`) and Node.js web service (`seatonce`):
- **Build Command**: `cd backend && npm ci`
- **Start Command**: `cd backend && npm start`
- **Health Check**: `/health`
