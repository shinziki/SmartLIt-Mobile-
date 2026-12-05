-- ==============================================================================
-- SmartAthlete: Keep teams apart  (part 2 of 2)
-- Run this script in your Supabase SQL Editor (Dashboard -> SQL Editor -> New query).
-- Run supabase_teams.sql (part 1) first. Safe to run more than once.
--
-- !! Run this ONLY after the updated Mobile and Web apps are in everyone's hands. !!
-- Older apps read the account tables before signing in, let coaches in without a
-- Supabase Auth login, and create sessions without a team; after this script all of
-- that is refused, and those apps will show empty lists or fail to sign in.
--
-- After this runs, every table below answers only to signed-in users, and only with:
--   * a coach:   their own account, their teams, the athletes on those teams, and
--                those athletes' sessions, attendance, metrics, alerts, photos, consents
--   * an athlete: their own account and data, their team, and their team's sessions
--                (with teammates' attendance for those sessions)
-- Signed-out users get nothing from the tables; sign-in, sign-up and forgot-password
-- go through the functions in part 1.
--
-- Every existing policy on these tables is replaced, including the old "Allow public"
-- ones and any added in the Dashboard. To undo in an emergency, see the end of the file.
-- ==============================================================================

-- ── 1. What the signed-in user may see ──────────────────────────────────────

-- Athletes: yourself, plus (for a coach) everyone on your teams
CREATE OR REPLACE FUNCTION public.sa_visible_athlete_ids() RETURNS BIGINT[]
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = public, extensions
AS $$
  SELECT coalesce(array_agg(id), '{}'::BIGINT[])
  FROM public.tbl_athletes
  WHERE id = public.sa_my_athlete_id()
     OR (team_id IS NOT NULL AND team_id = ANY (public.sa_coach_team_ids()))
$$;

-- Logins (auth.users ids, used by the photo / consent / injury / device tables):
-- yourself, the visible athletes, and for an athlete their team's coach
CREATE OR REPLACE FUNCTION public.sa_visible_user_ids() RETURNS UUID[]
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = public, auth, extensions
AS $$
  WITH hashes AS (
    SELECT email_hash FROM public.tbl_athletes
    WHERE id = ANY (public.sa_visible_athlete_ids()) AND email_hash IS NOT NULL
    UNION
    SELECT c.email_hash FROM public.tbl_coaches c
    JOIN public.tbl_teams t ON t.coach_id = c.id
    WHERE t.id = public.sa_my_team_id() AND c.email_hash IS NOT NULL
  )
  SELECT coalesce(array_agg(DISTINCT u.id), '{}'::UUID[])
  FROM auth.users u
  WHERE u.id = auth.uid()
     OR encode(extensions.digest(lower(trim(u.email)), 'sha256'), 'hex') IN (SELECT email_hash FROM hashes)
$$;

-- Sessions a coach runs: made by them, or for one of their teams
CREATE OR REPLACE FUNCTION public.sa_coach_session_ids() RETURNS BIGINT[]
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = public, extensions
AS $$
  SELECT coalesce(array_agg(id), '{}'::BIGINT[])
  FROM public.tbl_sessions
  WHERE public.sa_my_coach_id() IS NOT NULL
    AND (coach_id = public.sa_my_coach_id() OR team_id = ANY (public.sa_coach_team_ids()))
$$;

-- Sessions of the athlete's team
CREATE OR REPLACE FUNCTION public.sa_team_session_ids() RETURNS BIGINT[]
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = public, extensions
AS $$
  SELECT coalesce(array_agg(id), '{}'::BIGINT[])
  FROM public.tbl_sessions
  WHERE team_id IS NOT NULL AND team_id = public.sa_my_team_id()
$$;

-- Sessions an athlete sees: their team's, plus older ones they attended (history)
CREATE OR REPLACE FUNCTION public.sa_athlete_session_ids() RETURNS BIGINT[]
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = public, extensions
AS $$
  SELECT coalesce(array_agg(DISTINCT id), '{}'::BIGINT[])
  FROM (
    SELECT unnest(public.sa_team_session_ids()) AS id
    UNION
    SELECT session_id FROM public.tbl_session_attendees
    WHERE athlete_id = public.sa_my_athlete_id()
  ) s
$$;

REVOKE ALL ON FUNCTION public.sa_visible_athlete_ids() FROM PUBLIC;
REVOKE ALL ON FUNCTION public.sa_visible_user_ids() FROM PUBLIC;
REVOKE ALL ON FUNCTION public.sa_coach_session_ids() FROM PUBLIC;
REVOKE ALL ON FUNCTION public.sa_team_session_ids() FROM PUBLIC;
REVOKE ALL ON FUNCTION public.sa_athlete_session_ids() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.sa_visible_athlete_ids() TO authenticated;
GRANT EXECUTE ON FUNCTION public.sa_visible_user_ids() TO authenticated;
GRANT EXECUTE ON FUNCTION public.sa_coach_session_ids() TO authenticated;
GRANT EXECUTE ON FUNCTION public.sa_team_session_ids() TO authenticated;
GRANT EXECUTE ON FUNCTION public.sa_athlete_session_ids() TO authenticated;

-- ── 2. Clear out every existing policy on these tables ──────────────────────

DO $$
DECLARE
  r RECORD;
BEGIN
  FOR r IN
    SELECT schemaname, tablename, policyname
    FROM pg_policies
    WHERE schemaname = 'public' AND tablename IN (
      'tbl_teams', 'tbl_athletes', 'tbl_coaches', 'tbl_sessions', 'tbl_session_attendees',
      'tbl_session_metrics', 'tbl_session_progress', 'tbl_training_alerts',
      'tbl_athlete_injuries', 'tbl_privacy_consents', 'tbl_profile_photos',
      'tbl_profile_photo_requests', 'tbl_device_links', 'tbl_push_tokens',
      'tbl_session_start_pushes')
  LOOP
    EXECUTE format('DROP POLICY %I ON %I.%I', r.policyname, r.schemaname, r.tablename);
  END LOOP;
END $$;

ALTER TABLE public.tbl_teams                  ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.tbl_athletes               ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.tbl_coaches                ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.tbl_sessions               ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.tbl_session_attendees      ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.tbl_session_metrics        ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.tbl_session_progress       ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.tbl_training_alerts        ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.tbl_athlete_injuries       ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.tbl_privacy_consents       ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.tbl_profile_photos         ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.tbl_profile_photo_requests ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.tbl_device_links           ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.tbl_push_tokens            ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.tbl_session_start_pushes   ENABLE ROW LEVEL SECURITY;  -- server only: no policies

-- Note: "(SELECT fn())" makes Postgres work the list out once per query, not per row.

-- ── 3. Teams ────────────────────────────────────────────────────────────────
-- Read only; written through create_team / rename_team / new_team_code.

CREATE POLICY "teams_read" ON public.tbl_teams
    FOR SELECT TO authenticated
    USING (
      id = ANY ((SELECT public.sa_coach_team_ids())::BIGINT[])
      OR id = (SELECT public.sa_my_team_id())
    );

-- ── 4. Accounts ─────────────────────────────────────────────────────────────

-- Coaches: only their own row (it holds the password hash)
CREATE POLICY "coaches_own_read" ON public.tbl_coaches
    FOR SELECT TO authenticated
    USING (email_hash = (SELECT public.sa_my_email_hash()));
CREATE POLICY "coaches_own_insert" ON public.tbl_coaches
    FOR INSERT TO authenticated
    WITH CHECK (email_hash = (SELECT public.sa_my_email_hash()));
CREATE POLICY "coaches_own_update" ON public.tbl_coaches
    FOR UPDATE TO authenticated
    USING (email_hash = (SELECT public.sa_my_email_hash()))
    WITH CHECK (true);  -- may change email (and with it email_hash) on their own row

-- Athletes: themselves, or the coach of their team. New rows start without a team
-- (the guard trigger from part 1 stops team_id being set here).
CREATE POLICY "athletes_read" ON public.tbl_athletes
    FOR SELECT TO authenticated
    USING (id = ANY ((SELECT public.sa_visible_athlete_ids())::BIGINT[]));
CREATE POLICY "athletes_own_insert" ON public.tbl_athletes
    FOR INSERT TO authenticated
    WITH CHECK (email_hash = (SELECT public.sa_my_email_hash()));
CREATE POLICY "athletes_update" ON public.tbl_athletes
    FOR UPDATE TO authenticated
    USING (id = ANY ((SELECT public.sa_visible_athlete_ids())::BIGINT[]))
    WITH CHECK (true);  -- team_id is guarded by trigger; email change rewrites email_hash

-- ── 5. Sessions ─────────────────────────────────────────────────────────────

-- Checked on the row's own columns (not a list of session ids): a coach saving a new
-- session reads it back straight away, and a list made before the insert doesn't have it.
CREATE POLICY "sessions_read" ON public.tbl_sessions
    FOR SELECT TO authenticated
    USING (
      coach_id = (SELECT public.sa_my_coach_id())
      OR team_id = ANY ((SELECT public.sa_coach_team_ids())::BIGINT[])
      OR (team_id IS NOT NULL AND team_id = (SELECT public.sa_my_team_id()))
      OR id = ANY ((SELECT public.sa_athlete_session_ids())::BIGINT[])  -- older sessions they attended
    );

-- Only a coach, only for one of their teams
CREATE POLICY "sessions_coach_insert" ON public.tbl_sessions
    FOR INSERT TO authenticated
    WITH CHECK (
      coach_id = (SELECT public.sa_my_coach_id())
      AND team_id = ANY ((SELECT public.sa_coach_team_ids())::BIGINT[])
    );
CREATE POLICY "sessions_coach_update" ON public.tbl_sessions
    FOR UPDATE TO authenticated
    USING (id = ANY ((SELECT public.sa_coach_session_ids())::BIGINT[]))
    WITH CHECK (
      team_id = ANY ((SELECT public.sa_coach_team_ids())::BIGINT[])
      OR (team_id IS NULL AND coach_id = (SELECT public.sa_my_coach_id()))  -- older mixed sessions
    );
CREATE POLICY "sessions_coach_delete" ON public.tbl_sessions
    FOR DELETE TO authenticated
    USING (id = ANY ((SELECT public.sa_coach_session_ids())::BIGINT[]));

-- Attendance: the coach for their sessions (only their own athletes can be added);
-- an athlete sees their team's sessions' attendance and checks themselves in.
CREATE POLICY "attendees_read" ON public.tbl_session_attendees
    FOR SELECT TO authenticated
    USING (
      session_id = ANY ((SELECT public.sa_coach_session_ids())::BIGINT[])
      OR athlete_id = (SELECT public.sa_my_athlete_id())
      OR session_id = ANY ((SELECT public.sa_team_session_ids())::BIGINT[])
    );
CREATE POLICY "attendees_insert" ON public.tbl_session_attendees
    FOR INSERT TO authenticated
    WITH CHECK (
      (session_id = ANY ((SELECT public.sa_coach_session_ids())::BIGINT[])
        AND athlete_id = ANY ((SELECT public.sa_visible_athlete_ids())::BIGINT[]))
      OR (athlete_id = (SELECT public.sa_my_athlete_id())
        AND session_id = ANY ((SELECT public.sa_athlete_session_ids())::BIGINT[]))
    );
CREATE POLICY "attendees_update" ON public.tbl_session_attendees
    FOR UPDATE TO authenticated
    USING (
      session_id = ANY ((SELECT public.sa_coach_session_ids())::BIGINT[])
      OR athlete_id = (SELECT public.sa_my_athlete_id())
    )
    WITH CHECK (
      (session_id = ANY ((SELECT public.sa_coach_session_ids())::BIGINT[])
        AND athlete_id = ANY ((SELECT public.sa_visible_athlete_ids())::BIGINT[]))
      OR (athlete_id = (SELECT public.sa_my_athlete_id())
        AND session_id = ANY ((SELECT public.sa_athlete_session_ids())::BIGINT[]))
    );
CREATE POLICY "attendees_delete" ON public.tbl_session_attendees
    FOR DELETE TO authenticated
    USING (
      session_id = ANY ((SELECT public.sa_coach_session_ids())::BIGINT[])
      OR athlete_id = (SELECT public.sa_my_athlete_id())
    );

-- ── 6. Per-athlete training data ────────────────────────────────────────────
-- The athlete writes their own; the coach reads and (for live supervision and
-- reviews) updates those of their teams' athletes.

CREATE POLICY "metrics_access" ON public.tbl_session_metrics
    FOR ALL TO authenticated
    USING (athlete_id = ANY ((SELECT public.sa_visible_athlete_ids())::BIGINT[]))
    WITH CHECK (athlete_id = ANY ((SELECT public.sa_visible_athlete_ids())::BIGINT[]));

CREATE POLICY "progress_access" ON public.tbl_session_progress
    FOR ALL TO authenticated
    USING (athlete_id = ANY ((SELECT public.sa_visible_athlete_ids())::BIGINT[]))
    WITH CHECK (athlete_id = ANY ((SELECT public.sa_visible_athlete_ids())::BIGINT[]));

-- Written by a database trigger only
CREATE POLICY "training_alerts_coach_read" ON public.tbl_training_alerts
    FOR SELECT TO authenticated
    USING (
      public.sa_is_coach()
      AND athlete_id = ANY ((SELECT public.sa_visible_athlete_ids())::BIGINT[])
    );

-- Injuries: the athlete's own; the coach of their team only while the athlete shares them
CREATE POLICY "injuries_own_all" ON public.tbl_athlete_injuries
    FOR ALL TO authenticated
    USING (user_id = auth.uid())
    WITH CHECK (user_id = auth.uid());
CREATE POLICY "injuries_coach_read" ON public.tbl_athlete_injuries
    FOR SELECT TO authenticated
    USING (
      public.sa_is_coach()
      AND athlete_id = ANY ((SELECT public.sa_visible_athlete_ids())::BIGINT[])
      AND EXISTS (
        SELECT 1 FROM public.tbl_athletes a
        WHERE a.id = tbl_athlete_injuries.athlete_id AND a.injury_consent
      )
    );

-- ── 7. Per-login data ───────────────────────────────────────────────────────

CREATE POLICY "consents_own_insert" ON public.tbl_privacy_consents
    FOR INSERT TO authenticated
    WITH CHECK (user_id = auth.uid());
CREATE POLICY "consents_read" ON public.tbl_privacy_consents
    FOR SELECT TO authenticated
    USING (
      user_id = auth.uid()
      OR (public.sa_is_coach() AND user_id = ANY ((SELECT public.sa_visible_user_ids())::UUID[]))
    );

-- Photos: yourself, the coach sees their athletes, an athlete sees their coach
CREATE POLICY "profile_photos_read" ON public.tbl_profile_photos
    FOR SELECT TO authenticated
    USING (user_id = ANY ((SELECT public.sa_visible_user_ids())::UUID[]));
CREATE POLICY "profile_photos_owner_write" ON public.tbl_profile_photos
    FOR ALL TO authenticated
    USING (user_id = auth.uid())
    WITH CHECK (user_id = auth.uid());

CREATE POLICY "photo_requests_owner_insert" ON public.tbl_profile_photo_requests
    FOR INSERT TO authenticated
    WITH CHECK (user_id = auth.uid() AND status = 'pending');
CREATE POLICY "photo_requests_read" ON public.tbl_profile_photo_requests
    FOR SELECT TO authenticated
    USING (
      user_id = auth.uid()
      OR (public.sa_is_coach() AND user_id = ANY ((SELECT public.sa_visible_user_ids())::UUID[]))
    );

-- Watch pairing: tbl_device_links.athlete_id holds the login id (see link_watch)
CREATE POLICY "device_links_own_all" ON public.tbl_device_links
    FOR ALL TO authenticated
    USING (athlete_id::TEXT = auth.uid()::TEXT)
    WITH CHECK (athlete_id::TEXT = auth.uid()::TEXT);
CREATE POLICY "device_links_coach_read" ON public.tbl_device_links
    FOR SELECT TO authenticated
    USING (
      public.sa_is_coach()
      AND athlete_id::TEXT = ANY ((SELECT public.sa_visible_user_ids())::TEXT[])
    );

-- Push tokens: your own only (registered through register_*_push_token)
CREATE POLICY "push_tokens_own_all" ON public.tbl_push_tokens
    FOR ALL TO authenticated
    USING (user_id = auth.uid())
    WITH CHECK (user_id = auth.uid());

-- ── 8. Functions that bypass the rules: limit them to the coach's teams ─────

CREATE OR REPLACE FUNCTION public.sa_athlete_names()
RETURNS TABLE (athlete_id BIGINT, first_name TEXT, middle_name TEXT, last_name TEXT)
LANGUAGE plpgsql STABLE SECURITY DEFINER
SET search_path = public, auth, extensions
AS $$
BEGIN
  IF NOT public.sa_is_coach() THEN
    RETURN;
  END IF;
  RETURN QUERY
    SELECT a.id::BIGINT,
           btrim(coalesce(u.raw_user_meta_data ->> 'firstName', '')),
           btrim(coalesce(u.raw_user_meta_data ->> 'middleName', '')),
           btrim(coalesce(u.raw_user_meta_data ->> 'lastName', ''))
    FROM public.tbl_athletes a
    JOIN auth.users u
      ON encode(extensions.digest(lower(trim(u.email)), 'sha256'), 'hex') = a.email_hash
    WHERE a.email_hash IS NOT NULL
      AND a.id = ANY (public.sa_visible_athlete_ids());
END;
$$;
REVOKE ALL ON FUNCTION public.sa_athlete_names() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.sa_athlete_names() TO authenticated;

CREATE OR REPLACE FUNCTION public.sa_athlete_photos()
RETURNS TABLE (athlete_id BIGINT, storage_path TEXT, updated_at TIMESTAMPTZ)
LANGUAGE plpgsql STABLE SECURITY DEFINER
SET search_path = public, auth, extensions
AS $$
BEGIN
  IF NOT public.sa_is_coach() THEN
    RETURN;
  END IF;
  RETURN QUERY
    SELECT a.id::BIGINT, p.storage_path, p.updated_at
    FROM public.tbl_athletes a
    JOIN auth.users u
      ON encode(extensions.digest(lower(trim(u.email)), 'sha256'), 'hex') = a.email_hash
    JOIN public.tbl_profile_photos p ON p.user_id = u.id
    WHERE a.email_hash IS NOT NULL
      AND a.id = ANY (public.sa_visible_athlete_ids());
END;
$$;
REVOKE ALL ON FUNCTION public.sa_athlete_photos() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.sa_athlete_photos() TO authenticated;

-- Only the athlete's own coach reviews a new profile picture
CREATE OR REPLACE FUNCTION public.review_profile_photo_request(p_request_id BIGINT, p_approve BOOLEAN)
RETURNS VOID
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  req public.tbl_profile_photo_requests%ROWTYPE;
BEGIN
  IF NOT public.sa_is_coach() THEN
    RAISE EXCEPTION 'Only a coach can review profile picture changes' USING ERRCODE = '42501';
  END IF;
  SELECT * INTO req FROM public.tbl_profile_photo_requests WHERE id = p_request_id AND status = 'pending';
  IF NOT FOUND OR NOT (req.user_id = ANY (public.sa_visible_user_ids())) THEN
    RAISE EXCEPTION 'Request not found or already reviewed';
  END IF;

  IF p_approve THEN
    PERFORM set_config('sa.photo_approval', 'on', true);
    INSERT INTO public.tbl_profile_photos (user_id, storage_path, updated_at, locked_at)
    VALUES (req.user_id, req.storage_path, now(), now())
    ON CONFLICT (user_id) DO UPDATE
      SET storage_path = EXCLUDED.storage_path, updated_at = now(), locked_at = now();
    PERFORM set_config('sa.photo_approval', 'off', true);
  END IF;

  UPDATE public.tbl_profile_photo_requests
  SET status = CASE WHEN p_approve THEN 'approved' ELSE 'rejected' END, reviewed_at = now()
  WHERE id = p_request_id;

  -- Any other pending request from the same athlete is replaced by this decision
  UPDATE public.tbl_profile_photo_requests
  SET status = 'rejected', reviewed_at = now()
  WHERE user_id = req.user_id AND status = 'pending' AND id <> p_request_id;
END $$;
REVOKE ALL ON FUNCTION public.review_profile_photo_request(BIGINT, BOOLEAN) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.review_profile_photo_request(BIGINT, BOOLEAN) TO authenticated;

-- ── Emergency undo ──────────────────────────────────────────────────────────
-- If the apps break after this runs, this opens the session tables up again the way
-- supabase_sessions.sql had them (it does NOT reopen the account tables; re-add policies
-- there by hand in Dashboard -> Authentication -> Policies if needed):
--
--   CREATE POLICY "Allow public read tbl_sessions" ON public.tbl_sessions FOR SELECT USING (true);
--   CREATE POLICY "Allow public read tbl_session_attendees" ON public.tbl_session_attendees FOR SELECT USING (true);
--   CREATE POLICY "Allow public read tbl_session_metrics" ON public.tbl_session_metrics FOR SELECT USING (true);
--   CREATE POLICY "Allow public read tbl_session_progress" ON public.tbl_session_progress FOR SELECT USING (true);
