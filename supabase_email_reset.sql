-- Forgot password now confirms with a code emailed by Supabase Auth
-- (resetPasswordForEmail + verifyOtp type 'recovery'; Mobile/components/auth/EmailCodePasswordReset.tsx
-- and Web/src/pages/ForgotPassword.jsx). The old birthdate check let anyone who knew a
-- username and birthdate set a new password while signed out, so signed-out callers lose it.
--
-- Run this AFTER the new app builds are out: older builds still use the birthdate screen,
-- which stops working once this has run.
--
-- Also needed in the Supabase dashboard (not SQL):
--   * Authentication > Email Templates > Reset Password: show the code, e.g.
--       <h2>Reset your SmartLit password</h2>
--       <p>Your code is: <strong>{{ .Token }}</strong></p>
--       <p>It expires in 1 hour. If you didn't ask for this, ignore this email.</p>
--   * Authentication > SMTP Settings: a custom SMTP sender. Supabase's built-in sender
--     only delivers to the project team's own addresses and a few emails an hour.

REVOKE ALL ON FUNCTION public.sa_reset_password_by_birthdate(TEXT, TEXT, DATE, TEXT) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.sa_birthdate_matches(TEXT, TEXT, DATE) FROM PUBLIC, anon, authenticated;
