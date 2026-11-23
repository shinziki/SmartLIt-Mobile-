-- ==============================================================================
-- SmartAthlete: Jump integrity (jumps the watch did not count)
-- Run this script in your Supabase SQL Editor (Dashboard -> SQL Editor -> New query).
-- Run supabase_session_progress.sql first. Safe to run more than once.
--
-- Jumps are counted on the watch only. A movement shaped like a jump is NOT counted when
-- the watch sees no real leg push-off, foot-landing shock or landing absorption (e.g. the
-- arm swung up and down to fake jumps), or when the heart rate does not rise the way it
-- does when really jumping. The athlete phone uploads how many were turned down, so the
-- coach sees "N jumps not counted" on the session roster.
--
-- Until this runs, the app simply leaves the number out (nothing breaks).
-- ==============================================================================

ALTER TABLE public.tbl_session_progress ADD COLUMN IF NOT EXISTS jumps_rejected INTEGER;

NOTIFY pgrst, 'reload schema';
