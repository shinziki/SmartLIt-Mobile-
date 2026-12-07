import { emailHash, hashPassword, isMaskedEmail, verifyPassword } from './privacy';
import { finishRegistration, isEmailNotConfirmed, roleOfUser, wasSentSignupCode } from './signupVerification';
import { ARCHIVED_ACCOUNT_MESSAGE, checkMyAccountArchived, isArchivedSignInError } from './athleteArchive';
import { supabase } from './supabase';

type AccountTable = 'tbl_athletes' | 'tbl_coaches';

/** True when the database hasn't had supabase_privacy.sql applied yet. */
function isMissingPrivacyColumn(error: { code?: string; message?: string } | null): boolean {
  if (!error) return false;
  return (
    error.code === '42703' || // undefined column
    error.code === 'PGRST204' || // column not in schema cache
    /email_hash/.test(error.message ?? '')
  );
}

/**
 * Finds an account row by email (or by an email hash saved earlier).
 * Uses email_hash; if the database hasn't been migrated yet, rows still hold the plain
 * email, so it falls back to matching that instead.
 */
export async function findAccountByEmail(
  table: AccountTable,
  emailOrHash: string,
  columns: string
): Promise<{ data: any; error: { code?: string; message?: string } | null }> {
  const value = emailOrHash.trim();
  const isHash = /^[0-9a-f]{64}$/.test(value);
  const res = await supabase
    .from(table)
    .select(columns)
    .eq('email_hash', isHash ? value : emailHash(value))
    .maybeSingle();
  if (!isMissingPrivacyColumn(res.error) || isHash) return res;

  return supabase.from(table).select(columns).ilike('email', value).maybeSingle();
}

/**
 * Checks that the privacy migration has run, so registration can stop before creating
 * an Auth account whose profile row would then fail to save.
 */
export async function hasPrivacySchema(table: AccountTable): Promise<boolean> {
  const { error } = await supabase.from(table).select('email_hash').limit(1);
  return !isMissingPrivacyColumn(error);
}

export const PRIVACY_SCHEMA_MISSING_MESSAGE =
  'Registration is unavailable until the database update (supabase_privacy.sql) has been applied. Please contact your administrator.';

/**
 * The athlete/coach tables only keep a masked email, but Supabase Auth needs the real
 * one to sign in. Resolves it for a username via the login_email_for_username function
 * (see supabase_privacy.sql). Before the database is migrated, the row's email column is
 * still plain, so `rowEmail` is used then. Returns null if no email can be found.
 */
export async function loginEmailForUsername(
  username: string,
  role: 'athlete' | 'coach',
  rowEmail?: string | null
): Promise<string | null> {
  const { data, error } = await supabase.rpc('login_email_for_username', {
    p_username: username.trim(),
    p_role: role,
  });
  if (error) {
    console.warn('[accountLookup] Could not resolve login email:', error.message);
  }
  if (typeof data === 'string' && data) return data;
  return rowEmail && rowEmail.includes('@') && !isMaskedEmail(rowEmail) ? rowEmail.trim() : null;
}

/**
 * Signs in to Supabase Auth. The app's account table is the source of truth for the
 * password: if Auth refuses (account never confirmed, or the password was reset in the
 * app only), sa_sync_auth_login (supabase_login_sync.sql) checks the password against
 * the table, copies it to Auth and confirms the account, then this signs in again.
 * Returns the Auth error that remains, or null when signed in.
 */
export async function signInWithAccountPassword(
  role: 'athlete' | 'coach',
  login: string,
  email: string,
  password: string
): Promise<{ message: string } | null> {
  const first = await supabase.auth.signInWithPassword({ email, password });
  if (!first.error) return null;
  // Not verified yet: the emailed code decides, not the table password
  if (isEmailNotConfirmed(first.error)) return first.error;
  // Archived by the coach: sign-in is off on purpose, don't try to repair it
  if (isArchivedSignInError(first.error)) return first.error;

  const { data: synced, error: syncError } = await supabase.rpc('sa_sync_auth_login', {
    p_role: role,
    p_login: login.trim(),
    p_password: password,
  });
  if (syncError) {
    console.warn('[accountLookup] Could not resync the Auth login:', syncError.message);
    return first.error;
  }
  if (synced !== true) return first.error;

  const retry = await supabase.auth.signInWithPassword({ email, password });
  return retry.error ?? null;
}

/**
 * The password typed didn't match the account table's copy. That copy can be out of date:
 * changing the password in the app's Profile only changed the sign-in (Supabase Auth), so
 * the correct new password was turned away as "Invalid username or password" (pilot
 * 2026-11-30). The sign-in itself decides: if it accepts the password, the user is signed
 * in and the table's copy is brought up to date. Returns true when signed in.
 */
export async function signInWhenTableIsStale(
  table: AccountTable,
  rowId: number | string,
  email: string | null | undefined,
  password: string
): Promise<boolean> {
  if (!email) return false;
  const { error } = await supabase.auth.signInWithPassword({ email, password });
  if (error) return false;
  const passwordHash = hashPassword(password);
  const { error: updateError } = await supabase
    .from(table)
    .update({ password: passwordHash, confirmPassword: passwordHash })
    .eq('id', rowId);
  if (updateError) console.warn('[accountLookup] Could not update the stored password:', updateError.message);
  return true;
}

/**
 * Is there an account of this role with this username or email? Asked through the
 * sa_account_exists function (supabase_teams.sql): the account tables only answer
 * signed-in users about their own row. `exists` is null when the server couldn't say.
 */
