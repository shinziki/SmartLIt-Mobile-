-- ==============================================================================
-- SmartAthlete: Teams and team codes  (part 1 of 2)
-- Run this script in your Supabase SQL Editor (Dashboard -> SQL Editor -> New query).
-- Run supabase_privacy.sql, supabase_login_sync.sql, supabase_athlete_profile.sql and
-- supabase_sessions.sql first. Safe to run more than once.
--
-- What it does:
--   * tbl_teams: each team belongs to a coach and has a 6-character join code
--     (e.g. K7P4QX, shown as K7P-4QX). Codes skip look-alike characters (0 O 1 I L).
--   * tbl_athletes.team_id: the one team an athlete is on. It only changes through
--     join_team() (athlete types the code) or the coach's move/remove functions,
--     never by writing the column directly from the app.
--   * tbl_sessions.team_id: the team a session is for.
--   * Functions the updated apps call, including sign-in and password-reset helpers
--     that work without reading the account tables directly.
--   * Moves the existing free-text team labels ("Spartans", ...) into real teams.
--
-- Running it does NOT separate teams yet: the current apps keep working as before.
-- Separation is switched on by part 2, supabase_teams_lockdown.sql, which must only
-- run once the updated apps (team code at sign-up, team switcher for coaches) are out.
-- ==============================================================================

CREATE EXTENSION IF NOT EXISTS pgcrypto WITH SCHEMA extensions;

-- ── 1. Who is signed in ──────────────────────────────────────────────────────
-- Accounts are matched to the Supabase Auth login by email hash (supabase_privacy.sql).

CREATE OR REPLACE FUNCTION public.sa_my_email_hash() RETURNS TEXT
LANGUAGE sql STABLE
SET search_path = public, extensions
AS $$
  SELECT CASE
    WHEN coalesce(btrim(auth.jwt() ->> 'email'), '') = '' THEN NULL
    ELSE encode(extensions.digest(lower(btrim(auth.jwt() ->> 'email')), 'sha256'), 'hex')
  END
$$;

CREATE OR REPLACE FUNCTION public.sa_my_coach_id() RETURNS BIGINT
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = public, extensions
AS $$
  SELECT id FROM public.tbl_coaches
  WHERE email_hash = public.sa_my_email_hash()
  ORDER BY id LIMIT 1
$$;

CREATE OR REPLACE FUNCTION public.sa_my_athlete_id() RETURNS BIGINT
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = public, extensions
AS $$
  SELECT id FROM public.tbl_athletes
  WHERE email_hash = public.sa_my_email_hash()
  ORDER BY id LIMIT 1
$$;

REVOKE ALL ON FUNCTION public.sa_my_email_hash() FROM PUBLIC;
REVOKE ALL ON FUNCTION public.sa_my_coach_id() FROM PUBLIC;
REVOKE ALL ON FUNCTION public.sa_my_athlete_id() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.sa_my_email_hash() TO anon, authenticated;
GRANT EXECUTE ON FUNCTION public.sa_my_coach_id() TO anon, authenticated;
GRANT EXECUTE ON FUNCTION public.sa_my_athlete_id() TO anon, authenticated;

-- ── 2. Teams ─────────────────────────────────────────────────────────────────

