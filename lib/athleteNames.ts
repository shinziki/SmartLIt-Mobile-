import { supabase } from './supabase';

/**
 * Real athlete names for the coach.
 *
 * tbl_athletes and the attendee rows only keep masked names ("M***** F*****"); the real
 * ones live in Supabase Auth. sa_athlete_names() (supabase_athlete_names.sql) returns
 * them to coaches only, so the coach can check who is who. For anyone else, or before
 * the SQL has run, the map is empty and screens keep the names they already had.
 */

export interface AthleteRealName {
  firstName: string;
  middleName: string;
  lastName: string;
  fullName: string;
}

const CACHE_MS = 5 * 60_000;
let cache: { at: number; userId: string; names: Map<number, AthleteRealName> } | null = null;
let inFlight: Promise<Map<number, AthleteRealName>> | null = null;

/** athlete id -> real name. Never throws. */
export async function getAthleteRealNames(options: { force?: boolean } = {}): Promise<Map<number, AthleteRealName>> {
  let userId = '';
  try {
    const { data } = await supabase.auth.getSession();
    userId = data.session?.user?.id ?? '';
  } catch {}
  if (!userId) return new Map();
  if (!options.force && cache && cache.userId === userId && Date.now() - cache.at < CACHE_MS) return cache.names;
  if (inFlight) return inFlight;

  inFlight = (async () => {
    try {
      const { data, error } = await supabase.rpc('sa_athlete_names');
      if (error || !Array.isArray(data)) {
        // Not a coach, or the SQL hasn't run: remember that too, so it isn't asked every time
        const keep = cache?.userId === userId ? cache.names : new Map<number, AthleteRealName>();
        cache = { at: Date.now(), userId, names: keep };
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
      cache = { at: Date.now(), userId, names };
      return names;
    } catch {
      return new Map();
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
