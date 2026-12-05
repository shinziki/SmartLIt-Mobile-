/**
 * Optional sets × reps targets for a drill (not on Warm-up or Running). On drills the watch
 * counts (Strength: reps, Plyometrics: jumps) a set ends when its count is reached; on the
 * others (Cool-down) the athlete taps "Set done" on the watch (or
 * the phone) after each set. Workload / ACWR stays session RPE × minutes.
 */

export interface DrillTarget {
  /** Number of sets */
  sets?: number;
  /** Reps (or jumps) in each set */
  reps?: number;
  /** Rest between sets, seconds */
  restSeconds?: number;
  /** Rest after the drill, before the next one (seconds; any drill type) */
  restAfterSeconds?: number;
}

/** Rest after a drill when the coach didn't set one (seconds). */
export const DEFAULT_REST_BETWEEN_DRILLS_S = 180;
/** Rest between sets when the coach didn't set one (seconds). */
export const DEFAULT_REST_BETWEEN_SETS_S = 60;

const secondsOr = (v: unknown, fallback: number): number =>
  v == null || !Number.isFinite(Number(v)) || Number(v) < 0 ? fallback : Math.round(Number(v));

/**
 * Rest before the next drill: what the coach set as "Rest after this drill" (0 = straight
 * on), or DEFAULT_REST_BETWEEN_DRILLS_S. "Rest between sets" is a different rest: it used to
 * be taken as this one (pilot 2026-11-29).
 */
export function restAfterDrill(d: DrillTarget | null | undefined): number {
  return secondsOr(d?.restAfterSeconds, DEFAULT_REST_BETWEEN_DRILLS_S);
}

/** Rest between two sets of a drill (0 = straight on to the next set). */
export function restBetweenSets(d: DrillTarget | null | undefined): number {
  return secondsOr(d?.restSeconds, DEFAULT_REST_BETWEEN_SETS_S);
}

/**
 * The drill's sets: `sets` sets of `reps` reps (or jumps) each, done one set at a time with
 * a rest between them. 3 × 10 is three sets of 10, not one count to 30 (pilot 2026-11-29).
 * Null for drills without a sets × reps target (or of a type the watch doesn't count).
 */
export function drillSetPlan(
  d: (DrillTarget & { category?: string | null }) | null | undefined
): { sets: number; reps: number } | null {
  if (!d || !drillHasSetsReps(d.category)) return null;
  const sets = Math.round(Number(d.sets));
  const reps = Math.round(Number(d.reps));
  if (!Number.isFinite(sets) || !Number.isFinite(reps) || sets <= 0 || reps <= 0) return null;
  return { sets, reps };
}

/** "45 seconds", "2 minutes", "1 minute 30 seconds", for spoken and written messages. */
export function formatRest(secs: number): string {
  const m = Math.floor(secs / 60);
  const s = Math.round(secs % 60);
  const part = (n: number, unit: string) => `${n} ${unit}${n === 1 ? '' : 's'}`;
  if (m === 0) return part(s, 'second');
  return s === 0 ? part(m, 'minute') : `${part(m, 'minute')} ${part(s, 'second')}`;
}

/**
 * Drill types that can have sets × reps (see drillSetsByHand). Warm-up and Running have none
 * (removed 2026-12-01): they run for the drill's minutes only.
 */
export function drillHasSetsReps(category?: string | null): boolean {
  return category !== 'Warm-up' && category !== 'Running';
}

/**
 * Workouts the watch counts in cones: the zig-zag shuffle (one rep = one cone reached, see
 * ConeShuffleDetector on the watch). `workouts`: the drill's workout names (its name).
 */
export function drillCountsCones(workouts?: string | null): boolean {
  const n = (workouts ?? '').toLowerCase().replace(/-/g, ' ');
  return (n.includes('zig zag') || n.includes('zigzag')) && n.includes('shuffle');
}

/** Drills whose reps / jumps / cones the watch counts by itself. */
export function drillWatchCounts(category?: string | null, workouts?: string | null): boolean {
  return category === 'Strength' || drillCountsJumps(category) || drillCountsCones(workouts);
}

/** Sets the watch can't count (runs, shuttles, stretches…): the athlete taps "Set done". */
export function drillSetsByHand(category?: string | null, workouts?: string | null): boolean {
  return !drillWatchCounts(category, workouts);
}

/** Drill types whose count is jumps (not reps). Jumping: drills saved before it was removed. */
export function drillCountsJumps(category?: string | null): boolean {
  return category === 'Jumping' || category === 'Plyometrics';
}

/** "reps", "jumps" or "cones", for labels. */
export function drillCountUnit(category?: string | null, workouts?: string | null): 'reps' | 'jumps' | 'cones' {
  if (drillCountsJumps(category)) return 'jumps';
  return drillCountsCones(workouts) ? 'cones' : 'reps';
}

/** The workouts of a drill being edited (picked workouts, else its saved name). */
export function drillWorkoutNames(d: { workouts?: string[] | null; name?: string | null }): string {
  return (d.workouts ?? []).join(', ') || d.name || '';
}

/** Total reps / jumps the coach asked for (sets × reps), or null without a target. */
export function drillTargetTotal(d: DrillTarget | null | undefined): number | null {
  const sets = Number(d?.sets);
  const reps = Number(d?.reps);
  if (!Number.isFinite(sets) || !Number.isFinite(reps) || sets <= 0 || reps <= 0) return null;
  return Math.round(sets) * Math.round(reps);
}

/** "3 × 15" / "3 × 15 · 60s rest" (between sets), or null without a target. */
export function formatDrillTarget(d: DrillTarget | null | undefined, withRest = false): string | null {
  if (drillTargetTotal(d) == null) return null;
  const base = `${d!.sets} × ${d!.reps}`;
  const rest = Number(d?.restSeconds);
  return withRest && rest > 0 ? `${base} · ${rest}s rest` : base;
}

/** "41 / 45" when there's a target, else just the count. */
export function formatCountVsTarget(count: number | null | undefined, d: DrillTarget | null | undefined): string {
  const n = Math.max(0, Math.round(Number(count) || 0));
  const total = drillTargetTotal(d);
  return total == null ? `${n}` : `${n} / ${total}`;
}

/** Share of the target done (0-100, capped), or null without a target. */
export function drillTargetPercent(count: number | null | undefined, d: DrillTarget | null | undefined): number | null {
  const total = drillTargetTotal(d);
  if (total == null) return null;
  return Math.min(100, Math.round(((Number(count) || 0) / total) * 100));
}
