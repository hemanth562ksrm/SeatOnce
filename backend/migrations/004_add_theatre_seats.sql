-- Theatre-style seat layout and seat-level reservation tracking

CREATE TABLE IF NOT EXISTS seats (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  event_id UUID NOT NULL REFERENCES events(id) ON DELETE CASCADE,
  seat_code TEXT NOT NULL,
  row_label TEXT NOT NULL,
  seat_number INTEGER NOT NULL CHECK (seat_number > 0),
  seat_index INTEGER NOT NULL CHECK (seat_index > 0),
  is_disabled BOOLEAN NOT NULL DEFAULT FALSE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
  UNIQUE (event_id, seat_code),
  UNIQUE (event_id, row_label, seat_number),
  UNIQUE (event_id, seat_index)
);

CREATE INDEX IF NOT EXISTS idx_seats_event_id ON seats (event_id, seat_index);

CREATE TABLE IF NOT EXISTS reservation_seats (
  reservation_id UUID NOT NULL REFERENCES reservations(id) ON DELETE CASCADE,
  event_id UUID NOT NULL REFERENCES events(id) ON DELETE CASCADE,
  seat_id UUID NOT NULL REFERENCES seats(id),
  status TEXT NOT NULL CHECK (status IN ('held', 'confirmed', 'cancelled', 'expired')),
  expires_at TIMESTAMPTZ NOT NULL,
  PRIMARY KEY (reservation_id, seat_id)
);

CREATE INDEX IF NOT EXISTS idx_reservation_seats_event_status_expires
  ON reservation_seats (event_id, status, expires_at);

-- Database constraint preventing the same seat from belonging to >1 active reservation
CREATE UNIQUE INDEX IF NOT EXISTS idx_reservation_seats_active_unique
  ON reservation_seats (seat_id)
  WHERE status IN ('held', 'confirmed');

-- Helper function to convert 0-based row index to A, B, ..., Z, AA, AB, ...
CREATE OR REPLACE FUNCTION seatonce_row_label(row_idx INTEGER)
RETURNS TEXT
LANGUAGE plpgsql
IMMUTABLE
AS $$
DECLARE
  n INTEGER := row_idx;
  rem INTEGER;
  res TEXT := '';
BEGIN
  LOOP
    rem := n % 26;
    res := chr(65 + rem) || res;
    n := (n / 26) - 1;
    EXIT WHEN n < 0;
  END LOOP;
  RETURN res;
END;
$$;

-- Backfill seats for any pre-existing events (10 seats per row)
INSERT INTO seats (event_id, seat_code, row_label, seat_number, seat_index)
SELECT
  e.id,
  seatonce_row_label((gs - 1) / 10) || (((gs - 1) % 10) + 1)::text,
  seatonce_row_label((gs - 1) / 10),
  ((gs - 1) % 10) + 1,
  gs
FROM events e
CROSS JOIN LATERAL generate_series(1, e.capacity) AS gs
ON CONFLICT (event_id, seat_index) DO NOTHING;
