-- Platform upgrade: event categories, venues, demo flags, seat categories & pricing,
-- reservation totals & booking codes, user avatars, and in-app notifications.

ALTER TABLE users
  ADD COLUMN IF NOT EXISTS avatar_url TEXT,
  ADD COLUMN IF NOT EXISTS updated_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp();

ALTER TABLE events
  ADD COLUMN IF NOT EXISTS category TEXT NOT NULL DEFAULT 'General',
  ADD COLUMN IF NOT EXISTS description TEXT,
  ADD COLUMN IF NOT EXISTS venue TEXT,
  ADD COLUMN IF NOT EXISTS end_date TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS is_demo BOOLEAN NOT NULL DEFAULT FALSE,
  ADD COLUMN IF NOT EXISTS is_published BOOLEAN NOT NULL DEFAULT TRUE,
  ADD COLUMN IF NOT EXISTS base_price_cents INTEGER NOT NULL DEFAULT 0 CHECK (base_price_cents >= 0);

CREATE INDEX IF NOT EXISTS idx_events_catalog
  ON events (is_published, category, event_date, created_at);

CREATE TABLE IF NOT EXISTS seat_categories (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  event_id UUID NOT NULL REFERENCES events(id) ON DELETE CASCADE,
  name TEXT NOT NULL CHECK (name IN ('Platinum', 'Gold', 'Silver', 'General', 'Student')),
  price_cents INTEGER NOT NULL DEFAULT 0 CHECK (price_cents >= 0),
  color TEXT NOT NULL DEFAULT '#16a34a',
  sort_order INTEGER NOT NULL DEFAULT 0,
  created_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
  UNIQUE (event_id, name)
);

CREATE INDEX IF NOT EXISTS idx_seat_categories_event
  ON seat_categories (event_id, sort_order);

ALTER TABLE seats
  ADD COLUMN IF NOT EXISTS category_id UUID REFERENCES seat_categories(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS category_name TEXT NOT NULL DEFAULT 'General',
  ADD COLUMN IF NOT EXISTS price_cents INTEGER NOT NULL DEFAULT 0 CHECK (price_cents >= 0);

ALTER TABLE reservations
  ADD COLUMN IF NOT EXISTS total_amount_cents INTEGER NOT NULL DEFAULT 0 CHECK (total_amount_cents >= 0),
  ADD COLUMN IF NOT EXISTS booking_code TEXT;

UPDATE reservations
SET booking_code = 'SO-' || upper(substr(replace(id::text, '-', ''), 1, 8))
WHERE booking_code IS NULL;

ALTER TABLE reservation_seats
  ADD COLUMN IF NOT EXISTS price_cents INTEGER NOT NULL DEFAULT 0 CHECK (price_cents >= 0);

CREATE TABLE IF NOT EXISTS notifications (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  event_id UUID REFERENCES events(id) ON DELETE SET NULL,
  reservation_id UUID REFERENCES reservations(id) ON DELETE SET NULL,
  type TEXT NOT NULL CHECK (type IN ('hold_created', 'hold_expiry_warning', 'booking_confirmed', 'booking_cancelled', 'event_updated')),
  title TEXT NOT NULL CHECK (length(trim(title)) > 0),
  message TEXT NOT NULL CHECK (length(trim(message)) > 0),
  is_read BOOLEAN NOT NULL DEFAULT FALSE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp()
);

CREATE INDEX IF NOT EXISTS idx_notifications_user_unread
  ON notifications (user_id, is_read, created_at DESC);

-- Backfill a default General seat category for pre-existing events
INSERT INTO seat_categories (event_id, name, price_cents, color, sort_order)
SELECT e.id, 'General', COALESCE(e.base_price_cents, 0), '#16a34a', 1
FROM events e
ON CONFLICT (event_id, name) DO NOTHING;

UPDATE seats s
SET category_id = sc.id,
    category_name = sc.name,
    price_cents = sc.price_cents
FROM seat_categories sc
WHERE sc.event_id = s.event_id
  AND sc.name = 'General'
  AND s.category_id IS NULL;
