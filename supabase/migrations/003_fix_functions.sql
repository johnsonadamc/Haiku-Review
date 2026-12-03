-- 003 — Make the counter functions SECURITY DEFINER with a locked search_path,
-- and reconcile increment_haiku_count's parameter name to p_place_id (the name
-- the application actually calls it with). Function identity is by argument TYPE,
-- so the DROP below matches whatever the live parameter name currently is.

-- held_count: callable by the public holds endpoint (anon), but the UPDATE must
-- run with definer rights because anon has no UPDATE grant/policy on haikus.
CREATE OR REPLACE FUNCTION increment_held(haiku_id uuid)
RETURNS void
LANGUAGE sql
SECURITY DEFINER
SET search_path = public
AS $$
  UPDATE haikus SET held_count = held_count + 1 WHERE id = haiku_id;
$$;
REVOKE ALL ON FUNCTION increment_held(uuid) FROM public;
GRANT EXECUTE ON FUNCTION increment_held(uuid) TO anon, authenticated, service_role;

-- haiku_count: called only by the server (service role) after a successful insert.
DROP FUNCTION IF EXISTS increment_haiku_count(uuid);
CREATE FUNCTION increment_haiku_count(p_place_id uuid)
RETURNS void
LANGUAGE sql
SECURITY DEFINER
SET search_path = public
AS $$
  UPDATE places SET haiku_count = haiku_count + 1 WHERE id = p_place_id;
$$;
REVOKE ALL ON FUNCTION increment_haiku_count(uuid) FROM public;
GRANT EXECUTE ON FUNCTION increment_haiku_count(uuid) TO service_role;
