-- Haiku Review — database source of truth.
--
-- This file is the INTENDED end state after migrations 001–005 are applied.
-- Every change is also captured as a numbered file in supabase/migrations/.
-- To verify the live database matches this, run supabase/introspect.sql and
-- compare.
--
-- Roles: `anon` and `authenticated` are the public PostgREST roles reachable
-- with the (public) NEXT_PUBLIC_SUPABASE_ANON_KEY. `service_role` is the
-- server-only key and bypasses RLS. All writes go through service_role.

-- ============================================================ TABLES ========

CREATE TABLE IF NOT EXISTS places (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name text NOT NULL,
  city text,
  google_place_id text UNIQUE,
  lat float,
  lng float,
  haiku_count int DEFAULT 0,
  created_at timestamptz DEFAULT now()
);

CREATE TABLE IF NOT EXISTS haikus (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  place_id uuid REFERENCES places(id) ON DELETE CASCADE,
  author text,
  line_1 text NOT NULL,
  line_2 text NOT NULL,
  line_3 text NOT NULL,
  photo_url text,
  held_count int DEFAULT 0,
  user_id uuid REFERENCES auth.users,   -- nullable; set by the claim-on-login flow
  author_email text,                    -- nullable; plain email at submit, used to claim
  created_at timestamptz DEFAULT now()
);
CREATE INDEX IF NOT EXISTS haikus_user_id_idx ON haikus (user_id);
CREATE INDEX IF NOT EXISTS haikus_author_email_idx ON haikus (author_email);

CREATE TABLE IF NOT EXISTS holds (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  haiku_id uuid REFERENCES haikus(id) ON DELETE CASCADE,
  session_id text,
  created_at timestamptz DEFAULT now(),
  UNIQUE (haiku_id, session_id)
);

CREATE TABLE IF NOT EXISTS rate_limits (
  bucket text NOT NULL,
  window_start timestamptz NOT NULL,
  count int NOT NULL DEFAULT 0,
  PRIMARY KEY (bucket, window_start)
);

-- ============================================================ RLS ===========

ALTER TABLE places      ENABLE ROW LEVEL SECURITY;
ALTER TABLE haikus      ENABLE ROW LEVEL SECURITY;
ALTER TABLE holds       ENABLE ROW LEVEL SECURITY;
ALTER TABLE rate_limits ENABLE ROW LEVEL SECURITY;

-- Public reads (row filter). Column visibility is enforced separately by the
-- GRANTs below — anon/authenticated can only SELECT the display columns.
CREATE POLICY "places_public_read" ON places FOR SELECT USING (true);
CREATE POLICY "haikus_public_read" ON haikus FOR SELECT USING (true);

-- Holds: public, session-scoped, insert + read.
CREATE POLICY "holds_insert" ON holds FOR INSERT WITH CHECK (true);
CREATE POLICY "holds_select" ON holds FOR SELECT USING (true);

-- No INSERT/UPDATE policies on places/haikus: those writes are service-role only.
-- rate_limits has no policies at all: only service_role (RLS-exempt) touches it.

-- ============================================================ GRANTS ========

-- Hide author_email and user_id from the public roles: revoke the table-level
-- SELECT (which would cover all columns) and grant only the display columns.
REVOKE SELECT ON haikus FROM anon, authenticated;
GRANT  SELECT (id, place_id, author, line_1, line_2, line_3, photo_url, held_count, created_at)
  ON haikus TO anon, authenticated;

-- Public roles cannot insert directly — the API (service_role) validates first.
REVOKE INSERT ON haikus FROM anon, authenticated;
REVOKE INSERT ON places FROM anon, authenticated;

-- ============================================================ FUNCTIONS =====

-- held_count increment (atomic; called by the public holds endpoint).
CREATE OR REPLACE FUNCTION increment_held(haiku_id uuid)
RETURNS void
LANGUAGE sql SECURITY DEFINER SET search_path = public
AS $$ UPDATE haikus SET held_count = held_count + 1 WHERE id = haiku_id; $$;
REVOKE ALL ON FUNCTION increment_held(uuid) FROM public;
GRANT EXECUTE ON FUNCTION increment_held(uuid) TO anon, authenticated, service_role;

-- haiku_count increment (server-only, after insert). Parameter is p_place_id.
CREATE OR REPLACE FUNCTION increment_haiku_count(p_place_id uuid)
RETURNS void
LANGUAGE sql SECURITY DEFINER SET search_path = public
AS $$ UPDATE places SET haiku_count = haiku_count + 1 WHERE id = p_place_id; $$;
REVOKE ALL ON FUNCTION increment_haiku_count(uuid) FROM public;
GRANT EXECUTE ON FUNCTION increment_haiku_count(uuid) TO service_role;

-- A signed-in user's own haikus, without exposing author_email/user_id.
CREATE OR REPLACE FUNCTION my_haikus()
RETURNS TABLE (
  id uuid, place_id uuid, author text,
  line_1 text, line_2 text, line_3 text,
  photo_url text, held_count int, created_at timestamptz,
  place_name text, place_city text
)
LANGUAGE sql SECURITY DEFINER SET search_path = public
AS $$
  SELECT h.id, h.place_id, h.author, h.line_1, h.line_2, h.line_3,
         h.photo_url, h.held_count, h.created_at, p.name, p.city
  FROM haikus h
  LEFT JOIN places p ON p.id = h.place_id
  WHERE h.user_id = auth.uid()
     OR ((auth.jwt() ->> 'email') IS NOT NULL AND h.author_email = (auth.jwt() ->> 'email'))
  ORDER BY h.created_at DESC;
$$;
REVOKE ALL ON FUNCTION my_haikus() FROM public;
GRANT EXECUTE ON FUNCTION my_haikus() TO authenticated;

-- Fixed-window rate limiter (service-role only).
CREATE OR REPLACE FUNCTION rl_hit(p_bucket text, p_max int, p_window_seconds int)
RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public
AS $$
DECLARE w timestamptz; c int;
BEGIN
  w := to_timestamp(floor(extract(epoch FROM now()) / p_window_seconds) * p_window_seconds);
  INSERT INTO rate_limits (bucket, window_start, count) VALUES (p_bucket, w, 1)
  ON CONFLICT (bucket, window_start) DO UPDATE SET count = rate_limits.count + 1
  RETURNING count INTO c;
  RETURN c <= p_max;
END;
$$;
REVOKE ALL ON FUNCTION rl_hit(text, int, int) FROM public;
GRANT EXECUTE ON FUNCTION rl_hit(text, int, int) TO service_role;
