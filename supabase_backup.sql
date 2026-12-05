-- ==============================================================================
-- SmartAthlete: Backup & restore
-- Run in the Supabase SQL Editor after supabase_teams.sql, supabase_teams_lockdown.sql
-- and the push / training-alert scripts. Safe to run more than once.
--
-- A coach backs up their teams (teams, the coach's own account row, athletes on those
-- teams, sessions, attendance, recorded results and the injuries athletes share with the
-- coach). An athlete backs up their own account row, results, attendance and injuries.
-- The backup is a JSON file the app downloads (web) or shares (phone).
--
-- Restore only ADDS records that are missing (deleted since the backup). It never changes
-- or deletes anything that is there now.
--
-- Safety:
--   * Passwords are never put in a backup. A restored account keeps its Supabase Auth
--     sign-in; the app's own password copy is refilled at the next sign-in.
--   * The file is signed with a secret that never leaves the database. An edited file,
--     or someone else's backup, is refused.
--   * Restored rows are checked against what the user may manage now (e.g. a coach only
--     gets back athletes on teams that are still theirs).
--   * Restoring doesn't send "new session" or high-load notifications for old records.
-- ==============================================================================

-- ── 1. Signing secret (readable by nobody but the database itself) ──────────

CREATE TABLE IF NOT EXISTS public.tbl_backup_keys (
    id          INT PRIMARY KEY DEFAULT 1 CHECK (id = 1),
    secret      BYTEA NOT NULL DEFAULT extensions.gen_random_bytes(32),
    created_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);
INSERT INTO public.tbl_backup_keys (id) VALUES (1) ON CONFLICT (id) DO NOTHING;
ALTER TABLE public.tbl_backup_keys ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.tbl_backup_keys FROM PUBLIC, anon, authenticated;
-- No policies: only SECURITY DEFINER functions below read it

CREATE OR REPLACE FUNCTION public.sa_backup_signature(p_message TEXT) RETURNS TEXT
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = public, extensions
AS $$
  SELECT encode(extensions.hmac(convert_to(p_message, 'UTF8'), secret, 'sha256'), 'hex')
  FROM public.tbl_backup_keys WHERE id = 1
$$;
REVOKE ALL ON FUNCTION public.sa_backup_signature(TEXT) FROM PUBLIC, anon, authenticated;

-- ── 2. Old records coming back must not notify anyone ────────────────────────
-- The notification triggers skip while a restore runs (sa.restoring = 'on', set only
-- inside sa_backup_restore for its own transaction). Re-running the push scripts puts
-- the triggers back without this condition: run this script again after them.

DO $$
BEGIN
  IF to_regprocedure('public.sa_notify_new_session()') IS NOT NULL THEN
    DROP TRIGGER IF EXISTS trg_notify_new_session ON public.tbl_sessions;
    CREATE TRIGGER trg_notify_new_session
      AFTER INSERT ON public.tbl_sessions
      FOR EACH ROW
      WHEN (coalesce(current_setting('sa.restoring', true), '') <> 'on')
      EXECUTE FUNCTION public.sa_notify_new_session();
  END IF;
  IF to_regprocedure('public.sa_notify_high_load()') IS NOT NULL THEN
    DROP TRIGGER IF EXISTS trg_notify_high_load ON public.tbl_session_metrics;
    CREATE TRIGGER trg_notify_high_load
      AFTER INSERT ON public.tbl_session_metrics
      FOR EACH ROW
      WHEN (coalesce(current_setting('sa.restoring', true), '') <> 'on')
      EXECUTE FUNCTION public.sa_notify_high_load();
  END IF;
END $$;

