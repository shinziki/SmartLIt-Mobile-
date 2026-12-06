import { getAthleteRealNames } from './athleteNames';
import { computeFatigue, FatigueResult, FatigueSession, hrRecoveryOf } from './fatigue';
import { supabase } from './supabase';
import { getActiveTeamId } from './coachTeams';
import { getArchivedAthletes } from './athleteArchive';

/**
 * Coach analytics (same features as the web Analytics page, Web/src/coach/Analytics.jsx):
 * performance trends, fatigue trend, training consistency, workload distribution,
 * comparative athlete metrics and session summaries.
 */

export type Period = 'week' | 'month';
export type TrendMetric = 'load' | 'distance' | 'sprints' | 'jumps' | 'intensity' | 'heartRate' | 'fatigue';

export const TREND_METRICS: Record<TrendMetric, { label: string; unit: string }> = {
  load: { label: 'Training load', unit: 'AU' },
  distance: { label: 'Distance', unit: 'km' },
  sprints: { label: 'Sprints', unit: '' },
  jumps: { label: 'Jumps', unit: '' },
  intensity: { label: 'Intensity', unit: 'm/min' },
  heartRate: { label: 'Avg HR', unit: 'bpm' },
  fatigue: { label: 'Fatigue (team avg)', unit: '/100' },
};

export interface AnalyticsAthlete {
  id: number;
  name: string;
  short: string;
  initials: string;
  team: string | null;
}

export interface MetricRow {
  id: number;
  athleteId: number;
  sessionId: number | null;
  t: number;
  load: number;
  totalSeconds: number;
  meters: number;
  jumps: number;
  avgHeartRate: number;
  sprints: number | null;
  accelerations: number | null;
  maxSpeedKmh: number | null;
  endReason: string | null;
  drills: { category?: string; totalSeconds?: number; sprints?: number; jumps?: number; hrRecoveryDrop?: number }[];
}

export interface AnalyticsSession {
  id: number;
  title: string;
  date: string;
}

export interface AnalyticsRaw {
  athletes: AnalyticsAthlete[];
  metrics: MetricRow[];
  sessions: AnalyticsSession[];
}

const sum = <T,>(xs: T[], f: (x: T) => number) => xs.reduce((s, x) => s + (f(x) || 0), 0);

/** The athletes of the team the coach is looking at (one team at a time). */
async function selectAthletes(teamId: number | null) {
  if (teamId == null) return { data: [] as any[], error: null };
  const base = 'id, firstName, lastName, username';
  const withTeam = await supabase.from('tbl_athletes').select(`${base}, team`).eq('team_id', teamId);
  if (!withTeam.error) return withTeam;
  return supabase.from('tbl_athletes').select(base).eq('team_id', teamId); // before supabase_athlete_profile.sql
}

export async function loadAnalyticsData(): Promise<AnalyticsRaw> {
  const teamId = await getActiveTeamId();
  const [a, m, s, realNames, archived] = await Promise.all([
    selectAthletes(teamId),
    // '*' so the movement columns come along once supabase_movement_metrics.sql has run
    supabase.from('tbl_session_metrics').select('*').order('completed_at', { ascending: false }),
    supabase
      .from('tbl_sessions')
      .select('id, title, date')
      .or(`team_id.eq.${teamId ?? -1},team_id.is.null`)
      .order('date', { ascending: false }),
    getAthleteRealNames(),
    getArchivedAthletes(teamId),
  ]);
  if (a.error) throw a.error;
  if (m.error) throw m.error;

  // Archived athletes (withdrawn / season finished) are left out of the team's analytics
  const athletes: AnalyticsAthlete[] = (a.data ?? []).filter((r: any) => !archived.has(Number(r.id))).map((r: any) => {
    const real = realNames.get(Number(r.id));
    const first = real?.firstName || r.firstName || '';
    const last = real?.lastName || r.lastName || '';
    const name = `${first} ${last}`.trim() || r.username || `Athlete #${r.id}`;
    return {
      id: Number(r.id),
      name,
      short: first ? `${first[0]}. ${last}`.trim() : name,
      initials: `${first[0] ?? ''}${last[0] ?? ''}`.toUpperCase() || '?',
      team: r.team ?? null,
    };
  });

  const num = (v: unknown) => (v == null || v === '' ? null : Number(v));
  // Only this team's athletes' sessions
  const teamAthleteIds = new Set(athletes.map((x) => x.id));
  const metrics: MetricRow[] = (m.data ?? []).filter((r: any) => teamAthleteIds.has(Number(r.athlete_id))).map((r: any) => ({
    id: Number(r.id),
    athleteId: Number(r.athlete_id),
    sessionId: r.session_id != null ? Number(r.session_id) : null,
    t: new Date(r.completed_at || r.created_at).getTime(),
    load: Number(r.player_load_au) || 0,
    totalSeconds: Number(r.total_seconds) || 0,
    meters: Number(r.meters) || 0,
    jumps: Number(r.jumps) || 0,
    avgHeartRate: Number(r.avg_heart_rate) || 0,
    sprints: num(r.sprints),
    accelerations: num(r.accelerations),
    maxSpeedKmh: num(r.max_speed_kmh),
    endReason: r.end_reason ?? null,
    drills: Array.isArray(r.drill_breakdown) ? r.drill_breakdown : [],
  }));

  const sessions: AnalyticsSession[] = s.error
    ? []
    : (s.data ?? []).map((r: any) => ({ id: Number(r.id), title: r.title || 'Session', date: r.date }));

  return { athletes, metrics, sessions };
}

