ALTER TABLE faculty ADD COLUMN IF NOT EXISTS account_status TEXT NOT NULL DEFAULT 'active'
  CHECK (account_status IN ('active','departed'));
ALTER TABLE student_profiles ADD COLUMN IF NOT EXISTS account_status TEXT NOT NULL DEFAULT 'active'
  CHECK (account_status IN ('active','graduated'));
ALTER TABLE industry_opportunities ADD COLUMN IF NOT EXISTS supervision_paused BOOLEAN NOT NULL DEFAULT FALSE;
CREATE TABLE IF NOT EXISTS final_audit_events (
  id BIGSERIAL PRIMARY KEY,
  actor_user_id INTEGER REFERENCES users(id) ON DELETE RESTRICT,
  action TEXT NOT NULL,
  record_id TEXT NOT NULL,
  from_state TEXT,
  to_state TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS final_audit_record ON final_audit_events(record_id,id DESC);
CREATE TABLE IF NOT EXISTS final_operations (
  singleton BOOLEAN PRIMARY KEY DEFAULT TRUE CHECK(singleton),
  simulate_notification_failure BOOLEAN NOT NULL DEFAULT FALSE,
  failed_count INTEGER NOT NULL DEFAULT 0,
  delivered_count INTEGER NOT NULL DEFAULT 0,
  last_failure_at TIMESTAMPTZ
);
INSERT INTO final_operations(singleton) VALUES(TRUE) ON CONFLICT DO NOTHING;
CREATE INDEX IF NOT EXISTS final_faculty_availability ON faculty(account_status,verified_faculty,public_profile);
CREATE INDEX IF NOT EXISTS final_opportunity_queue ON industry_opportunities(created_at DESC,id DESC);
