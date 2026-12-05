-- ==============================================================================
-- SmartAthlete: Coach supervision after the watch comes off twice
-- Run this script in your Supabase SQL Editor (Dashboard -> SQL Editor -> New query).
-- Run supabase_wearer_verification.sql and supabase_coach_live_monitoring.sql first
-- (and supabase_athlete_names.sql for real names in the push). Safe to run more than once.
-- TEAMS: after running this file, run supabase_teams_push.sql again (it keeps these
-- pushes inside one team).
--
-- First time the watch comes off during a session: the athlete verifies on their phone
-- (phone beside the watch + face check), once. Second time (and every time after): the
-- athlete is under supervision. The watch stays locked (not counting) until the coach
-- confirms in the app that the athlete is the one wearing the watch.
--
--   supervision_status        pending   the athlete's phone asked the coach to confirm
--                             approved  the coach confirmed: the watch counts again
--                             rejected  the coach says it isn't the athlete: unverified
--   supervision_requested_at  when the phone asked (ties the coach's answer to that request)
--   supervision_decided_at    when the coach answered
-- ==============================================================================

ALTER TABLE public.tbl_session_progress ADD COLUMN IF NOT EXISTS supervision_status TEXT;
ALTER TABLE public.tbl_session_progress ADD COLUMN IF NOT EXISTS supervision_requested_at TIMESTAMPTZ;
ALTER TABLE public.tbl_session_progress ADD COLUMN IF NOT EXISTS supervision_decided_at TIMESTAMPTZ;

-- The phone keeps uploading "pending" until it hears the answer; that must not undo the
-- coach's decision. A new request (new requested_at) starts a new "pending".
CREATE OR REPLACE FUNCTION public.sa_keep_coach_supervision() RETURNS TRIGGER
LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'UPDATE'
     AND OLD.supervision_status IN ('approved', 'rejected')
     AND NEW.supervision_status = 'pending'
     AND NEW.supervision_requested_at IS NOT DISTINCT FROM OLD.supervision_requested_at THEN
    NEW.supervision_status := OLD.supervision_status;
    NEW.supervision_decided_at := OLD.supervision_decided_at;
  END IF;
  IF TG_OP = 'UPDATE' AND NEW.supervision_decided_at IS NULL THEN
    NEW.supervision_decided_at := OLD.supervision_decided_at;
  END IF;
  -- A new request clears the previous answer's time
  IF TG_OP = 'UPDATE' AND NEW.supervision_status = 'pending'
     AND NEW.supervision_requested_at IS DISTINCT FROM OLD.supervision_requested_at THEN
    NEW.supervision_decided_at := NULL;
  END IF;
  RETURN NEW;
END $$;

DROP TRIGGER IF EXISTS trg_session_progress_keep_supervision ON public.tbl_session_progress;
CREATE TRIGGER trg_session_progress_keep_supervision
  BEFORE UPDATE ON public.tbl_session_progress
  FOR EACH ROW EXECUTE FUNCTION public.sa_keep_coach_supervision();

-- Push the session's coach when an athlete needs confirming (also with the app closed)
CREATE OR REPLACE FUNCTION public.sa_notify_coach_supervision() RETURNS TRIGGER
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = public, extensions
AS $$
DECLARE
  sess RECORD;
  who TEXT;
  jersey TEXT;
  batch JSONB;
BEGIN
  IF NEW.supervision_status IS DISTINCT FROM 'pending' THEN RETURN NEW; END IF;
  IF TG_OP = 'UPDATE'
     AND OLD.supervision_status = 'pending'
     AND OLD.supervision_requested_at IS NOT DISTINCT FROM NEW.supervision_requested_at THEN
    RETURN NEW; -- same request uploaded again
  END IF;

  SELECT id, title, coach_id INTO sess FROM public.tbl_sessions WHERE id = NEW.session_id;
  IF NOT FOUND THEN RETURN NEW; END IF;

  BEGIN
    who := public.sa_athlete_real_name(NEW.athlete_id);
  EXCEPTION WHEN undefined_function THEN who := NULL;
  END;
  IF nullif(who, '') IS NULL THEN
    SELECT athlete_name INTO who FROM public.tbl_session_attendees
     WHERE session_id = NEW.session_id AND athlete_id = NEW.athlete_id;
  END IF;
  BEGIN
    SELECT jersey_number INTO jersey FROM public.tbl_athletes WHERE id = NEW.athlete_id;
  EXCEPTION WHEN undefined_column THEN jersey := NULL;
  END;
  who := coalesce(nullif(who, ''), 'Athlete #' || NEW.athlete_id);
  IF nullif(jersey, '') IS NOT NULL THEN who := '#' || jersey || ' ' || who; END IF;

  FOR batch IN
    SELECT jsonb_agg(jsonb_build_object(
             'to', token,
             'title', '👀 Confirm ' || who,
             'body', sess.title || ' · watch taken off again. Check it''s them wearing it.',
             'sound', 'default',
             'priority', 'high',
             'channelId', 'session-alerts',
             'data', jsonb_build_object('type', 'coach_live', 'event', 'supervise',
                                        'sessionId', NEW.session_id, 'athleteId', NEW.athlete_id)
           ))
    FROM (
      SELECT token, row_number() OVER (ORDER BY token) AS chunk  -- one phone per request: Expo rejects a request mixing tokens of different Expo projects
      FROM public.tbl_push_tokens
      WHERE coach_id IS NOT NULL AND (sess.coach_id IS NULL OR coach_id = sess.coach_id)
    ) t
    GROUP BY chunk
  LOOP
    PERFORM net.http_post(
      url := 'https://exp.host/--/api/v2/push/send',
      body := batch,
      headers := jsonb_build_object('Content-Type', 'application/json', 'Accept', 'application/json')
    );
  END LOOP;
  RETURN NEW;
EXCEPTION WHEN OTHERS THEN
  RAISE WARNING 'SmartAthlete supervision push failed: %', SQLERRM;
  RETURN NEW;
END $$;

DROP TRIGGER IF EXISTS trg_notify_coach_supervision ON public.tbl_session_progress;
CREATE TRIGGER trg_notify_coach_supervision
  AFTER INSERT OR UPDATE ON public.tbl_session_progress
  FOR EACH ROW EXECUTE FUNCTION public.sa_notify_coach_supervision();
