-- ==============================================================================
-- SmartAthlete: Teams, step 6 - two coaches, two teams: are they kept apart?
-- Run this script in your Supabase SQL Editor (Dashboard -> SQL Editor -> New query).
--
-- NOTHING IS SAVED. The test makes two test coaches and four test athletes, acts as each
-- of them in turn (the same rules the apps get), and then undoes everything it did. Run it
-- as often as you like. The result is one table: every line should say PASS.
--
--   Coach A  runs team A1 and team A2      Coach B  runs team B1
--   Athlete A1 joins A1 with its code      Athlete B joins B1 with its code
--   Athlete A2 joins A2                    Athlete "none" is on no team
--
-- If supabase_teams_reopen_temporarily.sql is active, the test switches its open rules
-- off for the length of the test only (a second or two), so you see what the locked-down
-- database does. Run supabase_teams_push.sql first to also test the pushes.
-- ==============================================================================

CREATE OR REPLACE FUNCTION pg_temp.sa_team_test()
RETURNS TABLE (n INT, result TEXT, area TEXT, test TEXT, detail TEXT)
LANGUAGE plpgsql
AS $test$
DECLARE
  r JSONB := '[]';
  c_a BIGINT; c_b BIGINT;
  t_a1 BIGINT; t_a2 BIGINT; t_b1 BIGINT;
  k_a1 TEXT; k_a2 TEXT; k_b1 TEXT;
  a_1 BIGINT; a_2 BIGINT; a_b BIGINT; a_none BIGINT;
  s_a1 BIGINT; s_a2 BIGINT; s_b1 BIGINT;
  cnt BIGINT;
  txt TEXT;
  arr BIGINT[];
  bridge INT := 0;
  has_push BOOLEAN;
  has_jersey BOOLEAN;
  p RECORD;
