-- ==============================================================================
-- SmartAthlete: TEMPORARY - reopen the tables while the team-aware apps aren't out yet
-- Run this script in your Supabase SQL Editor (Dashboard -> SQL Editor -> New query).
-- Safe to run more than once.
--
-- supabase_teams_lockdown.sql (part 2) closes the tables to signed-out users. The apps
-- installed today look the account up BEFORE signing in, so with part 2 live nobody can
-- sign in on them. This puts back the old open access (as it was before part 2) on the
-- tables those apps need, without removing the team rules. Teams are NOT kept apart
-- while this is in place.
--
-- When everyone has the updated apps, run supabase_teams_lockdown.sql again: it removes
-- every policy first, these "tmp_open_" ones included.
-- ==============================================================================

DO $$
DECLARE
  t TEXT;
BEGIN
  FOREACH t IN ARRAY ARRAY[
    'tbl_athletes', 'tbl_coaches', 'tbl_sessions', 'tbl_session_attendees',
    'tbl_session_metrics', 'tbl_session_progress', 'tbl_device_links'
  ] LOOP
    EXECUTE format('DROP POLICY IF EXISTS %I ON public.%I', 'tmp_open_' || t, t);
    EXECUTE format(
      'CREATE POLICY %I ON public.%I FOR ALL TO anon, authenticated USING (true) WITH CHECK (true)',
      'tmp_open_' || t, t);
  END LOOP;
END $$;

-- Photos were readable by every signed-in user before part 2
DROP POLICY IF EXISTS "tmp_open_tbl_profile_photos" ON public.tbl_profile_photos;
CREATE POLICY "tmp_open_tbl_profile_photos" ON public.tbl_profile_photos
    FOR SELECT TO authenticated USING (true);
