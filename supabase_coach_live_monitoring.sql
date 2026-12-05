-- ==============================================================================
-- SmartAthlete: Coach live monitoring + start / finish notifications
-- Run this script in your Supabase SQL Editor (Dashboard -> SQL Editor -> New query).
-- Run supabase_session_progress.sql, supabase_push_notifications.sql,
-- supabase_wearer_verification.sql and supabase_face_verification.sql first.
-- Safe to run more than once.
-- TEAMS: after running this file, run supabase_teams_push.sql again (it keeps these
-- pushes inside one team).
--
--   1. Live details on each athlete's progress row (watch on wrist, heart rate, ...)
--   2. Realtime: coach screens update the moment an athlete's phone uploads
--   3. Coach phones register for push notifications
--   4. The database pushes to the session's coach when an athlete starts, finishes,
--      leaves the venue, or can't be verified as the wearer (also with the app closed)
-- ==============================================================================

-- ── 1. Live details (sent by the athlete's phone every 30 s and on every change) ──
ALTER TABLE public.tbl_session_progress ADD COLUMN IF NOT EXISTS live_on_wrist BOOLEAN;
ALTER TABLE public.tbl_session_progress ADD COLUMN IF NOT EXISTS live_heart_rate INTEGER;
ALTER TABLE public.tbl_session_progress ADD COLUMN IF NOT EXISTS live_watch_connected BOOLEAN;
ALTER TABLE public.tbl_session_progress ADD COLUMN IF NOT EXISTS live_paused BOOLEAN;
-- When the athlete started (first upload of this session)
ALTER TABLE public.tbl_session_progress ADD COLUMN IF NOT EXISTS started_at TIMESTAMPTZ;

-- ── 2. Realtime ──
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_publication_tables
                 WHERE pubname = 'supabase_realtime' AND schemaname = 'public' AND tablename = 'tbl_session_progress') THEN
    ALTER PUBLICATION supabase_realtime ADD TABLE public.tbl_session_progress;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_publication_tables
                 WHERE pubname = 'supabase_realtime' AND schemaname = 'public' AND tablename = 'tbl_session_attendees') THEN
    ALTER PUBLICATION supabase_realtime ADD TABLE public.tbl_session_attendees;
  END IF;
END $$;

-- ── 3. Coach push tokens ──
-- (Athlete tokens have athlete_id; coach tokens have coach_id. The "new session" push
--  only goes to athlete tokens.)
ALTER TABLE public.tbl_push_tokens ADD COLUMN IF NOT EXISTS coach_id BIGINT;
CREATE INDEX IF NOT EXISTS idx_push_tokens_coach ON public.tbl_push_tokens (coach_id);

CREATE OR REPLACE FUNCTION public.register_coach_push_token(p_token TEXT, p_coach_id BIGINT, p_platform TEXT)
RETURNS VOID
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  IF NOT public.sa_is_coach() THEN
    RAISE EXCEPTION 'Only a coach can register for coach notifications' USING ERRCODE = '42501';
  END IF;
  INSERT INTO public.tbl_push_tokens (token, user_id, athlete_id, coach_id, platform, updated_at)
  VALUES (p_token, auth.uid(), NULL, p_coach_id, p_platform, now())
  ON CONFLICT (token) DO UPDATE
    SET user_id = auth.uid(), athlete_id = NULL, coach_id = EXCLUDED.coach_id,
        platform = EXCLUDED.platform, updated_at = now();
END $$;
REVOKE ALL ON FUNCTION public.register_coach_push_token(TEXT, BIGINT, TEXT) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.register_coach_push_token(TEXT, BIGINT, TEXT) TO authenticated;

-- An athlete signing in on a phone a coach used before takes the phone over completely:
-- clear coach_id too, so the athlete doesn't get coach alerts and gets "new session" pushes
CREATE OR REPLACE FUNCTION public.register_push_token(p_token TEXT, p_athlete_id BIGINT, p_platform TEXT)
RETURNS VOID
LANGUAGE sql SECURITY DEFINER SET search_path = public AS $$
  INSERT INTO public.tbl_push_tokens (token, user_id, athlete_id, coach_id, platform, updated_at)
  VALUES (p_token, auth.uid(), p_athlete_id, NULL, p_platform, now())
  ON CONFLICT (token) DO UPDATE
    SET user_id = auth.uid(), athlete_id = EXCLUDED.athlete_id, coach_id = NULL,
        platform = EXCLUDED.platform, updated_at = now();
