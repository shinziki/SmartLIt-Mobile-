-- ==============================================================================
-- SmartAthlete: "Your clock is ticking" push at session start (also with the app closed)
-- Run this script in your Supabase SQL Editor (Dashboard -> SQL Editor -> New query).
-- Run supabase_push_notifications.sql and supabase_session_progress.sql first.
-- Safe to run more than once.
-- TEAMS: after running this file, run supabase_teams_push.sql again (it keeps these
-- pushes inside one team).
--
-- The phone also sets its own alarm at the start time for sessions the athlete checked in
-- to, but Android can delay it, and many phones delete an app's alarms when the app is
-- swiped away. So the database sends a push too, every minute checking for sessions that
-- just started (pg_cron, runs on the server):
--
--   10 minutes before    to athletes who have NOT checked in yet: "starts in 10 minutes"
--   at the start time    to athletes who have NOT checked in yet (they have no phone alarm),
--                        and for an at-home session to everyone (no coach or team there)
--   3 minutes later      to every athlete who still hasn't started the session
--
-- Athletes who declined / were marked absent, or already started (have a live progress
-- row), get nothing. Each push is sent once per session (tbl_session_start_pushes).
--
-- Session times are stored as local text ("3:30 PM"); SA_TZ below says which time zone.
-- ==============================================================================

CREATE EXTENSION IF NOT EXISTS pg_cron;
CREATE EXTENSION IF NOT EXISTS pg_net WITH SCHEMA extensions;

-- What was already sent (so each push goes out once)
CREATE TABLE IF NOT EXISTS public.tbl_session_start_pushes (
  session_id BIGINT NOT NULL,
  kind       TEXT   NOT NULL,          -- 'soon' | 'start' | 'nudge'
  sent_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (session_id, kind)
);
ALTER TABLE public.tbl_session_start_pushes ENABLE ROW LEVEL SECURITY;  -- server only

