/**
 * Fatigue estimate (decision support, NOT a medical diagnosis).
 *
 * Combines the indicators the system records into one 0–100 score:
 *
 *   Indicator                      Signal                                         Max pts
 *   Training load accumulation     ACWR (7-day vs 28-day load)                      30
 *   Reduced movement intensity     metres + jumps per minute, last 3 vs baseline    20
 *   Declining acceleration         accelerations + sprints per minute, same         20
 *   Heart-rate trend               HR recovery after drills falling / avg HR rising 15
 *   Recovery intervals             rest days in the last week, hours since last     15
 *
 * An indicator without data is left out and the score is scaled to the indicators that
 * have data, so an athlete with no heart rate isn't scored lower than one with it.
 * `components` still lists all five, with points null and the reason for ones without data.
 *
 * Movement intensity, accelerations and heart-rate trend compare the 3 most recent
 * *comparable* sessions with the comparable sessions before them in the last 28 days.
 * Comparable = at least 5 minutes long and recorded some distance or jumps, so short test
 * runs and drills that don't track movement can't read as "output dropped 100%".
 *
 * Days are calendar days in Asia/Manila (lib/workload.ts).
 * Same formulas as Web/src/coach/fatigue.js — keep the two in step.
 */

import { computeWorkload, manilaDayNumber, manilaDaysAgo } from './workload';

export interface FatigueSession {
  completedAt: string;
  /** Session load (AU) = RPE × minutes */
  load: number;
  totalSeconds: number;
  meters: number;
  jumps: number;
  avgHeartRate?: number | null;
  sprints?: number | null;
  accelerations?: number | null;
  /** Average heart-rate drop after drills (bpm), from the drill breakdown */
  hrRecovery?: number | null;
}

export type FatigueLevel = 'low' | 'moderate' | 'high' | 'nodata';

export type FatigueKey = 'load' | 'intensity' | 'acceleration' | 'heartRate' | 'recovery';

export interface FatigueFactor {
  key: FatigueKey;
  label: string;
  points: number;
  max: number;
  /** Plain-language reason, e.g. "Movement intensity down 18% vs usual" */
  detail: string;
}

/** One of the five indicators; points is null when it had no data (left out of the score). */
export interface FatigueComponent {
  key: FatigueKey;
  label: string;
  points: number | null;
  max: number;
  detail: string;
}

/** The five indicators, in display order. */
export const FATIGUE_COMPONENTS: { key: FatigueKey; label: string; max: number }[] = [
  { key: 'load', label: 'Training load', max: 30 },
  { key: 'intensity', label: 'Movement intensity', max: 20 },
  { key: 'acceleration', label: 'Accelerations', max: 20 },
  { key: 'heartRate', label: 'Heart-rate trend', max: 15 },
  { key: 'recovery', label: 'Recovery time', max: 15 },
];

export interface FatigueResult {
  /** 0–100, null when there is not enough data */
  score: number | null;
  level: FatigueLevel;
  label: string;
  color: string;
  /** Indicators with data (the ones the score is made of) */
  factors: FatigueFactor[];
  /** All five indicators in display order, including those without data */
  components: FatigueComponent[];
  /** Short coaching suggestion */
  recommendation: string;
}

const RECENT = 3;
const BASELINE_DAYS = 28;
const RECOVERY_DAYS = 7;
/** Sessions shorter than this aren't compared for intensity, accelerations or heart rate. */
export const MIN_COMPARE_SECONDS = 5 * 60;

/** Long enough and recorded some movement, so it can be compared with the athlete's usual. */
export function isComparableSession(s: Pick<FatigueSession, 'totalSeconds' | 'meters' | 'jumps'>): boolean {
  return (s.totalSeconds || 0) >= MIN_COMPARE_SECONDS && ((s.meters || 0) > 0 || (s.jumps || 0) > 0);
}

const mean = (xs: number[]) => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : null);

/** Percentage change of the recent sessions vs the baseline sessions (null without data). */
function changePct(recent: (number | null)[], baseline: (number | null)[]): number | null {
  const r = mean(recent.filter((v): v is number => v != null && Number.isFinite(v)));
  const b = mean(baseline.filter((v): v is number => v != null && Number.isFinite(v)));
  if (r == null || b == null || b <= 0) return null;
  return ((r - b) / b) * 100;
}

const perMin = (count: number | null | undefined, secs: number) =>
  count == null || secs < 60 ? null : count / (secs / 60);

