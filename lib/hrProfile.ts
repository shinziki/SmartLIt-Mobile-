import AsyncStorage from '@react-native-async-storage/async-storage';

import { fetchAthleteSessionHistory } from './sessionService';

/**
 * The athlete's heart-rate history, to notice when the person wearing the watch isn't
 * them: a heart rate well above anything the athlete has ever reached in training points
 * to a different heart (or a watch handed over without losing skin contact).
 *
 * Built from the athlete's past sessions (server, or the sessions kept on this phone when
 * offline) and cached on the phone, so it works at a venue without internet.
 */

export interface HrProfile {
  /** Highest heart rate the athlete reached in their past sessions */
  maxSeen: number;
  /** Past sessions with heart-rate data */
  sessions: number;
}

/** Need this many past sessions with heart rate before the profile is trusted. */
export const MIN_SESSIONS = 3;
/** Above the athlete's highest ever by this much (bpm)… */
export const ABOVE_MAX_BPM = 15;
/** …for this long counts as "not the athlete's heart". */
export const ABOVE_MAX_FOR_MS = 30_000;

const CACHE_KEY = '@smartathlete_hr_profile_v1:';
const LOCAL_SESSIONS_KEY = '@smartathlete_completed_sessions_v1';

function build(maxes: number[]): HrProfile | null {
  // Readings outside what a heart can do are sensor errors, not history
  const valid = maxes.filter((m) => m >= 60 && m <= 230);
  if (valid.length < MIN_SESSIONS) return null;
  return { maxSeen: Math.max(...valid), sessions: valid.length };
}

/** The athlete's profile, or null when there isn't enough history yet. */
export async function loadHrProfile(athleteId?: number): Promise<HrProfile | null> {
  const key = CACHE_KEY + (athleteId ?? 'me');
  try {
    const { data, error } = await fetchAthleteSessionHistory(athleteId);
    if (!error) {
      const profile = build(data.map((r) => r.maxHeartRate));
      await AsyncStorage.setItem(key, JSON.stringify(profile)).catch(() => undefined);
      return profile;
    }
  } catch {}

  // Offline: the cached profile, else this phone's own past sessions
  try {
    const cached = await AsyncStorage.getItem(key);
    if (cached) return JSON.parse(cached) as HrProfile | null;
    const raw = await AsyncStorage.getItem(LOCAL_SESSIONS_KEY);
    const local: { maxHeartRate?: number }[] = raw ? JSON.parse(raw) : [];
    return build(local.map((s) => Number(s.maxHeartRate) || 0));
  } catch {
    return null;
  }
}

/** Heart rate at which the athlete's profile says "this isn't their heart". */
export function hrCeiling(profile: HrProfile): number {
  return Math.min(225, profile.maxSeen + ABOVE_MAX_BPM);
}