$$;
REVOKE ALL ON FUNCTION public.register_push_token(TEXT, BIGINT, TEXT) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.register_push_token(TEXT, BIGINT, TEXT) TO authenticated;

-- ── 4. Pushes to the coach ──
CREATE OR REPLACE FUNCTION public.sa_notify_coach_progress() RETURNS TRIGGER
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = public, extensions
AS $$
DECLARE
  sess RECORD;
  who TEXT;
  jersey TEXT;
  title TEXT;
  body TEXT;
  kind TEXT;
  mins INTEGER;
  batch JSONB;
BEGIN
  -- Which event is this?
  IF TG_OP = 'INSERT' AND NEW.status = 'in_progress' THEN
    kind := 'started';
  ELSIF NEW.status = 'completed' AND (TG_OP = 'INSERT' OR OLD.status IS DISTINCT FROM 'completed') THEN
    kind := 'finished';
  ELSIF NEW.boundary_status IN ('outside', 'stopped')
        AND (TG_OP = 'INSERT' OR OLD.boundary_status IS DISTINCT FROM NEW.boundary_status) THEN
    kind := 'left_venue';
  ELSIF NEW.verify_status = 'unverified'
        AND NEW.verify_reason IS DISTINCT FROM 'coach_rejected' -- the coach decided it
        AND (TG_OP = 'INSERT' OR OLD.verify_status IS DISTINCT FROM 'unverified') THEN
    kind := 'unverified';
  ELSE
    RETURN NEW;
  END IF;

  SELECT id, title, coach_id INTO sess FROM public.tbl_sessions WHERE id = NEW.session_id;
  IF NOT FOUND THEN RETURN NEW; END IF;

  -- Real name (supabase_athlete_names.sql); the attendee row only has the masked one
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
  mins := round(coalesce(NEW.elapsed_seconds, 0) / 60.0);

  CASE kind
    WHEN 'started' THEN
      title := '▶ ' || who || ' started';
      body := sess.title || ' · training now';
    WHEN 'finished' THEN
      title := '🏁 ' || who || ' finished';
      body := sess.title || ' · ' || mins || ' min · ' || NEW.drills_completed || '/' || NEW.total_drills || ' drills';
    WHEN 'left_venue' THEN
      title := '⛔ ' || who || ' left the venue';
      body := sess.title || CASE WHEN NEW.boundary_status = 'stopped' THEN ' · session auto-stopped' ELSE '' END;
    ELSE
      title := '⚠ ' || who || ': wearer not verified';
      body := sess.title || ' · review on the session roster';
  END CASE;

  -- The session's coach (every coach when the session has none)
  FOR batch IN
    SELECT jsonb_agg(jsonb_build_object(
             'to', token,
             'title', title,
             'body', body,
             'sound', 'default',
             'priority', 'high',
             'channelId', 'session-alerts',
             'data', jsonb_build_object('type', 'coach_live', 'event', kind,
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
  -- Never block the athlete's upload because a notification failed
  RAISE WARNING 'SmartAthlete coach push failed: %', SQLERRM;
  RETURN NEW;
END $$;

DROP TRIGGER IF EXISTS trg_notify_coach_progress ON public.tbl_session_progress;
CREATE TRIGGER trg_notify_coach_progress
  AFTER INSERT OR UPDATE ON public.tbl_session_progress
  FOR EACH ROW EXECUTE FUNCTION public.sa_notify_coach_progress();

-- First upload of the session = when the athlete started
CREATE OR REPLACE FUNCTION public.sa_progress_started_at() RETURNS TRIGGER
LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'INSERT' THEN
    NEW.started_at := coalesce(NEW.started_at, NEW.recorded_at - make_interval(secs => coalesce(NEW.elapsed_seconds, 0)));
  ELSE
    NEW.started_at := coalesce(OLD.started_at, NEW.started_at);
  END IF;
  RETURN NEW;
END $$;

DROP TRIGGER IF EXISTS trg_progress_started_at ON public.tbl_session_progress;
CREATE TRIGGER trg_progress_started_at
  BEFORE INSERT OR UPDATE ON public.tbl_session_progress
  FOR EACH ROW EXECUTE FUNCTION public.sa_progress_started_at();
