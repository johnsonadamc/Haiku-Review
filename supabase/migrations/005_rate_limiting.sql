-- 005 — Postgres-backed fixed-window rate limiter. Shared across serverless
-- instances (unlike in-memory counters). The API calls rl_hit() via the service
-- role; the limiter fails open in the app if this is unreachable.

CREATE TABLE IF NOT EXISTS rate_limits (
  bucket text NOT NULL,
  window_start timestamptz NOT NULL,
  count int NOT NULL DEFAULT 0,
  PRIMARY KEY (bucket, window_start)
);

-- Only the service role (which bypasses RLS) ever touches this table.
ALTER TABLE rate_limits ENABLE ROW LEVEL SECURITY;

CREATE OR REPLACE FUNCTION rl_hit(p_bucket text, p_max int, p_window_seconds int)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  w timestamptz;
  c int;
BEGIN
  -- Floor now() to the current fixed window (aligned to the unix epoch).
  w := to_timestamp(floor(extract(epoch FROM now()) / p_window_seconds) * p_window_seconds);
  INSERT INTO rate_limits (bucket, window_start, count)
  VALUES (p_bucket, w, 1)
  ON CONFLICT (bucket, window_start)
  DO UPDATE SET count = rate_limits.count + 1
  RETURNING count INTO c;
  RETURN c <= p_max;
END;
$$;
REVOKE ALL ON FUNCTION rl_hit(text, int, int) FROM public;
GRANT EXECUTE ON FUNCTION rl_hit(text, int, int) TO service_role;

-- Housekeeping: old windows accumulate. If pg_cron is available, schedule this;
-- otherwise run it occasionally from the SQL editor.
--   DELETE FROM rate_limits WHERE window_start < now() - interval '1 day';
