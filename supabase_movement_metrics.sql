-- ==============================================================================
-- SmartAthlete: Movement analytics per session (sprints, accelerations, top speed)
-- Run this script in your Supabase SQL Editor (Dashboard -> SQL Editor -> New query).
-- Safe to run more than once. Apps that run before this keep working (the columns are
-- just left out of their uploads).
--
--   sprints             times the athlete held >= 14 km/h for 1.5 s or more
--   accelerations       bursts of +5 km/h within 2 s from a slow start (< 8 km/h)
--   max_speed_kmh       top speed reached
--   high_speed_seconds  time spent at >= 14 km/h
-- Speeds are estimated on the wrist (cadence x step length), see Mobile/lib/movementAnalytics.ts.
-- ==============================================================================

ALTER TABLE public.tbl_session_metrics ADD COLUMN IF NOT EXISTS sprints INTEGER;
ALTER TABLE public.tbl_session_metrics ADD COLUMN IF NOT EXISTS accelerations INTEGER;
ALTER TABLE public.tbl_session_metrics ADD COLUMN IF NOT EXISTS max_speed_kmh DOUBLE PRECISION;
ALTER TABLE public.tbl_session_metrics ADD COLUMN IF NOT EXISTS high_speed_seconds INTEGER;
