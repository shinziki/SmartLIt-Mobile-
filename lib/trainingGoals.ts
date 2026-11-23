import AsyncStorage from '@react-native-async-storage/async-storage';
import { supabase } from './supabase';

/**
 * The athlete's weekly training goals (Monday–Sunday). Kept in the athlete's Auth
 * profile (user metadata), so they follow the athlete to a new phone, with a copy on
 * this phone for offline use. 0 means "no goal".
 */

export interface WeeklyGoals {
  sessions: number;
  distanceKm: number;
  jumps: number;
}

export const DEFAULT_GOALS: WeeklyGoals = { sessions: 3, distanceKm: 0, jumps: 0 };

const CACHE_KEY = '@smartathlete_weekly_goals_v1';

function clean(g: Partial<WeeklyGoals> | null | undefined): WeeklyGoals {
  const n = (v: unknown, max: number) => Math.max(0, Math.min(max, Math.round(Number(v) * 10) / 10 || 0));
  return {
    sessions: n(g?.sessions ?? DEFAULT_GOALS.sessions, 14),
    distanceKm: n(g?.distanceKm ?? DEFAULT_GOALS.distanceKm, 200),
    jumps: n(g?.jumps ?? DEFAULT_GOALS.jumps, 5000),
  };
}

export async function getWeeklyGoals(): Promise<WeeklyGoals> {
  try {
    const { data } = await supabase.auth.getSession();
    const meta = data.session?.user?.user_metadata?.weeklyGoals;
    if (meta) {
      const goals = clean(meta);
      AsyncStorage.setItem(CACHE_KEY, JSON.stringify(goals)).catch(() => undefined);
      return goals;
    }
  } catch {}
  try {
    const raw = await AsyncStorage.getItem(CACHE_KEY);
    if (raw) return clean(JSON.parse(raw));
  } catch {}
  return { ...DEFAULT_GOALS };
}

export async function saveWeeklyGoals(goals: WeeklyGoals): Promise<WeeklyGoals> {
  const g = clean(goals);
  const { error } = await supabase.auth.updateUser({ data: { weeklyGoals: g } });
  if (error) throw error;
  await AsyncStorage.setItem(CACHE_KEY, JSON.stringify(g)).catch(() => undefined);
  return g;
}

/** Monday 00:00 of the week containing `d`. */
export function weekStart(d: Date = new Date()): Date {
  const x = new Date(d);
  x.setHours(0, 0, 0, 0);
  x.setDate(x.getDate() - ((x.getDay() + 6) % 7));
  return x;
}

export interface GoalProgress {
  key: keyof WeeklyGoals;
  label: string;
  unit: string;
  current: number;
  target: number;
  reached: boolean;
}

/** This week's progress for every goal that is set (target > 0). */
export function weeklyGoalProgress(
  history: { completedAt: string; meters: number; jumps: number }[],
  goals: WeeklyGoals,
  now: Date = new Date()
): GoalProgress[] {
  const from = weekStart(now).getTime();
  const week = history.filter((r) => {
    const t = new Date(r.completedAt).getTime();
    return t >= from && t <= now.getTime();
  });
  const totals = {
    sessions: week.length,
    distanceKm: Math.round((week.reduce((s, r) => s + (r.meters || 0), 0) / 1000) * 10) / 10,
    jumps: week.reduce((s, r) => s + (r.jumps || 0), 0),
  };
  const defs: { key: keyof WeeklyGoals; label: string; unit: string }[] = [
    { key: 'sessions', label: 'Sessions', unit: '' },
    { key: 'distanceKm', label: 'Distance', unit: 'km' },
    { key: 'jumps', label: 'Jumps', unit: '' },
  ];
  return defs
    .filter((d) => goals[d.key] > 0)
    .map((d) => ({
      ...d,
      current: totals[d.key],
      target: goals[d.key],
      reached: totals[d.key] >= goals[d.key],
    }));
}