// ─── Periods ──────────────────────────────────────────────────

export interface PeriodRange {
  from: number;
  to: number;
  label: string;
}

/** Last 8 weeks (Mon–Sun) or last 6 months, oldest first. */
export function periodRanges(kind: Period, now = new Date()): PeriodRange[] {
  const out: PeriodRange[] = [];
  if (kind === 'week') {
    const mon = new Date(now);
    mon.setHours(0, 0, 0, 0);
    mon.setDate(mon.getDate() - ((mon.getDay() + 6) % 7));
    for (let i = 7; i >= 0; i--) {
      const from = new Date(mon);
      from.setDate(mon.getDate() - i * 7);
      const to = new Date(from);
      to.setDate(from.getDate() + 7);
      out.push({ from: +from, to: +to, label: `${from.getDate()}/${from.getMonth() + 1}` });
    }
  } else {
    for (let i = 5; i >= 0; i--) {
      const from = new Date(now.getFullYear(), now.getMonth() - i, 1);
      const to = new Date(now.getFullYear(), now.getMonth() - i + 1, 1);
      out.push({ from: +from, to: +to, label: from.toLocaleDateString(undefined, { month: 'short' }) });
    }
  }
  return out;
}

const toFatigue = (m: MetricRow): FatigueSession => ({
  completedAt: new Date(m.t).toISOString(),
  load: m.load,
  totalSeconds: m.totalSeconds,
  meters: m.meters,
  jumps: m.jumps,
  avgHeartRate: m.avgHeartRate || null,
  sprints: m.sprints,
  accelerations: m.accelerations,
  hrRecovery: hrRecoveryOf(m.drills),
});

function metricValue(metric: TrendMetric, rows: MetricRow[]): number | null {
  switch (metric) {
    case 'load':
      return Math.round(sum(rows, (m) => m.load));
    case 'distance':
      return Math.round(sum(rows, (m) => m.meters) / 100) / 10;
    case 'sprints':
      return rows.some((m) => m.sprints != null) ? sum(rows, (m) => m.sprints ?? 0) : null;
    case 'jumps':
      return sum(rows, (m) => m.jumps);
    case 'intensity': {
      const secs = sum(rows, (m) => m.totalSeconds);
      return secs >= 60 ? Math.round(sum(rows, (m) => m.meters) / (secs / 60)) : null;
    }
    case 'heartRate': {
      const hr = rows.filter((m) => m.avgHeartRate > 30);
      return hr.length ? Math.round(sum(hr, (m) => m.avgHeartRate) / hr.length) : null;
    }
    default:
      return null;
  }
}

// ─── Everything the screen shows ──────────────────────────────

export interface CompareRow {
  athlete: AnalyticsAthlete;
  sessions: number;
  load: number;
  distanceKm: number | null;
  sprints: number | null;
  jumps: number | null;
  intensity: number | null;
  topSpeed: number | null;
  avgHr: number | null;
  fatigue: FatigueResult;
}

export interface SessionSummary {
  session: AnalyticsSession;
  athletes: number;
  avgDistance: number;
  sprints: number | null;
  jumps: number;
  avgLoad: number;
  notes: string[];
}

export interface AnalyticsView {
  teams: string[];
  current: PeriodRange;
  totals: { distanceKm: number; sprints: number | null; jumps: number; consistencyPct: number };
  trend: { label: string; value: number | null }[];
  consistency: { athlete: AnalyticsAthlete; active: number; of: number; pct: number; sessions: number }[];
  loadShare: { athlete: AnalyticsAthlete; load: number; pct: number }[];
  drillTime: { category: string; minutes: number; pct: number }[];
  compare: CompareRow[];
  summaries: SessionSummary[];
}

