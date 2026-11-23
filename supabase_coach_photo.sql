-- ==============================================================================
-- SmartAthlete: Coach profile photo without a verified login
-- Run this script in your Supabase SQL Editor (Dashboard -> SQL Editor -> New query).
-- Run supabase_profile_photos.sql and supabase_privacy.sql first. Safe to run more than once.
--
-- A coach whose Supabase Auth sign-in failed (e.g. email not confirmed yet) is still let
-- into the app with their table login, but then has no Auth user id, which is what profile
-- photos are stored under. This returns the photo for a coach's email hash, so the app
-- can still show it. Photos are in a public bucket already; only the file path is returned.
-- ==============================================================================

CREATE OR REPLACE FUNCTION public.profile_photo_for_email_hash(p_email_hash TEXT)
RETURNS TABLE (storage_path TEXT, updated_at TIMESTAMPTZ)
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = public, auth, extensions
AS $$
  SELECT p.storage_path, p.updated_at
  FROM public.tbl_profile_photos p
  JOIN auth.users u ON u.id = p.user_id
  WHERE encode(extensions.digest(lower(trim(u.email)), 'sha256'), 'hex') = p_email_hash
    AND EXISTS (SELECT 1 FROM public.tbl_coaches c WHERE c.email_hash = p_email_hash)
  LIMIT 1
$$;

REVOKE ALL ON FUNCTION public.profile_photo_for_email_hash(TEXT) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.profile_photo_for_email_hash(TEXT) TO anon, authenticated;
