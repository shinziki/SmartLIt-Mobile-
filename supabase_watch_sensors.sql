-- ==============================================================================
-- SmartAthlete: Watch sensor summaries per session (acceleration and wrist orientation)
-- Run this script in your Supabase SQL Editor (Dashboard -> SQL Editor -> New query).
-- Run supabase_movement_metrics.sql first. Safe to run more than once. Apps that run
-- before this keep working (the columns are just left out of their uploads).
--
--   watch_load_au  accelerometer PlayerLoad from the watch (sum of acceleration change, AU).
--                  player_load_au stays the session load (RPE x minutes) used for ACWR.
--   accelerations  (supabase_movement_metrics.sql) now counted on the watch from its
--                  accelerometer: explosive starts from calm (< 0.2 g) to vigorous
--                  (> 0.7 g) within 1 s.
--   orientation    seconds in each wrist orientation, from the gravity direction:
--                  {"vertical": s, "faceUp": s, "faceDown": s, "side": s}
--                    vertical  forearm within ~30° of vertical (arm hanging or raised)
--                    faceUp    screen facing up (e.g. lying back, plank on the forearms)
--                    faceDown  screen facing down
--                    side      forearm level, wrist turned (e.g. running arm swing)
-- ==============================================================================

ALTER TABLE public.tbl_session_metrics ADD COLUMN IF NOT EXISTS watch_load_au DOUBLE PRECISION;
ALTER TABLE public.tbl_session_metrics ADD COLUMN IF NOT EXISTS orientation JSONB;
