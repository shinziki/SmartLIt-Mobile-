import { getAthleteRealNames, realNameOr } from './athleteNames';
import { supabase } from './supabase';
import { getActiveTeamId } from './coachTeams';
import { ArchiveStatus, getArchivedAthletes } from './athleteArchive';
import { computeWorkload, manilaDaysAgo } from './workload';
import { FatigueResult, computeFatigue, hrRecoveryOf } from './fatigue';

// ─── Types ────────────────────────────────────────────────────

/** baseline = has sessions but not 28 days of history yet, so no ACWR (same as the web) */
export type Readiness = 'ready' | 'moderate' | 'watch' | 'baseline' | 'nodata';

export interface AthleteSummary {
  id: number;
  firstName: string;
  lastName: string;
  fullName: string;
  initials: string;
  username: string;
  gender: string;
  /** Basketball-style jersey number assigned by the coach ("0", "00", "1"-"99"), or null */
  jerseyNumber: string | null;
  /** Player Load (AU) of the most recent completed session, or null */
  lastLoadAu: number | null;
  /** Acute load: average AU/day over the last 7 calendar days (Asia/Manila), 1 decimal */
  acuteLoad: number;
  /** Chronic load: average AU/day over the last 28 calendar days (Asia/Manila), 1 decimal */
  chronicLoad: number;
  /** Acute:Chronic Workload Ratio, null when not computable */
  acwr: number | null;
  readiness: Readiness;
  sessionsLast7: number;
  /** Combined fatigue estimate (lib/fatigue.ts) */
  fatigue: FatigueResult;
  team: string | null;
  position: string | null;
  /** Set when the coach archived the athlete (withdrawn / season finished) */
  archive?: ArchiveStatus | null;
}

export interface TeamOverview {
  /** Active athletes: archived ones are left out of the roster and every team figure */
  athletes: AthleteSummary[];
  /** Archived athletes (lib/athleteArchive.ts), newest first; their history stays */
  archived: AthleteSummary[];
  /** % of expected athlete-session attendance over the last 7 days, null if no sessions */
  attendancePct: number | null;
  attendanceDelta: number | null;
  avgLoad: number | null;
  avgLoadDeltaPct: number | null;
  teamAcwr: number | null;
  readinessCounts: Record<Readiness, number>;
  flagged: AthleteSummary[];
  /** Athletes whose fatigue estimate is high (recovery may be needed) */
  recoveryNeeded: AthleteSummary[];
}

// ─── Helpers ──────────────────────────────────────────────────

const DAY = 24 * 60 * 60 * 1000;

function initialsOf(first: string, last: string, fallback: string): string {
  const a = (first || '').trim().charAt(0);
  const b = (last || '').trim().charAt(0);
  const out = `${a}${b}`.toUpperCase();
  return out || fallback.slice(0, 2).toUpperCase() || '?';
}

export function classifyAcwr(acwr: number | null, hasData: boolean): Readiness {
  if (!hasData) return 'nodata';
  if (acwr === null) return 'baseline';
  if (acwr > 1.5) return 'watch';
  if (acwr > 1.3 || acwr < 0.8) return 'moderate';
  return 'ready';
}

