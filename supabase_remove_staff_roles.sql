-- ==============================================================================
-- SmartAthlete: Remove the Admin / Trainer / Coordinator roles
-- Run this script in your Supabase SQL Editor (Dashboard -> SQL Editor -> New query).
-- Safe to run more than once.
--
-- The system is for coaches and athletes only: every web/staff account is a coach with
-- full control over their athletes. This undoes supabase_staff_roles.sql (role check,
-- role-change guard and the admin functions) and makes every account in tbl_coaches a Coach.
-- ==============================================================================

DROP TRIGGER IF EXISTS trg_guard_staff_role ON public.tbl_coaches;
DROP FUNCTION IF EXISTS public.sa_guard_staff_role();
DROP FUNCTION IF EXISTS public.set_staff_role(BIGINT, TEXT);
DROP FUNCTION IF EXISTS public.sa_is_admin();

ALTER TABLE public.tbl_coaches DROP CONSTRAINT IF EXISTS chk_coaches_role;

UPDATE public.tbl_coaches SET role = 'Coach' WHERE role IS DISTINCT FROM 'Coach';
