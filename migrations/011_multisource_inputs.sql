-- Multi-source visit ingestion: voice notes (Gradium STT / pre-transcribed) and follow-up messages/emails.
CREATE TABLE IF NOT EXISTS visit_voice_notes (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  visit_id        uuid NOT NULL REFERENCES visits(id) ON DELETE CASCADE,
  filename        text NOT NULL,
  path            text,
  mime            text,
  transcript_text text,
  segments        jsonb,
  created_by      text NOT NULL REFERENCES users(id),
  created_at      timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS visit_voice_notes_visit_idx ON visit_voice_notes (visit_id);

CREATE TABLE IF NOT EXISTS visit_messages (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  visit_id    uuid NOT NULL REFERENCES visits(id) ON DELETE CASCADE,
  source_type text NOT NULL CHECK (source_type IN ('email', 'sms', 'whatsapp', 'note')),
  sender      text,
  subject     text,
  body        text NOT NULL,
  created_by  text NOT NULL REFERENCES users(id),
  created_at  timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS visit_messages_visit_idx ON visit_messages (visit_id);

ALTER TABLE facts ADD COLUMN IF NOT EXISTS voice_note_id uuid REFERENCES visit_voice_notes(id) ON DELETE CASCADE;
ALTER TABLE facts ADD COLUMN IF NOT EXISTS message_id uuid REFERENCES visit_messages(id) ON DELETE CASCADE;

CREATE INDEX IF NOT EXISTS facts_voice_note_idx ON facts (voice_note_id) WHERE voice_note_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS facts_message_idx ON facts (message_id) WHERE message_id IS NOT NULL;
