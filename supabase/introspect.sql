-- Run these in the Supabase SQL editor to capture the LIVE schema, policies, and
-- grants. Use it two ways:
--   1. BEFORE applying the migrations, to confirm the starting state.
--   2. AFTER applying them, to confirm the live DB matches supabase/schema.sql.
-- Paste the output back if anything looks different from schema.sql.

-- Columns on the three app tables (confirms author_email / user_id exist).
SELECT table_name, column_name, data_type, is_nullable
FROM information_schema.columns
WHERE table_schema = 'public'
  AND table_name IN ('places', 'haikus', 'holds', 'rate_limits')
ORDER BY table_name, ordinal_position;

-- RLS policies.
SELECT schemaname, tablename, policyname, cmd, qual, with_check
FROM pg_policies
WHERE schemaname = 'public'
ORDER BY tablename, policyname;

-- Column-level privileges for the public roles (confirms author_email/user_id
-- are NOT granted to anon/authenticated after migration 004).
SELECT grantee, table_name, column_name, privilege_type
FROM information_schema.column_privileges
WHERE table_schema = 'public'
  AND table_name = 'haikus'
  AND grantee IN ('anon', 'authenticated')
ORDER BY grantee, column_name;

-- Table-level privileges (confirms INSERT is revoked from anon/authenticated).
SELECT grantee, table_name, privilege_type
FROM information_schema.role_table_grants
WHERE table_schema = 'public'
  AND table_name IN ('haikus', 'places')
  AND grantee IN ('anon', 'authenticated')
ORDER BY grantee, table_name, privilege_type;

-- Functions and their security mode (confirms SECURITY DEFINER + parameter names).
SELECT p.proname,
       pg_get_function_identity_arguments(p.oid) AS args,
       p.prosecdef AS security_definer
FROM pg_proc p
JOIN pg_namespace n ON n.oid = p.pronamespace
WHERE n.nspname = 'public'
  AND p.proname IN ('increment_held', 'increment_haiku_count', 'my_haikus', 'rl_hit')
ORDER BY p.proname;
