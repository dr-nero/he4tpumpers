-- Photo bytes in Postgres (PHOTO_STORE=db), so every API/worker instance can read them.
-- Cloud Run instances don't share a local disk; files under UPLOAD_DIR are not visible to the worker.
CREATE TABLE IF NOT EXISTS photo_blobs (
  photo_id   uuid PRIMARY KEY REFERENCES photos(id) ON DELETE CASCADE,
  mime       text NOT NULL,
  bytes      bytea NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
