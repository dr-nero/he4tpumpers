-- Site visits, incremental media sources, extracted facts, human overrides, and flag resolutions.

CREATE TABLE visits (
  id             text PRIMARY KEY,
  checklist_type text NOT NULL,
  checklist_name text NOT NULL,
  checklist_json jsonb NOT NULL,
  created_by     text NOT NULL REFERENCES users(id),
  created_at     timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE photos (
  id            text PRIMARY KEY,
  visit_id      text NOT NULL REFERENCES visits(id) ON DELETE CASCADE,
  filename      text NOT NULL,
  mime_type     text NOT NULL,
  storage_path  text NOT NULL,
  sha256        text NOT NULL,
  source        text NOT NULL DEFAULT 'camera' CHECK (source IN ('camera', 'video_frame')),
  video_id      text,
  frame_ts_ms   int,
  analysis_json jsonb,
  status        text NOT NULL DEFAULT 'queued' CHECK (status IN ('queued', 'processing', 'done', 'failed')),
  created_at    timestamptz NOT NULL DEFAULT now(),
  UNIQUE (visit_id, filename)
);

CREATE INDEX photos_visit_idx ON photos (visit_id);

CREATE TABLE transcript_chunks (
  id            text PRIMARY KEY,
  visit_id      text NOT NULL REFERENCES visits(id) ON DELETE CASCADE,
  source_type   text NOT NULL CHECK (source_type IN ('transcript', 'note', 'voice_note')),
  filename      text,
  raw_text      text,
  segments_json jsonb,
  status        text NOT NULL DEFAULT 'queued' CHECK (status IN ('queued', 'processing', 'done', 'failed')),
  created_at    timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX transcript_chunks_visit_idx ON transcript_chunks (visit_id);

CREATE TABLE facts (
  id                 bigserial PRIMARY KEY,
  visit_id           text NOT NULL REFERENCES visits(id) ON DELETE CASCADE,
  source_type        text NOT NULL CHECK (source_type IN ('photo', 'transcript', 'note', 'voice_note')),
  source_id          text NOT NULL,
  item_id            text,
  field_hint         text NOT NULL,
  value_json         jsonb NOT NULL,
  display_value_json jsonb,
  confidence         double precision NOT NULL,
  evidence_json      jsonb NOT NULL,
  created_at         timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX facts_visit_source_idx ON facts (visit_id, source_type, source_id);

CREATE TABLE overrides (
  visit_id   text NOT NULL REFERENCES visits(id) ON DELETE CASCADE,
  item_id    text NOT NULL,
  value_json jsonb,
  note       text,
  updated_by text NOT NULL REFERENCES users(id),
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (visit_id, item_id)
);

CREATE TABLE flag_resolutions (
  visit_id    text NOT NULL REFERENCES visits(id) ON DELETE CASCADE,
  flag_id     text NOT NULL,
  note        text,
  resolved_by text NOT NULL REFERENCES users(id),
  resolved_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (visit_id, flag_id)
);

ALTER TABLE jobs ADD COLUMN visit_id text;
ALTER TABLE jobs ADD COLUMN source_id text;

CREATE INDEX jobs_visit_idx ON jobs (visit_id) WHERE visit_id IS NOT NULL;