export function computeAnalytics(
  raw: AnalyticsRaw,
  opts: { period: Period; metric: TrendMetric; team: string | null },
  now = Date.now()
): AnalyticsView {
  const teams = [...new Set(raw.athletes.map((a) => a.team).filter((t): t is string => !!t))].sort();
  const roster = raw.athletes.filter((a) => !opts.team || a.team === opts.team);
  const ids = new Set(roster.map((a) => a.id));
  const metrics = raw.metrics.filter((m) => ids.has(m.athleteId));
  const ranges = periodRanges(opts.period, new Date(now));
  const current = ranges[ranges.length - 1];
  const inRange = (r: PeriodRange) => (m: MetricRow) => m.t >= r.from && m.t < r.to;
  const curRows = metrics.filter(inRange(current));
  const mineOf = (id: number) => metrics.filter((m) => m.athleteId === id);

  // Performance / fatigue trend
  const trend = ranges.map((r) => {
    if (opts.metric === 'fatigue') {
      const end = Math.min(r.to - 1, now);
      const scores = roster
        .map((a) => computeFatigue(mineOf(a.id).map(toFatigue), end).score)
        .filter((v): v is number => v != null);
      return { label: r.label, value: scores.length ? Math.round(scores.reduce((s, x) => s + x, 0) / scores.length) : null };
    }
    return { label: r.label, value: metricValue(opts.metric, metrics.filter(inRange(r))) };
  });

  // Training consistency
  const consistency = roster
    .map((a) => {
      const mine = mineOf(a.id);
      const active = ranges.filter((r) => mine.some(inRange(r))).length;
      return {
        athlete: a,
        active,
        of: ranges.length,
        pct: Math.round((active / ranges.length) * 100),
        sessions: mine.filter((m) => m.t >= ranges[0].from).length,
      };
    })
    .sort((x, y) => y.pct - x.pct || y.sessions - x.sessions);
  const consistencyPct = consistency.length
    ? Math.round(consistency.reduce((s, c) => s + c.pct, 0) / consistency.length)
    : 0;

  // Workload distribution (current period)
  const totalLoad = sum(curRows, (m) => m.load);
  const loadShare = roster
    .map((a) => {
      const load = sum(curRows.filter((m) => m.athleteId === a.id), (m) => m.load);
      return { athlete: a, load, pct: totalLoad > 0 ? Math.round((load / totalLoad) * 100) : 0 };
    })
    .filter((x) => x.load > 0)
    .sort((x, y) => y.load - x.load);
  const byDrill = new Map<string, number>();
  curRows.forEach((m) =>
    m.drills.forEach((d) => {
      const k = d.category || 'Other';
      byDrill.set(k, (byDrill.get(k) ?? 0) + (Number(d.totalSeconds) || 0) / 60);
    })
  );
  const drillMinutes = [...byDrill.values()].reduce((s, v) => s + v, 0);
  const drillTime = [...byDrill.entries()]
    .map(([category, minutes]) => ({ category, minutes, pct: drillMinutes ? Math.round((minutes / drillMinutes) * 100) : 0 }))
    .sort((x, y) => y.minutes - x.minutes);

  // Comparative athlete metrics (current period)
  const compare: CompareRow[] = roster.map((a) => {
    const rows = curRows.filter((m) => m.athleteId === a.id);
    const secs = sum(rows, (m) => m.totalSeconds);
    return {
      athlete: a,
      sessions: rows.length,
      load: Math.round(sum(rows, (m) => m.load)),
      distanceKm: rows.length ? sum(rows, (m) => m.meters) / 1000 : null,
      sprints: rows.some((m) => m.sprints != null) ? sum(rows, (m) => m.sprints ?? 0) : null,
      jumps: rows.length ? sum(rows, (m) => m.jumps) : null,
      intensity: secs >= 60 ? sum(rows, (m) => m.meters) / (secs / 60) : null,
      topSpeed: rows.reduce((mx, m) => Math.max(mx, m.maxSpeedKmh ?? 0), 0) || null,
      avgHr: metricValue('heartRate', rows),
      fatigue: computeFatigue(mineOf(a.id).map(toFatigue), now),
    };
  });

  // Session summaries (latest 10 recorded)
  const recsFor = (s: AnalyticsSession) =>
    metrics.filter((m) =>
      m.sessionId != null ? m.sessionId === s.id : new Date(m.t).toLocaleDateString('en-CA') === s.date
    );
  const nameOf = new Map(raw.athletes.map((a) => [a.id, a.short]));
  const summaries: SessionSummary[] = raw.sessions
    .map((s) => ({ s, recs: recsFor(s) }))
    .filter((x) => x.recs.length > 0)
    .slice(0, 10)
    .map(({ s, recs }) => {
      const n = recs.length;
      const top = [...recs].sort((x, y) => y.meters - x.meters)[0];
      const notes: string[] = [];
      if (top && nameOf.get(top.athleteId)) notes.push(`Most distance: ${nameOf.get(top.athleteId)} (${Math.round(top.meters)} m)`);
      const hr = recs.filter((m) => m.avgHeartRate > 30);
      if (hr.length) notes.push(`Avg HR ${Math.round(sum(hr, (m) => m.avgHeartRate) / hr.length)} bpm`);
      const early = recs.filter((m) => m.endReason && m.endReason !== 'completed').length;
      if (early) notes.push(`${early} ended early`);
      return {
        session: s,
        athletes: new Set(recs.map((m) => m.athleteId)).size,
        avgDistance: sum(recs, (m) => m.meters) / n,
        sprints: recs.some((m) => m.sprints != null) ? sum(recs, (m) => m.sprints ?? 0) : null,
        jumps: sum(recs, (m) => m.jumps),
        avgLoad: sum(recs, (m) => m.load) / n,
        notes,
      };
    });

  return {
    teams,
    current,
    totals: {
      distanceKm: Math.round(sum(curRows, (m) => m.meters) / 100) / 10,
      sprints: metricValue('sprints', curRows),
      jumps: sum(curRows, (m) => m.jumps),
      consistencyPct,
    },
    trend,
    consistency,
    loadShare,
    drillTime,
    compare,
    summaries,
  };
}
