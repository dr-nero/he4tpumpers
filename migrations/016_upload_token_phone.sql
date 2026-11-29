-- Remember which phone a magic link was sent to, so a homeowner's WhatsApp/SMS reply can be matched to the visit.
ALTER TABLE visit_upload_tokens ADD COLUMN IF NOT EXISTS to_phone text;
CREATE INDEX IF NOT EXISTS visit_upload_tokens_phone_idx ON visit_upload_tokens (to_phone, created_at DESC);
