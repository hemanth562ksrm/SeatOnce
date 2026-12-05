-- Five-role RBAC system: SUPER_ADMIN, ADMIN, ORGANIZER, SUPPORT_STAFF, USER
-- Preserves all existing ADMIN and USER records without modifying data.

ALTER TABLE users
  ADD COLUMN IF NOT EXISTS is_active BOOLEAN NOT NULL DEFAULT TRUE;

ALTER TABLE users
  DROP CONSTRAINT IF EXISTS users_role_check;

ALTER TABLE users
  ADD CONSTRAINT users_role_check
  CHECK (role IN ('SUPER_ADMIN', 'ADMIN', 'ORGANIZER', 'SUPPORT_STAFF', 'USER'));

-- Audit log for privileged governance, security, and booking operations
CREATE TABLE IF NOT EXISTS audit_logs (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  actor_id UUID REFERENCES users(id) ON DELETE SET NULL,
  actor_email TEXT,
  actor_role TEXT,
  action TEXT NOT NULL CHECK (length(trim(action)) > 0),
  target_type TEXT,
  target_id TEXT,
  details JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp()
);

CREATE INDEX IF NOT EXISTS idx_audit_logs_created_at
  ON audit_logs (created_at DESC);

-- Singleton platform settings managed exclusively by SUPER_ADMIN
CREATE TABLE IF NOT EXISTS platform_settings (
  key TEXT PRIMARY KEY CHECK (key = 'global'),
  site_name TEXT NOT NULL DEFAULT 'SeatOnce',
  support_email TEXT NOT NULL DEFAULT 'support@seatonce.demo',
  maintenance_mode BOOLEAN NOT NULL DEFAULT FALSE,
  default_hold_ttl_seconds INTEGER NOT NULL DEFAULT 120 CHECK (default_hold_ttl_seconds BETWEEN 10 AND 3600),
  default_max_per_hold INTEGER NOT NULL DEFAULT 10 CHECK (default_max_per_hold BETWEEN 1 AND 50),
  updated_by UUID REFERENCES users(id) ON DELETE SET NULL,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp()
);

INSERT INTO platform_settings (key)
VALUES ('global')
ON CONFLICT (key) DO NOTHING;

-- Customer support tickets for USER submission and SUPPORT_STAFF / ADMIN / SUPER_ADMIN handling
CREATE TABLE IF NOT EXISTS support_tickets (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  reservation_id UUID REFERENCES reservations(id) ON DELETE SET NULL,
  assigned_to UUID REFERENCES users(id) ON DELETE SET NULL,
  subject TEXT NOT NULL CHECK (length(trim(subject)) BETWEEN 3 AND 160),
  message TEXT NOT NULL CHECK (length(trim(message)) BETWEEN 5 AND 2000),
  status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'in_progress', 'resolved', 'closed')),
  staff_notes TEXT,
  resolved_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp()
);

CREATE INDEX IF NOT EXISTS idx_support_tickets_status
  ON support_tickets (status, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_support_tickets_user
  ON support_tickets (user_id, created_at DESC);
