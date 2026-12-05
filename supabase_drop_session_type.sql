-- ==============================================================================
-- SmartAthlete: Remove the session type (Training / S&C / Scrimmage)
-- Run this script in your Supabase SQL Editor (Dashboard -> SQL Editor -> New query).
-- Safe to run more than once.
--
-- Every session type led to the same workouts, so the apps no longer ask for,
-- show or save it. This drops tbl_sessions.session_type.
--
-- ORDER: run this only AFTER the new apps are out:
--   1. Deploy the new coach web portal.
--   2. Install the new phone app build on every coach's phone.
--   3. Then run this script.
-- Until step 3 the column stays as it is (NOT NULL, default 'training'), so the
-- new apps, which leave it out, save sessions fine. An older phone or web build
-- still sends session_type when it saves a session; once the column is gone that
-- save fails ("Could not find the 'session_type' column"), so don't run this
-- while any coach is still on an old build.
--
-- No view, function, trigger, policy or push message in the supabase_*.sql
-- scripts uses session_type. The checks below also look at the live database,
-- in case something was added there by hand:
--   * a view that uses the column stops the script with an error (nothing is
--     dropped); remove the column from that view first, then run this again;
--   * a function whose code mentions session_type is listed as a NOTICE
--     (Postgres doesn't track those): fix it, or it fails the next time it runs.
-- ==============================================================================

DO $$
DECLARE
  dep RECORD;
  fn RECORD;
  blocked TEXT := '';
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = 'public' AND table_name = 'tbl_sessions' AND column_name = 'session_type'
  ) THEN
    RAISE NOTICE 'tbl_sessions.session_type is already gone: nothing to do.';
    RETURN;
  END IF;

  -- Views (and other rewrite rules) that read the column
  FOR dep IN
    SELECT DISTINCT v.oid::regclass::text AS name
    FROM pg_depend d
    JOIN pg_rewrite r ON r.oid = d.objid
    JOIN pg_class v ON v.oid = r.ev_class
    JOIN pg_attribute a ON a.attrelid = d.refobjid AND a.attnum = d.refobjsubid
    WHERE d.refobjid = 'public.tbl_sessions'::regclass
      AND a.attname = 'session_type'
      AND v.oid <> 'public.tbl_sessions'::regclass
  LOOP
    blocked := blocked || ' ' || dep.name;
  END LOOP;
  IF blocked <> '' THEN
    RAISE EXCEPTION 'These views still use tbl_sessions.session_type:%. Take the column out of them first.', blocked;
  END IF;

  -- Functions whose code mentions the column (not tracked as dependencies)
  FOR fn IN
    SELECT p.oid::regprocedure::text AS name
    FROM pg_proc p
    JOIN pg_namespace n ON n.oid = p.pronamespace
    WHERE n.nspname NOT IN ('pg_catalog', 'information_schema')
      AND p.prosrc ILIKE '%session_type%'
  LOOP
    RAISE NOTICE 'Function % mentions session_type: update it, or it will fail when it runs.', fn.name;
  END LOOP;

  -- RESTRICT: if anything else still depends on the column, stop instead of dropping it too
  ALTER TABLE public.tbl_sessions DROP COLUMN session_type RESTRICT;
  RAISE NOTICE 'Dropped tbl_sessions.session_type.';
END $$;

-- Make the API (PostgREST) see the change right away
NOTIFY pgrst, 'reload schema';
