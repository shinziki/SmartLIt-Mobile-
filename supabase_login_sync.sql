-- ==============================================================================
-- SmartAthlete: Sign-in without email verification
-- Run this script in your Supabase SQL Editor (Dashboard -> SQL Editor -> New query).
-- Run supabase_privacy.sql first (for email_hash and the hashed passwords).
-- Safe to run more than once.
--
-- The app is used inside one sports institution, so accounts never need to confirm
-- their email. Two things could still stop the Supabase Auth sign-in:
--   * accounts created while "Confirm email" was on were never confirmed
--   * the password was reset in the app (tbl_coaches / tbl_athletes) but not in
--     Supabase Auth, so the two no longer match
-- Without an Auth sign-in, coaches only see masked athlete names and can't change
-- their profile picture. This script confirms every account, and adds a function the
-- app calls when the table password is right but the Auth sign-in fails: it checks the
-- password against the table and copies it to Supabase Auth.
-- ==============================================================================

-- 1. Every existing account counts as confirmed
UPDATE auth.users
SET email_confirmed_at = now()
WHERE email_confirmed_at IS NULL;

-- 2. New accounts are confirmed as soon as they are created (also when the
--    "Confirm email" setting gets switched back on by mistake)
CREATE OR REPLACE FUNCTION public.sa_autoconfirm_user()
RETURNS TRIGGER
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = auth, public
AS $$
BEGIN
  IF NEW.email_confirmed_at IS NULL THEN
    NEW.email_confirmed_at := now();
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS sa_autoconfirm_user ON auth.users;
CREATE TRIGGER sa_autoconfirm_user
  BEFORE INSERT ON auth.users
  FOR EACH ROW EXECUTE FUNCTION public.sa_autoconfirm_user();

-- 3. Bring the Supabase Auth login in line with the app's account table.
--    p_login is the username or the email; the password must match the one stored
--    (hashed) in tbl_coaches / tbl_athletes. Returns true when the Auth account was
--    updated, so the app can sign in again.
CREATE OR REPLACE FUNCTION public.sa_sync_auth_login(p_role TEXT, p_login TEXT, p_password TEXT)
RETURNS BOOLEAN
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = public, auth, extensions
AS $$
DECLARE
  v_login TEXT := lower(btrim(coalesce(p_login, '')));
  v_hash TEXT;
  v_stored TEXT;
  v_salt TEXT;
  v_ok BOOLEAN := false;
  v_user UUID;
BEGIN
  IF v_login = '' OR coalesce(p_password, '') = '' THEN
    RETURN false;
  END IF;

  -- The account row, by username or by email
  IF lower(p_role) = 'coach' THEN
    SELECT email_hash, password INTO v_hash, v_stored
    FROM public.tbl_coaches
    WHERE lower(username) = v_login
       OR email_hash = encode(extensions.digest(v_login, 'sha256'), 'hex')
    LIMIT 1;
  ELSIF lower(p_role) = 'athlete' THEN
    SELECT email_hash, password INTO v_hash, v_stored
    FROM public.tbl_athletes
    WHERE lower(username) = v_login
       OR email_hash = encode(extensions.digest(v_login, 'sha256'), 'hex')
    LIMIT 1;
  ELSE
    RETURN false;
  END IF;

  IF v_hash IS NULL OR v_stored IS NULL THEN
    RETURN false;
  END IF;

  -- Same check as verifyPassword() in lib/privacy.ts: "sha256$<salt>$<sha256(salt:password)>"
  IF v_stored LIKE 'sha256$%' THEN
    v_salt := split_part(substr(v_stored, 8), '$', 1);
    v_ok := v_stored = 'sha256$' || v_salt || '$' ||
      encode(extensions.digest(v_salt || ':' || p_password, 'sha256'), 'hex');
  ELSE
    v_ok := v_stored = p_password; -- older rows with a plain password
  END IF;

  IF NOT v_ok THEN
    RETURN false;
  END IF;

  SELECT id INTO v_user
  FROM auth.users
  WHERE encode(extensions.digest(lower(trim(email)), 'sha256'), 'hex') = v_hash
  LIMIT 1;

  IF v_user IS NULL THEN
    RETURN false;
  END IF;

  UPDATE auth.users
  SET encrypted_password = extensions.crypt(p_password, extensions.gen_salt('bf')),
      email_confirmed_at = coalesce(email_confirmed_at, now()),
      updated_at = now()
  WHERE id = v_user;

  RETURN true;
END;
$$;

REVOKE ALL ON FUNCTION public.sa_sync_auth_login(TEXT, TEXT, TEXT) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.sa_sync_auth_login(TEXT, TEXT, TEXT) TO anon, authenticated;
