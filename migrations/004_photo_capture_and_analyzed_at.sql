-- Add idempotent client capture_id and first-analysis timestamp (analyzed_at) to photos.
-- Safe to run whether or not an earlier 003_visits.sql was already applied.

ALTER TABLE photos ADD COLUMN IF NOT EXISTS capture_id text;
ALTER TABLE photos ADD COLUMN IF NOT EXISTS analyzed_at timestamptz;

CREATE UNIQUE INDEX IF NOT EXISTS photos_visit_capture_idx
  ON photos (visit_id, capture_id)
  WHERE capture_id IS NOT NULL;
