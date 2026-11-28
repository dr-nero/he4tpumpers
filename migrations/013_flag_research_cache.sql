CREATE TABLE IF NOT EXISTS visit_flag_citations (
  visit_id   uuid NOT NULL REFERENCES visits(id) ON DELETE CASCADE,
  flag_id    text NOT NULL,
  citations  jsonb NOT NULL,
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (visit_id, flag_id)
);
