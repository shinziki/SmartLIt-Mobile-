-- ==============================================================================
-- SmartAthlete: Face checks against the athlete's profile picture
-- Run this script in your Supabase SQL Editor (Dashboard -> SQL Editor -> New query).
-- Run supabase_profile_photos.sql and supabase_privacy.sql first. Safe to run more than once.
--
-- Every identity check (check-in, session start, watch put back on, identity checks during
-- the session) compares the athlete's live face with their profile picture. So the picture
-- must not be swapped for a friend's face:
--
--   * The first time a picture is used for a face check it is LOCKED (locked_at).
--   * A locked picture can't be replaced or deleted by the athlete, neither the database
--     row nor the file in storage.
--   * To change it, the athlete sends a request with the new picture; a coach sees the old
--     and new picture side by side and approves or rejects it.
-- ==============================================================================

-- ── 1. Lock ──
ALTER TABLE public.tbl_profile_photos ADD COLUMN IF NOT EXISTS locked_at TIMESTAMPTZ;

-- True for the signed-in coach (coaches are matched by their email hash, see supabase_privacy.sql)
CREATE OR REPLACE FUNCTION public.sa_is_coach() RETURNS BOOLEAN
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = public, extensions
AS $$
  SELECT EXISTS (
    SELECT 1 FROM public.tbl_coaches
    WHERE email_hash = encode(extensions.digest(lower(trim(coalesce(auth.jwt() ->> 'email', ''))), 'sha256'), 'hex')
  );
$$;
GRANT EXECUTE ON FUNCTION public.sa_is_coach() TO authenticated;

-- A locked picture only changes through approve_profile_photo_request() below
CREATE OR REPLACE FUNCTION public.sa_guard_locked_photo() RETURNS TRIGGER
LANGUAGE plpgsql AS $$
BEGIN
  IF coalesce(current_setting('sa.photo_approval', true), '') = 'on' THEN
    RETURN COALESCE(NEW, OLD);
  END IF;
  IF TG_OP = 'DELETE' THEN
    IF OLD.locked_at IS NOT NULL THEN
      RAISE EXCEPTION 'Profile picture is locked for face checks. Ask your coach to change it.'
        USING ERRCODE = '42501';
    END IF;
    RETURN OLD;
  END IF;
  IF OLD.locked_at IS NOT NULL AND (
       NEW.storage_path IS DISTINCT FROM OLD.storage_path
       OR NEW.locked_at IS NULL
     ) THEN
    RAISE EXCEPTION 'Profile picture is locked for face checks. Ask your coach to change it.'
      USING ERRCODE = '42501';
  END IF;
  RETURN NEW;
END $$;

DROP TRIGGER IF EXISTS trg_profile_photos_guard_lock ON public.tbl_profile_photos;
CREATE TRIGGER trg_profile_photos_guard_lock
  BEFORE UPDATE OR DELETE ON public.tbl_profile_photos
  FOR EACH ROW EXECUTE FUNCTION public.sa_guard_locked_photo();

-- The athlete's own phone locks the picture the first time it is used for a face check
CREATE OR REPLACE FUNCTION public.lock_my_profile_photo() RETURNS VOID
LANGUAGE sql SECURITY DEFINER
SET search_path = public
AS $$
  UPDATE public.tbl_profile_photos SET locked_at = now()
  WHERE user_id = auth.uid() AND locked_at IS NULL;
$$;
REVOKE ALL ON FUNCTION public.lock_my_profile_photo() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.lock_my_profile_photo() TO authenticated;

-- Storage: the locked file itself can't be overwritten or deleted by its owner
DROP POLICY IF EXISTS "avatars_owner_update" ON storage.objects;
CREATE POLICY "avatars_owner_update" ON storage.objects
    FOR UPDATE TO authenticated
    USING (
      bucket_id = 'avatars'
      AND (storage.foldername(name))[1] = auth.uid()::text
      AND NOT EXISTS (
        SELECT 1 FROM public.tbl_profile_photos p
        WHERE p.user_id = auth.uid() AND p.locked_at IS NOT NULL AND p.storage_path = storage.objects.name
      )
    );

DROP POLICY IF EXISTS "avatars_owner_delete" ON storage.objects;
CREATE POLICY "avatars_owner_delete" ON storage.objects
    FOR DELETE TO authenticated
    USING (
      bucket_id = 'avatars'
      AND (storage.foldername(name))[1] = auth.uid()::text
      AND NOT EXISTS (
        SELECT 1 FROM public.tbl_profile_photos p
        WHERE p.user_id = auth.uid() AND p.locked_at IS NOT NULL AND p.storage_path = storage.objects.name
      )
    );

-- ── 2. Change requests ──
CREATE TABLE IF NOT EXISTS public.tbl_profile_photo_requests (
    id            BIGSERIAL PRIMARY KEY,
    user_id       UUID NOT NULL DEFAULT auth.uid() REFERENCES auth.users(id) ON DELETE CASCADE,
    athlete_id    BIGINT,
    athlete_name  TEXT,
    storage_path  TEXT NOT NULL,
    status        TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'approved', 'rejected')),
    created_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
    reviewed_at   TIMESTAMPTZ
);
CREATE INDEX IF NOT EXISTS idx_photo_requests_pending ON public.tbl_profile_photo_requests (status, created_at);

ALTER TABLE public.tbl_profile_photo_requests ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "photo_requests_owner_insert" ON public.tbl_profile_photo_requests;
CREATE POLICY "photo_requests_owner_insert" ON public.tbl_profile_photo_requests
    FOR INSERT TO authenticated
    WITH CHECK (user_id = auth.uid() AND status = 'pending');

DROP POLICY IF EXISTS "photo_requests_read" ON public.tbl_profile_photo_requests;
CREATE POLICY "photo_requests_read" ON public.tbl_profile_photo_requests
    FOR SELECT TO authenticated
    USING (user_id = auth.uid() OR public.sa_is_coach());

-- A coach approves (the new picture replaces the old one and stays locked) or rejects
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
  IF NOT FOUND THEN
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
