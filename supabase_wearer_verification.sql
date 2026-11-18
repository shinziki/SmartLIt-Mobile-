-- ==============================================================================
-- SmartAthlete: Wearer verification (is the athlete really wearing their own watch?)
-- Run this script in your Supabase SQL Editor (Dashboard -> SQL Editor -> New query).
-- Safe to run more than once.
--
-- The phone verifies the athlete (fingerprint / face on their own phone, with the phone
-- next to the watch) at check-in, at session start, after the watch comes off the wrist,
-- and at random re-checks during the session. The result is kept on the athlete's live
-- progress row so the coach sees it on the session roster:
--
--   verify_status   verified    every check passed
--                   checking    a check is waiting for the athlete (grace period running)
--                   unverified  a check failed or timed out -> pending coach review
--                   cleared     the coach reviewed it and kept the attendance
--                   absent      the coach reviewed it and marked the athlete absent
--   verify_reason   why the last check was needed / failed:
--                   off_wrist | random_check | wrist_blip | hr_jump | hr_profile | phone_far |
--                   face_mismatch | timeout
--   verify_fails    how many checks failed or timed out this session
-- ==============================================================================

ALTER TABLE public.tbl_session_progress ADD COLUMN IF NOT EXISTS verify_status TEXT;
ALTER TABLE public.tbl_session_progress ADD COLUMN IF NOT EXISTS verify_reason TEXT;
ALTER TABLE public.tbl_session_progress ADD COLUMN IF NOT EXISTS verify_fails INTEGER NOT NULL DEFAULT 0;
ALTER TABLE public.tbl_session_progress ADD COLUMN IF NOT EXISTS verified_at TIMESTAMPTZ;
-- When the coach reviewed an unverified session
ALTER TABLE public.tbl_session_progress ADD COLUMN IF NOT EXISTS verify_reviewed_at TIMESTAMPTZ;

-- Attendance can now also be 'absent' (set by the coach after reviewing an unverified session)
-- tbl_session_attendees.status: 'accepted' | 'attended' | 'late' | 'declined' | 'absent'

-- The athlete's phone must not undo the coach's decision. Once the coach has set
-- cleared / absent, later uploads from the phone keep that decision.
CREATE OR REPLACE FUNCTION public.sa_keep_coach_verify_review() RETURNS TRIGGER
LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'UPDATE'
     AND OLD.verify_status IN ('cleared', 'absent')
     AND NEW.verify_reviewed_at IS NOT DISTINCT FROM OLD.verify_reviewed_at THEN
    NEW.verify_status := OLD.verify_status;
  END IF;
  RETURN NEW;
END $$;

DROP TRIGGER IF EXISTS trg_session_progress_keep_review ON public.tbl_session_progress;
CREATE TRIGGER trg_session_progress_keep_review
  BEFORE UPDATE ON public.tbl_session_progress
  FOR EACH ROW EXECUTE FUNCTION public.sa_keep_coach_verify_review();

-- ── Coach roster: the athlete's photo next to their check-in ──
-- Filled automatically with the signed-in athlete's login when they check in, so the
-- coach can compare the face in the profile photo with the person wearing the watch.
ALTER TABLE public.tbl_session_attendees ADD COLUMN IF NOT EXISTS user_id UUID DEFAULT auth.uid();
