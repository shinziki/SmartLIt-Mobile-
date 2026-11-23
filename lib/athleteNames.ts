import { supabase } from './supabase';

/**
 * Real athlete names for the coach.
 *
 * tbl_athletes and the attendee rows only keep masked names ("M***** F*****"); the real
 * ones live in Supabase Auth. sa_athlete_names() (supabase_athlete_names.sql) returns
 * them to coaches only, so the coach can check who is who. For anyone else, or before
 * the SQL has run, the map is empty and screens keep the names they already had; the
 * reason is kept (getRealNameProblem) so the coach screens can say how to fix it.
 */

export interface AthleteRealName {
  firstName: string;
  middleName: string;
  lastName: string;
  fullName: string;
}

/**
 * Why real names couldn't be loaded:
 *   not_signed_in  the coach has no Supabase login on this phone (e.g. signed in with the
 *                  app's saved login only): sign out and in again
 *   sql_missing    supabase_athlete_names.sql hasn't been run
 *   not_coach      the database doesn't see this login as a coach (email doesn't match)
 *   offline        couldn't reach the server
 */
export type RealNameProblem = 'not_signed_in' | 'sql_missing' | 'not_coach' | 'offline';

export const REAL_NAME_PROBLEM_TEXT: Record<RealNameProblem, string> = {
  not_signed_in:
    "Sign out and sign in again to show athletes' full names.",
  sql_missing: "Athletes' full names need the database update: run supabase_athlete_names.sql in Supabase.",
  not_coach:
    "Athletes' full names are hidden: your login email doesn't match a coach account. Sign in with the email you registered with.",
  offline: "Couldn't load athletes' full names (no connection). Pull down to retry.",
};

/** Names stay cached this long; a failed lookup is retried much sooner. */
const CACHE_MS = 5 * 60_000;
const RETRY_FAILED_MS = 15_000;
let cache: { at: number; userId: string; names: Map<number, AthleteRealName>; ok: boolean } | null = null;
let inFlight: Promise<Map<number, AthleteRealName>> | null = null;
let problem: RealNameProblem | null = null;

/** Why the last lookup didn't return real names (null = it did). */
export function getRealNameProblem(): RealNameProblem | null {
  return problem;
}

/** athlete id -> real name. Never throws. */
export async function getAthleteRealNames(options: { force?: boolean } = {}): Promise<Map<number, AthleteRealName>> {
  let userId = '';
  try {
    const { data } = await supabase.auth.getSession();
    userId = data.session?.user?.id ?? '';
  } catch {}
  if (!userId) {
    problem = 'not_signed_in';
    return new Map();
  }
  if (!options.force && cache && cache.userId === userId) {
    const age = Date.now() - cache.at;
    if (age < (cache.ok ? CACHE_MS : RETRY_FAILED_MS)) return cache.names;
  }
  if (inFlight) return inFlight;

  inFlight = (async () => {
    const keep = cache?.userId === userId ? cache.names : new Map<number, AthleteRealName>();
    try {
      const { data, error } = await supabase.rpc('sa_athlete_names');
      if (error || !Array.isArray(data)) {
        const text = `${error?.code ?? ''} ${error?.message ?? ''}`;
        problem = /PGRST202|42883|sa_athlete_names|sa_is_coach|does not exist/i.test(text)
          ? 'sql_missing'
          : /fetch|network/i.test(text)
            ? 'offline'
            : 'not_coach';
        cache = { at: Date.now(), userId, names: keep, ok: false };
        return keep;
      }
      const names = new Map<number, AthleteRealName>();
      for (const r of data as any[]) {
        const firstName = String(r.first_name ?? '').trim();
        const middleName = String(r.middle_name ?? '').trim();
        const lastName = String(r.last_name ?? '').trim();
        const fullName = `${firstName} ${lastName}`.trim();
        if (fullName) names.set(Number(r.athlete_id), { firstName, middleName, lastName, fullName });
      }
      // Nothing at all back: sa_is_coach() said no (athletes always have names)
      problem = names.size === 0 ? 'not_coach' : null;
      cache = { at: Date.now(), userId, names, ok: names.size > 0 };
      return names;
    } catch {
      problem = 'offline';
      cache = { at: Date.now(), userId, names: keep, ok: false };
      return keep;
    } finally {
      inFlight = null;
    }
  })();
  return inFlight;
}

/** The real full name, or `fallback` (usually the masked name) when it isn't known. */
export function realNameOr(
  names: Map<number, AthleteRealName>,
  athleteId: number | string | null | undefined,
  fallback: string
): string {
  if (athleteId == null) return fallback;
  return names.get(Number(athleteId))?.fullName || fallback;
}

/** Whether a name is still the masked form ("M***** F*****"). */
export function isMaskedName(name: string | null | undefined): boolean {
  return !!name && /\*{2,}/.test(name);
}
