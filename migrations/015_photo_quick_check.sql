-- Result of the fast upload-time quality check (src/visits/quickCheck.ts): { ok, problems, message, metrics }.
-- NULL for photos uploaded before the check existed. GET combines it with Gemini's qualityOk into photos[*].retake.
ALTER TABLE photos ADD COLUMN IF NOT EXISTS quick_check jsonb;
