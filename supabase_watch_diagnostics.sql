-- ==============================================================================
-- SmartAthlete: watch diagnostic recordings, sent in from the field (QA / debug builds)
-- Run this script in your Supabase SQL Editor (Dashboard -> SQL Editor -> New query).
-- Safe to run more than once.
--
-- A DEBUG build of the watch app records raw motion data of jump / plyo / strength drills
-- (DiagnosticRecorder). A tester away from a PC sends those files in from the phone app
-- (Profile -> Smartwatch -> "Send test recordings") once the session is over: the phone
-- fetches them from the watch over Bluetooth and uploads them here, signed in as the
-- athlete. Developers listed in tbl_debug_admins download them from the web portal
-- ("Watch recordings") or from the Storage page of the Supabase dashboard.
--
-- Files are stored gzip-compressed, exactly as the watch compressed them:
--   watch-diagnostics/<athlete auth uid>/<watch id>/<yyyyMMdd-HHmmss_profile>.csv.gz
-- tbl_watch_diagnostics keeps one row per file with the SHA-256 of the uncompressed CSV,
-- so the download can be checked to be the very file the watch recorded.
--
-- Give a developer access (their web-portal login email):
--   INSERT INTO public.tbl_debug_admins (email_hash)
--   VALUES (encode(extensions.digest(lower(trim('dev@example.com')), 'sha256'), 'hex'))
--   ON CONFLICT DO NOTHING;
-- ==============================================================================

-- 1. Who may read the recordings (no one else, coaches included: raw sensor data)
CREATE TABLE IF NOT EXISTS public.tbl_debug_admins (
    email_hash TEXT PRIMARY KEY,
    added_at   TIMESTAMPTZ NOT NULL DEFAULT now()
);
ALTER TABLE public.tbl_debug_admins ENABLE ROW LEVEL SECURITY;
-- No policies: managed in the SQL editor only

CREATE OR REPLACE FUNCTION public.sa_is_debug_admin() RETURNS BOOLEAN
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = public, extensions
AS $$
  SELECT EXISTS (
    SELECT 1 FROM public.tbl_debug_admins
    WHERE email_hash = encode(extensions.digest(lower(trim(coalesce(auth.jwt() ->> 'email', ''))), 'sha256'), 'hex')
  );
$$;
REVOKE ALL ON FUNCTION public.sa_is_debug_admin() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.sa_is_debug_admin() TO authenticated;

-- 2. Private bucket (no public URLs). 64 MB per file; the watch caps a recording at 50 MB.
INSERT INTO storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
VALUES ('watch-diagnostics', 'watch-diagnostics', false, 67108864, ARRAY['application/gzip'])
ON CONFLICT (id) DO UPDATE
  SET public = false, file_size_limit = EXCLUDED.file_size_limit,
      allowed_mime_types = EXCLUDED.allowed_mime_types;

-- Uploads only into the signed-in user's own folder, and never overwriting (no UPDATE policy)
DROP POLICY IF EXISTS "watch_diag_owner_insert" ON storage.objects;
CREATE POLICY "watch_diag_owner_insert" ON storage.objects
    FOR INSERT TO authenticated
    WITH CHECK (bucket_id = 'watch-diagnostics' AND (storage.foldername(name))[1] = auth.uid()::text);

-- Read: the uploader (own folder) and developers
DROP POLICY IF EXISTS "watch_diag_read" ON storage.objects;
CREATE POLICY "watch_diag_read" ON storage.objects
    FOR SELECT TO authenticated
    USING (
      bucket_id = 'watch-diagnostics'
      AND ((storage.foldername(name))[1] = auth.uid()::text OR public.sa_is_debug_admin())
    );

-- Developers may clear out old recordings
DROP POLICY IF EXISTS "watch_diag_admin_delete" ON storage.objects;
CREATE POLICY "watch_diag_admin_delete" ON storage.objects
    FOR DELETE TO authenticated
    USING (bucket_id = 'watch-diagnostics' AND public.sa_is_debug_admin());

-- 3. One row per uploaded file
CREATE TABLE IF NOT EXISTS public.tbl_watch_diagnostics (
    id            BIGSERIAL PRIMARY KEY,
    user_id       UUID NOT NULL DEFAULT auth.uid() REFERENCES auth.users (id) ON DELETE CASCADE,
    athlete_name  TEXT,
    watch_id      TEXT NOT NULL,
    file_name     TEXT NOT NULL CHECK (file_name ~ '^[0-9]{8}-[0-9]{6}_[a-z0-9-]+\.csv$'),
    session_sid   TEXT,
    session_title TEXT,
    raw_bytes     BIGINT NOT NULL,
    gz_bytes      BIGINT NOT NULL,
    sha256        TEXT NOT NULL CHECK (sha256 ~ '^[0-9a-f]{64}$'),
    storage_path  TEXT NOT NULL,
    uploaded_at   TIMESTAMPTZ NOT NULL DEFAULT now(),
    UNIQUE (user_id, watch_id, file_name)
);
CREATE INDEX IF NOT EXISTS tbl_watch_diagnostics_uploaded_idx
    ON public.tbl_watch_diagnostics (uploaded_at DESC);
ALTER TABLE public.tbl_watch_diagnostics ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "watch_diag_rows_insert" ON public.tbl_watch_diagnostics;
CREATE POLICY "watch_diag_rows_insert" ON public.tbl_watch_diagnostics
    FOR INSERT TO authenticated
    WITH CHECK (
      user_id = auth.uid()
      AND storage_path = auth.uid()::text || '/' || watch_id || '/' || file_name || '.gz'
    );

DROP POLICY IF EXISTS "watch_diag_rows_read" ON public.tbl_watch_diagnostics;
CREATE POLICY "watch_diag_rows_read" ON public.tbl_watch_diagnostics
    FOR SELECT TO authenticated
    USING (user_id = auth.uid() OR public.sa_is_debug_admin());

DROP POLICY IF EXISTS "watch_diag_rows_delete" ON public.tbl_watch_diagnostics;
CREATE POLICY "watch_diag_rows_delete" ON public.tbl_watch_diagnostics
    FOR DELETE TO authenticated
    USING (public.sa_is_debug_admin());

GRANT SELECT, INSERT, DELETE ON public.tbl_watch_diagnostics TO authenticated;
GRANT USAGE, SELECT ON SEQUENCE public.tbl_watch_diagnostics_id_seq TO authenticated;
