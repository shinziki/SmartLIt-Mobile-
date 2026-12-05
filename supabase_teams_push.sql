-- ==============================================================================
-- SmartAthlete: Teams, part 3 - pushes and alerts stay inside one team
-- Run this script in your Supabase SQL Editor (Dashboard -> SQL Editor -> New query).
-- Run supabase_teams.sql and supabase_teams_lockdown.sql first. Safe to run more than once.
--
-- Before this, the database sent:
--   * "New training session" and "session starting" pushes to EVERY athlete phone
--   * "Training load unusually high" to EVERY coach phone
--   * live alerts (started / finished / left venue / confirm wearer) to every coach when a
--     session had no coach
--   * and a phone could register for pushes under any athlete or coach id it was given
--
-- After this:
--   * athletes are told only about their own team's sessions (and sessions they checked in to)
--   * coaches only get alerts about athletes on their own teams
--   * a phone always registers under the signed-in account, whatever id the app sends
--   * a coach with more than one team sees the team's name in each alert
--
-- This replaces functions from supabase_push_notifications.sql,
-- supabase_coach_live_monitoring.sql, supabase_supervision.sql,
-- supabase_training_alerts.sql and supabase_session_start_push.sql. If you run one of
-- those files again later, run this file again after it.
--
-- Also fixes the session read rule from supabase_teams_lockdown.sql: both apps read a
-- new session back the moment they save it, and the old rule (a list of session ids
-- made before the insert) refused that, so saving a session failed.
-- ==============================================================================

-- ── 0. Coaches can save a new session and read it back ───────────────────────

DROP POLICY IF EXISTS "sessions_read" ON public.tbl_sessions;
CREATE POLICY "sessions_read" ON public.tbl_sessions
    FOR SELECT TO authenticated
    USING (
      coach_id = (SELECT public.sa_my_coach_id())
      OR team_id = ANY ((SELECT public.sa_coach_team_ids())::BIGINT[])
      OR (team_id IS NOT NULL AND team_id = (SELECT public.sa_my_team_id()))
      OR id = ANY ((SELECT public.sa_athlete_session_ids())::BIGINT[])  -- older sessions they attended
    );

-- ── 1. Who gets what ─────────────────────────────────────────────────────────

-- Athletes a session is for: its team. A session from before teams (no team) is for the
-- teams of the coach who made it, the same as the apps show it.
CREATE OR REPLACE FUNCTION public.sa_session_team_athletes(p_team_id BIGINT, p_coach_id BIGINT)
RETURNS BIGINT[]
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = public
AS $$
  SELECT coalesce(array_agg(a.id), '{}')
  FROM public.tbl_athletes a
  WHERE a.team_id IS NOT NULL
    AND CASE
          WHEN p_team_id IS NOT NULL THEN a.team_id = p_team_id
          WHEN p_coach_id IS NOT NULL THEN a.team_id IN (SELECT t.id FROM public.tbl_teams t WHERE t.coach_id = p_coach_id)
          ELSE FALSE
        END
$$;

-- Coaches told about an athlete in a session: the session's coach and the coach of the
-- session's team (normally the same person). Without either: the athlete's team's coach.
-- Never every coach.
CREATE OR REPLACE FUNCTION public.sa_alert_coach_ids(p_session_id BIGINT, p_athlete_id BIGINT)
RETURNS BIGINT[]
LANGUAGE plpgsql STABLE SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  ids BIGINT[];
BEGIN
  IF p_session_id IS NOT NULL THEN
    SELECT array_remove(ARRAY[s.coach_id, t.coach_id], NULL) INTO ids
    FROM public.tbl_sessions s
    LEFT JOIN public.tbl_teams t ON t.id = s.team_id
    WHERE s.id = p_session_id;
  END IF;
  IF coalesce(cardinality(ids), 0) = 0 THEN
    SELECT array_remove(ARRAY[t.coach_id], NULL) INTO ids
    FROM public.tbl_athletes a
    JOIN public.tbl_teams t ON t.id = a.team_id
    WHERE a.id = p_athlete_id;
  END IF;
  RETURN coalesce(ids, '{}');