function formatDbDate(d: Date): string {
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

const sum = (xs: number[]) => xs.reduce((a, b) => a + b, 0);

// ─── Jersey numbers ───────────────────────────────────────────

/** Valid basketball numbers: 0, 00 and 1-99 (no other leading zeros). */
export const JERSEY_NUMBER_PATTERN = /^(0|00|[1-9][0-9]?)$/;

function isMissingJerseyColumn(error: { code?: string; message?: string } | null): boolean {
  return !!error && (error.code === '42703' || error.code === 'PGRST204' || /jersey_number/.test(error.message ?? ''));
}

/**
 * Selects athletes with their jersey number. Until supabase_jersey_numbers.sql has run the
 * column doesn't exist, so the roster still loads (without numbers) instead of failing.
 */
async function selectAthletes(columns: string) {
  // One team at a time: the team the coach is looking at
  const teamId = await getActiveTeamId();
  if (teamId == null) return { data: [] as any[], error: null };
  // team / position: supabase_athlete_profile.sql
  const full = await supabase
    .from('tbl_athletes')
    .select(`${columns}, jersey_number, team, position`)
    .eq('team_id', teamId);
  if (!full.error) return full;
  const res = await supabase.from('tbl_athletes').select(`${columns}, jersey_number`).eq('team_id', teamId);
  if (!isMissingJerseyColumn(res.error)) return res;
  return supabase.from('tbl_athletes').select(columns).eq('team_id', teamId);
}

/** Numbers already taken on the active team, keyed by number, so a coach can see who holds which. */
export async function getTakenJerseyNumbers(): Promise<Map<string, { athleteId: number; name: string }>> {
  const teamId = await getActiveTeamId();
  if (teamId == null) return new Map();
  const { data, error } = await supabase
    .from('tbl_athletes')
    .select('id, firstName, lastName, username, jersey_number')
    .eq('team_id', teamId)
    .not('jersey_number', 'is', null);
  if (error) {
    if (isMissingJerseyColumn(error)) return new Map();
    throw error;
  }
  const realNames = await getAthleteRealNames();
  return new Map(
    (data ?? []).map((a: any) => [
      String(a.jersey_number),
      {
        athleteId: Number(a.id),
        name: realNameOr(realNames, a.id, `${a.firstName ?? ''} ${a.lastName ?? ''}`.trim() || a.username || 'Athlete'),
      },
    ])
  );
}

/** Jersey numbers keyed by athlete id (empty before the jersey migration has run). */
export async function getJerseyNumbersByAthlete(): Promise<Map<number, string>> {
  const taken = await getTakenJerseyNumbers().catch(() => new Map<string, { athleteId: number }>());
  return new Map(Array.from(taken, ([num, a]) => [a.athleteId, num]));
}

/**
 * Assigns (or clears, with null) an athlete's jersey number.
 * Throws a readable error for an invalid, taken, or not-yet-supported number.
 */
export async function setJerseyNumber(athleteId: number, jerseyNumber: string | null): Promise<void> {
  const value = jerseyNumber?.trim() || null;
  if (value !== null && !JERSEY_NUMBER_PATTERN.test(value)) {
    throw new Error('Use 0, 00, or a number from 1 to 99.');
  }

  const { data, error } = await supabase
    .from('tbl_athletes')
    .update({ jersey_number: value })
    .eq('id', athleteId)
    .select('id');

  if (error) {
    if (error.code === '23505') throw new Error(`#${value} is already taken by another athlete.`);
    if (isMissingJerseyColumn(error)) {
      throw new Error('Jersey numbers need the database update (supabase_jersey_numbers.sql) first.');
    }
    throw new Error(error.message || 'Could not save the jersey number.');
  }
  // An update blocked by row-level security succeeds but changes no rows
  if (!data || data.length === 0) {
    throw new Error('You do not have permission to change this athlete. Check the tbl_athletes update policy.');
  }
}

// ─── API ──────────────────────────────────────────────────────

export async function getTeamOverview(): Promise<TeamOverview> {
  const now = Date.now();
  const since28 = new Date(now - 29 * DAY).toISOString(); // 28 calendar days incl. today

  const [athRes, metRes, realNames, archivedById] = await Promise.all([
    selectAthletes('id, firstName, lastName, username, gender'),
    supabase
      .from('tbl_session_metrics')
      // '*' so the movement columns (supabase_movement_metrics.sql) come along when they exist
      .select('*')
      .gte('completed_at', since28)
      .order('completed_at', { ascending: false }),
    getAthleteRealNames(),
    getActiveTeamId().then(getArchivedAthletes),
  ]);

  if (athRes.error) throw athRes.error;
  const athleteRows = athRes.data ?? [];
  // Only this team's athletes (the coach may run several teams).
  // Metrics table may not exist yet — degrade gracefully.
  const teamAthleteIds = new Set(athleteRows.map((a: any) => Number(a.id)));
  const allMetricRows = (metRes.error ? [] : metRes.data ?? []).filter((m: any) =>
    teamAthleteIds.has(Number(m.athlete_id))
  );
  // Team figures count active athletes only
  const metricRows = allMetricRows.filter((m: any) => !archivedById.has(Number(m.athlete_id)));

  const byAthlete = new Map<number, typeof metricRows>();
  for (const m of allMetricRows) {
    const list = byAthlete.get(m.athlete_id) ?? [];
    list.push(m);
    byAthlete.set(m.athlete_id, list);
  }

  const everyone: AthleteSummary[] = athleteRows.map((a: any) => {
    const rows = byAthlete.get(a.id) ?? [];
    const acuteRows = rows.filter((r) => {
      const t = new Date(r.completed_at).getTime();
      return t <= now && manilaDaysAgo(t, now) < 7; // same calendar window as acute load
    });
    const wl = computeWorkload(
      rows.map((r) => ({ completedAt: r.completed_at, load: r.player_load_au || 0 })),
      now
    );
    const acute = wl.acuteLoad; // AU/day, last 7 calendar days
    const chronic = wl.chronicLoad; // AU/day, last 28 calendar days
    const acwr = wl.acwr; // (7-day daily avg) / (28-day daily avg)
    // Real names for the coach; the table only has masked ones
    const real = realNames.get(Number(a.id));
    const first = real?.firstName || a.firstName || '';
    const last = real?.lastName || a.lastName || '';
    const username = a.username ?? '';
    return {
      id: a.id,
      firstName: first,
      lastName: last,
      fullName: `${first} ${last}`.trim() || username || 'Athlete',
      initials: initialsOf(first, last, username),
      username,
      gender: a.gender ?? '',
      jerseyNumber: a.jersey_number ?? null,
      lastLoadAu: rows.length ? Math.round(rows[0].player_load_au || 0) : null,
      acuteLoad: Math.round(acute * 10) / 10,
      chronicLoad: Math.round(chronic * 10) / 10,
      acwr,
      readiness: classifyAcwr(acwr, rows.length > 0),
      sessionsLast7: acuteRows.length,
      fatigue: computeFatigue(
        rows.map((r: any) => ({
          completedAt: r.completed_at,
          load: Number(r.player_load_au) || 0,
          totalSeconds: Number(r.total_seconds) || 0,
          meters: Number(r.meters) || 0,
          jumps: Number(r.jumps) || 0,
          avgHeartRate: Number(r.avg_heart_rate) || null,
          sprints: r.sprints ?? null,
          accelerations: r.accelerations ?? null,
          hrRecovery: hrRecoveryOf(Array.isArray(r.drill_breakdown) ? r.drill_breakdown : []),
        })),
        now
      ),
      team: a.team ?? null,
      position: a.position ?? null,
      archive: archivedById.get(Number(a.id)) ?? null,
    };
  });
  const athletes = everyone.filter((a) => !a.archive);
  const archived = everyone
    .filter((a) => a.archive)
    .sort((x, y) => (y.archive?.archivedAt ?? '').localeCompare(x.archive?.archivedAt ?? ''));

  // Sort: watch first, then by last load desc
  const order: Record<Readiness, number> = { watch: 0, moderate: 1, ready: 2, baseline: 3, nodata: 4 };
  athletes.sort(
    (x, y) =>
      order[x.readiness] - order[y.readiness] ||
      (y.lastLoadAu ?? -1) - (x.lastLoadAu ?? -1) ||
      x.fullName.localeCompare(y.fullName)
  );

  // Team stats
  const thisWeek = metricRows.filter((r) => now - new Date(r.completed_at).getTime() <= 7 * DAY);
  const lastWeek = metricRows.filter((r) => {
    const age = now - new Date(r.completed_at).getTime();
    return age > 7 * DAY && age <= 14 * DAY;
  });
  const avg = (rows: typeof metricRows) =>
    rows.length ? sum(rows.map((r) => r.player_load_au || 0)) / rows.length : null;
  const avgThis = avg(thisWeek);
  const avgLast = avg(lastWeek);

  // Attendance: sessions held in the last 7 / previous 7 days
  let attendancePct: number | null = null;
  let attendanceDelta: number | null = null;
  try {
    const todayStr = formatDbDate(new Date(now));
    const teamId = await getActiveTeamId();
    const { data: sessions } = await supabase
      .from('tbl_sessions')
      .select('id, date')
      .eq('team_id', teamId ?? -1)
      .gte('date', formatDbDate(new Date(now - 14 * DAY)))
      .lte('date', todayStr);
    const total = athletes.length;
    const pct = (from: number, to: number): number | null => {
      const ids = (sessions ?? [])
        .filter((s: any) => {
          const t = new Date(`${s.date}T00:00:00`).getTime();
          return now - t >= from && now - t < to;
        })
        .map((s: any) => s.id);
      if (!ids.length || !total) return null;
      const attended = metricRows.filter((m) => ids.includes(m.session_id)).length;
      return Math.min(100, Math.round((attended / (ids.length * total)) * 100));
    };
    attendancePct = pct(-DAY, 7 * DAY);
    const prev = pct(7 * DAY, 14 * DAY);
    if (attendancePct !== null && prev !== null) attendanceDelta = attendancePct - prev;
  } catch {
    /* sessions table unavailable */
  }

  const readinessCounts: Record<Readiness, number> = { ready: 0, moderate: 0, watch: 0, baseline: 0, nodata: 0 };
  athletes.forEach((a) => readinessCounts[a.readiness]++);

  const acwrs = athletes.map((a) => a.acwr).filter((v): v is number => v !== null);
  const teamAcwr = acwrs.length ? sum(acwrs) / acwrs.length : null;

  return {
    athletes,
    archived,
    attendancePct,
    attendanceDelta,
    avgLoad: avgThis !== null ? Math.round(avgThis) : null,
    avgLoadDeltaPct:
      avgThis !== null && avgLast ? Math.round(((avgThis - avgLast) / avgLast) * 100) : null,
    teamAcwr,
    readinessCounts,
    flagged: athletes.filter((a) => a.readiness === 'watch'),
    recoveryNeeded: athletes.filter((a) => a.fatigue.level === 'high'),
  };
}

// --- Athlete session history ---------------------------------

export interface AthleteDrillMetric {
  drillName: string;
  category?: string;
  durationFormatted?: string;
  totalSeconds: number;
  steps: number;
  meters: number;
  jumps: number;
  /** Absent on sessions recorded before rep counting */
  reps?: number;
  /** The coach's sets × reps target, if the drill had one */
  sets?: number;
  targetReps?: number;
  avgHeartRate: number;
  maxHeartRate: number;
  playerLoadAU: number;
  hrRecoveryDrop: number;
}

export interface AthleteSessionRecord {
  id: number;
  sessionId: number | null;
  title: string;
  completedAt: string;
  playerLoadAu: number;
  sessionRpe: number | null;
  totalSeconds: number;
  steps: number;
  meters: number;
  jumps: number;
  avgHeartRate: number;
  maxHeartRate: number;
  calories: number;
  watchName: string;
  sprints: number | null;
  accelerations: number | null;
  maxSpeedKmh: number | null;
  /** Accelerometer PlayerLoad from the watch (AU) */
  watchLoadAu: number | null;
  /** Seconds in each wrist orientation */
  orientationSecs: { vertical: number; faceUp: number; faceDown: number; side: number } | null;
  drills: AthleteDrillMetric[];
}

/** All completed sessions (with per-drill breakdown) for one athlete, newest first. */
export async function getAthleteSessions(athleteId: number): Promise<AthleteSessionRecord[]> {
  const { data, error } = await supabase
    .from('tbl_session_metrics')
    .select('*')
    .eq('athlete_id', athleteId)
    .order('completed_at', { ascending: false });
  if (error) throw error;
  return (data ?? []).map((r: any) => ({
    id: r.id,
    sessionId: r.session_id ?? null,
    title: r.session_title || 'Session',
    completedAt: r.completed_at,
    playerLoadAu: Math.round(r.player_load_au || 0),
    sessionRpe: r.session_rpe ?? null,
    totalSeconds: r.total_seconds || 0,
    steps: r.steps || 0,
    meters: r.meters || 0,
    jumps: r.jumps || 0,
    avgHeartRate: r.avg_heart_rate || 0,
    maxHeartRate: r.max_heart_rate || 0,
    calories: r.calories_burned || 0,
    watchName: r.watch_name || '',
    sprints: r.sprints ?? null,
    accelerations: r.accelerations ?? null,
    maxSpeedKmh: r.max_speed_kmh ?? null,
    watchLoadAu: r.watch_load_au ?? null,
    orientationSecs: r.orientation ?? null,
    drills: Array.isArray(r.drill_breakdown) ? r.drill_breakdown : [],
  }));
}