-- Session start as a real moment ("3:30 PM" on its date, in the team's time zone)
CREATE OR REPLACE FUNCTION public.sa_session_starts_at(p_date DATE, p_time TEXT)
RETURNS TIMESTAMPTZ
LANGUAGE plpgsql STABLE
AS $$
DECLARE
  sa_tz CONSTANT TEXT := 'Asia/Manila';   -- SA_TZ: change if the team is elsewhere
  t TEXT;
BEGIN
  IF p_date IS NULL OR p_time IS NULL OR p_time = 'TBD' THEN RETURN NULL; END IF;
  -- Phones may write odd spaces ("3:30 PM"): keep digits, ':' and AM/PM only
  t := upper(regexp_replace(p_time, '[^0-9:APMapm]', '', 'g'));
  RETURN (p_date + to_timestamp(t, 'HH12:MIAM')::time) AT TIME ZONE sa_tz;
EXCEPTION WHEN OTHERS THEN
  BEGIN
    RETURN (p_date + p_time::time) AT TIME ZONE sa_tz;   -- "15:30"
  EXCEPTION WHEN OTHERS THEN
    RETURN NULL;
  END;
END $$;

CREATE OR REPLACE FUNCTION public.sa_push_session_starts()
RETURNS VOID
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = public, extensions
AS $$
DECLARE
  s RECORD;
  starts TIMESTAMPTZ;
  kind TEXT;
  batch JSONB;
  where_text TEXT;
BEGIN
  FOR s IN
    SELECT id, title, date, start_time, location_type, venue_name
    FROM public.tbl_sessions
    WHERE date BETWEEN (now() AT TIME ZONE 'UTC')::date - 1 AND (now() AT TIME ZONE 'UTC')::date + 1
  LOOP
    starts := public.sa_session_starts_at(s.date, s.start_time);
    CONTINUE WHEN starts IS NULL;

    IF now() >= starts + interval '3 minutes' AND now() < starts + interval '15 minutes' THEN
      kind := 'nudge';
    ELSIF now() >= starts AND now() < starts + interval '3 minutes' THEN
      kind := 'start';
    ELSIF now() >= starts - interval '10 minutes' AND now() < starts THEN
      kind := 'soon';
    ELSE
      CONTINUE;
    END IF;

    -- Once per session and kind
    INSERT INTO public.tbl_session_start_pushes (session_id, kind) VALUES (s.id, kind)
    ON CONFLICT DO NOTHING;
    CONTINUE WHEN NOT FOUND;

    where_text := CASE WHEN s.location_type = 'at_home' THEN 'At home'
                       ELSE coalesce(nullif(s.venue_name, ''), 'the venue') END;

    FOR batch IN
      SELECT jsonb_agg(jsonb_build_object(
               'to', t.token,
               'title', CASE kind
                          WHEN 'soon'  THEN '🔔 Session starts in '
                                            || greatest(1, ceil(extract(epoch FROM starts - now()) / 60))::int
                                            || ' minutes'
                          WHEN 'start' THEN '⏰ Your session is starting'
                          ELSE '⏰ You haven''t started yet' END,
               'body', CASE kind
                         WHEN 'soon' THEN s.title || ' · ' || where_text
                                          || '. Check in, put on your watch and get ready to start.'
                         ELSE s.title || ' · ' || where_text || '. Your clock is ticking — '
                              || CASE WHEN kind = 'start' THEN 'check in and start your session now.'
                                      ELSE 'open SmartAthlete and start your session now.' END
                       END,
               'sound', 'default',
               'priority', 'high',
               'channelId', 'session-alerts',
               'data', jsonb_build_object('type', 'session_start', 'sessionId', s.id::text, 'kind', kind)
             ))
      FROM (
        SELECT pt.token, row_number() OVER (ORDER BY pt.token) AS chunk  -- one phone per request: Expo rejects a request mixing tokens of different Expo projects
        FROM public.tbl_push_tokens pt
        WHERE pt.athlete_id IS NOT NULL
          -- declined / absent: nothing
          AND NOT EXISTS (
            SELECT 1 FROM public.tbl_session_attendees a
            WHERE a.session_id = s.id AND a.athlete_id = pt.athlete_id
              AND a.status IN ('declined', 'absent'))
          -- already started (live progress uploaded): nothing
          AND NOT EXISTS (
            SELECT 1 FROM public.tbl_session_progress p
            WHERE p.session_id = s.id AND p.athlete_id = pt.athlete_id)
          -- before / at the start only those not checked in (the others' phones ring themselves),
          -- except the start of an at-home session: nobody else is there to say it's time, and
          -- the phone's own alarm is often dropped (app swiped away, battery saver). When it was,
          -- a checked-in athlete at home heard nothing (QA 2026-12-03)
          AND (kind = 'nudge'
               OR (kind = 'start' AND s.location_type = 'at_home')
               OR NOT EXISTS (
            SELECT 1 FROM public.tbl_session_attendees a
            WHERE a.session_id = s.id AND a.athlete_id = pt.athlete_id))
      ) t
      GROUP BY t.chunk
    LOOP
      PERFORM net.http_post(
        url := 'https://exp.host/--/api/v2/push/send',
        body := batch,
        headers := jsonb_build_object('Content-Type', 'application/json', 'Accept', 'application/json')
      );
    END LOOP;
  END LOOP;
EXCEPTION WHEN OTHERS THEN
  RAISE WARNING 'SmartAthlete session-start push failed: %', SQLERRM;
END $$;
REVOKE ALL ON FUNCTION public.sa_push_session_starts() FROM PUBLIC, anon, authenticated;

-- Every minute (replaces an earlier schedule with the same name)
DO $$
BEGIN
  PERFORM cron.unschedule('sa-session-start-push')
  WHERE EXISTS (SELECT 1 FROM cron.job WHERE jobname = 'sa-session-start-push');
END $$;
SELECT cron.schedule('sa-session-start-push', '* * * * *', 'SELECT public.sa_push_session_starts()');

-- ==============================================================================
-- Check it:
--   SELECT * FROM cron.job WHERE jobname = 'sa-session-start-push';
--   SELECT * FROM cron.job_run_details ORDER BY start_time DESC LIMIT 5;
--   SELECT * FROM public.tbl_session_start_pushes ORDER BY sent_at DESC LIMIT 10;
--   SELECT public.sa_session_starts_at(date, start_time), * FROM public.tbl_sessions
--     ORDER BY date DESC LIMIT 5;    -- start times read correctly?
-- ==============================================================================