-- ── 3. Export ────────────────────────────────────────────────────────────────
-- p_scope: 'coach' (all the coach's teams) or 'athlete' (your own data).
-- Returns the backup file's content. `data` is kept as text so the signature can be
-- checked on exactly what was exported.

CREATE OR REPLACE FUNCTION public.sa_backup_export(p_scope TEXT) RETURNS JSONB
LANGUAGE plpgsql STABLE SECURITY DEFINER
SET search_path = public, auth, extensions
AS $$
DECLARE
  v_scope   TEXT := lower(coalesce(p_scope, ''));
  v_owner   TEXT := public.sa_my_email_hash();
  v_coach   BIGINT;
  v_athlete BIGINT;
  v_teams   BIGINT[];
  v_aths    BIGINT[];
  v_sess    BIGINT[];
  v_data    JSONB;
  v_text    TEXT;
  v_created TEXT := to_char(now() AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"');
  v_counts  JSONB;
BEGIN
  IF auth.uid() IS NULL OR v_owner IS NULL THEN
    RAISE EXCEPTION 'Sign in to make a backup' USING ERRCODE = '42501';
  END IF;

  IF v_scope = 'coach' THEN
    v_coach := public.sa_my_coach_id();
    IF v_coach IS NULL THEN
      RAISE EXCEPTION 'Only a coach can back up team data' USING ERRCODE = '42501';
    END IF;
    v_teams := public.sa_coach_team_ids();
    SELECT coalesce(array_agg(id), '{}') INTO v_aths
      FROM public.tbl_athletes WHERE team_id = ANY (v_teams);
    SELECT coalesce(array_agg(id), '{}') INTO v_sess
      FROM public.tbl_sessions WHERE coach_id = v_coach OR team_id = ANY (v_teams);

    v_data := jsonb_build_object(
      'coaches', (SELECT coalesce(jsonb_agg(to_jsonb(c) - 'password' - 'confirmPassword'), '[]')
                  FROM public.tbl_coaches c WHERE c.id = v_coach),
      'teams', (SELECT coalesce(jsonb_agg(to_jsonb(t) ORDER BY t.id), '[]')
                FROM public.tbl_teams t WHERE t.id = ANY (v_teams)),
      'athletes', (SELECT coalesce(jsonb_agg(to_jsonb(a) - 'password' - 'confirmPassword' ORDER BY a.id), '[]')
                   FROM public.tbl_athletes a WHERE a.id = ANY (v_aths)),
      'sessions', (SELECT coalesce(jsonb_agg(to_jsonb(s) ORDER BY s.id), '[]')
                   FROM public.tbl_sessions s WHERE s.id = ANY (v_sess)),
      'attendees', (SELECT coalesce(jsonb_agg(to_jsonb(x) ORDER BY x.id), '[]')
                    FROM public.tbl_session_attendees x WHERE x.session_id = ANY (v_sess)),
      'metrics', (SELECT coalesce(jsonb_agg(to_jsonb(m) ORDER BY m.id), '[]')
                  FROM public.tbl_session_metrics m WHERE m.athlete_id = ANY (v_aths)),
      -- Only the injuries athletes share with their coach (as the coach sees them)
      'injuries', (SELECT coalesce(jsonb_agg(to_jsonb(i) ORDER BY i.id), '[]')
                   FROM public.tbl_athlete_injuries i
                   JOIN public.tbl_athletes a ON a.id = i.athlete_id AND a.injury_consent
                   WHERE i.athlete_id = ANY (v_aths))
    );

  ELSIF v_scope = 'athlete' THEN
    v_athlete := public.sa_my_athlete_id();
    IF v_athlete IS NULL THEN
      RAISE EXCEPTION 'Only an athlete can back up athlete data' USING ERRCODE = '42501';
    END IF;
    v_data := jsonb_build_object(
      'athletes', (SELECT coalesce(jsonb_agg(to_jsonb(a) - 'password' - 'confirmPassword'), '[]')
                   FROM public.tbl_athletes a WHERE a.id = v_athlete),
      'attendees', (SELECT coalesce(jsonb_agg(to_jsonb(x) ORDER BY x.id), '[]')
                    FROM public.tbl_session_attendees x WHERE x.athlete_id = v_athlete),
      'metrics', (SELECT coalesce(jsonb_agg(to_jsonb(m) ORDER BY m.id), '[]')
                  FROM public.tbl_session_metrics m WHERE m.athlete_id = v_athlete),
      'injuries', (SELECT coalesce(jsonb_agg(to_jsonb(i) ORDER BY i.id), '[]')
                   FROM public.tbl_athlete_injuries i WHERE i.user_id = auth.uid())
    );
  ELSE
    RAISE EXCEPTION 'Unknown backup type: %', p_scope;
  END IF;

  SELECT jsonb_object_agg(k, jsonb_array_length(v)) INTO v_counts FROM jsonb_each(v_data) AS e(k, v);
  v_text := v_data::TEXT;

  RETURN jsonb_build_object(
    'kind', 'smartlit-backup',
    'format', 1,
    'scope', v_scope,
    'created_at', v_created,
    'owner', v_owner,
    'counts', v_counts,
    'data', v_text,
    'signature', public.sa_backup_signature(
      concat_ws('|', 'smartlit-backup', '1', v_scope, v_owner, v_created, v_text))
  );
END $$;

-- ── 4. Restore (only adds what is missing) ──────────────────────────────────

CREATE OR REPLACE FUNCTION public.sa_backup_restore(p_backup JSONB) RETURNS JSONB
LANGUAGE plpgsql VOLATILE SECURITY DEFINER
SET search_path = public, auth, extensions
AS $$
DECLARE
  v_scope     TEXT := p_backup ->> 'scope';
  v_owner     TEXT := p_backup ->> 'owner';
  v_created   TEXT := p_backup ->> 'created_at';
  v_text      TEXT := p_backup ->> 'data';
  v_data      JSONB;
  v_me        TEXT := public.sa_my_email_hash();
  v_coach     BIGINT;
  v_old_coach BIGINT;
  v_athlete   BIGINT;
  v_teams     BIGINT[];
  v_aths      BIGINT[];
  v_sess      BIGINT[];
  v_ph        TEXT := 'sha256$restored$' || encode(extensions.gen_random_bytes(16), 'hex');
  v_added     JSONB := '{}';
  n           INT;
BEGIN
  IF auth.uid() IS NULL OR v_me IS NULL THEN
    RAISE EXCEPTION 'Sign in to restore a backup' USING ERRCODE = '42501';
  END IF;
  IF p_backup ->> 'kind' IS DISTINCT FROM 'smartlit-backup' OR p_backup ->> 'format' IS DISTINCT FROM '1'
     OR v_text IS NULL THEN
    RAISE EXCEPTION 'This is not a SmartLit backup file' USING HINT = 'not_a_backup';
  END IF;
  IF p_backup ->> 'signature' IS DISTINCT FROM public.sa_backup_signature(
       concat_ws('|', 'smartlit-backup', '1', v_scope, v_owner, v_created, v_text)) THEN
    RAISE EXCEPTION 'The backup file was changed or is damaged, so it can''t be restored'
      USING HINT = 'bad_signature';
  END IF;
  IF v_owner IS DISTINCT FROM v_me THEN
    RAISE EXCEPTION 'This backup belongs to another account' USING ERRCODE = '42501', HINT = 'other_owner';
  END IF;
  v_data := v_text::JSONB;

  -- Old records coming back: no notifications (see section 2)
  PERFORM set_config('sa.restoring', 'on', true);

  IF v_scope = 'coach' THEN
    -- The coach's own account row, if it was deleted (matched by the signed-in email)
    INSERT INTO public.tbl_coaches OVERRIDING SYSTEM VALUE
    SELECT r.* FROM jsonb_populate_recordset(NULL::public.tbl_coaches,
      (SELECT coalesce(jsonb_agg(e || jsonb_build_object('password', v_ph, 'confirmPassword', v_ph)), '[]')
       FROM jsonb_array_elements(v_data -> 'coaches') e)) r
    WHERE r.email_hash = v_me
      AND NOT EXISTS (SELECT 1 FROM public.tbl_coaches c WHERE c.id = r.id OR c.email_hash = v_me)
    ON CONFLICT DO NOTHING;
    GET DIAGNOSTICS n = ROW_COUNT; v_added := v_added || jsonb_build_object('coaches', n);

    v_coach := public.sa_my_coach_id();
    IF v_coach IS NULL THEN
      RAISE EXCEPTION 'Only a coach can restore team data' USING ERRCODE = '42501';
    END IF;
    v_old_coach := (v_data -> 'coaches' -> 0 ->> 'id')::BIGINT;

    -- Teams that were deleted come back as this coach's
    INSERT INTO public.tbl_teams OVERRIDING SYSTEM VALUE
    SELECT r.* FROM jsonb_populate_recordset(NULL::public.tbl_teams,
      (SELECT coalesce(jsonb_agg(e || jsonb_build_object('coach_id', v_coach)), '[]')
       FROM jsonb_array_elements(v_data -> 'teams') e)) r
    WHERE NOT EXISTS (SELECT 1 FROM public.tbl_teams t WHERE t.id = r.id)
    ON CONFLICT DO NOTHING;
    GET DIAGNOSTICS n = ROW_COUNT; v_added := v_added || jsonb_build_object('teams', n);

    v_teams := public.sa_coach_team_ids();

    -- Athletes, only onto teams that are this coach's now, and never a second row for
    -- an account that has one again (it would take over that athlete's sign-in)
    INSERT INTO public.tbl_athletes OVERRIDING SYSTEM VALUE
    SELECT r.* FROM jsonb_populate_recordset(NULL::public.tbl_athletes,
      (SELECT coalesce(jsonb_agg(e || jsonb_build_object('password', v_ph, 'confirmPassword', v_ph)), '[]')
       FROM jsonb_array_elements(v_data -> 'athletes') e)) r
    WHERE r.team_id = ANY (v_teams)
      AND NOT EXISTS (SELECT 1 FROM public.tbl_athletes a
                      WHERE a.id = r.id OR (r.email_hash IS NOT NULL AND a.email_hash = r.email_hash))
    ON CONFLICT DO NOTHING;
    GET DIAGNOSTICS n = ROW_COUNT; v_added := v_added || jsonb_build_object('athletes', n);

    SELECT coalesce(array_agg(id), '{}') INTO v_aths FROM public.tbl_athletes WHERE team_id = ANY (v_teams);

    -- Sessions of this coach's teams, or the coach's own sessions without a team
    INSERT INTO public.tbl_sessions OVERRIDING SYSTEM VALUE
    SELECT r.* FROM jsonb_populate_recordset(NULL::public.tbl_sessions,
      (SELECT coalesce(jsonb_agg(
         CASE WHEN (e ->> 'coach_id')::BIGINT IS NOT DISTINCT FROM v_old_coach
              THEN e || jsonb_build_object('coach_id', v_coach) ELSE e END), '[]')
       FROM jsonb_array_elements(v_data -> 'sessions') e)) r
    WHERE (r.team_id = ANY (v_teams) OR (r.team_id IS NULL AND r.coach_id = v_coach))
      AND (r.coach_id IS NULL OR EXISTS (SELECT 1 FROM public.tbl_coaches c WHERE c.id = r.coach_id))
      AND NOT EXISTS (SELECT 1 FROM public.tbl_sessions s WHERE s.id = r.id)
    ON CONFLICT DO NOTHING;
    GET DIAGNOSTICS n = ROW_COUNT; v_added := v_added || jsonb_build_object('sessions', n);

    SELECT coalesce(array_agg(id), '{}') INTO v_sess
      FROM public.tbl_sessions WHERE coach_id = v_coach OR team_id = ANY (v_teams);

    INSERT INTO public.tbl_session_attendees OVERRIDING SYSTEM VALUE
    SELECT r.* FROM jsonb_populate_recordset(NULL::public.tbl_session_attendees, v_data -> 'attendees') r
    WHERE r.session_id = ANY (v_sess) AND r.athlete_id = ANY (v_aths)
      AND NOT EXISTS (SELECT 1 FROM public.tbl_session_attendees x WHERE x.id = r.id)
    ON CONFLICT DO NOTHING;
    GET DIAGNOSTICS n = ROW_COUNT; v_added := v_added || jsonb_build_object('attendees', n);

    -- Results: a result whose session is gone comes back without the session link
    INSERT INTO public.tbl_session_metrics OVERRIDING SYSTEM VALUE
    SELECT r.* FROM jsonb_populate_recordset(NULL::public.tbl_session_metrics,
      (SELECT coalesce(jsonb_agg(
         CASE WHEN e ->> 'session_id' IS NOT NULL
               AND NOT EXISTS (SELECT 1 FROM public.tbl_sessions s WHERE s.id = (e ->> 'session_id')::BIGINT)
              THEN e || '{"session_id": null}'::JSONB ELSE e END), '[]')
       FROM jsonb_array_elements(v_data -> 'metrics') e)) r
    WHERE r.athlete_id = ANY (v_aths)
      AND NOT EXISTS (SELECT 1 FROM public.tbl_session_metrics m WHERE m.id = r.id)
    ON CONFLICT DO NOTHING;
    GET DIAGNOSTICS n = ROW_COUNT; v_added := v_added || jsonb_build_object('metrics', n);

    INSERT INTO public.tbl_athlete_injuries OVERRIDING SYSTEM VALUE
    SELECT r.* FROM jsonb_populate_recordset(NULL::public.tbl_athlete_injuries, v_data -> 'injuries') r
    WHERE r.athlete_id = ANY (v_aths)
      AND EXISTS (SELECT 1 FROM auth.users u WHERE u.id = r.user_id)
      AND NOT EXISTS (SELECT 1 FROM public.tbl_athlete_injuries i WHERE i.id = r.id)
    ON CONFLICT DO NOTHING;
    GET DIAGNOSTICS n = ROW_COUNT; v_added := v_added || jsonb_build_object('injuries', n);

  ELSIF v_scope = 'athlete' THEN
    -- The athlete's own account row, if it was deleted (its team only if that still exists)
    INSERT INTO public.tbl_athletes OVERRIDING SYSTEM VALUE
    SELECT r.* FROM jsonb_populate_recordset(NULL::public.tbl_athletes,
      (SELECT coalesce(jsonb_agg(
         e || jsonb_build_object('password', v_ph, 'confirmPassword', v_ph)
           || CASE WHEN e ->> 'team_id' IS NOT NULL
                    AND NOT EXISTS (SELECT 1 FROM public.tbl_teams t WHERE t.id = (e ->> 'team_id')::BIGINT)
                   THEN '{"team_id": null}'::JSONB ELSE '{}'::JSONB END), '[]')
       FROM jsonb_array_elements(v_data -> 'athletes') e)) r
    WHERE r.email_hash = v_me
      AND NOT EXISTS (SELECT 1 FROM public.tbl_athletes a WHERE a.id = r.id OR a.email_hash = v_me)
    ON CONFLICT DO NOTHING;
    GET DIAGNOSTICS n = ROW_COUNT; v_added := v_added || jsonb_build_object('athletes', n);

    v_athlete := public.sa_my_athlete_id();
    IF v_athlete IS NULL THEN
      RAISE EXCEPTION 'Only an athlete can restore athlete data' USING ERRCODE = '42501';
    END IF;

    -- Everything below is put on the athlete's current account
    INSERT INTO public.tbl_session_attendees OVERRIDING SYSTEM VALUE
    SELECT r.* FROM jsonb_populate_recordset(NULL::public.tbl_session_attendees,
      (SELECT coalesce(jsonb_agg(e || jsonb_build_object('athlete_id', v_athlete)), '[]')
       FROM jsonb_array_elements(v_data -> 'attendees') e)) r
    WHERE EXISTS (SELECT 1 FROM public.tbl_sessions s WHERE s.id = r.session_id)
      AND NOT EXISTS (SELECT 1 FROM public.tbl_session_attendees x WHERE x.id = r.id)
    ON CONFLICT DO NOTHING;
    GET DIAGNOSTICS n = ROW_COUNT; v_added := v_added || jsonb_build_object('attendees', n);

    INSERT INTO public.tbl_session_metrics OVERRIDING SYSTEM VALUE
    SELECT r.* FROM jsonb_populate_recordset(NULL::public.tbl_session_metrics,
      (SELECT coalesce(jsonb_agg(
         e || jsonb_build_object('athlete_id', v_athlete)
           || CASE WHEN e ->> 'session_id' IS NOT NULL
                    AND NOT EXISTS (SELECT 1 FROM public.tbl_sessions s WHERE s.id = (e ->> 'session_id')::BIGINT)
                   THEN '{"session_id": null}'::JSONB ELSE '{}'::JSONB END), '[]')
       FROM jsonb_array_elements(v_data -> 'metrics') e)) r
    WHERE NOT EXISTS (SELECT 1 FROM public.tbl_session_metrics m WHERE m.id = r.id)
    ON CONFLICT DO NOTHING;
    GET DIAGNOSTICS n = ROW_COUNT; v_added := v_added || jsonb_build_object('metrics', n);

    INSERT INTO public.tbl_athlete_injuries OVERRIDING SYSTEM VALUE
    SELECT r.* FROM jsonb_populate_recordset(NULL::public.tbl_athlete_injuries,
      (SELECT coalesce(jsonb_agg(e || jsonb_build_object('athlete_id', v_athlete, 'user_id', auth.uid())), '[]')
       FROM jsonb_array_elements(v_data -> 'injuries') e)) r
    WHERE NOT EXISTS (SELECT 1 FROM public.tbl_athlete_injuries i WHERE i.id = r.id)
    ON CONFLICT DO NOTHING;
    GET DIAGNOSTICS n = ROW_COUNT; v_added := v_added || jsonb_build_object('injuries', n);
  ELSE
    RAISE EXCEPTION 'Unknown backup type: %', v_scope;
  END IF;

  RETURN jsonb_build_object(
    'scope', v_scope,
    'created_at', v_created,
    'added', v_added,
    'in_backup', (SELECT jsonb_object_agg(k, jsonb_array_length(v)) FROM jsonb_each(v_data) AS e(k, v))
  );
END $$;

REVOKE ALL ON FUNCTION public.sa_backup_export(TEXT) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.sa_backup_restore(JSONB) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.sa_backup_export(TEXT) TO authenticated;
GRANT EXECUTE ON FUNCTION public.sa_backup_restore(JSONB) TO authenticated;