export async function accountExists(
  role: 'athlete' | 'coach',
  login: string
): Promise<{ exists: boolean | null; error: { message: string } | null }> {
  const { data, error } = await supabase.rpc('sa_account_exists', {
    p_role: role,
    p_login: login.trim(),
  });
  if (error) return { exists: null, error };
  return { exists: data === true, error: null };
}

export type AccountSignInResult =
  | { ok: true; row: { id: number; [key: string]: any }; email: string }
  /** `verifyEmail`: the password is right but the email isn't verified yet (app/verify-email.tsx). */
  | { ok: false; message: string; verifyEmail?: string };

const VERIFY_EMAIL_MESSAGE = 'Please verify your email address to finish creating your account.';

/**
 * No account row for this email: either sign-up is waiting for the emailed code (Supabase
 * then refuses the password with "Email not confirmed"), or the code was entered but the
 * profile couldn't be saved then (e.g. the connection dropped). The first goes to the
 * Verify your email screen; the second is finished here and signs in. Null: no account.
 */
async function signInWithoutAccountRow(
  role: 'athlete' | 'coach',
  email: string,
  password: string
): Promise<AccountSignInResult | null> {
  const { data, error } = await supabase.auth.signInWithPassword({ email, password });
  if (isEmailNotConfirmed(error)) return { ok: false, message: VERIFY_EMAIL_MESSAGE, verifyEmail: email };
  if (error || !data.session) return null;
  // Only an account confirmed with the emailed code is finished here; one Supabase
  // confirmed on its own ("Confirm email" off at the time) never had its code checked
  if (roleOfUser(data.session.user) !== role || !wasSentSignupCode(data.session.user)) {
    await supabase.auth.signOut({ scope: 'local' }).catch(() => undefined);
    return null;
  }
  const finished = await finishRegistration(role, email, password);
  if (!finished.ok) {
    await supabase.auth.signOut({ scope: 'local' }).catch(() => undefined);
    return { ok: false, message: finished.message };
  }
  const table: AccountTable = role === 'athlete' ? 'tbl_athletes' : 'tbl_coaches';
  const { data: row } = await findAccountByEmail(table, email, '*');
  if (!row) {
    await supabase.auth.signOut({ scope: 'local' }).catch(() => undefined);
    return null;
  }
  return { ok: true, row, email };
}

/**
 * Signs in to Supabase Auth with a username or email, without reading the account
 * tables first. Then loads the account's own row (now allowed) and refreshes the
 * password copy kept in the table when it was out of date or still plain text.
 * A login that belongs to the other role is signed out again.
 */
export async function signInAccount(
  role: 'athlete' | 'coach',
  login: string,
  password: string
): Promise<AccountSignInResult> {
  const input = login.trim();
  const table: AccountTable = role === 'athlete' ? 'tbl_athletes' : 'tbl_coaches';
  const noAccount = `No ${role} account found with that username or email.`;
  const offline =
    "Couldn't reach the server to check your account. Check your internet connection and try again.";

  // 1. Account exists?
  const { exists, error: existsError } = await accountExists(role, input);
  if (existsError) {
    console.warn('[accountLookup] Account check failed:', existsError.message);
    return { ok: false, message: offline };
  }
  if (!exists) {
    // Signed up but not verified yet (the account row is only saved after the code)
    if (input.includes('@')) {
      const pending = await signInWithoutAccountRow(role, input.toLowerCase(), password);
      if (pending) return pending;
      return { ok: false, message: noAccount };
    }
    return {
      ok: false,
      message: `${noAccount} If you just signed up, sign in with your school email to verify it.`,
    };
  }

  // 2. Real email for the Auth sign-in (the table only keeps a masked one)
  const email = input.includes('@') ? input : await loginEmailForUsername(input, role);
  if (!email) {
    return {
      ok: false,
      message: 'Could not sign in with your username. Please sign in with your email address instead.',
    };
  }

  // 3. Sign in (repairs an out-of-sync Auth login from the table password if needed)
  const signInError = await signInWithAccountPassword(role, input, email, password);
  if (signInError) {
    console.warn('[accountLookup] Auth sign-in failed:', signInError.message);
    if (isEmailNotConfirmed(signInError)) {
      return { ok: false, message: VERIFY_EMAIL_MESSAGE, verifyEmail: email };
    }
    if (isArchivedSignInError(signInError)) return { ok: false, message: ARCHIVED_ACCOUNT_MESSAGE };
    if (/invalid login credentials/i.test(signInError.message)) {
      return { ok: false, message: 'Invalid username or password.' };
    }
    if (/fetch|network/i.test(signInError.message)) return { ok: false, message: offline };
    return { ok: false, message: signInError.message };
  }

  // 4. The account's own row (readable now that the user is signed in)
  const { data: row, error: rowError } = await findAccountByEmail(table, email, '*');
  // An archived athlete's account can't be used (its own row is hidden from it too)
  const archived =
    role === 'athlete' && (row ? !!row.archived_at : !rowError && !!(await checkMyAccountArchived()));
  if (!row || archived) {
    if (rowError) console.warn('[accountLookup] Could not load the account:', rowError.message);
    try {
      await supabase.auth.signOut({ scope: 'local' });
    } catch {}
    if (archived) return { ok: false, message: ARCHIVED_ACCOUNT_MESSAGE };
    return { ok: false, message: rowError ? offline : noAccount };
  }

  // 5. Keep the table's password copy current (used to repair the Auth login later)
  const check = verifyPassword(password, row.password);
  if (!check.ok || check.needsUpgrade) {
    const passwordHash = hashPassword(password);
    const { error: updateError } = await supabase
      .from(table)
      .update({ password: passwordHash, confirmPassword: passwordHash })
      .eq('id', row.id);
    if (updateError) console.warn('[accountLookup] Could not update the stored password:', updateError.message);
  }

  return { ok: true, row, email };
}
