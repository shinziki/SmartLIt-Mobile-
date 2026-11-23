/**
 * Optional sets × reps targets for a drill. The coach can prescribe them for drills the
 * watch counts (Strength: reps, Jumping / Plyometrics: jumps). They are a goal to compare with what the
 * watch counted, nothing more: workload / ACWR stays session RPE × minutes.
 */

export interface DrillTarget {
  /** Number of sets */
  sets?: number;
  /** Reps (or jumps) in each set */
  reps?: number;
  /** Rest between sets, seconds */
  restSeconds?: number;
}

/** Drill types whose reps / jumps the watch counts, so a sets × reps target makes sense. */
export function drillHasSetsReps(category?: string | null): boolean {
  return category === 'Strength' || drillCountsJumps(category);
}

/** Drill types whose count is jumps (not reps). */
export function drillCountsJumps(category?: string | null): boolean {
  return category === 'Jumping' || category === 'Plyometrics';
}

/** "reps" or "jumps", for labels. */
export function drillCountUnit(category?: string | null): 'reps' | 'jumps' {
  return drillCountsJumps(category) ? 'jumps' : 'reps';
}

/** Total reps / jumps the coach asked for (sets × reps), or null without a target. */
export function drillTargetTotal(d: DrillTarget | null | undefined): number | null {
  const sets = Number(d?.sets);
  const reps = Number(d?.reps);
  if (!Number.isFinite(sets) || !Number.isFinite(reps) || sets <= 0 || reps <= 0) return null;
  return Math.round(sets) * Math.round(reps);
}

/** "3 × 15" / "3 × 15 · 60s rest", or null without a target. */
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
