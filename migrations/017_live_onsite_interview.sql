-- Live On-Site Interview Webapp metadata on visits + captured consultant/homeowner signatures.
ALTER TABLE visits ADD COLUMN IF NOT EXISTS customer_name text;
ALTER TABLE visits ADD COLUMN IF NOT EXISTS site_address text;
ALTER TABLE visits ADD COLUMN IF NOT EXISTS customer_phone text;
ALTER TABLE visits ADD COLUMN IF NOT EXISTS customer_email text;
ALTER TABLE visits ADD COLUMN IF NOT EXISTS project_tags jsonb NOT NULL DEFAULT '[]'::jsonb;
ALTER TABLE visits ADD COLUMN IF NOT EXISTS status text NOT NULL DEFAULT 'capturing' CHECK (status IN ('capturing', 'review', 'finalized'));
ALTER TABLE visits ADD COLUMN IF NOT EXISTS recording_consent boolean NOT NULL DEFAULT false;
ALTER TABLE visits ADD COLUMN IF NOT EXISTS consent_recorded_at timestamptz;
ALTER TABLE visits ADD COLUMN IF NOT EXISTS planner_note text;
ALTER TABLE visits ADD COLUMN IF NOT EXISTS finalized_at timestamptz;
ALTER TABLE visits ADD COLUMN IF NOT EXISTS updated_at timestamptz NOT NULL DEFAULT now();

CREATE TABLE IF NOT EXISTS visit_signatures (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  visit_id       uuid NOT NULL REFERENCES visits(id) ON DELETE CASCADE,
  item_id        text NOT NULL,
  signer_role    text NOT NULL CHECK (signer_role IN ('User', 'Customer')),
  signer_name    text NOT NULL,
  signature_data text NOT NULL,
  signed_by      text NOT NULL REFERENCES users(id),
  signed_at      timestamptz NOT NULL DEFAULT now(),
  UNIQUE (visit_id, item_id)
);

CREATE INDEX IF NOT EXISTS visit_signatures_visit_idx ON visit_signatures (visit_id);
