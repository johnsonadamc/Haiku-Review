-- 002 — Reconcile author_email column (added live during the magic-link work,
-- never captured in schema.sql). Idempotent, so safe whether or not it exists.

ALTER TABLE haikus ADD COLUMN IF NOT EXISTS author_email text;
CREATE INDEX IF NOT EXISTS haikus_author_email_idx ON haikus (author_email);
