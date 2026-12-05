import { DRILL_CATEGORIES, DrillCategory } from '@/constants/regimes';
import { WORKOUT_SUGGESTIONS, WorkoutSuggestion } from '@/constants/workouts';

/**
 * Search every drill type's workouts by a name the coach types, matching similar names too:
 * word order doesn't matter ("jump squat" finds Squat jumps and Jump squats), plurals and
 * hyphens are ignored ("single leg hop"), part of a word is enough ("lat bound"), and a small
 * typo still matches ("tuk jumps", "pogo hopps").
 *
 * The web app has a copy (Web/src/coach/drillPlan.js, searchWorkouts): keep them in sync.
 */

export interface WorkoutMatch {
  category: DrillCategory;
  workout: WorkoutSuggestion;
  score: number;
}

/** "Single-leg hops" → ["single", "leg", "hop"] */
function words(text: string): string[] {
  return text
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter(Boolean)
    .map((w) => (w.length > 3 && w.endsWith('s') && !w.endsWith('ss') ? w.slice(0, -1) : w));
}

/** Edit distance, stopping early once it is over [max]. */
function editDistance(a: string, b: string, max: number): number {
  if (Math.abs(a.length - b.length) > max) return max + 1;
  let prev = Array.from({ length: b.length + 1 }, (_, j) => j);
  for (let i = 1; i <= a.length; i++) {
    const cur = [i];
    let rowMin = i;
    for (let j = 1; j <= b.length; j++) {
      cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
      rowMin = Math.min(rowMin, cur[j]);
    }
    if (rowMin > max) return max + 1;
    prev = cur;
  }
  return prev[b.length];
}

/**
 * How well one typed word matches one word of a workout (0 = not at all). [loose]: also a typo,
 * or a typed word running past a shorter one ("pushups" vs "push"). Names and groups only; in
 * descriptions that would match too much.
 */
function wordScore(q: string, t: string, loose: boolean): number {
  if (q === t) return 3;
  if (t.startsWith(q)) return 2.5;
  if (q.length >= 3 && t.includes(q)) return 2;
  if (!loose) return 0;
  if (q.length >= 3 && t.length >= 3 && q.startsWith(t)) return 1.5;
  // A typo: one letter off (two in a long word), the first letter right ("tuk" → tuck)
  if (q.length >= 3 && q[0] === t[0]) {
    const allowed = q.length >= 7 ? 2 : 1;
    if (editDistance(q, t, allowed) <= allowed) return 1.5;
  }
  return 0;
}

function best(q: string, tokens: string[], loose: boolean): number {
  let s = 0;
  for (const t of tokens) s = Math.max(s, wordScore(q, t, loose));
  return s;
}

/**
 * Workouts of every drill type matching [query], best first. Every typed word must match the
 * name, the group, the drill type or the description (the name counts most). Workouts of
 * [current] (the drill's own type) come first among equal matches.
 */
export function searchWorkouts(query: string, current?: DrillCategory): WorkoutMatch[] {
  const qs = words(query);
  if (qs.length === 0) return [];
  const out: WorkoutMatch[] = [];
  for (const category of DRILL_CATEGORIES) {
    const catWords = words(category);
    for (const workout of WORKOUT_SUGGESTIONS[category] ?? []) {
      const name = words(workout.name);
      // "Push-ups" is also "pushup"
      const nameTokens = [...name, name.join('')];
      const group = [...words(workout.group ?? ''), ...catWords];
      const desc = words(workout.description);
      let score = 0;
      let ok = true;
      for (const q of qs) {
        const s = Math.max(best(q, nameTokens, true), 0.6 * best(q, group, true), 0.4 * best(q, desc, false));
        if (s === 0) {
          ok = false;
          break;
        }
        score += s;
      }
      if (!ok) continue;
      if (name.join(' ') === qs.join(' ')) score += 2;
      if (category === current) score += 0.5;
      out.push({ category, workout, score });
    }
  }
  return out.sort((a, b) => b.score - a.score);
}
