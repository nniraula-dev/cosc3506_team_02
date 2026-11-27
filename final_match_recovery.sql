-- Final release: RC-03 keeps a participant-visible audit of mistaken confirmations.
CREATE TABLE IF NOT EXISTS match_confirmation_corrections (
    id SERIAL PRIMARY KEY,
    match_id INTEGER NOT NULL REFERENCES match_proposals(id) ON DELETE CASCADE,
    actor_user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
    actor_fixture_id TEXT,
    actor_name TEXT NOT NULL,
    from_state TEXT NOT NULL CHECK (from_state IN ('confirmed', 'partly-confirmed')),
    to_state TEXT NOT NULL CHECK (to_state IN ('proposed', 'partly-confirmed')),
    previous_confirmed_at TIMESTAMPTZ,
    reason TEXT NOT NULL DEFAULT '' CHECK (char_length(reason) <= 500),
    corrected_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_match_confirmation_corrections_match
    ON match_confirmation_corrections(match_id, id);