export const FATIGUE_LEVELS: Record<FatigueLevel, { label: string; color: string }> = {
  low: { label: 'Low', color: '#10B981' },
  moderate: { label: 'Moderate', color: '#F59E0B' },
  high: { label: 'High', color: '#EF4444' },
  nodata: { label: 'No data', color: '#9E9E9E' },
};

export function fatigueLevelOf(score: number | null): FatigueLevel {
  if (score == null) return 'nodata';
  if (score >= 60) return 'high';
  if (score >= 35) return 'moderate';
  return 'low';
}

export function computeFatigue(sessions: FatigueSession[], now: number = Date.now()): FatigueResult {
  const sorted = sessions
    .filter((s) => {
      const t = new Date(s.completedAt).getTime();
      return !isNaN(t) && t <= now;
    })
    .sort((a, b) => new Date(b.completedAt).getTime() - new Date(a.completedAt).getTime());

  if (sorted.length === 0) {
    return {
      score: null,
      level: 'nodata',
      ...FATIGUE_LEVELS.nodata,
      factors: [],
      components: componentsOf([], {}),
      recommendation: 'Record a session to get a fatigue estimate.',
    };
  }

  const factors: FatigueFactor[] = [];
  const missing: Partial<Record<FatigueKey, string>> = {};

  // 1. Training load accumulation (ACWR)
  const wl = computeWorkload(sorted.map((s) => ({ completedAt: s.completedAt, load: s.load || 0 })), now);
  if (wl.acwr != null) {
    const a = wl.acwr;
    const points = a > 1.5 ? 30 : a > 1.3 ? 18 : a < 0.8 ? 0 : a > 1.15 ? 8 : 0;
    factors.push({
      key: 'load',
      label: 'Training load',
      points,
      max: 30,
      detail: `ACWR ${a.toFixed(2)}${a > 1.5 ? ' (well above usual)' : a > 1.3 ? ' (above usual)' : ''}`,
    });
  } else {
    missing.load = `Needs 28 days of history (day ${wl.baselineDays}/28)`;
  }

  // Recent comparable sessions vs the athlete's usual (the comparable sessions before
  // them, last 28 calendar days)
  const comparable = sorted.filter(isComparableSession);
  const recent = comparable.slice(0, RECENT);
  const baseline = comparable
    .slice(RECENT)
    .filter((s) => manilaDaysAgo(new Date(s.completedAt).getTime(), now) < BASELINE_DAYS);

  if (baseline.length < 2) {
    const why = `Needs ${RECENT + 2} sessions of 5+ min with movement in 28 days (has ${recent.length + baseline.length})`;
    missing.intensity = why;
    missing.acceleration = why;
    missing.heartRate = why;
  } else {
    // 2. Reduced movement intensity: metres per minute + jumps per minute (×10, a jump ≈ 10 m of effort)
    const intensity = (s: FatigueSession) =>
      s.totalSeconds >= 60 ? (s.meters + (s.jumps || 0) * 10) / (s.totalSeconds / 60) : null;
    const dI = changePct(recent.map(intensity), baseline.map(intensity));
    if (dI != null) {
      const drop = -dI;
      factors.push({
        key: 'intensity',
        label: 'Movement intensity',
        points: drop >= 25 ? 20 : drop >= 15 ? 14 : drop >= 8 ? 7 : 0,
        max: 20,
        detail: drop >= 8 ? `Down ${Math.round(drop)}% vs usual` : 'In the usual range',
      });
    } else {
      missing.intensity = 'No movement data';
    }

    // 3. Declining acceleration: accelerations + sprints per minute
    const accel = (s: FatigueSession) =>
      s.accelerations == null && s.sprints == null
        ? null
        : perMin((s.accelerations ?? 0) + (s.sprints ?? 0), s.totalSeconds);
    const dA = changePct(recent.map(accel), baseline.map(accel));
    if (dA != null) {
      const drop = -dA;
      factors.push({
        key: 'acceleration',
        label: 'Accelerations',
        points: drop >= 30 ? 20 : drop >= 18 ? 13 : drop >= 10 ? 6 : 0,
        max: 20,
        detail: drop >= 10 ? `Down ${Math.round(drop)}% vs usual` : 'In the usual range',
      });
    } else {
      missing.acceleration = 'No acceleration or sprint data';
    }

    // 4. Heart-rate trend: slower recovery after drills, or higher average HR
    const dRec = changePct(recent.map((s) => s.hrRecovery ?? null), baseline.map((s) => s.hrRecovery ?? null));
    const dHr = changePct(
      recent.map((s) => (s.avgHeartRate && s.avgHeartRate > 30 ? s.avgHeartRate : null)),
      baseline.map((s) => (s.avgHeartRate && s.avgHeartRate > 30 ? s.avgHeartRate : null))
    );
    if (dRec != null || dHr != null) {
      const recDrop = dRec != null ? -dRec : 0;
      const hrUp = dHr ?? 0;
      let points = recDrop >= 30 ? 10 : recDrop >= 15 ? 6 : 0;
      points += hrUp >= 8 ? 5 : hrUp >= 4 ? 3 : 0;
      const parts: string[] = [];
      if (recDrop >= 15) parts.push(`HR recovery down ${Math.round(recDrop)}%`);
      if (hrUp >= 4) parts.push(`avg HR up ${Math.round(hrUp)}%`);
      factors.push({
        key: 'heartRate',
        label: 'Heart-rate trend',
        points: Math.min(15, points),
        max: 15,
        detail: parts.length ? parts.join(', ') : 'In the usual range',
      });
    } else {
      missing.heartRate = 'No heart-rate data';
    }
  }

  // 5. Recovery intervals: rest days in the last 7 calendar days (today + 6 before, same
  // window as acute load) and time since the last session. All sessions count here.
  const trainedDays = new Set(
    sorted
      .map((s) => new Date(s.completedAt).getTime())
      .filter((t) => manilaDaysAgo(t, now) < RECOVERY_DAYS)
      .map(manilaDayNumber)
  );
  const restDays = RECOVERY_DAYS - trainedDays.size;
  const hoursSinceLast = (now - new Date(sorted[0].completedAt).getTime()) / 3_600_000;
  if (trainedDays.size > 0) {
    let points = restDays === 0 ? 10 : restDays === 1 ? 6 : 0;
    points += hoursSinceLast < 12 ? 5 : hoursSinceLast < 24 ? 2 : 0;
    factors.push({
      key: 'recovery',
      label: 'Recovery time',
      points: Math.min(15, points),
      max: 15,
      detail: `${restDays} rest day${restDays === 1 ? '' : 's'} this week · last session ${
        hoursSinceLast < 24 ? `${Math.round(hoursSinceLast)} h ago` : `${Math.round(hoursSinceLast / 24)} d ago`
      }`,
    });
  } else {
    missing.recovery = 'No sessions in the last 7 days';
  }

  const components = componentsOf(factors, missing);
  const maxPts = factors.reduce((s, f) => s + f.max, 0);
  if (maxPts < 30) {
    return {
      score: null,
      level: 'nodata',
      ...FATIGUE_LEVELS.nodata,
      factors,
      components,
      recommendation: 'Keep recording sessions: the estimate needs a few weeks of data.',
    };
  }
  const score = Math.round((factors.reduce((s, f) => s + f.points, 0) / maxPts) * 100);
  const level = fatigueLevelOf(score);
  return {
    score,
    level,
    ...FATIGUE_LEVELS[level],
    factors,
    components,
    recommendation: recommendationFor(level, factors),
  };
}

