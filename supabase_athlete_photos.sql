-- ==============================================================================
-- SmartAthlete: Athlete profile pictures on the coach's athlete lists
-- Run this script in your Supabase SQL Editor (Dashboard -> SQL Editor -> New query).
-- Run supabase_profile_photos.sql, supabase_privacy.sql and supabase_face_verification.sql
-- (for sa_is_coach) first. Safe to run more than once.
--
-- Photos are stored per login (tbl_profile_photos.user_id = auth user), but the coach's
-- lists only know athlete ids (tbl_athletes keeps a hash of the email, not the login id),
-- so the lists couldn't find anyone's photo and showed initials. This returns each
-- athlete's photo location, to coaches only. The photos are in a public bucket already;
-- only the file path is returned.
-- ==============================================================================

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
    WHERE a.email_hash IS NOT NULL;
END;
$$;
REVOKE ALL ON FUNCTION public.sa_athlete_photos() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.sa_athlete_photos() TO authenticated;
