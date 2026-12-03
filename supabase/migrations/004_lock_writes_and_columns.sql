-- 004 — The core privacy/abuse fix.
--
--   * Hide haikus.author_email and haikus.user_id from the public API roles so
--     the (public) anon key cannot read them directly through PostgREST.
--   * Stop the public roles from INSERTing into haikus/places directly, so the
--     API's server-side validation can't be bypassed with a raw PostgREST call.
--   * Expose a signed-in user's own haikus through a SECURITY DEFINER function
--     that never returns the hidden columns.
--
-- Writes now go through the service-role client (which bypasses RLS); reads of
-- the display columns stay open to everyone.

-- --- Column-level read restriction ---------------------------------------
-- A table-level SELECT grant covers every column, so to restrict we revoke the
-- table grant and re-grant only the display columns.
REVOKE SELECT ON haikus FROM anon, authenticated;
GRANT  SELECT (id, place_id, author, line_1, line_2, line_3, photo_url, held_count, created_at)
  ON haikus TO anon, authenticated;

-- --- Block direct public inserts ------------------------------------------
REVOKE INSERT ON haikus FROM anon, authenticated;
REVOKE INSERT ON places FROM anon, authenticated;

-- The old insert policies were named "..._insert_auth" but allowed everyone
-- (WITH CHECK (true)); with the grants gone they can no longer fire, so drop
-- them to remove the misleading names. Inserts are service-role-only now.
DROP POLICY IF EXISTS "haikus_insert_auth" ON haikus;
DROP POLICY IF EXISTS "places_insert_auth" ON places;

-- --- A user's own haikus, without exposing the hidden columns --------------
CREATE OR REPLACE FUNCTION my_haikus()
RETURNS TABLE (
  id uuid, place_id uuid, author text,
  line_1 text, line_2 text, line_3 text,
  photo_url text, held_count int, created_at timestamptz,
  place_name text, place_city text
)
LANGUAGE sql
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT h.id, h.place_id, h.author, h.line_1, h.line_2, h.line_3,
         h.photo_url, h.held_count, h.created_at,
         p.name, p.city
  FROM haikus h
  LEFT JOIN places p ON p.id = h.place_id
  WHERE h.user_id = auth.uid()
     OR ( (auth.jwt() ->> 'email') IS NOT NULL
          AND h.author_email = (auth.jwt() ->> 'email') )
  ORDER BY h.created_at DESC;
$$;
REVOKE ALL ON FUNCTION my_haikus() FROM public;
GRANT EXECUTE ON FUNCTION my_haikus() TO authenticated;