/** All five indicators in display order; ones without data get points null and a reason. */
function componentsOf(factors: FatigueFactor[], missing: Partial<Record<FatigueKey, string>>): FatigueComponent[] {
  return FATIGUE_COMPONENTS.map((c) => {
    const f = factors.find((x) => x.key === c.key);
    return f
      ? { key: c.key, label: c.label, max: c.max, points: f.points, detail: f.detail }
      : { key: c.key, label: c.label, max: c.max, points: null, detail: missing[c.key] ?? 'No data' };
  });
}

/** Rule-based training recommendation from the fatigue result (coach decides). */
export function recommendationFor(level: FatigueLevel, factors: FatigueFactor[]): string {
  const top = [...factors].sort((a, b) => b.points / b.max - a.points / a.max)[0];
  if (level === 'high') {
    if (top?.key === 'load') return 'Recovery may be needed: reduce volume 20–30% or add a rest day.';
    if (top?.key === 'recovery') return 'Recovery may be needed: schedule a rest or light day.';
    return 'Recovery may be needed: keep the next session light and short.';
  }
  if (level === 'moderate') {
    if (top?.key === 'intensity' || top?.key === 'acceleration') return 'Output is dropping: monitor and limit high-intensity drills.';
    return 'Monitor closely: avoid big increases in load this week.';
  }
  if (level === 'low') return 'Normal training can continue.';
  return 'Record a session to get a fatigue estimate.';
}

/** Average heart-rate recovery across a session's drills (bpm), or null. */
export function hrRecoveryOf(drills: { hrRecoveryDrop?: number | null }[] | null | undefined): number | null {
  const xs = (drills ?? []).map((d) => Number(d?.hrRecoveryDrop) || 0).filter((v) => v > 0);
  return xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : null;
}
