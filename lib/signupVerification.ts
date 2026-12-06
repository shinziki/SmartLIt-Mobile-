import type { User } from '@supabase/supabase-js';
import { findAccountByEmail } from './accountLookup';
import { emailHash, hashPassword, maskEmail, maskName, toEmailHash } from './privacy';
import { recordConsent } from './privacyConsent';
import { supabase } from './supabase';
import { joinTeam, teamProblemMessage } from './teams';

/**
 * Email verification at sign-up (Supabase Auth email OTP, type "signup").
 *
 * With "Confirm email" on, supabase.auth.signUp() creates the Auth account and emails a
 * 6-digit code ({{ .Token }} in the Confirm signup template) but returns no session. The
 * account tables only accept a row from a signed-in account, so the profile row, the
 * consent and the team join are saved here, after verifyOtp() has signed the user in.
 * Until then there is no profile row, so the account can't be used.
 * Setup: Mobile/EMAIL_VERIFICATION_SETUP.md and supabase_email_verification.sql.
 */

export type SignupRole = 'athlete' | 'coach';

export type SignupProfile = {
  firstName: string;
  middleName: string;
  lastName: string;
  username: string;
  birthdate: string; // YYYY-MM-DD
  gender: string;
};

export type PendingSignup = {
  role: SignupRole;
  email: string;
  /** Kept in memory only (never stored or sent anywhere but Supabase): the table keeps a hash. */
  password: string;
  /** Where the user came from: decides where they go once the code is right. */
  from: 'register' | 'sign-in';
  /** The form's values; after an app restart the Auth account's metadata is used instead. */
  profile?: SignupProfile;
  /** Athletes: the coach's team code typed at sign-up. */
  teamCode?: string;
  /** The privacy notice was agreed on the sign-up form. */
  consentGiven?: boolean;
};

/** Supabase sends another sign-up email to the same address only after 60 s. */
export const RESEND_COOLDOWN_S = 60;
export const CODE_LENGTH = 6;

// The sign-up waiting for its code. Memory only: a password must not be written to disk.
let pending: PendingSignup | null = null;

/** Remembers the sign-up waiting for its code; keeps the form's details already known for that email. */
export function setPendingSignup(next: PendingSignup): void {
  const same = pending && pending.email.toLowerCase() === next.email.toLowerCase() ? pending : null;
  pending = {
    ...next,
    profile: next.profile ?? same?.profile,
    teamCode: next.teamCode ?? same?.teamCode,
    consentGiven: next.consentGiven ?? same?.consentGiven,
  };
}

export function getPendingSignup(): PendingSignup | null {
  return pending;
}

export function clearPendingSignup(): void {
  pending = null;
}

/** Supabase refuses a password sign-in until the email is confirmed. */
export function isEmailNotConfirmed(error: { code?: string; message?: string } | null | undefined): boolean {
  if (!error) return false;
  return error.code === 'email_not_confirmed' || /email not confirmed/i.test(error.message ?? '');
}

/** Wrong and expired codes give the same Supabase error ("Token has expired or is invalid"). */
export function isBadCode(error: { code?: string; message?: string } | null | undefined): boolean {
  if (!error) return false;
  return error.code === 'otp_expired' || /expired|invalid/i.test(error.message ?? '');
}

export function friendlyAuthError(message: string): string {
  if (/after \d+ seconds|rate limit|too many/i.test(message)) {
    return 'Too many code requests. Please wait a minute and try again.';
  }
  if (/fetch|network/i.test(message)) {
    return "Couldn't reach the server. Check your internet connection and try again.";
  }
  return message;
}

/** signUp() for an email that already has a confirmed account returns a user with no identities. */
export function isExistingAccount(user: User | null | undefined): boolean {
  return !!user && Array.isArray(user.identities) && user.identities.length === 0;
}

export const EMAIL_VERIFICATION_OFF_MESSAGE =
  'Sign-up is unavailable: email verification is switched off for this app. Please ask your administrator to turn on "Confirm email" in Supabase.';

/**
 * Is Supabase set to email a code at sign-up? Reads the project's public auth settings
 * ("Confirm email" off shows as mailer_autoconfirm: true). Null when the server can't be
 * reached: sign-up then goes ahead and the session check after signUp() still applies.
 */
