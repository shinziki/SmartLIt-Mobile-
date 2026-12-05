-- ==============================================================================
-- SmartAthlete: can the updated apps find every account? (read only, changes nothing)
-- Run this script in your Supabase SQL Editor (Dashboard -> SQL Editor -> New query).
--
-- With the lockdown on, signing in no longer reads the account tables. It asks the
-- database instead:
--   1. sa_account_exists         finds the account by username or by email (its hash)
--   2. login_email_for_username  finds the real sign-in email for a username
--   3. Supabase Auth             checks the password
-- An account can't sign in if its row has no email hash, or if no Supabase Auth login
-- has the same email.
--
-- The result: one "Summary" line per role, then one line per account that can't sign in.
-- ==============================================================================

WITH accounts AS (
  SELECT 'coach' AS role, id, username, email, email_hash FROM public.tbl_coaches
  UNION ALL
  SELECT 'athlete', id, username, email, email_hash FROM public.tbl_athletes
), checked AS (
  SELECT a.*,
         EXISTS (SELECT 1 FROM auth.users u
                 WHERE encode(extensions.digest(lower(btrim(u.email)), 'sha256'), 'hex') = a.email_hash) AS has_auth_login
  FROM accounts a
)
SELECT 'Summary' AS line, role, NULL::BIGINT AS id, NULL::TEXT AS username,
       count(*) FILTER (WHERE has_auth_login) || ' of ' || count(*) || ' can sign in'
       || CASE WHEN count(*) FILTER (WHERE NOT has_auth_login) > 0
               THEN ' (' || count(*) FILTER (WHERE email_hash IS NULL) || ' with no email hash, '
                    || count(*) FILTER (WHERE email_hash IS NOT NULL AND NOT has_auth_login) || ' with no matching Auth login)'
               ELSE '' END AS detail
FROM checked
GROUP BY role
UNION ALL
SELECT 'Can''t sign in', role, id, username,
       CASE WHEN email_hash IS NULL THEN 'row has no email hash'
            ELSE 'no Supabase Auth login with this email' END
FROM checked
WHERE NOT has_auth_login
ORDER BY 1 DESC, 2, 3;

-- ── Check one login ───────────────────────────────────────────────────────────
-- Select only the query below, put the username or email in the quotes, and click Run:
--
-- SELECT public.sa_account_exists('coach', 'you@example.com')   AS found_as_coach,
--        public.sa_account_exists('athlete', 'you@example.com') AS found_as_athlete;
