import { supabase } from './supabase';

/**
 * Archived athletes (supabase_athlete_archive.sql): withdrawn from the team or done for
 * the season. They stay on the coach's team with all their history, but are left off the
 * active roster, team stats and analytics, can't check in to new sessions and get no
 * session notifications. The coach can restore them.
 */

export type ArchiveReason = 'season_finished' | 'withdrawn';

export const ARCHIVE_REASONS: { value: ArchiveReason; label: string }[] = [
  { value: 'season_finished', label: 'Season finished' },
  { value: 'withdrawn', label: 'Withdrew from the team' },
];

export interface ArchiveStatus {
  archivedAt: string;
  reason: string | null;
}

export function archiveReasonLabel(reason: string | null | undefined): string {
  return ARCHIVE_REASONS.find((r) => r.value === reason)?.label ?? 'Archived';
}

/** "Season finished · Dec 6, 2026" */
export function archiveStatusText(status: ArchiveStatus): string {
  const date = new Date(status.archivedAt).toLocaleDateString('en-US', {
    month: 'short',
    day: 'numeric',
    year: 'numeric',
  });
  return `${archiveReasonLabel(status.reason)} · ${date}`;
}

function isMissingArchiveColumn(error: { code?: string; message?: string } | null): boolean {
  return !!error && (error.code === '42703' || error.code === 'PGRST204' || /archived_at|archive_reason/.test(error.message ?? ''));
}

function readableError(error: { message?: string; hint?: string } | null, fallback: string): Error {
  const msg = error?.message ?? '';
  if (/archive_athlete|restore_athlete|PGRST202|does not exist/i.test(msg)) {
    return new Error('Archiving needs the database update (supabase_athlete_archive.sql) first.');
  }
  if (error?.hint === 'not_your_athlete') return new Error('This athlete is not on one of your teams.');
  if (/fetch|network/i.test(msg)) return new Error("Couldn't reach the server. Check your internet connection and try again.");
  return new Error(msg || fallback);
}

/**
 * The team's archived athletes, by athlete id. Empty before supabase_athlete_archive.sql
 * has run (everyone then counts as active).
 */
export async function getArchivedAthletes(teamId: number | null): Promise<Map<number, ArchiveStatus>> {
  if (teamId == null) return new Map();
  const { data, error } = await supabase
    .from('tbl_athletes')
    .select('id, archived_at, archive_reason')
    .eq('team_id', teamId)
    .not('archived_at', 'is', null);
  if (error) {
    if (!isMissingArchiveColumn(error)) console.warn('[athleteArchive] Could not load archived athletes:', error.message);
    return new Map();
  }
  return new Map(
    (data ?? []).map((a: any) => [Number(a.id), { archivedAt: a.archived_at, reason: a.archive_reason ?? null }])
  );
}

/** One athlete's status: null when active (or before the database update). */
export async function getArchiveStatus(athleteId: number): Promise<ArchiveStatus | null> {
  const { data, error } = await supabase
    .from('tbl_athletes')
    .select('archived_at, archive_reason')
    .eq('id', athleteId)
    .maybeSingle();
  if (error || !data?.archived_at) return null;
  return { archivedAt: data.archived_at, reason: data.archive_reason ?? null };
}

// Roster screens reload when an athlete is archived or restored from the details pop-up
const listeners = new Set<() => void>();
export function subscribeRosterChange(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}
function notifyRosterChange() {
  listeners.forEach((l) => l());
}

export async function archiveAthlete(athleteId: number, reason: ArchiveReason): Promise<void> {
  const { error } = await supabase.rpc('archive_athlete', { p_athlete_id: athleteId, p_reason: reason });
  if (error) throw readableError(error, 'Could not archive the athlete.');
  notifyRosterChange();
}

export async function restoreAthlete(athleteId: number): Promise<void> {
  const { error } = await supabase.rpc('restore_athlete', { p_athlete_id: athleteId });
  if (error) throw readableError(error, 'Could not restore the athlete.');
  notifyRosterChange();
}
