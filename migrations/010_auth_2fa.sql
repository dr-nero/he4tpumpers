-- Stretch: Vonage Verify 2FA login challenges & session tokens.
-- Numbered 010 to avoid colliding with concurrent backend visit migrations (003+).
ALTER TABLE users ADD COLUMN IF NOT EXISTS phone_e164 text;

CREATE TABLE IF NOT EXISTS auth_2fa_challenges (
  id                text PRIMARY KEY,
  user_id           text NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  provider          text NOT NULL CHECK (provider IN ('vonage_verify_v2', 'vonage_verify_v1', 'dev_mock')),
  vonage_request_id text,
  dev_code_hash     text,
  status            text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'verified', 'expired', 'failed')),
  attempts          int NOT NULL DEFAULT 0,
  expires_at        timestamptz NOT NULL,
  created_at        timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS auth_2fa_challenges_user_idx ON auth_2fa_challenges (user_id, created_at DESC);

CREATE TABLE IF NOT EXISTS auth_sessions (
  token_hash          text PRIMARY KEY,
  user_id             text NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  two_factor_verified boolean NOT NULL DEFAULT false,
  expires_at          timestamptz NOT NULL,
  created_at          timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS auth_sessions_user_idx ON auth_sessions (user_id, expires_at DESC);
