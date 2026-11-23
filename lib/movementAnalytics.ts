/**
 * Sprint and acceleration detection from the live speed the watch reports
 * (speed = cadence × step length, about once a second).
 *
 *   Sprint        speed ≥ SPRINT_KMH for at least SPRINT_MIN_MS. Counted once; the next
 *                 sprint needs the speed to drop below SPRINT_RESET_KMH first.
 *   Acceleration  speed rises by ≥ ACCEL_DELTA_KMH within ACCEL_WINDOW_MS, starting
 *                 below ACCEL_FROM_KMH (a burst from a slow start, e.g. a first step
 *                 past a defender). Counted once per burst.
 *   High-speed    seconds spent at ≥ SPRINT_KMH.
 *
 * Thresholds suit wrist-estimated speed in indoor court sports; they are estimates.
 */

export const SPRINT_KMH = 14;
const SPRINT_RESET_KMH = 9;
const SPRINT_MIN_MS = 1500;
const ACCEL_DELTA_KMH = 5;
const ACCEL_WINDOW_MS = 2000;
const ACCEL_FROM_KMH = 8;
const ACCEL_RESET_KMH = 6;
/** A gap in samples longer than this breaks a sprint/acceleration (watch out of range) */
const MAX_GAP_MS = 4000;

export interface MovementCounts {
  sprints: number;
  accelerations: number;
  maxSpeedKmh: number;
  highSpeedSeconds: number;
}

export const EMPTY_MOVEMENT: MovementCounts = {
  sprints: 0,
  accelerations: 0,
  maxSpeedKmh: 0,
  highSpeedSeconds: 0,
};

export class MovementAnalyzer {
  counts: MovementCounts;
  private samples: { t: number; v: number }[] = [];
  private fastSince: number | null = null;
  private sprintArmed = true;
  private accelArmed = true;
  private lastT: number | null = null;

  constructor(start: MovementCounts = EMPTY_MOVEMENT) {
    this.counts = { ...start };
  }

  /** Feeds one speed reading (km/h) taken at time `t` (ms). Returns true if a count changed. */
  add(v: number, t: number = Date.now()): boolean {
    if (!Number.isFinite(v) || v < 0 || v > 40) return false;
    const before = this.counts.sprints + this.counts.accelerations;

    if (this.lastT != null && t - this.lastT > MAX_GAP_MS) {
      this.samples = [];
      this.fastSince = null;
    }
    if (this.lastT != null && v >= SPRINT_KMH && t > this.lastT) {
      this.counts.highSpeedSeconds += Math.min(t - this.lastT, MAX_GAP_MS) / 1000;
    }
    this.lastT = t;
    this.counts.maxSpeedKmh = Math.max(this.counts.maxSpeedKmh, Math.round(v * 10) / 10);

    // Sprint
    if (v >= SPRINT_KMH) {
      if (this.fastSince == null) this.fastSince = t;
      if (this.sprintArmed && t - this.fastSince >= SPRINT_MIN_MS) {
        this.counts.sprints += 1;
        this.sprintArmed = false;
      }
    } else {
      this.fastSince = null;
      if (v < SPRINT_RESET_KMH) this.sprintArmed = true;
    }

    // Acceleration
    this.samples.push({ t, v });
    this.samples = this.samples.filter((s) => t - s.t <= ACCEL_WINDOW_MS);
    if (this.accelArmed) {
      const low = this.samples.filter((s) => s.v < ACCEL_FROM_KMH);
      const minV = low.length ? Math.min(...low.map((s) => s.v)) : null;
      if (minV != null && v - minV >= ACCEL_DELTA_KMH) {
        this.counts.accelerations += 1;
        this.accelArmed = false;
      }
    } else if (v < ACCEL_RESET_KMH) {
      this.accelArmed = true;
    }

    return this.counts.sprints + this.counts.accelerations !== before;
  }
}
