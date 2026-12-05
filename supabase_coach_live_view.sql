-- ==============================================================================
-- SmartAthlete: Coach live athlete view
-- Run this script in your Supabase SQL Editor (Dashboard -> SQL Editor -> New query).
-- Run supabase_session_progress.sql and supabase_coach_live_monitoring.sql first.
-- Safe to run more than once.
--
-- The athlete's phone uploads its live session screen in numbers (current drill time, the
-- drill's steps / jumps / reps / load / heart rate, session totals, sets done) with every
-- progress snapshot: every 10 s, and within 3 s of a new rep or jump. The coach taps an
-- athlete's live status to open the same screen the athlete sees.
--
-- Until this runs, the athlete app leaves the details out (nothing breaks) and the coach's
-- live view shows only time, heart rate and load.
-- ==============================================================================

ALTER TABLE public.tbl_session_progress ADD COLUMN IF NOT EXISTS live_detail JSONB;

NOTIFY pgrst, 'reload schema';
