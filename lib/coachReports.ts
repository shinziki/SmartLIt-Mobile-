import { computeWorkload } from './workload';
import { getTeamOverview, getJerseyNumbersByAthlete } from './coachService';
import { getActiveTeamId } from './coachTeams';
import type { ExportReport } from './exportReport';
import { supabase } from './supabase';

/**
 * Coach reports: the same three reports as the web portal's Reports page
 * (Web/src/coach/ReportsSettings.jsx), with the same columns, summary figures and rules,
 * so a report exported from the phone matches one exported from the web.
 */

export type ReportType = 'team' | 'athlete' | 'attendance';

export const REPORT_TYPES: Record<ReportType, { label: string; icon: string; desc: string; file: string }> = {
  team: {
    label: 'Team workload summary',
    icon: 'account-group',
    desc: 'Per-athlete sessions, load, heart rate, distance and readiness.',
    file: 'team-workload',
  },
  athlete: {
    label: 'Individual athlete report',
    icon: 'account-details',
    desc: 'Session-by-session workload for one athlete.',
    file: 'athlete',
  },
  attendance: {
    label: 'Session attendance log',
    icon: 'clipboard-check',
    desc: 'Who recorded each session, with attendance rate and absentees.',
    file: 'attendance-log',
  },
};

export interface ReportAthlete {
  id: number;
  name: string;
  short: string;
  initials: string;
  username: string;
  jersey: string | null;
  acwr: number | null;
  /** Web wording: Undertraining / Optimal / Elevated / High load / Building baseline / No data */
  readiness: string;
}

export interface ReportMetric {
  athleteId: number;
  sessionId: number | null;
  day: string;
  sessionTitle: string;
  totalSeconds: number | null;
  load: number;
  avgHr: number | null;
  maxHr: number | null;
  meters: number;
  steps: number | null;
  jumps: number | null;
}

export interface ReportSession {
  id: number;
  title: string;
  date: string;
  startTime: string | null;
  endTime: string | null;
  status: 'Completed' | 'Not attended' | 'Upcoming';
  recorded: number;
}

export interface ReportData {
  athletes: ReportAthlete[];
  metrics: ReportMetric[];
  sessions: ReportSession[];
}