BEGIN
  BEGIN  -- everything in here is undone at the end
    -- ── Setup (as the database owner) ──────────────────────────────────────
    has_push := to_regprocedure('public.sa_alert_coach_ids(bigint,bigint)') IS NOT NULL;
    has_jersey := to_regclass('public.tbl_athletes_jersey_number_team_unique') IS NOT NULL;

    FOR p IN SELECT tablename, policyname FROM pg_policies
             WHERE schemaname = 'public' AND policyname LIKE 'tmp_open_%' LOOP
      EXECUTE format('DROP POLICY %I ON public.%I', p.policyname, p.tablename);
      bridge := bridge + 1;
    END LOOP;
    r := r || jsonb_build_object('a', 'Setup', 't', 'Temporary open rules (reopen file)', 'p', true,
      'd', CASE WHEN bridge > 0 THEN bridge || ' found: switched off for this test only, still on afterwards'
                ELSE 'none: the database is locked down' END);

    INSERT INTO public.tbl_coaches ("firstName", "middleName", "lastName", username, birthdate, gender,
                                    email, email_hash, password, "confirmPassword", role)
    VALUES ('T***', '', 'A***', 'zz_teamtest_coach_a', '1990-01-01', 'Male', 'c******@teamtest.invalid',
            encode(extensions.digest('coach.a@teamtest.invalid', 'sha256'), 'hex'), 'x', 'x', 'Coach')
    RETURNING id INTO c_a;
    INSERT INTO public.tbl_coaches ("firstName", "middleName", "lastName", username, birthdate, gender,
                                    email, email_hash, password, "confirmPassword", role)
    VALUES ('T***', '', 'B***', 'zz_teamtest_coach_b', '1990-01-01', 'Female', 'c******@teamtest.invalid',
            encode(extensions.digest('coach.b@teamtest.invalid', 'sha256'), 'hex'), 'x', 'x', 'Coach')
    RETURNING id INTO c_b;

    INSERT INTO public.tbl_athletes ("firstName", "middleName", "lastName", username, birthdate, gender,
                                     email, email_hash, password, "confirmPassword", role)
    VALUES ('T***', '', 'A***', 'zz_teamtest_athlete_a1', '2005-01-01', 'Male', 'a*********@teamtest.invalid',
            encode(extensions.digest('athlete.a1@teamtest.invalid', 'sha256'), 'hex'), 'x', 'x', 'Athlete')
    RETURNING id INTO a_1;
    INSERT INTO public.tbl_athletes ("firstName", "middleName", "lastName", username, birthdate, gender,
                                     email, email_hash, password, "confirmPassword", role)
    VALUES ('T***', '', 'A***', 'zz_teamtest_athlete_a2', '2005-01-01', 'Female', 'a*********@teamtest.invalid',
            encode(extensions.digest('athlete.a2@teamtest.invalid', 'sha256'), 'hex'), 'x', 'x', 'Athlete')
    RETURNING id INTO a_2;
    INSERT INTO public.tbl_athletes ("firstName", "middleName", "lastName", username, birthdate, gender,
                                     email, email_hash, password, "confirmPassword", role)
    VALUES ('T***', '', 'B***', 'zz_teamtest_athlete_b', '2005-01-01', 'Male', 'a********@teamtest.invalid',
            encode(extensions.digest('athlete.b@teamtest.invalid', 'sha256'), 'hex'), 'x', 'x', 'Athlete')
    RETURNING id INTO a_b;
    INSERT INTO public.tbl_athletes ("firstName", "middleName", "lastName", username, birthdate, gender,
                                     email, email_hash, password, "confirmPassword", role)
    VALUES ('T***', '', 'N***', 'zz_teamtest_athlete_none', '2005-01-01', 'Female', 'a***********@teamtest.invalid',
            encode(extensions.digest('athlete.none@teamtest.invalid', 'sha256'), 'hex'), 'x', 'x', 'Athlete')
    RETURNING id INTO a_none;

    -- ── Coaches make their teams ───────────────────────────────────────────
    PERFORM set_config('request.jwt.claims', json_build_object('role', 'authenticated',
      'email', 'coach.a@teamtest.invalid', 'sub', md5('coach.a@teamtest.invalid')::uuid)::text, true);
    EXECUTE 'SET LOCAL ROLE authenticated';
    t_a1 := (public.create_team('ZZ Test A1')).id;
    t_a2 := (public.create_team('ZZ Test A2')).id;
    r := r || jsonb_build_object('a', 'Teams', 't', 'Coach A creates two teams', 'p', t_a1 IS NOT NULL AND t_a2 IS NOT NULL, 'd', '');
    BEGIN
      PERFORM public.create_team('zz test a1 ');
      r := r || jsonb_build_object('a', 'Teams', 't', 'Same team name twice is refused', 'p', false, 'd', 'it was allowed');
    EXCEPTION WHEN OTHERS THEN
      r := r || jsonb_build_object('a', 'Teams', 't', 'Same team name twice is refused', 'p', true, 'd', SQLERRM);
    END;
    BEGIN
      INSERT INTO public.tbl_teams (name, coach_id, join_code) VALUES ('ZZ sneaky', c_a, 'ABCDEF');
      r := r || jsonb_build_object('a', 'Teams', 't', 'Teams can only be made through the app''s team function', 'p', false, 'd', 'a direct insert worked');
    EXCEPTION WHEN OTHERS THEN
      r := r || jsonb_build_object('a', 'Teams', 't', 'Teams can only be made through the app''s team function', 'p', true, 'd', SQLERRM);
    END;

    PERFORM set_config('request.jwt.claims', json_build_object('role', 'authenticated',
      'email', 'coach.b@teamtest.invalid', 'sub', md5('coach.b@teamtest.invalid')::uuid)::text, true);
    t_b1 := (public.create_team('ZZ Test B1')).id;
    SELECT count(*) INTO cnt FROM public.tbl_teams WHERE id IN (t_a1, t_a2, t_b1);
    r := r || jsonb_build_object('a', 'Teams', 't', 'Coach B sees only their own team', 'p', cnt = 1, 'd', cnt || ' of the 3 test teams visible');
    BEGIN
      PERFORM public.rename_team(t_a1, 'Hijacked');
      r := r || jsonb_build_object('a', 'Teams', 't', 'Coach B can''t rename coach A''s team', 'p', false, 'd', 'it was renamed');
    EXCEPTION WHEN OTHERS THEN
      r := r || jsonb_build_object('a', 'Teams', 't', 'Coach B can''t rename coach A''s team', 'p', true, 'd', SQLERRM);
    END;
    BEGIN
      PERFORM public.new_team_code(t_a1);
      r := r || jsonb_build_object('a', 'Teams', 't', 'Coach B can''t change coach A''s team code', 'p', false, 'd', 'a new code was made');
    EXCEPTION WHEN OTHERS THEN
      r := r || jsonb_build_object('a', 'Teams', 't', 'Coach B can''t change coach A''s team code', 'p', true, 'd', SQLERRM);
    END;

    EXECUTE 'RESET ROLE';
    SELECT join_code INTO k_a1 FROM public.tbl_teams WHERE id = t_a1;
    SELECT join_code INTO k_a2 FROM public.tbl_teams WHERE id = t_a2;
    SELECT join_code INTO k_b1 FROM public.tbl_teams WHERE id = t_b1;

    -- ── Sign-up page (not signed in) ───────────────────────────────────────
    PERFORM set_config('request.jwt.claims', json_build_object('role', 'anon')::text, true);
    EXECUTE 'SET LOCAL ROLE anon';
    SELECT team_name INTO txt FROM public.team_for_code(lower(substr(k_a1, 1, 3) || '-' || substr(k_a1, 4)));
    r := r || jsonb_build_object('a', 'Sign-up', 't', 'A typed code (any case, with dash) finds its team', 'p', txt = 'ZZ Test A1', 'd', coalesce(txt, 'not found'));
    SELECT count(*) INTO cnt FROM public.team_for_code('ZZZZZZ');
    r := r || jsonb_build_object('a', 'Sign-up', 't', 'A wrong code finds nothing', 'p', cnt = 0, 'd', '');
    BEGIN
      SELECT count(*) INTO cnt FROM public.tbl_athletes WHERE id IN (a_1, a_2, a_b, a_none);
    EXCEPTION WHEN OTHERS THEN cnt := 0;
    END;
    r := r || jsonb_build_object('a', 'Sign-up', 't', 'Without signing in, no athlete is visible', 'p', cnt = 0, 'd', cnt || ' visible');
    BEGIN
      SELECT count(*) INTO cnt FROM public.tbl_teams WHERE id IN (t_a1, t_a2, t_b1);
    EXCEPTION WHEN OTHERS THEN cnt := 0;
    END;
    r := r || jsonb_build_object('a', 'Sign-up', 't', 'Without signing in, no team or code is visible', 'p', cnt = 0, 'd', cnt || ' visible');

    -- ── Athletes join with the codes ───────────────────────────────────────
    EXECUTE 'RESET ROLE';
    PERFORM set_config('request.jwt.claims', json_build_object('role', 'authenticated',
      'email', 'athlete.a1@teamtest.invalid', 'sub', md5('athlete.a1@teamtest.invalid')::uuid)::text, true);
    EXECUTE 'SET LOCAL ROLE authenticated';
    SELECT team_name INTO txt FROM public.join_team(k_a1);
    r := r || jsonb_build_object('a', 'Joining', 't', 'Athlete A1 joins team A1 with its code', 'p', txt = 'ZZ Test A1', 'd', coalesce(txt, ''));
    BEGIN
      PERFORM public.join_team(k_b1);
      r := r || jsonb_build_object('a', 'Joining', 't', 'Athlete A1 can''t switch to team B1 with B1''s code', 'p', false, 'd', 'switched teams');
    EXCEPTION WHEN OTHERS THEN
      r := r || jsonb_build_object('a', 'Joining', 't', 'Athlete A1 can''t switch to team B1 with B1''s code', 'p', true, 'd', SQLERRM);
    END;
    BEGIN
      UPDATE public.tbl_athletes SET team_id = t_b1 WHERE id = a_1;
      r := r || jsonb_build_object('a', 'Joining', 't', 'Athlete A1 can''t change their own team directly', 'p', false, 'd', 'team changed');
    EXCEPTION WHEN OTHERS THEN
      r := r || jsonb_build_object('a', 'Joining', 't', 'Athlete A1 can''t change their own team directly', 'p', true, 'd', SQLERRM);
    END;

    PERFORM set_config('request.jwt.claims', json_build_object('role', 'authenticated',
      'email', 'athlete.a2@teamtest.invalid', 'sub', md5('athlete.a2@teamtest.invalid')::uuid)::text, true);
    PERFORM public.join_team(k_a2);
    PERFORM set_config('request.jwt.claims', json_build_object('role', 'authenticated',
      'email', 'athlete.b@teamtest.invalid', 'sub', md5('athlete.b@teamtest.invalid')::uuid)::text, true);
    PERFORM public.join_team(k_b1);
    PERFORM set_config('request.jwt.claims', json_build_object('role', 'authenticated',
      'email', 'athlete.none@teamtest.invalid', 'sub', md5('athlete.none@teamtest.invalid')::uuid)::text, true);
    BEGIN
      PERFORM public.join_team('ZZZZZZ');
      r := r || jsonb_build_object('a', 'Joining', 't', 'A wrong code doesn''t join anything', 'p', false, 'd', 'it joined');
    EXCEPTION WHEN OTHERS THEN
      r := r || jsonb_build_object('a', 'Joining', 't', 'A wrong code doesn''t join anything', 'p', true, 'd', SQLERRM);
    END;

    EXECUTE 'RESET ROLE';
    SELECT count(*) INTO cnt FROM public.tbl_athletes
     WHERE (id = a_1 AND team_id = t_a1) OR (id = a_2 AND team_id = t_a2) OR (id = a_b AND team_id = t_b1)
        OR (id = a_none AND team_id IS NULL);
    r := r || jsonb_build_object('a', 'Joining', 't', 'Every athlete ended up on the right team', 'p', cnt = 4, 'd', cnt || ' of 4 right');

    -- ── Sessions ───────────────────────────────────────────────────────────
    PERFORM set_config('request.jwt.claims', json_build_object('role', 'authenticated',
      'email', 'coach.a@teamtest.invalid', 'sub', md5('coach.a@teamtest.invalid')::uuid)::text, true);
    EXECUTE 'SET LOCAL ROLE authenticated';
    -- Saved and read straight back, the way both apps do it
    BEGIN
      INSERT INTO public.tbl_sessions (title, date, start_time, end_time, coach_id, team_id, coach_name)
      VALUES ('ZZ Test A1 practice', current_date + 30, '3:00 PM', '5:00 PM', c_a, t_a1, 'T*** A***')
      RETURNING id INTO s_a1;
      r := r || jsonb_build_object('a', 'Sessions', 't', 'Coach A saves a session for team A1 (and reads it back, like the apps)', 'p', true, 'd', '');
    EXCEPTION WHEN OTHERS THEN
      r := r || jsonb_build_object('a', 'Sessions', 't', 'Coach A saves a session for team A1 (and reads it back, like the apps)', 'p', false,
        'd', SQLERRM || CASE WHEN SQLERRM ILIKE '%row-level security%' THEN ' (run supabase_teams_push.sql: it fixes this)' ELSE '' END);
    END;
    BEGIN
      INSERT INTO public.tbl_sessions (title, date, start_time, end_time, coach_id, team_id, coach_name)
      VALUES ('ZZ sneaky', current_date + 30, '3:00 PM', '5:00 PM', c_a, t_b1, 'T*** A***');
      r := r || jsonb_build_object('a', 'Sessions', 't', 'Coach A can''t add a session to coach B''s team', 'p', false, 'd', 'it was added');
    EXCEPTION WHEN OTHERS THEN
      r := r || jsonb_build_object('a', 'Sessions', 't', 'Coach A can''t add a session to coach B''s team', 'p', true, 'd', SQLERRM);
    END;
    BEGIN
      INSERT INTO public.tbl_sessions (title, date, start_time, end_time, coach_id, team_id, coach_name)
      VALUES ('ZZ no team', current_date + 30, '3:00 PM', '5:00 PM', c_a, NULL, 'T*** A***');
      r := r || jsonb_build_object('a', 'Sessions', 't', 'A new session must have a team', 'p', false, 'd', 'saved without a team');
    EXCEPTION WHEN OTHERS THEN
      r := r || jsonb_build_object('a', 'Sessions', 't', 'A new session must have a team', 'p', true, 'd', SQLERRM);
    END;

    -- The rest of the sessions are made directly, so one failure above doesn't stop the test
    EXECUTE 'RESET ROLE';
    IF s_a1 IS NULL THEN
      INSERT INTO public.tbl_sessions (title, date, start_time, end_time, coach_id, team_id)
      VALUES ('ZZ Test A1 practice', current_date + 30, '3:00 PM', '5:00 PM', c_a, t_a1) RETURNING id INTO s_a1;
    END IF;
    INSERT INTO public.tbl_sessions (title, date, start_time, end_time, coach_id, team_id)
    VALUES ('ZZ Test A2 practice', current_date + 30, '3:00 PM', '5:00 PM', c_a, t_a2) RETURNING id INTO s_a2;
    INSERT INTO public.tbl_sessions (title, date, start_time, end_time, coach_id, team_id)
    VALUES ('ZZ Test B1 practice', current_date + 30, '3:00 PM', '5:00 PM', c_b, t_b1) RETURNING id INTO s_b1;

    -- ── Athlete A1's view ──────────────────────────────────────────────────
    PERFORM set_config('request.jwt.claims', json_build_object('role', 'authenticated',
      'email', 'athlete.a1@teamtest.invalid', 'sub', md5('athlete.a1@teamtest.invalid')::uuid)::text, true);
    EXECUTE 'SET LOCAL ROLE authenticated';
    r := r || jsonb_build_object('a', 'Athlete A1', 't', 'Sees only team A1''s session', 'p',
      (SELECT count(*) FROM public.tbl_sessions WHERE id IN (s_a1, s_a2, s_b1)) = 1
      AND EXISTS (SELECT 1 FROM public.tbl_sessions WHERE id = s_a1),
      'd', (SELECT count(*) FROM public.tbl_sessions WHERE id IN (s_a1, s_a2, s_b1)) || ' of the 3 test sessions visible');
    SELECT count(*) INTO cnt FROM public.tbl_athletes WHERE id IN (a_1, a_2, a_b, a_none);
    r := r || jsonb_build_object('a', 'Athlete A1', 't', 'Sees only their own athlete profile', 'p', cnt = 1, 'd', cnt || ' visible');
    SELECT count(*) INTO cnt FROM public.tbl_teams WHERE id IN (t_a1, t_a2, t_b1);
    r := r || jsonb_build_object('a', 'Athlete A1', 't', 'Sees only their own team', 'p', cnt = 1, 'd', cnt || ' visible');
    SELECT count(*) INTO cnt FROM public.tbl_coaches WHERE id IN (c_a, c_b);
    r := r || jsonb_build_object('a', 'Athlete A1', 't', 'Can''t read coach accounts', 'p', cnt = 0, 'd', cnt || ' visible');
    BEGIN
      INSERT INTO public.tbl_session_attendees (session_id, athlete_id, athlete_name, status)
      VALUES (s_a1, a_1, 'T*** A***', 'accepted');
      r := r || jsonb_build_object('a', 'Athlete A1', 't', 'Checks in to team A1''s session', 'p', true, 'd', '');
    EXCEPTION WHEN OTHERS THEN
      r := r || jsonb_build_object('a', 'Athlete A1', 't', 'Checks in to team A1''s session', 'p', false, 'd', SQLERRM);
    END;
    BEGIN
      INSERT INTO public.tbl_session_attendees (session_id, athlete_id, athlete_name, status)
      VALUES (s_b1, a_1, 'T*** A***', 'accepted');
      r := r || jsonb_build_object('a', 'Athlete A1', 't', 'Can''t check in to team B1''s session', 'p', false, 'd', 'checked in');
    EXCEPTION WHEN OTHERS THEN
      r := r || jsonb_build_object('a', 'Athlete A1', 't', 'Can''t check in to team B1''s session', 'p', true, 'd', SQLERRM);
    END;
    BEGIN
      INSERT INTO public.tbl_session_progress (session_id, athlete_id, status, recorded_at)
      VALUES (s_a1, a_1, 'in_progress', now());
      INSERT INTO public.tbl_session_metrics (session_id, athlete_id, session_title, player_load_au)
      VALUES (s_a1, a_1, 'ZZ Test A1 practice', 100);
      r := r || jsonb_build_object('a', 'Athlete A1', 't', 'Uploads their own live progress and results', 'p', true, 'd', '');
    EXCEPTION WHEN OTHERS THEN
      r := r || jsonb_build_object('a', 'Athlete A1', 't', 'Uploads their own live progress and results', 'p', false, 'd', SQLERRM);
    END;
    BEGIN
      INSERT INTO public.tbl_session_metrics (session_id, athlete_id, session_title, player_load_au)
      VALUES (s_a1, a_b, 'fake', 999);
      r := r || jsonb_build_object('a', 'Athlete A1', 't', 'Can''t upload results for another athlete', 'p', false, 'd', 'it was saved');
    EXCEPTION WHEN OTHERS THEN
      r := r || jsonb_build_object('a', 'Athlete A1', 't', 'Can''t upload results for another athlete', 'p', true, 'd', SQLERRM);
    END;

    -- Athlete B trains too (for the coach checks below)
    EXECUTE 'RESET ROLE';
    INSERT INTO public.tbl_session_attendees (session_id, athlete_id, athlete_name, status)
    VALUES (s_b1, a_b, 'T*** B***', 'accepted');
    INSERT INTO public.tbl_session_progress (session_id, athlete_id, status, recorded_at)
    VALUES (s_b1, a_b, 'in_progress', now());
    INSERT INTO public.tbl_session_metrics (session_id, athlete_id, session_title, player_load_au)
    VALUES (s_b1, a_b, 'ZZ Test B1 practice', 100);
    INSERT INTO public.tbl_training_alerts (athlete_id, kind, value) VALUES (a_b, 'high_load', 1.9);

    -- ── Coach A's view ─────────────────────────────────────────────────────
    PERFORM set_config('request.jwt.claims', json_build_object('role', 'authenticated',
      'email', 'coach.a@teamtest.invalid', 'sub', md5('coach.a@teamtest.invalid')::uuid)::text, true);
    EXECUTE 'SET LOCAL ROLE authenticated';
    SELECT count(*) INTO cnt FROM public.tbl_athletes WHERE id IN (a_1, a_2);
    r := r || jsonb_build_object('a', 'Coach A', 't', 'Sees the athletes on both of their teams', 'p', cnt = 2, 'd', cnt || ' of 2');
    SELECT count(*) INTO cnt FROM public.tbl_athletes WHERE id IN (a_b, a_none);
    r := r || jsonb_build_object('a', 'Coach A', 't', 'Doesn''t see team B1''s athlete or the athlete with no team', 'p', cnt = 0, 'd', cnt || ' visible');
    SELECT count(*) INTO cnt FROM public.tbl_sessions WHERE id IN (s_a1, s_a2);
    r := r || jsonb_build_object('a', 'Coach A', 't', 'Sees both of their teams'' sessions', 'p', cnt = 2, 'd', cnt || ' of 2');
    SELECT count(*) INTO cnt FROM public.tbl_sessions WHERE id = s_b1;
    r := r || jsonb_build_object('a', 'Coach A', 't', 'Doesn''t see team B1''s session', 'p', cnt = 0, 'd', cnt || ' visible');
    SELECT count(*) INTO cnt FROM public.tbl_session_attendees WHERE session_id = s_b1 OR athlete_id = a_b;
    r := r || jsonb_build_object('a', 'Coach A', 't', 'Doesn''t see team B1''s check-ins', 'p', cnt = 0, 'd', cnt || ' visible');
    SELECT count(*) INTO cnt FROM public.tbl_session_progress WHERE athlete_id = a_1;
    r := r || jsonb_build_object('a', 'Coach A', 't', 'Sees athlete A1''s live progress (live monitor)', 'p', cnt = 1, 'd', cnt || ' visible');
    SELECT count(*) INTO cnt FROM public.tbl_session_progress WHERE athlete_id = a_b;
    r := r || jsonb_build_object('a', 'Coach A', 't', 'Doesn''t see athlete B''s live progress (live alerts too)', 'p', cnt = 0, 'd', cnt || ' visible');
    SELECT count(*) INTO cnt FROM public.tbl_session_metrics WHERE athlete_id = a_b;
    r := r || jsonb_build_object('a', 'Coach A', 't', 'Doesn''t see athlete B''s results', 'p', cnt = 0, 'd', cnt || ' visible');
    SELECT count(*) INTO cnt FROM public.tbl_training_alerts WHERE athlete_id = a_b;
    r := r || jsonb_build_object('a', 'Coach A', 't', 'Doesn''t see athlete B''s training alerts', 'p', cnt = 0, 'd', cnt || ' visible');
    SELECT count(*) INTO cnt FROM public.tbl_coaches WHERE id = c_b;
    r := r || jsonb_build_object('a', 'Coach A', 't', 'Can''t read coach B''s account', 'p', cnt = 0, 'd', cnt || ' visible');
    BEGIN
      SELECT count(*) INTO cnt FROM public.sa_athlete_names() x WHERE x.athlete_id IN (a_b, a_none);
      r := r || jsonb_build_object('a', 'Coach A', 't', 'Real names list leaves out other teams', 'p', cnt = 0, 'd', cnt || ' names of other athletes');
    EXCEPTION WHEN undefined_function THEN
      r := r || jsonb_build_object('a', 'Coach A', 't', 'Real names list leaves out other teams', 'p', NULL, 'd', 'real names not set up: nothing to leak');
    WHEN OTHERS THEN
      r := r || jsonb_build_object('a', 'Coach A', 't', 'Real names list leaves out other teams', 'p', false, 'd', SQLERRM);
    END;
    UPDATE public.tbl_athletes SET "firstName" = 'X***' WHERE id = a_b;
    GET DIAGNOSTICS cnt = ROW_COUNT;
    r := r || jsonb_build_object('a', 'Coach A', 't', 'Can''t edit team B1''s athlete', 'p', cnt = 0, 'd', cnt || ' rows changed');
    DELETE FROM public.tbl_sessions WHERE id = s_b1;
    GET DIAGNOSTICS cnt = ROW_COUNT;
    r := r || jsonb_build_object('a', 'Coach A', 't', 'Can''t delete team B1''s session', 'p', cnt = 0, 'd', cnt || ' rows deleted');
    BEGIN
      INSERT INTO public.tbl_session_attendees (session_id, athlete_id, athlete_name, status)
      VALUES (s_a1, a_b, 'T*** B***', 'accepted');
      r := r || jsonb_build_object('a', 'Coach A', 't', 'Can''t add team B1''s athlete to their session', 'p', false, 'd', 'added');
    EXCEPTION WHEN OTHERS THEN
      r := r || jsonb_build_object('a', 'Coach A', 't', 'Can''t add team B1''s athlete to their session', 'p', true, 'd', SQLERRM);
    END;
    BEGIN
      UPDATE public.tbl_sessions SET team_id = t_b1 WHERE id = s_a1;
      r := r || jsonb_build_object('a', 'Coach A', 't', 'Can''t move their session onto coach B''s team', 'p', false, 'd', 'moved');
    EXCEPTION WHEN OTHERS THEN
      r := r || jsonb_build_object('a', 'Coach A', 't', 'Can''t move their session onto coach B''s team', 'p', true, 'd', SQLERRM);
    END;
    BEGIN
      PERFORM public.move_athlete_to_team(a_b, t_a1);
      r := r || jsonb_build_object('a', 'Coach A', 't', 'Can''t pull team B1''s athlete onto their team', 'p', false, 'd', 'moved');
    EXCEPTION WHEN OTHERS THEN
      r := r || jsonb_build_object('a', 'Coach A', 't', 'Can''t pull team B1''s athlete onto their team', 'p', true, 'd', SQLERRM);
    END;
    BEGIN
      PERFORM public.move_athlete_to_team(a_1, t_b1);
      r := r || jsonb_build_object('a', 'Coach A', 't', 'Can''t push their athlete onto coach B''s team', 'p', false, 'd', 'moved');
    EXCEPTION WHEN OTHERS THEN
      r := r || jsonb_build_object('a', 'Coach A', 't', 'Can''t push their athlete onto coach B''s team', 'p', true, 'd', SQLERRM);
    END;
    BEGIN
      PERFORM public.remove_athlete_from_team(a_b);
      r := r || jsonb_build_object('a', 'Coach A', 't', 'Can''t remove team B1''s athlete from B1', 'p', false, 'd', 'removed');
    EXCEPTION WHEN OTHERS THEN
      r := r || jsonb_build_object('a', 'Coach A', 't', 'Can''t remove team B1''s athlete from B1', 'p', true, 'd', SQLERRM);
    END;

    -- ── Coach B's view ─────────────────────────────────────────────────────
    PERFORM set_config('request.jwt.claims', json_build_object('role', 'authenticated',
      'email', 'coach.b@teamtest.invalid', 'sub', md5('coach.b@teamtest.invalid')::uuid)::text, true);
    SELECT count(*) INTO cnt FROM public.tbl_athletes WHERE id IN (a_1, a_2, a_b, a_none);
    r := r || jsonb_build_object('a', 'Coach B', 't', 'Sees only their own athlete', 'p', cnt = 1 AND EXISTS (SELECT 1 FROM public.tbl_athletes WHERE id = a_b), 'd', cnt || ' visible');
    SELECT count(*) INTO cnt FROM public.tbl_sessions WHERE id IN (s_a1, s_a2, s_b1);
    r := r || jsonb_build_object('a', 'Coach B', 't', 'Sees only their own session', 'p', cnt = 1, 'd', cnt || ' visible');
    SELECT count(*) INTO cnt FROM public.tbl_session_progress WHERE athlete_id IN (a_1, a_2);
    r := r || jsonb_build_object('a', 'Coach B', 't', 'Doesn''t see coach A''s athletes'' live progress', 'p', cnt = 0, 'd', cnt || ' visible');
    SELECT count(*) INTO cnt FROM public.tbl_training_alerts WHERE athlete_id = a_b;
    r := r || jsonb_build_object('a', 'Coach B', 't', 'Sees their own athlete''s training alert', 'p', cnt = 1, 'd', cnt || ' visible');

    -- ── Pushes (who would be told) ─────────────────────────────────────────
    EXECUTE 'RESET ROLE';
    IF has_push THEN
      arr := public.sa_session_team_athletes(t_a1, c_a);
      r := r || jsonb_build_object('a', 'Pushes', 't', '"New session" for team A1 goes only to athlete A1', 'p', arr = ARRAY[a_1], 'd', 'athletes: ' || coalesce(array_to_string(arr, ', '), '-'));
      SELECT array_agg(x ORDER BY x) INTO arr FROM unnest(public.sa_session_team_athletes(NULL, c_a)) x;
      r := r || jsonb_build_object('a', 'Pushes', 't', 'An old session with no team reaches only coach A''s teams', 'p', arr = (SELECT array_agg(x ORDER BY x) FROM unnest(ARRAY[a_1, a_2]) x), 'd', 'athletes: ' || coalesce(array_to_string(arr, ', '), '-'));
      arr := public.sa_alert_coach_ids(s_b1, a_b);
      r := r || jsonb_build_object('a', 'Pushes', 't', 'Live alerts about athlete B go only to coach B', 'p', c_b = ALL (arr) AND cardinality(arr) > 0, 'd', 'coaches: ' || coalesce(array_to_string(arr, ', '), '-'));
      arr := public.sa_alert_coach_ids(NULL, a_1);
      r := r || jsonb_build_object('a', 'Pushes', 't', 'High-load alert about athlete A1 goes only to coach A', 'p', arr = ARRAY[c_a], 'd', 'coaches: ' || coalesce(array_to_string(arr, ', '), '-'));
      r := r || jsonb_build_object('a', 'Pushes', 't', 'Coach A''s alerts name the team (two teams)', 'p', public.sa_team_suffix(t_a1) = ' · ZZ Test A1', 'd', public.sa_team_suffix(t_a1));
      r := r || jsonb_build_object('a', 'Pushes', 't', 'Coach B''s alerts don''t (one team)', 'p', public.sa_team_suffix(t_b1) = '', 'd', '');
      -- A phone asking for coach B's alerts while signed in as coach A gets coach A's
      PERFORM set_config('request.jwt.claims', json_build_object('role', 'authenticated',
        'email', 'coach.a@teamtest.invalid', 'sub', md5('coach.a@teamtest.invalid')::uuid)::text, true);
      EXECUTE 'SET LOCAL ROLE authenticated';
      BEGIN
        PERFORM public.register_coach_push_token('ExponentPushToken[zz-teamtest]', c_b, 'test');
        SELECT coach_id INTO cnt FROM public.tbl_push_tokens WHERE token = 'ExponentPushToken[zz-teamtest]';
        r := r || jsonb_build_object('a', 'Pushes', 't', 'A phone can''t sign up for another coach''s alerts', 'p', cnt = c_a, 'd', 'saved for coach ' || coalesce(cnt::text, '-'));
      EXCEPTION WHEN foreign_key_violation THEN
        r := r || jsonb_build_object('a', 'Pushes', 't', 'A phone can''t sign up for another coach''s alerts', 'p', NULL, 'd', 'can''t test without a real login (phone table needs one)');
      WHEN OTHERS THEN
        r := r || jsonb_build_object('a', 'Pushes', 't', 'A phone can''t sign up for another coach''s alerts', 'p', false, 'd', SQLERRM);
      END;
      EXECUTE 'RESET ROLE';
    ELSE
      r := r || jsonb_build_object('a', 'Pushes', 't', 'Pushes kept inside one team', 'p', false, 'd', 'supabase_teams_push.sql has not been run yet');
    END IF;

    -- ── Moving athletes between a coach's own teams ────────────────────────
    IF has_jersey THEN
      UPDATE public.tbl_athletes SET jersey_number = '23' WHERE id IN (a_1, a_b);
      r := r || jsonb_build_object('a', 'Jerseys', 't', 'Two teams can both have a #23', 'p', true, 'd', '');
      UPDATE public.tbl_athletes SET jersey_number = '23' WHERE id = a_2;
    ELSE
      r := r || jsonb_build_object('a', 'Jerseys', 't', 'Two teams can both have a #23', 'p', false, 'd', 'run supabase_teams.sql again (per-team jersey numbers)');
    END IF;
    PERFORM set_config('request.jwt.claims', json_build_object('role', 'authenticated',
      'email', 'coach.a@teamtest.invalid', 'sub', md5('coach.a@teamtest.invalid')::uuid)::text, true);
    EXECUTE 'SET LOCAL ROLE authenticated';
    BEGIN
      PERFORM public.move_athlete_to_team(a_2, t_a1);
      r := r || jsonb_build_object('a', 'Coach A', 't', 'Moves athlete A2 from team A2 to team A1', 'p', true, 'd', '');
    EXCEPTION WHEN OTHERS THEN
      r := r || jsonb_build_object('a', 'Coach A', 't', 'Moves athlete A2 from team A2 to team A1', 'p', false, 'd', SQLERRM);
    END;
    EXECUTE 'RESET ROLE';
    SELECT a.team, a.jersey_number::TEXT INTO txt, k_a2 FROM public.tbl_athletes a WHERE a.id = a_2;
    r := r || jsonb_build_object('a', 'Coach A', 't', 'The moved athlete shows team A1''s name', 'p', txt = 'ZZ Test A1', 'd', coalesce(txt, '-'));
    IF has_jersey THEN
      r := r || jsonb_build_object('a', 'Jerseys', 't', 'A #23 moving onto a team that has a #23 loses the number', 'p', k_a2 IS NULL, 'd', 'now: ' || coalesce(k_a2, 'no number'));
    END IF;

    RAISE EXCEPTION USING ERRCODE = 'P0001', MESSAGE = 'sa_team_test_done';
  EXCEPTION WHEN OTHERS THEN
    IF SQLERRM <> 'sa_team_test_done' THEN
      r := r || jsonb_build_object('a', 'Stopped', 't', 'The test stopped early', 'p', false, 'd', SQLERRM);
    END IF;
  END;
  -- Everything above is undone here (and the role is back to the database owner)

  RETURN QUERY
  SELECT 0, CASE WHEN coalesce(bool_and((e ->> 'p')::BOOLEAN), false) THEN 'ALL PASS' ELSE 'SOME FAIL' END,
         'Summary', count(*) FILTER (WHERE (e ->> 'p')::BOOLEAN) || ' of '
                    || count(*) FILTER (WHERE e ->> 'p' IS NOT NULL) || ' passed'
                    || CASE WHEN count(*) FILTER (WHERE e ->> 'p' IS NULL) > 0
                            THEN ', ' || count(*) FILTER (WHERE e ->> 'p' IS NULL) || ' skipped' ELSE '' END,
         'Nothing was saved: every test row was removed again.'
  FROM jsonb_array_elements(r) e
  UNION ALL
  SELECT o::INT, CASE WHEN e ->> 'p' IS NULL THEN 'SKIP' WHEN (e ->> 'p')::BOOLEAN THEN 'PASS' ELSE 'FAIL' END,
         e ->> 'a', e ->> 't', e ->> 'd'
  FROM jsonb_array_elements(r) WITH ORDINALITY AS x(e, o)
  ORDER BY 1;
END $test$;

SELECT * FROM pg_temp.sa_team_test();