END $$;

-- " · Team name" when the team's coach runs more than one team, else ''
CREATE OR REPLACE FUNCTION public.sa_team_suffix(p_team_id BIGINT)
RETURNS TEXT
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = public
AS $$
  SELECT coalesce((
    SELECT ' · ' || t.name
    FROM public.tbl_teams t
    WHERE t.id = p_team_id
      AND t.coach_id IS NOT NULL
      AND (SELECT count(*) FROM public.tbl_teams o WHERE o.coach_id = t.coach_id) > 1
  ), '')
$$;

REVOKE ALL ON FUNCTION public.sa_session_team_athletes(BIGINT, BIGINT) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.sa_alert_coach_ids(BIGINT, BIGINT) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.sa_team_suffix(BIGINT) FROM PUBLIC, anon, authenticated;

-- ── 2. Phones register under the signed-in account only ─────────────────────
-- (The app sends its own id; it is ignored, so nobody can sign up for another coach's
--  or athlete's notifications.)

CREATE OR REPLACE FUNCTION public.register_coach_push_token(p_token TEXT, p_coach_id BIGINT, p_platform TEXT)
RETURNS VOID
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_coach BIGINT := public.sa_my_coach_id();
BEGIN
  IF v_coach IS NULL THEN
    RAISE EXCEPTION 'Only a coach can register for coach notifications' USING ERRCODE = '42501';
  END IF;
  INSERT INTO public.tbl_push_tokens (token, user_id, athlete_id, coach_id, platform, updated_at)
  VALUES (p_token, auth.uid(), NULL, v_coach, p_platform, now())
  ON CONFLICT (token) DO UPDATE
    SET user_id = auth.uid(), athlete_id = NULL, coach_id = EXCLUDED.coach_id,
        platform = EXCLUDED.platform, updated_at = now();
END $$;
REVOKE ALL ON FUNCTION public.register_coach_push_token(TEXT, BIGINT, TEXT) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.register_coach_push_token(TEXT, BIGINT, TEXT) TO authenticated;

-- An athlete signing in on a phone a coach used before takes the phone over completely
-- (coach_id cleared, so the athlete doesn't get coach alerts)
CREATE OR REPLACE FUNCTION public.register_push_token(p_token TEXT, p_athlete_id BIGINT, p_platform TEXT)
RETURNS VOID
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_athlete BIGINT := public.sa_my_athlete_id();
BEGIN
  IF v_athlete IS NULL THEN
    RAISE EXCEPTION 'Only an athlete can register for session notifications' USING ERRCODE = '42501';
  END IF;
  INSERT INTO public.tbl_push_tokens (token, user_id, athlete_id, coach_id, platform, updated_at)
  VALUES (p_token, auth.uid(), v_athlete, NULL, p_platform, now())
  ON CONFLICT (token) DO UPDATE
    SET user_id = auth.uid(), athlete_id = EXCLUDED.athlete_id, coach_id = NULL,
        platform = EXCLUDED.platform, updated_at = now();
END $$;
REVOKE ALL ON FUNCTION public.register_push_token(TEXT, BIGINT, TEXT) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.register_push_token(TEXT, BIGINT, TEXT) TO authenticated;

-- Phones registered before this under an id that isn't their own account lose that id
-- (the app registers again on its next start, under the right account)
UPDATE public.tbl_push_tokens pt
   SET coach_id = NULL
 WHERE pt.coach_id IS NOT NULL
   AND NOT EXISTS (
     SELECT 1 FROM auth.users u
     JOIN public.tbl_coaches c ON c.id = pt.coach_id
     WHERE u.id = pt.user_id
       AND c.email_hash = encode(extensions.digest(lower(btrim(u.email)), 'sha256'), 'hex'));

UPDATE public.tbl_push_tokens pt
   SET athlete_id = NULL
 WHERE pt.athlete_id IS NOT NULL
   AND NOT EXISTS (
     SELECT 1 FROM auth.users u
     JOIN public.tbl_athletes a ON a.id = pt.athlete_id
     WHERE u.id = pt.user_id
       AND a.email_hash = encode(extensions.digest(lower(btrim(u.email)), 'sha256'), 'hex'));

-- ── 3. "New training session": only the session's team ─────────────────────

CREATE OR REPLACE FUNCTION public.sa_notify_new_session() RETURNS TRIGGER
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = public, extensions
AS $$
DECLARE
  body_text TEXT;
  batch JSONB;
  audience BIGINT[];
BEGIN
  audience := public.sa_session_team_athletes(NEW.team_id, NEW.coach_id);
  IF cardinality(audience) = 0 THEN RETURN NEW; END IF;

  body_text := NEW.title
    || ' · ' || to_char(NEW.date, 'Mon DD')
    || CASE WHEN NEW.start_time IS NOT NULL AND NEW.start_time <> 'TBD' THEN ' · ' || NEW.start_time ELSE '' END
    || CASE WHEN NEW.location_type = 'at_home' THEN ' · 🏠 At Home'
            WHEN NEW.venue_name IS NOT NULL THEN ' · 📍 ' || NEW.venue_name
            ELSE '' END;

  FOR batch IN
    SELECT jsonb_agg(jsonb_build_object(
             'to', token,
             'title', 'New training session 🏀',
             'body', body_text,
             'sound', 'default',
             'priority', 'high',
             'channelId', 'session-alerts',
             'data', jsonb_build_object('type', 'new_session', 'sessionId', NEW.id)
           ))
    FROM (
      SELECT token, row_number() OVER (ORDER BY token) AS chunk  -- one phone per request: Expo rejects a request mixing tokens of different Expo projects
      FROM public.tbl_push_tokens
      WHERE athlete_id = ANY (audience)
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
  -- Never block creating the session because a notification failed
  RAISE WARNING 'SmartAthlete push failed: %', SQLERRM;
  RETURN NEW;
END $$;

DROP TRIGGER IF EXISTS trg_notify_new_session ON public.tbl_sessions;
CREATE TRIGGER trg_notify_new_session
  AFTER INSERT ON public.tbl_sessions
  FOR EACH ROW EXECUTE FUNCTION public.sa_notify_new_session();

-- ── 4. Live alerts to the coach: only that team's coach ─────────────────────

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
  coaches BIGINT[];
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

  SELECT s.id, s.title, s.coach_id, s.team_id INTO sess FROM public.tbl_sessions s WHERE s.id = NEW.session_id;
  IF NOT FOUND THEN RETURN NEW; END IF;

  coaches := public.sa_alert_coach_ids(NEW.session_id, NEW.athlete_id);
  IF cardinality(coaches) = 0 THEN RETURN NEW; END IF;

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
  body := body || public.sa_team_suffix(sess.team_id);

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
      WHERE coach_id = ANY (coaches)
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

-- ── 5. "Confirm the wearer": only that team's coach ─────────────────────────

CREATE OR REPLACE FUNCTION public.sa_notify_coach_supervision() RETURNS TRIGGER
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = public, extensions
AS $$
DECLARE
  sess RECORD;
  who TEXT;
  jersey TEXT;
  batch JSONB;
  coaches BIGINT[];
BEGIN
  IF NEW.supervision_status IS DISTINCT FROM 'pending' THEN RETURN NEW; END IF;
  IF TG_OP = 'UPDATE'
     AND OLD.supervision_status = 'pending'
     AND OLD.supervision_requested_at IS NOT DISTINCT FROM NEW.supervision_requested_at THEN
    RETURN NEW; -- same request uploaded again
  END IF;

  SELECT s.id, s.title, s.coach_id, s.team_id INTO sess FROM public.tbl_sessions s WHERE s.id = NEW.session_id;
  IF NOT FOUND THEN RETURN NEW; END IF;

  coaches := public.sa_alert_coach_ids(NEW.session_id, NEW.athlete_id);
  IF cardinality(coaches) = 0 THEN RETURN NEW; END IF;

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
             'body', sess.title || ' · watch taken off again. Check it''s them wearing it.'
                     || public.sa_team_suffix(sess.team_id),
             'sound', 'default',
             'priority', 'high',
             'channelId', 'session-alerts',
             'data', jsonb_build_object('type', 'coach_live', 'event', 'supervise',
                                        'sessionId', NEW.session_id, 'athleteId', NEW.athlete_id)
           ))
    FROM (
      SELECT token, row_number() OVER (ORDER BY token) AS chunk  -- one phone per request: Expo rejects a request mixing tokens of different Expo projects
      FROM public.tbl_push_tokens
      WHERE coach_id = ANY (coaches)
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

-- ── 6. "Training load unusually high": only the athlete's team's coach ──────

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
  v_team BIGINT;
  coaches BIGINT[];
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

  -- Once per athlete per day (kept even without a coach to tell: the apps show it too)
  INSERT INTO public.tbl_training_alerts (athlete_id, kind, value)
  VALUES (NEW.athlete_id, 'high_load', ratio)
  ON CONFLICT (athlete_id, kind, alert_day) DO NOTHING;
  IF NOT FOUND THEN RETURN NEW; END IF;

  -- The coach of the athlete's team (an athlete on no team: nobody)
  SELECT a.team_id, array_remove(ARRAY[t.coach_id], NULL) INTO v_team, coaches
  FROM public.tbl_athletes a
  LEFT JOIN public.tbl_teams t ON t.id = a.team_id
  WHERE a.id = NEW.athlete_id;
  IF coalesce(cardinality(coaches), 0) = 0 THEN RETURN NEW; END IF;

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
             'body', who || ': ACWR ' || to_char(ratio, 'FM0.00') || '. Consider reducing load.'
                     || public.sa_team_suffix(v_team),
             'sound', 'default',
             'priority', 'high',
             'channelId', 'session-alerts',
             'data', jsonb_build_object('type', 'coach_alert', 'event', 'high_load', 'athleteId', NEW.athlete_id)
           ))
    FROM (
      SELECT token, row_number() OVER (ORDER BY token) AS chunk
      FROM public.tbl_push_tokens
      WHERE coach_id = ANY (coaches)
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

-- ── 7. "Session starting" pushes: only the session's team ───────────────────
-- (Same schedule as supabase_session_start_push.sql; only who gets it changed.)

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
  audience BIGINT[];
BEGIN
  FOR s IN
    SELECT id, title, date, start_time, location_type, venue_name, team_id, coach_id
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

    -- The session's team, plus anyone who checked in to it
    SELECT array(
      SELECT unnest(public.sa_session_team_athletes(s.team_id, s.coach_id))
      UNION
      SELECT a.athlete_id FROM public.tbl_session_attendees a
      WHERE a.session_id = s.id AND a.athlete_id IS NOT NULL
    ) INTO audience;
    CONTINUE WHEN cardinality(audience) = 0;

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
        WHERE pt.athlete_id = ANY (audience)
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

-- ── 8. Check it ─────────────────────────────────────────────────────────────
-- Each phone, the account it belongs to, and that account's team:
SELECT
  CASE WHEN pt.coach_id IS NOT NULL THEN 'coach' WHEN pt.athlete_id IS NOT NULL THEN 'athlete' ELSE '(none: registers again on next app start)' END AS phone_of,
  coalesce(pt.coach_id, pt.athlete_id) AS account_id,
  CASE WHEN pt.coach_id IS NOT NULL
       THEN (SELECT string_agg(t.name, ', ' ORDER BY t.name) FROM public.tbl_teams t WHERE t.coach_id = pt.coach_id)
       ELSE (SELECT t.name FROM public.tbl_athletes a JOIN public.tbl_teams t ON t.id = a.team_id WHERE a.id = pt.athlete_id)
  END AS teams,
  pt.platform,
  pt.updated_at
FROM public.tbl_push_tokens pt
ORDER BY phone_of, account_id;