/** Local calendar day "YYYY-MM-DD" (as the web's dayKey). */
export function dayKey(t: number | string | Date): string {
  const d = new Date(t);
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

const DASH = '—';
const num = (n: number | null | undefined, p = 1) => (n == null || Number.isNaN(n) ? DASH : Number(n).toFixed(p));
const numOrNull = (v: unknown) => (v == null || v === '' ? null : Number(v));

/** Same thresholds as the web portal's default settings. */
function readinessLabel(acwr: number | null, hasData: boolean): string {
  if (acwr == null) return hasData ? 'Building baseline' : 'No data';
  if (acwr < 0.8) return 'Undertraining';
  if (acwr <= 1.3) return 'Optimal';
  if (acwr <= 1.5) return 'Elevated';
  return 'High load';
}

/** Minutes after midnight for "3:00 PM" / "15:00", or null. */
function clockMinutes(t: string | null): number | null {
  const m = String(t || '')
    .replace(/[^ -~]|\?/g, ' ')
    .trim()
    .match(/^(\d{1,2}):(\d{2})(?::\d{2})?\s*([AaPp][Mm])?/);
  if (!m) return null;
  let h = +m[1] % 24;
  if (m[3]) h = (h % 12) + (/p/i.test(m[3]) ? 12 : 0);
  return h * 60 + +m[2];
}

function sessionEnded(s: { date: string; endTime: string | null }, now: number): boolean {
  const today = dayKey(now);
  if (s.date !== today) return s.date < today;
  const end = clockMinutes(s.endTime);
  if (end == null) return false;
  const d = new Date(now);
  return d.getHours() * 60 + d.getMinutes() >= end;
}

/** Everything the reports need, for the team the coach is looking at. */
export async function loadReportData(): Promise<ReportData> {
  const teamId = await getActiveTeamId();
  const [overview, jerseys, metRes, sesRes] = await Promise.all([
    getTeamOverview(),
    getJerseyNumbersByAthlete(),
    supabase.from('tbl_session_metrics').select('*').order('completed_at', { ascending: false }),
    supabase
      .from('tbl_sessions')
      .select('id, title, date, start_time, end_time')
      .or(`team_id.eq.${teamId ?? -1},team_id.is.null`),
  ]);
  if (metRes.error) throw metRes.error;

  if (sesRes.error) throw sesRes.error;
  const sessionIds = new Set((sesRes.data ?? []).map((s) => String(s.id)));
  const linked = (metRes.data ?? []).filter((m) => m.session_id != null && sessionIds.has(String(m.session_id)));
  const athletes: ReportAthlete[] = overview.athletes
    .map((a) => {
      const entries = linked.filter((m) => Number(m.athlete_id) === Number(a.id))
        .map((m) => ({ completedAt: m.completed_at || m.created_at, load: Number(m.player_load_au) || 0 }));
      const { acwr } = computeWorkload(entries);
      return {
        id: Number(a.id),
        name: a.fullName,
        short: a.firstName ? `${a.firstName[0]}. ${a.lastName}`.trim() : a.fullName,
        initials: a.initials,
        username: a.username,
        jersey: jerseys.get(Number(a.id)) ?? a.jerseyNumber ?? null,
        acwr,
        readiness: readinessLabel(acwr, entries.length > 0),
      };
    })
    .sort((x, y) => x.name.localeCompare(y.name));

  const ids = new Set(athletes.map((a) => a.id));
  const metrics: ReportMetric[] = linked
    .filter((m: any) => ids.has(Number(m.athlete_id)))
    .map((m: any) => ({
      athleteId: Number(m.athlete_id),
      sessionId: m.session_id != null ? Number(m.session_id) : null,
      day: dayKey(m.completed_at || m.created_at),
      sessionTitle: m.session_title || 'Session',
      totalSeconds: numOrNull(m.total_seconds),
      load: Number(m.player_load_au) || 0,
      avgHr: numOrNull(m.avg_heart_rate) || null,
      maxHr: numOrNull(m.max_heart_rate) || null,
      meters: Number(m.meters) || 0,
      steps: numOrNull(m.steps),
      jumps: numOrNull(m.jumps),
    }));

  const now = Date.now();
  const sessions: ReportSession[] = (sesRes.data ?? [])
    .map((s: any) => {
      const recs = metrics.filter((m) => m.sessionId != null && m.sessionId === Number(s.id));
      const base = {
        id: Number(s.id),
        title: s.title || 'Session',
        date: String(s.date ?? ''),
        startTime: s.start_time ?? null,
        endTime: s.end_time ?? null,
      };
      const status: ReportSession['status'] = recs.length
        ? 'Completed'
        : sessionEnded(base, now)
          ? 'Not attended'
          : 'Upcoming';
      return { ...base, status, recorded: recs.length };
    })
    // Newest first: by date, then start time
    .sort(
      (a, b) =>
        b.date.localeCompare(a.date) || (clockMinutes(b.startTime) ?? -1) - (clockMinutes(a.startTime) ?? -1)
    );

  return { athletes, metrics, sessions };
}

export interface BuiltReport {
  report: ExportReport<Record<string, string | number>>;
  /** Summary figures, with a note under each (as the web's stat cards) */
  stats: { label: string; value: string; note: string }[];
  /** Column keys in order, for the on-screen preview */
  keys: string[];
}

/** One report for a date range ("YYYY-MM-DD", both included). */
export function buildReport(
  type: ReportType,
  data: ReportData,
  opts: { from: string; to: string; athleteId?: number | null; coachName?: string | null }
): BuiltReport {
  const { from, to } = opts;
  const inRange = (day: string) => day >= from && day <= to;
  const ms = data.metrics.filter((m) => inRange(m.day));
  const total = (xs: ReportMetric[]) => xs.reduce((s, m) => s + m.load, 0);

  let cols: [string, string][];
  let rows: Record<string, string | number>[];
  let stats: BuiltReport['stats'];
  let title = REPORT_TYPES[type].label;
  let file = REPORT_TYPES[type].file;

  if (type === 'team') {
    rows = data.athletes.map((a) => {
      const mine = ms.filter((m) => m.athleteId === a.id);
      const hr = mine.filter((m) => m.avgHr);
      return {
        jersey: a.jersey ? `#${a.jersey}` : '',
        athlete: a.name,
        sessions: mine.length,
        totalLoad: num(total(mine)),
        avgLoad: num(mine.length ? total(mine) / mine.length : null),
        avgHr: hr.length ? Math.round(hr.reduce((s, m) => s + (m.avgHr ?? 0), 0) / hr.length) : DASH,
        meters: Math.round(mine.reduce((s, m) => s + m.meters, 0)),
        acwr: num(a.acwr, 2),
        readiness: a.readiness,
      };
    });
    cols = [
      ['jersey', '#'],
      ['athlete', 'Athlete'],
      ['sessions', 'Sessions'],
      ['totalLoad', 'Total load (AU)'],
      ['avgLoad', 'Avg load (AU)'],
      ['avgHr', 'Avg HR (bpm)'],
      ['meters', 'Distance (m)'],
      ['acwr', 'ACWR'],
      ['readiness', 'Readiness'],
    ];
    stats = [
      { label: 'Athletes', value: String(rows.length), note: 'on roster' },
      { label: 'Recorded sessions', value: String(ms.length), note: 'in period' },
      { label: 'Total load', value: `${num(total(ms))} AU`, note: 'team' },
      {
        label: 'Flagged',
        value: String(data.athletes.filter((a) => a.readiness === 'High load').length),
        note: 'High load (ACWR above 1.50)',
      },
    ];
  } else if (type === 'athlete') {
    const athlete = data.athletes.find((a) => a.id === opts.athleteId) ?? data.athletes[0];
    const mine = ms.filter((m) => m.athleteId === athlete?.id);
    rows = mine.map((m) => ({
      date: m.day,
      session: m.sessionTitle,
      duration: m.totalSeconds != null ? `${Math.floor(m.totalSeconds / 60)}m ${m.totalSeconds % 60}s` : DASH,
      load: num(m.load),
      avgHr: m.avgHr ?? DASH,
      maxHr: m.maxHr ?? DASH,
      meters: num(m.meters),
      steps: m.steps ?? DASH,
      jumps: m.jumps ?? DASH,
    }));
    cols = [
      ['date', 'Date'],
      ['session', 'Session'],
      ['duration', 'Duration'],
      ['load', 'Load (AU)'],
      ['avgHr', 'Avg HR'],
      ['maxHr', 'Max HR'],
      ['meters', 'Distance (m)'],
      ['steps', 'Steps'],
      ['jumps', 'Jumps'],
    ];
    stats = [
      { label: 'Athlete', value: athlete?.initials || DASH, note: athlete?.name || 'none selected' },
      { label: 'Sessions', value: String(rows.length), note: 'in period' },
      { label: 'Total load', value: `${num(total(mine))} AU`, note: 'in period' },
      { label: 'Current ACWR', value: num(athlete?.acwr, 2), note: athlete?.readiness || DASH },
    ];
    if (athlete) title = `${title}: ${athlete.name}`;
    file = `athlete-${athlete?.username || 'report'}`;
  } else {
    const sess = data.sessions.filter((s) => inRange(s.date));
    const n = data.athletes.length;
    rows = sess.map((s) => {
      const present = new Set(
        data.metrics.filter((m) => m.sessionId != null && m.sessionId === s.id).map((m) => m.athleteId)
      );
      const absent = data.athletes.filter((a) => !present.has(a.id)).map((a) => a.short);
      return {
        date: s.date,
        session: s.title,
        present: `${present.size}/${n}`,
        rate: n ? `${Math.round((present.size / n) * 100)}%` : DASH,
        absent: s.status === 'Upcoming' ? 'Upcoming' : absent.join('; ') || 'None',
      };
    });
    cols = [
      ['date', 'Date'],
      ['session', 'Session'],
      ['present', 'Present'],
      ['rate', 'Rate'],
      ['absent', 'Absent athletes'],
    ];
    stats = [
      { label: 'Sessions', value: String(rows.length), note: 'in period' },
      { label: 'Completed', value: String(sess.filter((s) => s.status === 'Completed').length), note: 'sessions' },
      { label: 'Upcoming', value: String(sess.filter((s) => s.status === 'Upcoming').length), note: 'scheduled' },
      { label: 'Recordings', value: String(sess.reduce((s, x) => s + x.recorded, 0)), note: 'device-sessions' },
    ];
  }

  const numeric = new Set(['sessions', 'totalLoad', 'avgLoad', 'avgHr', 'maxHr', 'meters', 'acwr', 'load', 'steps', 'jumps']);
  return {
    keys: cols.map(([k]) => k),
    stats,
    report: {
      title,
      fileName: `${file}_${from}_to_${to}`,
      subtitle: [`Period: ${from} to ${to}`, opts.coachName ? `Prepared by ${opts.coachName}` : ''].filter(Boolean),
      summary: stats.map((s) => ({ label: `${s.label} · ${s.note}`, value: s.value })),
      columns: cols.map(([key, label]) => ({ label, value: (r) => r[key], numeric: numeric.has(key) })),
      rows,
      // The web names its files <report>_<from>_to_<to>; no extra time stamp
      exactFileName: true,
    },
  };
}
