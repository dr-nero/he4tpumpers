-- Site visits and everything extracted from them. Flags are not stored: they are computed on read.
CREATE TABLE visits (
  id                 uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  checklist_type     text NOT NULL,
  transcript         jsonb,
  transcript_version int NOT NULL DEFAULT 0,
  created_by         text NOT NULL REFERENCES users(id),
  created_at         timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE photos (
  id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  visit_id   uuid NOT NULL REFERENCES visits(id) ON DELETE CASCADE,
  filename   text NOT NULL,
  path       text NOT NULL,
  mime       text NOT NULL CHECK (mime IN ('image/jpeg', 'image/png')),
  size_bytes int NOT NULL CHECK (size_bytes > 0),
  analysis   jsonb,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (visit_id, filename)
);

-- One row per extracted answer. Re-running a job replaces the facts of its source.
CREATE TABLE facts (
  id         bigserial PRIMARY KEY,
  visit_id   uuid NOT NULL REFERENCES visits(id) ON DELETE CASCADE,
  item_id    text NOT NULL,
  value      jsonb NOT NULL,
  source     text NOT NULL CHECK (source IN ('photo', 'transcript')),
  photo_id   uuid REFERENCES photos(id) ON DELETE CASCADE,
  evidence   jsonb NOT NULL,
  confidence real NOT NULL CHECK (confidence >= 0 AND confidence <= 1),
  created_at timestamptz NOT NULL DEFAULT now(),
  CHECK ((source = 'photo') = (photo_id IS NOT NULL))
);
CREATE INDEX facts_visit_idx ON facts (visit_id);
CREATE INDEX facts_photo_idx ON facts (photo_id) WHERE photo_id IS NOT NULL;

-- Append-only; the latest row per (visit, item) wins.
CREATE TABLE overrides (
  id         bigserial PRIMARY KEY,
  visit_id   uuid NOT NULL REFERENCES visits(id) ON DELETE CASCADE,
  item_id    text NOT NULL,
  value      jsonb NOT NULL,
  note       text CHECK (length(note) <= 2000),
  created_by text NOT NULL REFERENCES users(id),
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX overrides_latest_idx ON overrides (visit_id, item_id, created_at DESC, id DESC);

CREATE TABLE flag_resolutions (
  visit_id   uuid NOT NULL REFERENCES visits(id) ON DELETE CASCADE,
  flag_id    text NOT NULL CHECK (length(flag_id) <= 200),
  note       text CHECK (length(note) <= 2000),
  created_by text NOT NULL REFERENCES users(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (visit_id, flag_id)
);

ALTER TABLE jobs ADD COLUMN visit_id uuid REFERENCES visits(id) ON DELETE CASCADE;
ALTER TABLE jobs ADD COLUMN photo_id uuid REFERENCES photos(id) ON DELETE CASCADE;
CREATE INDEX jobs_visit_idx ON jobs (visit_id) WHERE visit_id IS NOT NULL;
