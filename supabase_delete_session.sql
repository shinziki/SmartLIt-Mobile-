-- Apply once before deploying the web and mobile updates. Safe to re-run.
BEGIN;
ALTER TABLE public.tbl_session_metrics
  DROP CONSTRAINT IF EXISTS tbl_session_metrics_session_id_fkey,
  ADD CONSTRAINT tbl_session_metrics_session_id_fkey
    FOREIGN KEY (session_id) REFERENCES public.tbl_sessions(id) ON DELETE CASCADE;
ALTER TABLE public.tbl_session_progress
  DROP CONSTRAINT IF EXISTS tbl_session_progress_session_id_fkey,
  ADD CONSTRAINT tbl_session_progress_session_id_fkey
    FOREIGN KEY (session_id) REFERENCES public.tbl_sessions(id) ON DELETE CASCADE NOT VALID;
DELETE FROM public.tbl_session_progress p
WHERE NOT EXISTS (SELECT 1 FROM public.tbl_sessions s WHERE s.id = p.session_id);
ALTER TABLE public.tbl_session_progress VALIDATE CONSTRAINT tbl_session_progress_session_id_fkey;

-- Push reminders are optional on older installations.
DO $$
BEGIN
  IF to_regclass('public.tbl_session_start_pushes') IS NOT NULL THEN
    ALTER TABLE public.tbl_session_start_pushes
      DROP CONSTRAINT IF EXISTS tbl_session_start_pushes_session_id_fkey,
      ADD CONSTRAINT tbl_session_start_pushes_session_id_fkey
        FOREIGN KEY (session_id) REFERENCES public.tbl_sessions(id) ON DELETE CASCADE NOT VALID;
    DELETE FROM public.tbl_session_start_pushes p
    WHERE NOT EXISTS (SELECT 1 FROM public.tbl_sessions s WHERE s.id = p.session_id);
    ALTER TABLE public.tbl_session_start_pushes VALIDATE CONSTRAINT tbl_session_start_pushes_session_id_fkey;
  END IF;
END $$;

-- Caller permissions and the existing coach DELETE policy apply to the parent.
CREATE OR REPLACE FUNCTION public.sa_delete_session(p_session_id bigint)
RETURNS void LANGUAGE plpgsql SECURITY INVOKER SET search_path = public AS $$
BEGIN
  DELETE FROM public.tbl_sessions WHERE id = p_session_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Session no longer exists or you do not have permission to delete it.';
  END IF;
END $$;
REVOKE ALL ON FUNCTION public.sa_delete_session(bigint) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.sa_delete_session(bigint) TO authenticated;
COMMIT;