export async function emailVerificationEnabled(): Promise<boolean | null> {
  const url = process.env.EXPO_PUBLIC_SUPABASE_URL;
  const key = process.env.EXPO_PUBLIC_SUPABASE_ANON_KEY;
  if (!url || !key) return null;
  try {
    const res = await fetch(`${url}/auth/v1/settings`, { headers: { apikey: key } });
    if (!res.ok) return null;
    const settings = await res.json();
    return typeof settings?.mailer_autoconfirm === 'boolean' ? !settings.mailer_autoconfirm : null;
  } catch {
    return null;
  }
}

/** A sign-up code was emailed to this account (unset when Supabase confirmed it on its own). */
export function wasSentSignupCode(user: User | null | undefined): boolean {
  return !!user?.confirmation_sent_at;
}

/** The role saved on the Auth account at sign-up ("Athlete" / "Coach"), if any. */
export function roleOfUser(user: User | null | undefined): SignupRole | null {
  const r = String(user?.user_metadata?.role ?? '').toLowerCase();
  return r === 'athlete' || r === 'coach' ? r : null;
}

function profileFromMetadata(user: User): SignupProfile | null {
  const m = user.user_metadata ?? {};
  if (!m.firstName || !m.lastName || !m.username || !m.birthdate || !m.gender) return null;
  return {
    firstName: String(m.firstName),
    middleName: String(m.middleName ?? ''),
    lastName: String(m.lastName),
    username: String(m.username),
    birthdate: String(m.birthdate),
    gender: String(m.gender),
  };
}

export type FinishResult =
  | { ok: true; teamLine: string }
  | { ok: false; message: string };

/**
 * Saves what sign-up couldn't save before the email was confirmed: the profile row (names
 * and email masked, password hashed, as before), the privacy consent and, for athletes,
 * the team join. Needs the signed-in session verifyOtp() gives. Safe to call again: an
 * existing row is left as it is.
 */
export async function finishRegistration(
  role: SignupRole,
  email: string,
  password: string,
  extras: Pick<PendingSignup, 'profile' | 'teamCode' | 'consentGiven'> = {}
): Promise<FinishResult> {
  const { data: sessionData } = await supabase.auth.getSession();
  const user = sessionData.session?.user;
  if (!user) return { ok: false, message: 'Your email is verified, but you are signed out. Please sign in.' };

  const cleanEmail = email.trim().toLowerCase();
  const table = role === 'athlete' ? 'tbl_athletes' : 'tbl_coaches';

  const { data: existing, error: lookupError } = await findAccountByEmail(table, cleanEmail, 'id');
  if (lookupError) {
    return { ok: false, message: "Couldn't reach the server. Check your internet connection and try again." };
  }

  if (!existing) {
    const profile = extras.profile ?? profileFromMetadata(user);
    if (!profile) {
      return { ok: false, message: 'Your account details are missing. Please create your account again.' };
    }
    const passwordHash = hashPassword(password);
    const { error: profileError } = await supabase.from(table).insert({
      firstName: maskName(profile.firstName),
      middleName: maskName(profile.middleName),
      lastName: maskName(profile.lastName),
      username: profile.username.trim(),
      birthdate: profile.birthdate,
      gender: profile.gender,
      email: maskEmail(cleanEmail),
      email_hash: emailHash(cleanEmail),
      password: passwordHash,
      confirmPassword: passwordHash,
      role: role === 'athlete' ? 'Athlete' : 'Coach',
    });
    if (profileError) return { ok: false, message: profileError.message };
  }

  // The consent given on the sign-up form, so the notice isn't asked again at first sign-in.
  // Coaches: also under the saved-login id (used when signing in with the saved login only).
  if (extras.consentGiven) {
    const ids = role === 'coach' ? [user.id, `coach:${toEmailHash(cleanEmail)}`] : [user.id];
    for (const id of ids) {
      await recordConsent(id, true, role).catch(() => undefined);
    }
  }

  // Athletes join the team now. If this fails (e.g. the coach just changed the code), the
  // account still works: the app asks for a team code after signing in.
  let teamLine = '';
  if (role === 'athlete' && extras.teamCode) {
    const joined = await joinTeam(extras.teamCode);
    teamLine = joined.team
      ? `You're on ${joined.team.name}.`
      : `${teamProblemMessage(joined.problem ?? 'unknown')} You can enter a team code after signing in.`;
  }

  return { ok: true, teamLine };
}
