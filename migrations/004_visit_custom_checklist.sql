-- Optional per-visit custom checklist template (e.g., conditional PV/HP checklist in visit_08)
-- plus voice_note support in facts.source.
ALTER TABLE visits ADD COLUMN IF NOT EXISTS checklist jsonb;

ALTER TABLE facts DROP CONSTRAINT IF EXISTS facts_source_check;
ALTER TABLE facts ADD CONSTRAINT facts_source_check CHECK (source IN ('photo', 'transcript', 'voice_note'));
