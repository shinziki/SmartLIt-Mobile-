-- ==============================================================================
-- SmartAthlete: Training alerts pushed to coaches (Notification Module)
-- Run this script in your Supabase SQL Editor (Dashboard -> SQL Editor -> New query).
-- Run supabase_push_notifications.sql and supabase_coach_live_monitoring.sql first.
-- Safe to run more than once.
-- TEAMS: after running this file, run supabase_teams_push.sql again (it keeps these
-- pushes inside one team).
--
-- When an athlete's finished session reaches the server, the database recomputes that
-- athlete's ACWR (same formula as Mobile/lib/workload.ts):
--     acute   = (1/7)  x total load of the last 7 days
--     chronic = (1/28) x total load of the last 28 days
--     ACWR    = acute / chronic   (only once 28 days have passed since the first session)
-- If it is above 1.5 ("training load unusually high"), every coach phone gets a push,
-- at most once per athlete per day, even when the coach app is closed.
-- The apps also show high-load, recovery, goal and sync alerts themselves
-- (Mobile/lib/trainingAlerts.ts).
-- ==============================================================================

CREATE TABLE IF NOT EXISTS public.tbl_training_alerts (
    id          BIGSERIAL PRIMARY KEY,
    athlete_id  BIGINT NOT NULL,
    kind        TEXT NOT NULL,              -- 'high_load'
    value       DOUBLE PRECISION,           -- e.g. the ACWR
    alert_day   DATE NOT NULL DEFAULT current_date,
    created_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
    CONSTRAINT uq_training_alert UNIQUE (athlete_id, kind, alert_day)
);

ALTER TABLE public.tbl_training_alerts ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS "training_alerts_staff_read" ON public.tbl_training_alerts;
CREATE POLICY "training_alerts_staff_read" ON public.tbl_training_alerts
    FOR SELECT TO authenticated USING (public.sa_is_coach());

CREATE OR REPLACE FUNCTION public.sa_notify_high_load() RETURNS TRIGGER
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = public, extensions
AS $$
DECLARE
  first_at TIMESTAMPTZ;
  acute DOUBLE PRECISION;
  chronic DOUBLE PRECISION;
  ratio DOUBLE PRECISION;
  who TEXT;
  jersey TEXT;
  batch JSONB;
BEGIN
  IF NEW.athlete_id IS NULL THEN RETURN NEW; END IF;

  SELECT min(completed_at) INTO first_at FROM public.tbl_session_metrics WHERE athlete_id = NEW.athlete_id;
  IF first_at IS NULL OR current_date - first_at::date + 1 < 28 THEN RETURN NEW; END IF;

  SELECT coalesce(sum(player_load_au) FILTER (WHERE completed_at::date > current_date - 7), 0) / 7.0,
         coalesce(sum(player_load_au) FILTER (WHERE completed_at::date > current_date - 28), 0) / 28.0
    INTO acute, chronic
    FROM public.tbl_session_metrics
   WHERE athlete_id = NEW.athlete_id AND completed_at <= now();
  IF chronic <= 0 THEN RETURN NEW; END IF;
  ratio := acute / chronic;
  IF ratio <= 1.5 THEN RETURN NEW; END IF;

  -- Once per athlete per day
  INSERT INTO public.tbl_training_alerts (athlete_id, kind, value)
  VALUES (NEW.athlete_id, 'high_load', ratio)
  ON CONFLICT (athlete_id, kind, alert_day) DO NOTHING;
  IF NOT FOUND THEN RETURN NEW; END IF;

  BEGIN
    who := public.sa_athlete_real_name(NEW.athlete_id);
  EXCEPTION WHEN undefined_function THEN who := NULL;
  END;
  BEGIN
    SELECT jersey_number INTO jersey FROM public.tbl_athletes WHERE id = NEW.athlete_id;
  EXCEPTION WHEN undefined_column THEN jersey := NULL;
  END;
  who := coalesce(nullif(who, ''), 'Athlete #' || NEW.athlete_id);
  IF nullif(jersey, '') IS NOT NULL THEN who := '#' || jersey || ' ' || who; END IF;

  FOR batch IN
    SELECT jsonb_agg(jsonb_build_object(
             'to', token,
             'title', '⚠ Training load unusually high',
             'body', who || ': ACWR ' || to_char(ratio, 'FM0.00') || '. Consider reducing load.',
             'sound', 'default',
             'priority', 'high',
             'channelId', 'session-alerts',
             'data', jsonb_build_object('type', 'coach_alert', 'event', 'high_load', 'athleteId', NEW.athlete_id)
           ))
    FROM (
      SELECT token, row_number() OVER (ORDER BY token) AS chunk
      FROM public.tbl_push_tokens
      WHERE coach_id IS NOT NULL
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
  RAISE WARNING 'SmartAthlete high-load push failed: %', SQLERRM;
  RETURN NEW;
END $$;

DROP TRIGGER IF EXISTS trg_notify_high_load ON public.tbl_session_metrics;
CREATE TRIGGER trg_notify_high_load
  AFTER INSERT ON public.tbl_session_metrics
  FOR EACH ROW EXECUTE FUNCTION public.sa_notify_high_load();
