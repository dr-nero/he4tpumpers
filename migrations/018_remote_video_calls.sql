-- Remote Video Call sessions and signaling events (4th entry point: /remote/).
CREATE TABLE IF NOT EXISTS remote_call_sessions (
  id                    uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  token_hash            text UNIQUE NOT NULL,
  visit_id              uuid NOT NULL REFERENCES visits(id) ON DELETE CASCADE,
  created_by            text NOT NULL REFERENCES users(id),
  status                text NOT NULL DEFAULT 'waiting' CHECK (status IN ('waiting', 'connected', 'ended')),
  guest_label           text,
  active_prompt         text,
  active_target_item_id text,
  active_target_part_id text,
  max_photos            integer NOT NULL DEFAULT 50 CHECK (max_photos BETWEEN 1 AND 200),
  photos_uploaded       integer NOT NULL DEFAULT 0 CHECK (photos_uploaded >= 0),
  guest_connected_at    timestamptz,
  host_last_seen_at     timestamptz,
  guest_last_seen_at    timestamptz,
  expires_at            timestamptz NOT NULL,
  revoked               boolean NOT NULL DEFAULT false,
  created_at            timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS remote_call_sessions_visit_idx ON remote_call_sessions (visit_id, created_at DESC);

CREATE TABLE IF NOT EXISTS remote_call_signals (
  seq        bigserial PRIMARY KEY,
  session_id uuid NOT NULL REFERENCES remote_call_sessions(id) ON DELETE CASCADE,
  sender     text NOT NULL CHECK (sender IN ('host', 'guest', 'system')),
  kind       text NOT NULL,
  payload    jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS remote_call_signals_session_seq_idx ON remote_call_signals (session_id, seq);