CREATE TABLE IF NOT EXISTS public.tbl_teams (
    id               BIGSERIAL PRIMARY KEY,
    name             TEXT NOT NULL CHECK (btrim(name) <> '' AND length(name) <= 60),
    -- A coach can run several teams. If the coach account is deleted the team stays
    -- (with its athletes) until it is given to another coach.
    coach_id         BIGINT REFERENCES public.tbl_coaches(id) ON DELETE SET NULL,
    join_code        TEXT NOT NULL UNIQUE CHECK (join_code ~ '^[A-HJKMNP-Z2-9]{6}$'),
    code_updated_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
    created_at       TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_teams_coach ON public.tbl_teams (coach_id);
-- One coach can't have two teams with the same name
CREATE UNIQUE INDEX IF NOT EXISTS uq_teams_coach_name ON public.tbl_teams (coach_id, lower(btrim(name)));

ALTER TABLE public.tbl_athletes ADD COLUMN IF NOT EXISTS team_id BIGINT
    REFERENCES public.tbl_teams(id) ON DELETE SET NULL;
CREATE INDEX IF NOT EXISTS idx_athletes_team ON public.tbl_athletes (team_id);

ALTER TABLE public.tbl_sessions ADD COLUMN IF NOT EXISTS team_id BIGINT
    REFERENCES public.tbl_teams(id) ON DELETE SET NULL;
CREATE INDEX IF NOT EXISTS idx_sessions_team ON public.tbl_sessions (team_id);

-- The athlete's team, and the teams the signed-in coach runs
CREATE OR REPLACE FUNCTION public.sa_my_team_id() RETURNS BIGINT
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = public, extensions
AS $$
  SELECT team_id FROM public.tbl_athletes WHERE id = public.sa_my_athlete_id()
$$;

CREATE OR REPLACE FUNCTION public.sa_coach_team_ids() RETURNS BIGINT[]
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = public, extensions
AS $$
  SELECT coalesce(array_agg(id ORDER BY id), '{}'::BIGINT[])
  FROM public.tbl_teams
  WHERE coach_id IS NOT NULL AND coach_id = public.sa_my_coach_id()
$$;

REVOKE ALL ON FUNCTION public.sa_my_team_id() FROM PUBLIC;
REVOKE ALL ON FUNCTION public.sa_coach_team_ids() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.sa_my_team_id() TO authenticated;
GRANT EXECUTE ON FUNCTION public.sa_coach_team_ids() TO authenticated;

-- Teams are only read through these rules and only written through the functions
-- below, so join codes are never readable by people outside the team. (The new table
-- isn't used by the current apps, so it can be strict from the start.)
ALTER TABLE public.tbl_teams ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "teams_read" ON public.tbl_teams;
CREATE POLICY "teams_read" ON public.tbl_teams
    FOR SELECT TO authenticated
    USING (
      id = ANY ((SELECT public.sa_coach_team_ids())::BIGINT[])
      OR id = (SELECT public.sa_my_team_id())
    );

-- ── 3. Team membership only changes on purpose ──────────────────────────────
-- From the app (roles anon / authenticated) team_id can't be written directly; the
-- functions below run as the database owner, as does the SQL Editor, so they can.
-- The old free-text "team" column follows the team's name, so screens that still
-- show it stay right until the apps are updated.

CREATE OR REPLACE FUNCTION public.sa_guard_athlete_team() RETURNS TRIGGER
LANGUAGE plpgsql
SET search_path = public
AS $$
DECLARE
  old_team BIGINT;
BEGIN
  IF TG_OP = 'UPDATE' THEN
    old_team := OLD.team_id;
  END IF;
  IF NEW.team_id IS DISTINCT FROM old_team AND current_user IN ('anon', 'authenticated') THEN
    RAISE EXCEPTION 'An athlete joins a team with its team code; only the coach can move them'
      USING ERRCODE = '42501', HINT = 'team_change_not_allowed';
  END IF;
  IF NEW.team_id IS NOT NULL THEN
    SELECT name INTO NEW.team FROM public.tbl_teams WHERE id = NEW.team_id;
  END IF;
  RETURN NEW;
END $$;

DROP TRIGGER IF EXISTS trg_athletes_guard_team ON public.tbl_athletes;
CREATE TRIGGER trg_athletes_guard_team
  BEFORE INSERT OR UPDATE ON public.tbl_athletes
  FOR EACH ROW EXECUTE FUNCTION public.sa_guard_athlete_team();

-- Jersey numbers: unique within a team, not across all teams (a coach can't see the
-- other teams' numbers). Replaces the index from supabase_jersey_numbers.sql.
DROP INDEX IF EXISTS public.tbl_athletes_jersey_number_unique;
CREATE UNIQUE INDEX IF NOT EXISTS tbl_athletes_jersey_number_team_unique
  ON public.tbl_athletes (team_id, jersey_number)
  WHERE jersey_number IS NOT NULL AND team_id IS NOT NULL;

-- ── 4. Join codes ────────────────────────────────────────────────────────────

-- Accepts "k7p-4qx", "K7P 4QX", ... -> "K7P4QX"
CREATE OR REPLACE FUNCTION public.sa_normalize_join_code(p_code TEXT) RETURNS TEXT
LANGUAGE sql IMMUTABLE AS $$
  SELECT upper(regexp_replace(coalesce(p_code, ''), '[^A-Za-z0-9]', '', 'g'))
$$;

CREATE OR REPLACE FUNCTION public.sa_new_join_code() RETURNS TEXT
LANGUAGE plpgsql VOLATILE
SET search_path = public, extensions
AS $$
DECLARE
  alphabet CONSTANT TEXT := 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';  -- 31 characters, no 0 O 1 I L
  b BYTEA;
  code TEXT;
BEGIN
  LOOP
    b := extensions.gen_random_bytes(6);
    code := '';
    FOR i IN 0..5 LOOP
      code := code || substr(alphabet, (get_byte(b, i) % 31) + 1, 1);
    END LOOP;
    EXIT WHEN NOT EXISTS (SELECT 1 FROM public.tbl_teams WHERE join_code = code);
  END LOOP;
  RETURN code;
END $$;
REVOKE ALL ON FUNCTION public.sa_new_join_code() FROM PUBLIC, anon, authenticated;

-- ── 5. Coach: create, rename, new code, move / remove athletes ──────────────

CREATE OR REPLACE FUNCTION public.create_team(p_name TEXT)
RETURNS public.tbl_teams
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = public, extensions
AS $$
DECLARE
  me BIGINT := public.sa_my_coach_id();
  v_name TEXT := btrim(coalesce(p_name, ''));
  t public.tbl_teams;
BEGIN
  IF me IS NULL THEN
    RAISE EXCEPTION 'Only a signed-in coach can create a team' USING ERRCODE = '42501', HINT = 'not_a_coach';
  END IF;
  IF v_name = '' OR length(v_name) > 60 THEN
    RAISE EXCEPTION 'Team name must be 1 to 60 characters' USING ERRCODE = '22023', HINT = 'bad_team_name';
  END IF;
  IF EXISTS (SELECT 1 FROM public.tbl_teams WHERE coach_id = me AND lower(btrim(name)) = lower(v_name)) THEN
    RAISE EXCEPTION 'You already have a team called %', v_name USING ERRCODE = '23505', HINT = 'team_name_taken';
  END IF;
  INSERT INTO public.tbl_teams (name, coach_id, join_code)
  VALUES (v_name, me, public.sa_new_join_code())
  RETURNING * INTO t;
  RETURN t;
END $$;

CREATE OR REPLACE FUNCTION public.rename_team(p_team_id BIGINT, p_name TEXT)
RETURNS public.tbl_teams
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = public, extensions
AS $$
DECLARE
  me BIGINT := public.sa_my_coach_id();
  v_name TEXT := btrim(coalesce(p_name, ''));
  t public.tbl_teams;
BEGIN
  IF me IS NULL OR NOT EXISTS (SELECT 1 FROM public.tbl_teams WHERE id = p_team_id AND coach_id = me) THEN
    RAISE EXCEPTION 'Team not found' USING ERRCODE = '42501', HINT = 'not_your_team';
  END IF;
  IF v_name = '' OR length(v_name) > 60 THEN
    RAISE EXCEPTION 'Team name must be 1 to 60 characters' USING ERRCODE = '22023', HINT = 'bad_team_name';
  END IF;
  IF EXISTS (SELECT 1 FROM public.tbl_teams
             WHERE coach_id = me AND id <> p_team_id AND lower(btrim(name)) = lower(v_name)) THEN
    RAISE EXCEPTION 'You already have a team called %', v_name USING ERRCODE = '23505', HINT = 'team_name_taken';
  END IF;
  UPDATE public.tbl_teams SET name = v_name WHERE id = p_team_id RETURNING * INTO t;
  -- Refresh the mirrored label (the guard trigger copies the new name)
  UPDATE public.tbl_athletes SET team = v_name WHERE team_id = p_team_id;
  RETURN t;
END $$;

-- A new code for a team (e.g. the old one was shared too widely). The old code stops
-- working; athletes already on the team stay on it.
CREATE OR REPLACE FUNCTION public.new_team_code(p_team_id BIGINT)
RETURNS TEXT
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = public, extensions
AS $$
DECLARE
  me BIGINT := public.sa_my_coach_id();
  v_code TEXT;
BEGIN
  IF me IS NULL OR NOT EXISTS (SELECT 1 FROM public.tbl_teams WHERE id = p_team_id AND coach_id = me) THEN
    RAISE EXCEPTION 'Team not found' USING ERRCODE = '42501', HINT = 'not_your_team';
  END IF;
  v_code := public.sa_new_join_code();
  UPDATE public.tbl_teams SET join_code = v_code, code_updated_at = now() WHERE id = p_team_id;
  RETURN v_code;
END $$;

-- Move an athlete between two of the coach's own teams
CREATE OR REPLACE FUNCTION public.move_athlete_to_team(p_athlete_id BIGINT, p_team_id BIGINT)
RETURNS VOID
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = public, extensions
AS $$
DECLARE
  mine BIGINT[] := public.sa_coach_team_ids();
  cur BIGINT;
BEGIN
  SELECT team_id INTO cur FROM public.tbl_athletes WHERE id = p_athlete_id;
  IF cur IS NULL OR NOT (cur = ANY (mine)) THEN
    RAISE EXCEPTION 'Athlete not found on your teams' USING ERRCODE = '42501', HINT = 'not_your_athlete';
  END IF;
  IF p_team_id IS NULL OR NOT (p_team_id = ANY (mine)) THEN
    RAISE EXCEPTION 'Team not found' USING ERRCODE = '42501', HINT = 'not_your_team';
  END IF;
  -- Jersey numbers are per team: a number already worn on the new team is cleared
  UPDATE public.tbl_athletes a
  SET team_id = p_team_id,
      jersey_number = CASE WHEN EXISTS (
        SELECT 1 FROM public.tbl_athletes o
        WHERE o.team_id = p_team_id AND o.id <> a.id AND o.jersey_number = a.jersey_number
      ) THEN NULL ELSE a.jersey_number END
  WHERE a.id = p_athlete_id;
END $$;

-- Take an athlete off the coach's team. They can then join another team with its code.
CREATE OR REPLACE FUNCTION public.remove_athlete_from_team(p_athlete_id BIGINT)
RETURNS VOID
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = public, extensions
AS $$
DECLARE
  cur BIGINT;
BEGIN
  SELECT team_id INTO cur FROM public.tbl_athletes WHERE id = p_athlete_id;
  IF cur IS NULL OR NOT (cur = ANY (public.sa_coach_team_ids())) THEN
    RAISE EXCEPTION 'Athlete not found on your teams' USING ERRCODE = '42501', HINT = 'not_your_athlete';
  END IF;
  UPDATE public.tbl_athletes SET team_id = NULL WHERE id = p_athlete_id;
END $$;

-- ── 6. Athlete: check a code, join with it ──────────────────────────────────

-- For the sign-up screen ("You're joining Spartans"). Only the team name comes back.
CREATE OR REPLACE FUNCTION public.team_for_code(p_code TEXT)
RETURNS TABLE (team_id BIGINT, team_name TEXT)
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = public, extensions
AS $$
  SELECT id, name FROM public.tbl_teams
  WHERE join_code = public.sa_normalize_join_code(p_code)
  LIMIT 1
$$;

-- The signed-in athlete joins the team. An athlete is on one team only: someone
-- already on another team has to be removed by that coach first.
CREATE OR REPLACE FUNCTION public.join_team(p_code TEXT)
RETURNS TABLE (team_id BIGINT, team_name TEXT)
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = public, extensions
AS $$
#variable_conflict use_column
DECLARE
  me BIGINT := public.sa_my_athlete_id();
  t public.tbl_teams;
  cur BIGINT;
BEGIN
  IF me IS NULL THEN
    RAISE EXCEPTION 'Only a signed-in athlete can join a team' USING ERRCODE = '42501', HINT = 'not_an_athlete';
  END IF;
  SELECT * INTO t FROM public.tbl_teams WHERE join_code = public.sa_normalize_join_code(p_code);
  IF NOT FOUND THEN
    RAISE EXCEPTION 'That team code is not valid' USING ERRCODE = 'P0002', HINT = 'invalid_code';
  END IF;
  SELECT a.team_id INTO cur FROM public.tbl_athletes a WHERE a.id = me;
  IF cur IS NOT NULL AND cur <> t.id THEN
    RAISE EXCEPTION 'You are already on a team. Ask your coach to remove you first.'
      USING ERRCODE = '23505', HINT = 'already_on_team';
  END IF;
  IF cur IS NULL THEN
    -- Jersey numbers are per team: a number already worn on this team is cleared
    UPDATE public.tbl_athletes a
    SET team_id = t.id,
        jersey_number = CASE WHEN EXISTS (
          SELECT 1 FROM public.tbl_athletes o
          WHERE o.team_id = t.id AND o.id <> a.id AND o.jersey_number = a.jersey_number
        ) THEN NULL ELSE a.jersey_number END
    WHERE a.id = me;
  END IF;
  RETURN QUERY SELECT t.id, t.name;
END $$;

-- ── 7. Sign-in and password reset without reading the account tables ───────
-- Today the apps read tbl_athletes / tbl_coaches before signing in. Part 2 closes those
-- tables to signed-out users, so the updated apps use these instead.

-- Does an account with this username or email exist? (For "No account found" messages.)
CREATE OR REPLACE FUNCTION public.sa_account_exists(p_role TEXT, p_login TEXT)
RETURNS BOOLEAN
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = public, extensions
AS $$
  WITH l AS (SELECT lower(btrim(coalesce(p_login, ''))) AS v)
  SELECT CASE lower(p_role)
    WHEN 'athlete' THEN EXISTS (
      SELECT 1 FROM public.tbl_athletes a, l
      WHERE l.v <> '' AND (lower(a.username) = l.v
         OR a.email_hash = encode(extensions.digest(l.v, 'sha256'), 'hex')))
    WHEN 'coach' THEN EXISTS (
      SELECT 1 FROM public.tbl_coaches c, l
      WHERE l.v <> '' AND (lower(c.username) = l.v
         OR c.email_hash = encode(extensions.digest(l.v, 'sha256'), 'hex')))
    ELSE false
  END
$$;

-- Forgot password, step 1: does the birthdate match the account?
CREATE OR REPLACE FUNCTION public.sa_birthdate_matches(p_role TEXT, p_login TEXT, p_birthdate DATE)
RETURNS BOOLEAN
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = public, extensions
AS $$
  WITH l AS (SELECT lower(btrim(coalesce(p_login, ''))) AS v,
                    to_char(p_birthdate, 'YYYY-MM-DD') AS d)
  SELECT p_birthdate IS NOT NULL AND CASE lower(p_role)
    WHEN 'athlete' THEN EXISTS (
      SELECT 1 FROM public.tbl_athletes a, l
      WHERE l.v <> '' AND left(a.birthdate::TEXT, 10) = l.d
        AND (lower(a.username) = l.v OR a.email_hash = encode(extensions.digest(l.v, 'sha256'), 'hex')))
    WHEN 'coach' THEN EXISTS (
      SELECT 1 FROM public.tbl_coaches c, l
      WHERE l.v <> '' AND left(c.birthdate::TEXT, 10) = l.d
        AND (lower(c.username) = l.v OR c.email_hash = encode(extensions.digest(l.v, 'sha256'), 'hex')))
    ELSE false
  END
$$;

-- Forgot password, step 2: checks the birthdate again, stores the new password hashed
-- (same format as lib/privacy.ts) and copies it to Supabase Auth.
CREATE OR REPLACE FUNCTION public.sa_reset_password_by_birthdate(
  p_role TEXT, p_login TEXT, p_birthdate DATE, p_new_password TEXT
) RETURNS BOOLEAN
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = public, auth, extensions
AS $$
DECLARE
  v_login TEXT := lower(btrim(coalesce(p_login, '')));
  v_hash TEXT := encode(extensions.digest(lower(btrim(coalesce(p_login, ''))), 'sha256'), 'hex');
  v_salt TEXT := encode(extensions.gen_random_bytes(8), 'hex');
  v_stored TEXT;
BEGIN
  IF length(coalesce(p_new_password, '')) < 6
     OR NOT public.sa_birthdate_matches(p_role, p_login, p_birthdate) THEN
    RETURN false;
  END IF;
  v_stored := 'sha256$' || v_salt || '$' ||
    encode(extensions.digest(v_salt || ':' || p_new_password, 'sha256'), 'hex');

  IF lower(p_role) = 'athlete' THEN
    UPDATE public.tbl_athletes
    SET password = v_stored, "confirmPassword" = v_stored
    WHERE left(birthdate::TEXT, 10) = to_char(p_birthdate, 'YYYY-MM-DD')
      AND (lower(username) = v_login OR email_hash = v_hash);
  ELSE
    UPDATE public.tbl_coaches
    SET password = v_stored, "confirmPassword" = v_stored
    WHERE left(birthdate::TEXT, 10) = to_char(p_birthdate, 'YYYY-MM-DD')
      AND (lower(username) = v_login OR email_hash = v_hash);
  END IF;

  -- Copy to Supabase Auth (checks the table password it was just given)
  PERFORM public.sa_sync_auth_login(p_role, p_login, p_new_password);
  RETURN true;
END $$;

-- ── 8. Who may call what ────────────────────────────────────────────────────

REVOKE ALL ON FUNCTION public.create_team(TEXT) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.rename_team(BIGINT, TEXT) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.new_team_code(BIGINT) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.move_athlete_to_team(BIGINT, BIGINT) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.remove_athlete_from_team(BIGINT) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.join_team(TEXT) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.create_team(TEXT) TO authenticated;
GRANT EXECUTE ON FUNCTION public.rename_team(BIGINT, TEXT) TO authenticated;
GRANT EXECUTE ON FUNCTION public.new_team_code(BIGINT) TO authenticated;
GRANT EXECUTE ON FUNCTION public.move_athlete_to_team(BIGINT, BIGINT) TO authenticated;
GRANT EXECUTE ON FUNCTION public.remove_athlete_from_team(BIGINT) TO authenticated;
GRANT EXECUTE ON FUNCTION public.join_team(TEXT) TO authenticated;

-- Signed-out callers: sign-up screen and sign-in / forgot-password screens
REVOKE ALL ON FUNCTION public.team_for_code(TEXT) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.sa_account_exists(TEXT, TEXT) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.sa_birthdate_matches(TEXT, TEXT, DATE) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.sa_reset_password_by_birthdate(TEXT, TEXT, DATE, TEXT) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.team_for_code(TEXT) TO anon, authenticated;
GRANT EXECUTE ON FUNCTION public.sa_account_exists(TEXT, TEXT) TO anon, authenticated;
GRANT EXECUTE ON FUNCTION public.sa_birthdate_matches(TEXT, TEXT, DATE) TO anon, authenticated;
GRANT EXECUTE ON FUNCTION public.sa_reset_password_by_birthdate(TEXT, TEXT, DATE, TEXT) TO anon, authenticated;

-- ── 9. Existing data: team labels become real teams ─────────────────────────
-- Each distinct label (case and spaces ignored) becomes a team of the coach who ran
-- most of those athletes' sessions (or the first coach, if they had none yet).
-- Athletes without a label stay without a team: they join with a code in the app.
-- Only touches athletes and sessions that have no team yet, so re-running is safe.

DO $$
DECLARE
  r RECORD;
  v_coach BIGINT;
  v_team BIGINT;
  v_code TEXT;
  n INT;
BEGIN
  FOR r IN
    SELECT lower(btrim(team)) AS key, min(btrim(team)) AS label
    FROM public.tbl_athletes
    WHERE team_id IS NULL AND btrim(coalesce(team, '')) <> ''
    GROUP BY 1
  LOOP
    SELECT s.coach_id INTO v_coach
    FROM public.tbl_athletes a
    JOIN public.tbl_session_attendees sa ON sa.athlete_id = a.id
    JOIN public.tbl_sessions s ON s.id = sa.session_id
    WHERE lower(btrim(a.team)) = r.key AND s.coach_id IS NOT NULL
    GROUP BY s.coach_id
    ORDER BY count(*) DESC, s.coach_id
    LIMIT 1;
    IF v_coach IS NULL THEN
      SELECT min(id) INTO v_coach FROM public.tbl_coaches;
    END IF;
    IF v_coach IS NULL THEN
      RAISE NOTICE 'No coach account exists, team "%" was not created', r.label;
      CONTINUE;
    END IF;

    SELECT id, join_code INTO v_team, v_code FROM public.tbl_teams
    WHERE coach_id = v_coach AND lower(btrim(name)) = r.key;
    IF v_team IS NULL THEN
      INSERT INTO public.tbl_teams (name, coach_id, join_code)
      VALUES (r.label, v_coach, public.sa_new_join_code())
      RETURNING id, join_code INTO v_team, v_code;
    END IF;

    UPDATE public.tbl_athletes SET team_id = v_team
    WHERE team_id IS NULL AND lower(btrim(team)) = r.key;
    GET DIAGNOSTICS n = ROW_COUNT;
    RAISE NOTICE 'Team "%" (coach %, code %): % athlete(s) added', r.label, v_coach, v_code, n;
  END LOOP;
END $$;

-- Sessions: the team all their athletes are on. Sessions that mixed athletes from
-- different teams stay without a team; the coach who made them still sees them and
-- each athlete still sees their own attendance.
UPDATE public.tbl_sessions s
SET team_id = x.team_id
FROM (
  SELECT sa.session_id, min(a.team_id) AS team_id
  FROM public.tbl_session_attendees sa
  JOIN public.tbl_athletes a ON a.id = sa.athlete_id
  WHERE a.team_id IS NOT NULL
  GROUP BY sa.session_id
  HAVING count(DISTINCT a.team_id) = 1
) x
WHERE s.id = x.session_id AND s.team_id IS NULL;

-- Sessions nobody attended yet: the coach's team, when the coach has exactly one
UPDATE public.tbl_sessions s
SET team_id = (SELECT min(t.id) FROM public.tbl_teams t WHERE t.coach_id = s.coach_id)
WHERE s.team_id IS NULL
  AND NOT EXISTS (SELECT 1 FROM public.tbl_session_attendees sa WHERE sa.session_id = s.id)
  AND (SELECT count(*) FROM public.tbl_teams t WHERE t.coach_id = s.coach_id) = 1;

-- ── 10. Result ──────────────────────────────────────────────────────────────
-- The SQL Editor shows this table: every team with its code, and what is left over.
SELECT 'team' AS kind, t.name AS what, t.join_code AS code, t.coach_id,
       (SELECT count(*) FROM public.tbl_athletes a WHERE a.team_id = t.id) AS athletes,
       (SELECT count(*) FROM public.tbl_sessions s WHERE s.team_id = t.id) AS sessions
FROM public.tbl_teams t
UNION ALL
SELECT 'no team', 'athletes without a team (they join with a code)', NULL, NULL,
       (SELECT count(*) FROM public.tbl_athletes WHERE team_id IS NULL), NULL
UNION ALL
SELECT 'no team', 'sessions without a team (mixed teams; coach-only)', NULL, NULL, NULL,
       (SELECT count(*) FROM public.tbl_sessions WHERE team_id IS NULL)
ORDER BY 1 DESC, 2;
