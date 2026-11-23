import type { OrientationSecs } from './trackingService';

/**
 * Wrist orientation from the watch's gravity direction (Watch: WorkoutSensorTracker.kt).
 * It describes the wrist/forearm, from which body position is estimated — not the torso itself.
 */
export const ORIENTATION_INFO: Record<keyof OrientationSecs, { label: string; hint: string; color: string }> = {
  vertical: { label: 'Arm vertical', hint: 'hanging at the side or raised overhead', color: '#6366F1' },
  side: { label: 'Wrist side-on', hint: 'forearm level, wrist turned (e.g. running arm swing)', color: '#10B981' },
  faceUp: { label: 'Face up', hint: 'screen to the sky (e.g. lying back, forearm plank)', color: '#F59E0B' },
  faceDown: { label: 'Face down', hint: 'screen to the floor', color: '#EF4444' },
};

export const ORIENTATION_ORDER: (keyof OrientationSecs)[] = ['vertical', 'side', 'faceUp', 'faceDown'];

/** Share (%) of time in each orientation, or null when nothing was recorded. */
export function orientationShares(o: OrientationSecs | null | undefined): Record<keyof OrientationSecs, number> | null {
  if (!o) return null;
  const total = ORIENTATION_ORDER.reduce((s, k) => s + (Number(o[k]) || 0), 0);
  if (total <= 0) return null;
  return Object.fromEntries(ORIENTATION_ORDER.map((k) => [k, Math.round(((Number(o[k]) || 0) / total) * 100)])) as Record<
    keyof OrientationSecs,
    number
  >;
}

/** The orientation the wrist is in now, from the live tilt (same thresholds as the watch). */
export function liveOrientation(pitch: number | null, roll: number | null): keyof OrientationSecs | null {
  if (pitch == null || roll == null) return null;
  if (Math.abs(pitch) >= 60) return 'vertical';
  // roll = angle of gravity around the forearm; 0° = screen up, ±180° = screen down
  const faceUpness = Math.cos((roll * Math.PI) / 180) * Math.cos((pitch * Math.PI) / 180);
  if (faceUpness >= 0.7) return 'faceUp';
  if (faceUpness <= -0.7) return 'faceDown';
  return 'side';
}
