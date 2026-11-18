-- ==============================================================================
-- SmartAthlete: Real athlete names for coaches
-- Run this script in your Supabase SQL Editor (Dashboard -> SQL Editor -> New query).
-- Run supabase_privacy.sql and supabase_face_verification.sql (for sa_is_coach) first.
-- Safe to run more than once. Re-run supabase_coach_live_monitoring.sql afterwards so
-- the coach's push alerts also use the real names.
--
-- tbl_athletes keeps names masked ("M***** F*****"); the real names live only in
-- Supabase Auth user data. Coaches need them to check who is who, so this function
-- returns them, to coaches only. Athletes and signed-out users get nothing.
-- ==============================================================================

-- Real name of one athlete (for database triggers; not callable from the app)
CREATE OR REPLACE FUNCTION public.sa_athlete_real_name(p_athlete_id BIGINT)
RETURNS TEXT
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = public, auth, extensions
AS $$
  SELECT nullif(btrim(concat_ws(' ',
           nullif(btrim(u.raw_user_meta_data ->> 'firstName'), ''),
           nullif(btrim(u.raw_user_meta_data ->> 'lastName'), ''))), '')
  FROM public.tbl_athletes a
  JOIN auth.users u
    ON encode(extensions.digest(lower(trim(u.email)), 'sha256'), 'hex') = a.email_hash
  WHERE a.id = p_athlete_id
  LIMIT 1
$$;
REVOKE ALL ON FUNCTION public.sa_athlete_real_name(BIGINT) FROM PUBLIC, anon, authenticated;

-- Every athlete's real name, for the signed-in coach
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
    WHERE a.email_hash IS NOT NULL;
END;
$$;
REVOKE ALL ON FUNCTION public.sa_athlete_names() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.sa_athlete_names() TO authenticated;
