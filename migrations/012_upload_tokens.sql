-- Scoped, expiring magic-link tokens for homeowner missing-photo uploads (hashed at rest).
CREATE TABLE IF NOT EXISTS visit_upload_tokens (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  token_hash     text NOT NULL UNIQUE,
  visit_id       uuid NOT NULL REFERENCES visits(id) ON DELETE CASCADE,
  requested_info text NOT NULL,
  max_files      int NOT NULL DEFAULT 5 CHECK (max_files BETWEEN 1 AND 20),
  files_uploaded int NOT NULL DEFAULT 0 CHECK (files_uploaded >= 0),
  expires_at     timestamptz NOT NULL,
  revoked        boolean NOT NULL DEFAULT false,
  created_by     text NOT NULL REFERENCES users(id),
  created_at     timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS visit_upload_tokens_visit_idx ON visit_upload_tokens (visit_id);
