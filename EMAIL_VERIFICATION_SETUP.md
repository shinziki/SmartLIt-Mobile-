# Email verification at sign-up: setup

New athlete and coach accounts confirm their school email with a 6-digit code before they can be used.
The app side is done: `app/verify-email.tsx` and `lib/signupVerification.ts`.
For codes to actually be sent and checked, do these steps once in the Supabase project.

## 1. Supabase dashboard

1. **Turn on Confirm email.** Go to Authentication → Sign In / Providers → Email and turn on **Confirm email**. Save.
2. **Put the code in the email.** Go to Authentication → Emails → Templates (older dashboards: Authentication → Email Templates). Ready-made designs in the app's colours are in `Mobile/email-templates/`:
   - **Confirm signup**: subject `Your SmartLit verification code`. Paste the content of `email-templates/confirm-signup.html` as the message body.
   - **Reset Password**: subject `Your SmartLit password reset code`. Paste the content of `email-templates/reset-password.html` as the message body.

   Both show the code with `{{ .Token }}` and don't rely on `{{ .ConfirmationURL }}`: the app only reads the code. Save each template.

   **Logo (once):** the emails show the SmartLit app icon from Supabase Storage, because email apps can't show a file from your computer. Go to Storage → bucket **avatars** (already public) → create a folder `branding` → upload `Web/public/app-icon.png` with the name `app-icon.png`. The emails load it from `…/storage/v1/object/public/avatars/branding/app-icon.png`. Until it's uploaded, the emails show the text "SmartLit" in its place.
3. **Set the code length and expiry.** Go to Authentication → Sign In / Providers → Email:
   - **Email OTP Length**: `6`. The app's code box takes exactly 6 digits.
   - **Email OTP Expiration**: `3600` seconds (1 hour) matches the email text above. Supabase allows at most 86400 (24 h).
4. **Set up SMTP (needed for real users).** Supabase's built-in sender only delivers to the project team's own addresses and sends only a few emails an hour. Go to Authentication → Emails → **SMTP Settings** (older dashboards: Project Settings → Authentication → SMTP Settings), turn on **Custom SMTP** and enter a real sender (for example Gmail with an app password, Brevo, Resend or SendGrid). Then, under Authentication → Rate Limits, raise **Rate limit for sending emails** to fit a class signing up at once (for example 100 an hour). The same sender is used by Forgot password.

## 2. SQL (once, after step 1)

Run `Mobile/supabase_email_verification.sql` in the SQL Editor. `supabase_login_sync.sql` used to confirm every new account automatically, which would skip the code. This script turns that off and stops the sign-in password repair from confirming emails. Existing accounts stay confirmed and keep working.

**Web portal:** `Web/src/pages/Register.jsx` doesn't have the code step yet. Once this SQL has run, a sign-up on the web gets "Email not confirmed". The person can still finish in the app: sign in there with the same email and password, and the app opens Verify your email. Until the web page gets the code step, register new accounts in the app.

**Check it took effect:** the app reads the project's public auth settings before each sign-up. While Confirm email is off there, Create Account stops with "Sign-up is unavailable: email verification is switched off…" and no account is created. If you still see that message after turning the setting on, the setting wasn't saved, or it was changed in a different Supabase project from the one in `Mobile/.env` (`EXPO_PUBLIC_SUPABASE_URL`).

## 3. How it works in the app

- **Create Account** (athlete or coach): Supabase creates the sign-in account and emails the code. The app opens **Verify your email**. The profile row, privacy consent and (for athletes) team join are only saved once the code is right, so the account can't be used before then.
- **Verify your email**: a 6-digit box, a **Verify** button, **Resend code** (wait 60 s between codes), and **Wrong email? Change it**, which goes back to the filled-in form. A wrong or expired code says so under the box.
- **Sign in** with an unverified email and the right password opens Verify your email and sends a new code. Signing in with a username can't find an unverified account (it has no profile row yet), so the message asks for the school email instead.
- After the code: from Create Account, the usual "Registration Successful" / "Account created" message, then Sign in. From Sign in, the app carries on into the account like a normal sign-in (the watch check for athletes, the privacy notice or Home for coaches).

## Quick test

1. Create an athlete account with an `@evsu.edu.ph` address you can read.
2. The code email arrives. Enter a wrong code: "That code is wrong or has expired."
3. Tap Resend code: the button counts down from 60, and a new email arrives.
4. Enter the right code: "Registration Successful", then sign in as usual.
5. Create a second account, close the app on the code screen, then sign in with that email: the code screen opens again.
