-- Add optional event metadata columns (image_url, event_date, location) to events

ALTER TABLE events
  ADD COLUMN IF NOT EXISTS image_url TEXT,
  ADD COLUMN IF NOT EXISTS event_date TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS location TEXT;
