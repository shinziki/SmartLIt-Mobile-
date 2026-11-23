import { supabase } from './supabase';

/**
 * Athlete profile details beyond the personal information: team (set by the coach),
 * playing position, height, weight, and the optional injury history.
 * Needs supabase_athlete_profile.sql.
 */

export const POSITIONS = [
  'Point Guard',
  'Shooting Guard',
  'Small Forward',
  'Power Forward',
  'Center',
] as const;

export interface AthleticProfile {
  team: string | null;
  position: string | null;
  heightCm: number | null;
  weightKg: number | null;
  injuryConsent: boolean;
}

export type InjuryStatus = 'recovering' | 'recovered';

export interface InjuryEntry {
  id: number;
  injury: string;
  bodyPart: string | null;
  injuredOn: string | null; // YYYY-MM-DD
  status: InjuryStatus;
  notes: string | null;
}

export const PROFILE_SCHEMA_MISSING =
  'This needs the database update (supabase_athlete_profile.sql) first.';

function isMissingSchema(error: { code?: string; message?: string } | null): boolean {
  if (!error) return false;
  return (
    error.code === '42703' ||
    error.code === '42P01' ||
    error.code === 'PGRST204' ||
    error.code === 'PGRST205' ||
    /height_cm|weight_kg|position|injury_consent|tbl_athlete_injuries/.test(error.message ?? '')
  );
}

const num = (v: unknown): number | null => {
  const n = Number(v);
  return v == null || v === '' || !Number.isFinite(n) ? null : n;
};

/** Reads the profile columns out of a tbl_athletes row (missing columns → null). */
export function athleticProfileFromRow(row: any): AthleticProfile {
  return {
    team: row?.team ?? null,
    position: row?.position ?? null,
    heightCm: num(row?.height_cm),
    weightKg: num(row?.weight_kg),
    injuryConsent: !!row?.injury_consent,
  };
}

export async function getAthleticProfile(athleteId: number): Promise<AthleticProfile> {
  const { data, error } = await supabase.from('tbl_athletes').select('*').eq('id', athleteId).maybeSingle();
  if (error) throw error;
  return athleticProfileFromRow(data);
}

/** Body-mass index (kg/m²), or null when height or weight is missing. */
export function bmiOf(p: Pick<AthleticProfile, 'heightCm' | 'weightKg'>): number | null {
  if (!p.heightCm || !p.weightKg) return null;
  const m = p.heightCm / 100;
  return Math.round((p.weightKg / (m * m)) * 10) / 10;
}

/** Validates and saves the athlete's own fields. Throws a readable error. */
export async function saveAthleticProfile(
  athleteId: number,
  updates: Partial<Pick<AthleticProfile, 'position' | 'heightCm' | 'weightKg' | 'team'>>
): Promise<void> {
  const row: Record<string, unknown> = {};
  if ('position' in updates) row.position = updates.position?.trim() || null;
  if ('team' in updates) row.team = updates.team?.trim() || null;
  if ('heightCm' in updates) {
    const h = updates.heightCm;
    if (h != null && (h < 100 || h > 250)) throw new Error('Height must be between 100 and 250 cm.');
    row.height_cm = h ?? null;
  }
  if ('weightKg' in updates) {
    const w = updates.weightKg;
    if (w != null && (w < 25 || w > 250)) throw new Error('Weight must be between 25 and 250 kg.');
    row.weight_kg = w ?? null;
  }
  const { data, error } = await supabase.from('tbl_athletes').update(row).eq('id', athleteId).select('id');
  if (error) throw new Error(isMissingSchema(error) ? PROFILE_SCHEMA_MISSING : error.message);
  if (!data || data.length === 0) throw new Error('You do not have permission to change this athlete.');
}

/** Turns injury-history sharing with the coaching staff on or off. */
export async function setInjuryConsent(athleteId: number, consent: boolean): Promise<void> {
  const { error } = await supabase
    .from('tbl_athletes')
    .update({ injury_consent: consent, injury_consent_at: consent ? new Date().toISOString() : null })
    .eq('id', athleteId);
  if (error) throw new Error(isMissingSchema(error) ? PROFILE_SCHEMA_MISSING : error.message);
}

function mapInjury(r: any): InjuryEntry {
  return {
    id: Number(r.id),
    injury: r.injury,
    bodyPart: r.body_part ?? null,
    injuredOn: r.injured_on ?? null,
    status: r.status === 'recovering' ? 'recovering' : 'recovered',
    notes: r.notes ?? null,
  };
}

/**
 * Injury entries, newest first. For a coach this returns nothing unless the athlete
 * shares their history (enforced by the database).
 */
export async function getInjuries(athleteId: number): Promise<InjuryEntry[]> {
  const { data, error } = await supabase
    .from('tbl_athlete_injuries')
    .select('*')
    .eq('athlete_id', athleteId)
    .order('injured_on', { ascending: false, nullsFirst: false });
  if (error) {
    if (isMissingSchema(error)) return [];
    throw error;
  }
  return (data ?? []).map(mapInjury);
}

export async function addInjury(
  athleteId: number,
  entry: Omit<InjuryEntry, 'id'>
): Promise<InjuryEntry> {
  if (!entry.injury.trim()) throw new Error('Describe the injury.');
  const { data, error } = await supabase
    .from('tbl_athlete_injuries')
    .insert({
      athlete_id: athleteId,
      injury: entry.injury.trim(),
      body_part: entry.bodyPart?.trim() || null,
      injured_on: entry.injuredOn || null,
      status: entry.status,
      notes: entry.notes?.trim() || null,
    })
    .select('*')
    .single();
  if (error) throw new Error(isMissingSchema(error) ? PROFILE_SCHEMA_MISSING : error.message);
  return mapInjury(data);
}

export async function updateInjuryStatus(id: number, status: InjuryStatus): Promise<void> {
  const { error } = await supabase.from('tbl_athlete_injuries').update({ status }).eq('id', id);
  if (error) throw new Error(error.message);
}

export async function deleteInjury(id: number): Promise<void> {
  const { error } = await supabase.from('tbl_athlete_injuries').delete().eq('id', id);
  if (error) throw new Error(error.message);
}
