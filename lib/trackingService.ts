import AsyncStorage from '@react-native-async-storage/async-storage';
import {
  BoundaryStatus,
  DbSession,
  SessionDrill,
  markSessionFinished,
  recordSessionProgress,
  type SessionProgress,
  saveCompletedSessionMetrics,
} from './sessionService';
import {
  MetricType,
  getDrillTargetMetrics,
} from '@/constants/regimes';
import { SensorProfile } from '@/constants/sensorProfiles';
import type { WatchDrillRecord } from './ble-manager';
import { computeSessionLoadAU } from './workload';
import { MovementAnalyzer } from './movementAnalytics';

// ─── Types ────────────────────────────────────────────────────

export interface DrillLiveMetrics {
  drillIndex: number;
  drillId: string;
  drillName: string;
  category: SessionDrill['category'];
  targetMetrics: MetricType[];
  seconds: number;
  steps: number;
  meters: number;
  jumps: number;
  reps: number;
  heartRate: number;
  startHeartRate: number;
  peakHeartRate: number;
  avgHeartRate: number;
  playerLoadAU: number;
  hrRecoveryDrop: number;
  sprints?: number;
  accelerations?: number;
}

export interface CompletedDrillMetrics {
  drillIndex: number;
  drillId: string;
  drillName: string;
  category: SessionDrill['category'];
  targetMetrics: MetricType[];
  durationFormatted: string;
  totalSeconds: number;
  steps: number;
  meters: number;
  jumps: number;
  /** Absent on sessions recorded before rep counting */
  reps?: number;
  /** The coach's sets × reps target for this drill, if any (lib/drillTargets.ts) */
  sets?: number;
  targetReps?: number;
  avgHeartRate: number;
  maxHeartRate: number;
  playerLoadAU: number;
  hrRecoveryDrop: number;
  /** Sprints / accelerations detected from the watch's speed (absent on older sessions) */
  sprints?: number;
  accelerations?: number;
  /** The watch was out of range during this drill, so the phone's numbers are incomplete */
  watchGap?: boolean;
  /** Numbers replaced by the record the watch kept while out of range */
  recoveredFromWatch?: boolean;
}

export interface LiveTrackingState {
  isActive: boolean;
  isPaused: boolean;
  sessionId: string | number;
  sessionTitle: string;
  athleteId?: number;
  athleteName?: string;
  watchName: string;
  isWatchConnected: boolean;
  isWatchOnWrist: boolean;
  isMoving: boolean;

  // Session-wide cumulative telemetry
  elapsedSeconds: number;
  steps: number;
  meters: number;
  jumps: number;
  /** Reps counted by the watch in rep-counting drills (Strength) */
  reps: number;
  heartRate: number;
  playerLoadAU: number;
  caloriesBurned: number;
  /** Live speed (km/h) and cadence (spm) reported by the watch; null until it reports them */
  speedKmh: number | null;
  cadenceSpm: number | null;
  /** Movement analytics from the speed stream (lib/movementAnalytics.ts) */
  sprints: number;
  accelerations: number;
  maxSpeedKmh: number;
  highSpeedSeconds: number;
  /** Live wrist tilt from the watch (degrees), null until reported */
  wristPitch: number | null;
  wristRoll: number | null;
  /** Seconds in each wrist orientation this session (from the watch) */
  orientationSecs: OrientationSecs | null;
  /** Sensor profile the watch confirmed it is running for the current workout */
  watchSensorProfile: SensorProfile | null;
  /** Token sent to the watch with START_SESSION; telemetry from any other run is ignored */
  watchSessionId: string | null;
  /** Why the session ended (set when it ends; estimated from drills if not set) */
  endReason: SessionEndReason | null;
  /** The watch has been out of range at some point during the current drill */
  watchGapInDrill: boolean;
  /** Watch drill records that arrived before the phone closed that drill */
  pendingWatchRecords: WatchDrillRecord[];
  /** Venue boundary status (null for at-home sessions or before the first GPS fix) */
  boundaryStatus: BoundaryStatus | null;
  boundaryMeters: number | null;

  /** Wearer verification (see wearerVerification.ts); null before the first check */
  verifyStatus: 'verified' | 'checking' | 'unverified' | null;
  verifyReason: string | null;
  /** Checks failed or timed out this session */
  verifyFails: number;
  /** The watch is locked until the athlete verifies on this phone */
  watchLocked: boolean;
  watchLockWhy: 'off_wrist' | 'check' | null;
  /** Brief removals from the wrist the watch reported this session (too short to lock) */
  watchBlips: number;
  /** Heart-rate continuity breaks the watch reported this session (watch handed over?) */
  watchHrAnomalies: number;
  /** Jump-like movements the watch didn't count this session (heart rate didn't back them up) */
  watchJumpsRejected: number;
  /** Times the watch was taken off (locked) this session */
  watchRemovals: number;
  /** The current lock was already counted in watchRemovals (survives an app restart) */
  watchLockCounted: boolean;
  /**
   * Coach supervision: from the second removal on, the coach must confirm the athlete is
   * the one wearing the watch (see wearerVerification.ts). null = not supervised.
   */
  supervision: 'pending' | 'approved' | 'rejected' | null;
  /** When the current coach confirmation was asked for (ties the coach's answer to it) */
  supervisionRequestedAt: string | null;

  // Regime-specific segmented drill tracking
  drills: SessionDrill[];
  currentDrillIndex: number;
  currentDrillSeconds: number;
  activeDrillMetrics: DrillLiveMetrics;
  completedDrills: CompletedDrillMetrics[];

  startedAt: string;
  lastUpdatedAt: string;
}

/** completed: every drill done · ended_early: stopped before the plan finished ·
 *  left_venue: auto-stopped for staying outside the venue area */
export type SessionEndReason = 'completed' | 'ended_early' | 'left_venue';

export interface CompletedSessionMetrics {
  sessionId: string | number;
  sessionTitle: string;
  date: string;
  durationFormatted: string;
  totalSeconds: number;
  steps: number;
  meters: number;
  jumps: number;
  reps?: number;
  avgHeartRate: number;
  maxHeartRate: number;
  /** Session Load (AU) = sessionRpe × duration (min); 0 when no RPE was submitted */
  playerLoadAU: number;
  /** Session RPE on the CR-10 scale, null if not provided */
  sessionRpe?: number | null;
  /** Sensor-derived load kept for reference */
  sensorLoadAU?: number;
  caloriesBurned: number;
  watchName: string;
  completedAt: string;
  drillBreakdown: CompletedDrillMetrics[];
  endReason?: SessionEndReason;
  sprints?: number;
  accelerations?: number;
  maxSpeedKmh?: number;
  highSpeedSeconds?: number;
  /** Seconds in each wrist orientation (from the watch) */
  orientationSecs?: OrientationSecs | null;
}

/** Time (s) the watch spent in each wrist orientation */
export interface OrientationSecs {
  vertical: number;
  faceUp: number;
  faceDown: number;
  side: number;
}

const STORAGE_ACTIVE_TRACKING = '@smartathlete_active_tracking_v1';
const STORAGE_COMPLETED_SESSIONS = '@smartathlete_completed_sessions_v1';

// ─── Initial State ────────────────────────────────────────────

const DEFAULT_DRILL_METRICS: DrillLiveMetrics = {
  drillIndex: 0,
  drillId: 'drill-0',
  drillName: 'Open Regime',
  category: 'Running',
  targetMetrics: ['heartRate', 'steps', 'distance', 'playerLoad'],
  seconds: 0,
  steps: 0,
  meters: 0,
  jumps: 0,
  reps: 0,
  heartRate: 0,
  startHeartRate: 0,
  peakHeartRate: 0,
  avgHeartRate: 0,
  playerLoadAU: 0,
  hrRecoveryDrop: 0,
};

const DEFAULT_STATE: LiveTrackingState = {
  isActive: false,
  isPaused: false,
  sessionId: '',
  sessionTitle: 'Training Session',
  athleteId: undefined,
  athleteName: undefined,
  watchName: 'Wear OS Smartwatch',
  isWatchConnected: true,
  isWatchOnWrist: true,
  isMoving: false,

  elapsedSeconds: 0,
  steps: 0,
  meters: 0,
  jumps: 0,
  reps: 0,
  heartRate: 0,
  playerLoadAU: 0,
  caloriesBurned: 0,
  speedKmh: null,
  cadenceSpm: null,
  sprints: 0,
  accelerations: 0,
  maxSpeedKmh: 0,
  highSpeedSeconds: 0,
  wristPitch: null,
  wristRoll: null,
  orientationSecs: null,
  watchSensorProfile: null,
  watchSessionId: null,
  endReason: null,
  watchGapInDrill: false,
  pendingWatchRecords: [],
  boundaryStatus: null,
  boundaryMeters: null,
  verifyStatus: null,
  verifyReason: null,
  verifyFails: 0,
  watchLocked: false,
  watchLockWhy: null,
  watchBlips: 0,
  watchHrAnomalies: 0,
  watchJumpsRejected: 0,
  watchRemovals: 0,
  watchLockCounted: false,
  supervision: null,
  supervisionRequestedAt: null,

  drills: [],
  currentDrillIndex: 0,
  currentDrillSeconds: 0,
  activeDrillMetrics: { ...DEFAULT_DRILL_METRICS },
  completedDrills: [],

  startedAt: '',
  lastUpdatedAt: '',
};

// ─── Heart-rate running stats ─────────────────────────────────

/** Average and peak of valid (> 30 bpm) readings, in O(1) per reading. */
class HrStats {
  private count = 0;
  private sum = 0;
  peak = 0;

  constructor(first?: number) {
    if (first !== undefined) this.add(first);
  }

  add(bpm: number) {
    if (bpm <= 30) return;
    this.count += 1;
    this.sum += bpm;
    if (bpm > this.peak) this.peak = bpm;
  }

  /** Adds `count` readings with the given average and peak. */
  addSummary(avg: number, peak: number, count: number) {
    if (avg <= 30 || count <= 0) return;
    this.count += count;
    this.sum += avg * count;
    if (peak > this.peak) this.peak = peak;
  }

  get hasReadings(): boolean {
    return this.count > 0;
  }

  get average(): number {
    return this.count > 0 ? Math.round(this.sum / this.count) : 0;
  }
}

// ─── Service Class ────────────────────────────────────────────

class TrackingService {
  private state: LiveTrackingState = { ...DEFAULT_STATE };
  private timer: any = null;
  private listeners: Array<(state: LiveTrackingState) => void> = [];
  private hrStats = new HrStats();
  private lastWatchUpdateTimestamp: number = 0;
  private persistTimeout: any = null;

  // Regime delta tracking baselines
  private drillBaselineSteps: number = 0;
  private drillBaselineMeters: number = 0;
  private drillBaselineJumps: number = 0;
  private drillBaselineReps: number = 0;
  private drillBaselineLoad: number = 0;
  private drillBaselineSecs: number = 0;
  private drillStartHr: number = 0;
  private drillHrStats = new HrStats();
  private drillBaselineSprints: number = 0;
  private drillBaselineAccels: number = 0;
  private movement = new MovementAnalyzer();
  // The watch counts explosive starts itself from its accelerometer (newer builds)
  private hasWatchAccel = false;

  /** Drill baselines for sprints/accelerations follow the other drill baselines. */
  private resetMovementBaselines() {
    this.drillBaselineSprints = this.state.sprints;
    this.drillBaselineAccels = this.state.accelerations;
  }

  // True once the watch streams its own accelerometer PlayerLoad
  private hasWatchLoad: boolean = false;

  // When the phone last changed drill; telemetry already in flight still carries the
  // old drill index and must not drag the phone (and the watch's sensors) back.
  private localDrillChangeAt: number = 0;

  /** Rough load estimate for watches that don't stream accelerometer load. */
  private estimateLoad(): number {
    const load =
      this.state.steps * 0.08 +
      this.state.jumps * 0.4 +
      this.state.reps * 0.3 +
      (this.state.heartRate > 140 ? 0.2 : 0.02);
    return Math.round(load * 10) / 10;
  }

  /** Resolves once a run saved before the app closed has been restored (or there was none). */
  public readonly restored: Promise<void>;

  constructor() {
    this.restored = this.restoreFromStorage();
  }

  private async restoreFromStorage() {
    try {
      const raw = await AsyncStorage.getItem(STORAGE_ACTIVE_TRACKING);
      if (raw) {
        const parsed = JSON.parse(raw);
        if (parsed && parsed.isActive) {
          this.state = {
            ...DEFAULT_STATE,
            ...parsed,
            activeDrillMetrics: parsed.activeDrillMetrics || { ...DEFAULT_DRILL_METRICS },
            completedDrills: parsed.completedDrills || [],
          };
          this.movement = new MovementAnalyzer({
            sprints: this.state.sprints,
            accelerations: this.state.accelerations,
            maxSpeedKmh: this.state.maxSpeedKmh,
            highSpeedSeconds: this.state.highSpeedSeconds,
          });
          if (!this.state.isPaused) {
            this.startInterval();
          }
          this.notify();
        }
      }
    } catch (err) {
      console.warn('[trackingService] Error restoring tracking state:', err);
    }
  }

  private schedulePersist() {
    if (this.persistTimeout) return;
    this.persistTimeout = setTimeout(() => {
      this.persistTimeout = null;
      this.persistActiveState();
    }, 2500);
  }

  private async persistActiveState() {
    if (this.persistTimeout) {
      clearTimeout(this.persistTimeout);
      this.persistTimeout = null;
    }
    try {
      if (this.state.isActive) {
        await AsyncStorage.setItem(STORAGE_ACTIVE_TRACKING, JSON.stringify(this.state));
      } else {
        await AsyncStorage.removeItem(STORAGE_ACTIVE_TRACKING);
      }
    } catch (err) {
      console.warn('[trackingService] Error persisting active state:', err);
    }
  }

  public getState(): LiveTrackingState {
    return { ...this.state };
  }

  public subscribe(listener: (state: LiveTrackingState) => void): () => void {
    this.listeners.push(listener);
    listener(this.getState());
    return () => {
      this.listeners = this.listeners.filter((l) => l !== listener);
    };
  }

  private notify() {
    const currentState = this.getState();
    this.listeners.forEach((listener) => {
      try {
        listener(currentState);
      } catch (e) {
        console.warn('[trackingService] Listener error:', e);
      }
    });
  }

  /**
   * Recalculates metrics isolated to the currently active drill/regime.
   */
  private recalculateActiveDrillMetrics() {
    const currentDrill =
      this.state.drills.length > 0 && this.state.drills[this.state.currentDrillIndex]
        ? this.state.drills[this.state.currentDrillIndex]
        : null;

    const drillSteps = Math.max(0, this.state.steps - this.drillBaselineSteps);
    const drillMeters = Math.max(
      0,
      Math.round((this.state.meters - this.drillBaselineMeters) * 10) / 10
    );
    const drillJumps = Math.max(0, this.state.jumps - this.drillBaselineJumps);
    const drillReps = Math.max(0, this.state.reps - this.drillBaselineReps);
    const drillLoad = Math.max(
      0,
      Math.round((this.state.playerLoadAU - this.drillBaselineLoad) * 10) / 10
    );

    const currentHr = this.state.heartRate > 30 ? this.state.heartRate : 0;
    const avgHr = this.drillHrStats.hasReadings ? this.drillHrStats.average : currentHr;
    const peakHr = this.drillHrStats.hasReadings ? this.drillHrStats.peak : currentHr;

    const recoveryDrop = Math.max(0, peakHr - (this.state.heartRate > 30 ? this.state.heartRate : 0));
    const targetMetrics = getDrillTargetMetrics(currentDrill);

    this.state.activeDrillMetrics = {
      drillIndex: this.state.currentDrillIndex,
      drillId: currentDrill?.id || `drill-${this.state.currentDrillIndex}`,
      drillName: currentDrill?.name || this.state.sessionTitle,
      category: currentDrill?.category || 'Running',
      targetMetrics,
      seconds: this.state.currentDrillSeconds,
      steps: drillSteps,
      meters: drillMeters,
      jumps: drillJumps,
      reps: drillReps,
      heartRate: this.state.heartRate,
      startHeartRate: this.drillStartHr,
      peakHeartRate: peakHr,
      avgHeartRate: avgHr,
      playerLoadAU: drillLoad,
      hrRecoveryDrop: recoveryDrop,
      sprints: Math.max(0, this.state.sprints - this.drillBaselineSprints),
      accelerations: Math.max(0, this.state.accelerations - this.drillBaselineAccels),
    };
  }

  /**
   * Captures a finalized summary for a drill that just finished.
   */
  private snapshotDrill(drillIndex: number): CompletedDrillMetrics {
    const drill =
      this.state.drills.length > drillIndex ? this.state.drills[drillIndex] : null;

    const totalSecs = this.state.currentDrillSeconds;
    const minutes = Math.floor(totalSecs / 60);
    const seconds = totalSecs % 60;
    const durationFormatted = `${minutes}m ${seconds}s`;

    const metrics = this.state.activeDrillMetrics;

    const snapshot: CompletedDrillMetrics = {
      drillIndex,
      drillId: drill?.id || `drill-${drillIndex}`,
      drillName: drill?.name || `Drill ${drillIndex + 1}`,
      category: drill?.category || 'Running',
      targetMetrics: getDrillTargetMetrics(drill),
      durationFormatted,
      totalSeconds: totalSecs,
      steps: metrics.steps,
      meters: metrics.meters,
      jumps: metrics.jumps,
      reps: metrics.reps,
      sets: drill?.sets,
      targetReps: drill?.reps,
      avgHeartRate: metrics.avgHeartRate,
      maxHeartRate: metrics.peakHeartRate,
      playerLoadAU: metrics.playerLoadAU,
      hrRecoveryDrop: metrics.hrRecoveryDrop,
      sprints: metrics.sprints ?? 0,
      accelerations: metrics.accelerations ?? 0,
      watchGap: this.state.watchGapInDrill || undefined,
    };
    const early = this.state.pendingWatchRecords.find((r) => r.index === drillIndex);
    if (early) {
      this.state.pendingWatchRecords = this.state.pendingWatchRecords.filter((r) => r !== early);
      return this.mergeWatchRecord(snapshot, early);
    }
    return snapshot;
  }

  /**
   * Replaces a drill's incomplete numbers with what the watch recorded. The watch was
   * on the athlete for the whole drill, so its numbers win; the phone's own count for a
   * drill with a gap can even be too high (work from the gap lands in whichever drill
   * the phone is on at reconnect).
   */
  private mergeWatchRecord(drill: CompletedDrillMetrics, rec: WatchDrillRecord): CompletedDrillMetrics {
    const watchSecs = Math.max(0, Math.round(rec.endSecs - rec.startSecs));
    const totalSeconds = watchSecs > 0 ? watchSecs : drill.totalSeconds;
    return {
      ...drill,
      totalSeconds,
      durationFormatted: `${Math.floor(totalSeconds / 60)}m ${totalSeconds % 60}s`,
      steps: rec.steps,
      meters: Math.round(rec.meters * 10) / 10,
      // Jumps come only from the watch (it checks each one is a real jump)
      jumps: rec.jumps,
      reps: rec.reps,
      playerLoadAU: Math.round(rec.load * 10) / 10,
      ...(typeof rec.accelerations === 'number' ? { accelerations: rec.accelerations } : {}),
      avgHeartRate: rec.avgHeartRate > 30 ? rec.avgHeartRate : drill.avgHeartRate,
      maxHeartRate: rec.maxHeartRate > 30 ? rec.maxHeartRate : drill.maxHeartRate,
      watchGap: false,
      recoveredFromWatch: true,
    };
  }

  /** Venue boundary changes (inside / near the edge / outside / auto-stopped). */
  /** Records how the session ended (the first reason given wins). */
  public setEndReason(reason: SessionEndReason) {
    if (!this.state.isActive || this.state.endReason) return;
    this.state.endReason = reason;
    this.schedulePersist();
  }

  /** Result of a wearer check (verified at start, waiting, or unverified for the coach). */
  public setVerifyStatus(
    status: 'verified' | 'checking' | 'unverified',
    reason: string | null,
    opts: { failed?: boolean } = {}
  ) {
    if (!this.state.isActive) return;
    const fails = this.state.verifyFails + (opts.failed ? 1 : 0);
    if (this.state.verifyStatus === status && this.state.verifyReason === reason && fails === this.state.verifyFails) return;
    this.state.verifyStatus = status;
    this.state.verifyReason = reason;
    this.state.verifyFails = fails;
    this.schedulePersist();
    this.notify();
  }

  /** The watch was taken off again; returns how many times this session. */
  public noteWatchRemoval(): number {
    if (!this.state.isActive) return 0;
    if (this.state.watchLockCounted) return this.state.watchRemovals;
    this.state.watchLockCounted = true;
    this.state.watchRemovals += 1;
    this.schedulePersist();
    this.notify();
    return this.state.watchRemovals;
  }

  /** Coach supervision state (pending: asked at `requestedAt`; approved / rejected by the coach). */
  public setSupervision(status: 'pending' | 'approved' | 'rejected', requestedAt?: string) {
    if (!this.state.isActive) return;
    const at = requestedAt ?? this.state.supervisionRequestedAt;
    if (this.state.supervision === status && this.state.supervisionRequestedAt === at) return;
    this.state.supervision = status;
    this.state.supervisionRequestedAt = at;
    this.schedulePersist();
    this.notify();
  }

  public setBoundaryStatus(status: BoundaryStatus, meters: number | null) {
    if (!this.state.isActive || this.state.boundaryStatus === status) return;
    this.state.boundaryStatus = status;
    this.state.boundaryMeters = meters;
    this.schedulePersist();
    this.notify();
  }

  /** Watch connection changes (out of range / back). */
  public setWatchConnected(connected: boolean) {
    if (!this.state.isActive) return;
    this.state.isWatchConnected = connected;
    if (!connected) this.state.watchGapInDrill = true;
    this.schedulePersist();
    this.notify();
  }

  /** Drills whose data is still on the watch (it was out of range during them). */
  public drillsAwaitingWatch(): number {
    const done = this.state.completedDrills.filter((d) => d.watchGap).length;
    // The current drill's record may already be here, waiting for the phone to close it
    const currentArrived = this.state.pendingWatchRecords.some(
      (r) => r.index === this.state.currentDrillIndex
    );
    return done + (this.state.watchGapInDrill && !currentArrived ? 1 : 0);
  }

  /**
   * The watch reports how many stored drills it still has. "No session running and none
   * left" means the phone has everything there is: stop waiting for the rest (the phone's
   * own numbers stand for drills the watch didn't record).
   */
  public applyWatchSyncStatus(status: { pending: number; active: boolean }) {
    if (!this.state.isActive || status.active || status.pending > 0) return;
    if (this.drillsAwaitingWatch() === 0) return;
    this.state.completedDrills = this.state.completedDrills.map((d) =>
      d.watchGap ? { ...d, watchGap: false } : d
    );
    this.state.watchGapInDrill = false;
    this.persistActiveState();
    this.notify();
  }

  /**
   * Merges a drill the watch recorded while out of range. Applied to the matching
   * completed drill, or kept until the phone closes that drill. Re-sent copies are
   * harmless: merging is by drill index.
   */
  public applyWatchDrillRecord(rec: WatchDrillRecord) {
    if (!this.state.isActive) return;
    if (this.state.watchSessionId && rec.sid !== this.state.watchSessionId) return;

    const idx = this.state.completedDrills.findIndex((d) => d.drillIndex === rec.index);
    if (idx >= 0) {
      const existing = this.state.completedDrills[idx];
      if (existing.recoveredFromWatch) return; // already merged
      const merged = this.mergeWatchRecord(existing, rec);
      this.state.completedDrills = this.state.completedDrills.map((d, i) => (i === idx ? merged : d));
    } else {
      this.state.pendingWatchRecords = [
        ...this.state.pendingWatchRecords.filter((r) => r.index !== rec.index),
        rec,
      ];
    }

    // Heart rate for the session summary
    this.hrStats.addSummary(rec.avgHeartRate, rec.maxHeartRate, Math.max(1, rec.endSecs - rec.startSecs));

    // The watch finished the session on its own: take its final totals
    if (rec.done && rec.totals) {
      const t = rec.totals;
      this.state.steps = Math.max(this.state.steps, t.steps);
      this.state.meters = Math.max(this.state.meters, t.meters);
      this.state.jumps = Math.max(this.state.jumps, t.jumps);
      this.state.reps = Math.max(this.state.reps, t.reps);
      this.state.playerLoadAU = Math.max(this.state.playerLoadAU, t.load);
      this.state.elapsedSeconds = Math.max(this.state.elapsedSeconds, t.secs);
    }

    this.state.lastUpdatedAt = new Date().toISOString();
    this.persistActiveState();
    this.notify();
  }

  /**
   * Starts tracking a training session.
   */
  public startTracking(
    session: DbSession | null,
    athleteId?: number,
    athleteName?: string,
    watchName?: string
  ) {
    if (this.state.isActive) {
      // Upgrade a placeholder live session to the real session without resetting metrics
      if (session && (!this.state.sessionId || this.state.sessionId === 'live_session')) {
        this.state.sessionId = session.id;
        this.state.sessionTitle = session.title;
        this.state.drills = session.drills || [];
        if (athleteId) this.state.athleteId = athleteId;
        if (athleteName) this.state.athleteName = athleteName;
        if (watchName) this.state.watchName = watchName;
        this.recalculateActiveDrillMetrics();
        this.persistActiveState();
        this.notify();
      }
      if (this.state.isPaused) {
        this.resumeTracking();
      }
      return;
    }

    this.beginFresh(session, athleteId, athleteName, watchName, null);
  }

  /**
   * Starts a brand-new run (the athlete started a session on the watch).
   * Anything left from an earlier run — e.g. a session stopped mid-way whose RPE
   * was never submitted — is saved without RPE and cleared first, so its clock
   * and totals can't leak into the new session.
   */
  public startNewSession(
    session: DbSession | null,
    athleteId?: number,
    athleteName?: string,
    watchName?: string,
    watchSessionId?: string
  ) {
    if (this.state.isActive) {
      if (this.state.elapsedSeconds > 0) {
        // stopTracking resets state synchronously before its async saves
        void this.stopTracking(null);
      } else {
        this.stopInterval();
        this.state = { ...DEFAULT_STATE };
      }
    }
    this.beginFresh(session, athleteId, athleteName, watchName, watchSessionId ?? null);
  }

  private beginFresh(
    session: DbSession | null,
    athleteId: number | undefined,
    athleteName: string | undefined,
    watchName: string | undefined,
    watchSessionId: string | null
  ) {
    const now = new Date().toISOString();
    const drills = session?.drills || [];

    this.drillBaselineSteps = 0;
    this.drillBaselineMeters = 0;
    this.drillBaselineJumps = 0;
    this.drillBaselineReps = 0;
    this.drillBaselineLoad = 0;
    this.drillBaselineSecs = 0;
    this.drillStartHr = 0;
    this.drillHrStats = new HrStats();
    this.drillBaselineSprints = 0;
    this.drillBaselineAccels = 0;
    this.movement = new MovementAnalyzer();
    this.hasWatchAccel = false;

    this.state = {
      ...DEFAULT_STATE,
      isActive: true,
      isPaused: false,
      sessionId: session?.id || 'live_session',
      sessionTitle: session?.title || 'Training Session',
      athleteId,
      athleteName,
      watchName: watchName || 'Wear OS Smartwatch',
      isWatchConnected: true,
      isWatchOnWrist: true,
      drills,
      currentDrillIndex: 0,
      currentDrillSeconds: 0,
      activeDrillMetrics: { ...DEFAULT_DRILL_METRICS },
      completedDrills: [],
      startedAt: now,
      lastUpdatedAt: now,
      heartRate: 0,
      steps: 0,
      meters: 0,
      jumps: 0,
      reps: 0,
      isMoving: false,
      watchSessionId,
    };

    this.recalculateActiveDrillMetrics();
    this.hrStats = new HrStats();
    this.hasWatchLoad = false;
    this.localDrillChangeAt = 0;
    this.lastWatchUpdateTimestamp = Date.now();
    this.startInterval();
    this.persistActiveState();
    this.notify();
  }

  public pauseTracking() {
    if (!this.state.isActive || this.state.isPaused) return;
    this.state.isPaused = true;
    this.stopInterval();
    this.persistActiveState();
    this.notify();
  }

  public resumeTracking() {
    if (!this.state.isActive || !this.state.isPaused) return;
    this.state.isPaused = false;
    this.startInterval();
    this.persistActiveState();
    this.notify();
  }

  public nextDrill() {
    if (!this.state.isActive) return;
    if (this.state.currentDrillIndex < this.state.drills.length - 1) {
      // Snapshot the finished drill
      const completed = this.snapshotDrill(this.state.currentDrillIndex);
      this.state.completedDrills = [
        ...this.state.completedDrills.filter((d) => d.drillIndex !== completed.drillIndex),
        completed,
      ];

      this.state.currentDrillIndex += 1;
      this.state.currentDrillSeconds = 0;
      this.localDrillChangeAt = Date.now();

      // Reset baseline for the newly active drill
      this.drillBaselineSteps = this.state.steps;
      this.drillBaselineMeters = this.state.meters;
      this.drillBaselineJumps = this.state.jumps;
      this.drillBaselineReps = this.state.reps;
      this.drillBaselineLoad = this.state.playerLoadAU;
      this.drillBaselineSecs = this.state.elapsedSeconds;
      this.drillStartHr = this.state.heartRate > 30 ? this.state.heartRate : 0;
      this.drillHrStats = new HrStats(this.state.heartRate);
      this.resetMovementBaselines();
      this.state.watchGapInDrill = !this.state.isWatchConnected;

      this.recalculateActiveDrillMetrics();
      this.persistActiveState();
      this.notify();
    }
  }

  public prevDrill() {
    if (!this.state.isActive) return;
    if (this.state.currentDrillIndex > 0) {
      this.state.currentDrillIndex -= 1;
      this.state.currentDrillSeconds = 0;
      this.localDrillChangeAt = Date.now();

      this.drillBaselineSteps = this.state.steps;
      this.drillBaselineMeters = this.state.meters;
      this.drillBaselineJumps = this.state.jumps;
      this.drillBaselineReps = this.state.reps;
      this.drillBaselineLoad = this.state.playerLoadAU;
      this.drillBaselineSecs = this.state.elapsedSeconds;
      this.drillStartHr = this.state.heartRate > 30 ? this.state.heartRate : 0;
      this.drillHrStats = new HrStats(this.state.heartRate);
      this.resetMovementBaselines();
      this.state.watchGapInDrill = !this.state.isWatchConnected;

      this.recalculateActiveDrillMetrics();
      this.persistActiveState();
      this.notify();
    }
  }

  /**
   * Updates state with physical sensor readings and clock sync from watch BLE telemetry packet.
   */
  public updateFromWatch(data: {
    secs?: number;
    steps?: number;
    meters?: number;
    jumps?: number;
    reps?: number;
    heartRate?: number;
    bpm?: number;
    moving?: boolean;
    paused?: boolean;
    drill?: number;
    onBody?: boolean;
    load?: number;
    speed?: number;
    cadence?: number;
    profile?: SensorProfile;
    locked?: boolean;
    lockWhy?: 'off_wrist' | 'check';
    blips?: number;
    hrAnomalies?: number;
    jumpsRejected?: number;
    accBursts?: number;
    burstSpeed?: number;
    pitch?: number;
    roll?: number;
    orientationSecs?: [number, number, number, number];
  }) {
    if (!this.state.isActive) return;

    this.lastWatchUpdateTimestamp = Date.now();

    if (data.locked !== undefined) {
      this.state.watchLocked = data.locked;
      this.state.watchLockWhy = data.locked ? data.lockWhy ?? 'check' : null;
      if (!data.locked) this.state.watchLockCounted = false; // the next removal counts again
    }
    if (typeof data.blips === 'number' && data.blips > this.state.watchBlips) {
      this.state.watchBlips = data.blips;
    }
    if (typeof data.hrAnomalies === 'number' && data.hrAnomalies > this.state.watchHrAnomalies) {
      this.state.watchHrAnomalies = data.hrAnomalies;
    }
    if (typeof data.jumpsRejected === 'number' && data.jumpsRejected > this.state.watchJumpsRejected) {
      this.state.watchJumpsRejected = data.jumpsRejected;
    }

    const incomingHr =
      typeof data.heartRate === 'number' && !isNaN(data.heartRate)
        ? data.heartRate
        : typeof data.bpm === 'number' && !isNaN(data.bpm)
        ? data.bpm
        : undefined;

    // Sync on-body wrist contact state:
    // If incoming heart rate > 30, that is incontrovertible physical proof of skin contact!
    // Active walking/running steps also confirm the watch is worn.
    if (incomingHr !== undefined && incomingHr > 30) {
      this.state.isWatchOnWrist = true;
    } else if (typeof data.steps === 'number' && data.steps > this.state.steps && data.moving) {
      this.state.isWatchOnWrist = true;
    } else if (data.onBody !== undefined) {
      this.state.isWatchOnWrist = data.onBody;
    } else if (incomingHr !== undefined) {
      this.state.isWatchOnWrist = incomingHr > 30;
    }

    // Drill sync
    const watchCaughtUp = Date.now() - this.localDrillChangeAt > 3000;
    if (watchCaughtUp && data.drill !== undefined && data.drill !== this.state.currentDrillIndex) {
      if (data.drill < this.state.drills.length) {
        const completed = this.snapshotDrill(this.state.currentDrillIndex);
        this.state.completedDrills = [
          ...this.state.completedDrills.filter((d) => d.drillIndex !== completed.drillIndex),
          completed,
        ];

        this.state.currentDrillIndex = data.drill;
        this.state.currentDrillSeconds = 0;
        this.drillBaselineSteps = this.state.steps;
        this.drillBaselineMeters = this.state.meters;
        this.drillBaselineJumps = this.state.jumps;
        this.drillBaselineReps = this.state.reps;
        this.drillBaselineLoad = this.state.playerLoadAU;
        this.drillBaselineSecs = typeof data.secs === 'number' ? data.secs : this.state.elapsedSeconds;
        this.drillStartHr = this.state.heartRate > 30 ? this.state.heartRate : 0;
        this.drillHrStats = new HrStats(this.state.heartRate);
      this.resetMovementBaselines();
      this.state.watchGapInDrill = !this.state.isWatchConnected;
      }
    }

    // Authoritative clock sync from watch:
    // If the watch broadcasts secs, slave elapsedSeconds & currentDrillSeconds directly to it!
    if (typeof data.secs === 'number' && !isNaN(data.secs)) {
      this.state.elapsedSeconds = data.secs;
      this.state.currentDrillSeconds = Math.max(0, data.secs - this.drillBaselineSecs);
    }

    // When watch is NOT worn on the wrist (holding strap, resting on table, or no skin contact):
    // 1. Force isMoving = false
    // 2. Clear heart rate (0 BPM)
    // 3. Reject/freeze step and meter accumulation so fake/rogue steps cannot run!
    if (!this.state.isWatchOnWrist) {
      this.state.isMoving = false;
      this.state.heartRate = 0;
    } else {
      if (typeof incomingHr === 'number' && incomingHr > 30) {
        this.state.heartRate = incomingHr;
        this.hrStats.add(incomingHr);
        this.drillHrStats.add(incomingHr);
      }
      if (typeof data.steps === 'number' && !isNaN(data.steps)) {
        this.state.steps = data.steps;
      }
      if (typeof data.meters === 'number' && !isNaN(data.meters)) {
        this.state.meters = data.meters;
      }
      if (typeof data.jumps === 'number' && !isNaN(data.jumps)) {
        this.state.jumps = data.jumps;
      }
      if (typeof data.reps === 'number' && !isNaN(data.reps)) {
        this.state.reps = data.reps;
      }
      if (data.moving !== undefined) {
        this.state.isMoving = data.moving;
      }
      if (typeof data.load === 'number') {
        this.hasWatchLoad = true;
        this.state.playerLoadAU = Math.round(data.load * 10) / 10;
      }
      if (typeof data.speed === 'number') {
        this.state.speedKmh = data.speed;
        if (!this.state.isPaused && !this.state.watchLocked) {
          // The 3-s burst speed (newer watch builds) catches sprints the 10-s average hides
          this.movement.add(typeof data.burstSpeed === 'number' ? data.burstSpeed : data.speed);
          const c = this.movement.counts;
          this.state.sprints = c.sprints;
          if (!this.hasWatchAccel) this.state.accelerations = c.accelerations;
          this.state.maxSpeedKmh = c.maxSpeedKmh;
          this.state.highSpeedSeconds = Math.round(c.highSpeedSeconds);
        }
      }
      // Accelerometer-detected explosive starts from the watch replace the speed-based count
      if (typeof data.accBursts === 'number') {
        this.hasWatchAccel = true;
        this.state.accelerations = Math.max(this.state.accelerations, data.accBursts);
      }
      if (typeof data.cadence === 'number') this.state.cadenceSpm = data.cadence;
    }
    if (data.profile) this.state.watchSensorProfile = data.profile;
    if (typeof data.pitch === 'number') this.state.wristPitch = data.pitch;
    if (typeof data.roll === 'number') this.state.wristRoll = data.roll;
    if (data.orientationSecs) {
      const [vertical, faceUp, faceDown, side] = data.orientationSecs;
      this.state.orientationSecs = { vertical, faceUp, faceDown, side };
    }

    if (!this.hasWatchLoad) this.state.playerLoadAU = this.estimateLoad();
    this.state.caloriesBurned = Math.round(this.state.steps * 0.052);

    this.recalculateActiveDrillMetrics();
    this.state.isWatchConnected = true;
    this.state.lastUpdatedAt = new Date().toISOString();
    this.schedulePersist();
    this.notify();
  }

  /**
   * Stops tracking and saves completed session summary with drill-by-drill breakdown.
   */
  public async stopTracking(rpe?: number | null): Promise<CompletedSessionMetrics> {
    this.stopInterval();

    // Wearer verification for the coach. Ending while a check is still open (e.g. the
    // athlete took the watch off after the last drill) is not suspicious by itself: the
    // watch counted nothing while locked. Only failed attempts during that check flag it.
    const verify = {
      verifyStatus:
        this.state.verifyStatus === 'checking'
          ? this.state.verifyReason === 'face_mismatch' || this.state.verifyReason === 'phone_far'
            ? ('unverified' as const)
            : ('verified' as const)
          : this.state.verifyStatus,
      verifyReason: this.state.verifyReason,
      verifyFails: this.state.verifyFails,
    };

    // Snapshot the last active drill if applicable
    if (this.state.drills.length > 0) {
      const finalDrill = this.snapshotDrill(this.state.currentDrillIndex);
      this.state.completedDrills = [
        ...this.state.completedDrills.filter((d) => d.drillIndex !== finalDrill.drillIndex),
        finalDrill,
      ];
    }

    // Drills only the watch reached (it ran the plan while out of range)
    for (const rec of this.state.pendingWatchRecords) {
      if (this.state.completedDrills.some((d) => d.drillIndex === rec.index)) continue;
      const drill = this.state.drills[rec.index] ?? null;
      const empty: CompletedDrillMetrics = {
        drillIndex: rec.index,
        drillId: drill?.id || `drill-${rec.index}`,
        drillName: drill?.name || rec.name,
        category: drill?.category || 'Running',
        targetMetrics: getDrillTargetMetrics(drill),
        durationFormatted: '0m 0s',
        totalSeconds: 0,
        steps: 0,
        meters: 0,
        jumps: 0,
        reps: 0,
        sets: drill?.sets,
        targetReps: drill?.reps,
        avgHeartRate: 0,
        maxHeartRate: 0,
        playerLoadAU: 0,
        hrRecoveryDrop: 0,
      };
      this.state.completedDrills = [...this.state.completedDrills, this.mergeWatchRecord(empty, rec)];
    }
    this.state.pendingWatchRecords = [];
    this.state.completedDrills = [...this.state.completedDrills].sort((a, b) => a.drillIndex - b.drillIndex);

    const currentHr = this.state.heartRate > 30 ? this.state.heartRate : 0;
    const avgHeartRate = this.hrStats.hasReadings ? this.hrStats.average : currentHr;
    const maxHeartRate = this.hrStats.hasReadings ? this.hrStats.peak : currentHr;

    const minutes = Math.floor(this.state.elapsedSeconds / 60);
    const seconds = this.state.elapsedSeconds % 60;
    const durationFormatted =
      minutes >= 60
        ? `${Math.floor(minutes / 60)}h ${minutes % 60}m`
        : `${minutes}m ${seconds}s`;

    const summary: CompletedSessionMetrics = {
      sessionId: this.state.sessionId,
      sessionTitle: this.state.sessionTitle,
      date: new Date().toLocaleDateString('en-US', {
        month: 'short',
        day: 'numeric',
      }),
      durationFormatted,
      totalSeconds: this.state.elapsedSeconds,
      steps: this.state.steps,
      meters: this.state.meters,
      jumps: this.state.jumps,
      reps: this.state.reps,
      avgHeartRate,
      maxHeartRate,
      // Session Load is RPE × minutes only. Without an RPE there is no Session Load,
      // so save 0 rather than the sensor estimate (a different unit) — otherwise it
      // would be summed into the acute/chronic loads and skew the ACWR.
      playerLoadAU:
        rpe != null ? computeSessionLoadAU(rpe, this.state.elapsedSeconds / 60) : 0,
      sessionRpe: rpe ?? null,
      sensorLoadAU: this.state.playerLoadAU,
      caloriesBurned: this.state.caloriesBurned,
      watchName: this.state.watchName,
      completedAt: new Date().toISOString(),
      drillBreakdown: [...this.state.completedDrills],
      sprints: this.state.sprints,
      accelerations: this.state.accelerations,
      maxSpeedKmh: this.state.maxSpeedKmh,
      highSpeedSeconds: this.state.highSpeedSeconds,
      orientationSecs: this.state.orientationSecs,
      endReason:
        this.state.endReason ??
        (this.state.drills.length > 0 && this.state.completedDrills.length >= this.state.drills.length
          ? 'completed'
          : 'ended_early'),
    };

    // Reset before any await so a new session can start immediately
    // without this run's saves overwriting it
    const athleteId = this.state.athleteId;
    const totalDrills = this.state.drills.length;
    this.state = { ...DEFAULT_STATE };
    this.hrStats = new HrStats();
    this.drillHrStats = new HrStats();
    this.hasWatchLoad = false;
    this.hasWatchAccel = false;
    this.movement = new MovementAnalyzer();
    this.notify();

    // Save to completed sessions history
    try {
      const raw = await AsyncStorage.getItem(STORAGE_COMPLETED_SESSIONS);
      const existing: CompletedSessionMetrics[] = raw ? JSON.parse(raw) : [];
      existing.unshift(summary);
      await AsyncStorage.setItem(
        STORAGE_COMPLETED_SESSIONS,
        JSON.stringify(existing.slice(0, 30))
      );
    } catch (err) {
      console.warn('[trackingService] Failed to save completed session:', err);
    }

    // This athlete is done with the session: never offer it again (works offline)
    await markSessionFinished(summary.sessionId, athleteId).catch(() => undefined);

    // Save to database (including Player Load AU), then the final progress. Not awaited:
    // the result is kept on the phone first and history shows it straight away, so the
    // summary screen doesn't wait for a slow connection
    void this.uploadFinishedSession(summary, athleteId, totalDrills, verify);

    // Clears the stored run, or stores the new one if a session already started
    await this.persistActiveState();

    return summary;
  }

  private async uploadFinishedSession(
    summary: CompletedSessionMetrics,
    athleteId: number | null | undefined,
    totalDrills: number,
    verify: Pick<SessionProgress, 'verifyStatus' | 'verifyReason' | 'verifyFails'>
  ): Promise<void> {
    try {
      await saveCompletedSessionMetrics(summary, athleteId ?? undefined);
    } catch (err) {
      console.warn('[trackingService] Failed to save session metrics to DB:', err);
    }

    // Final progress: shows the coach "Synced" once it reaches the server
    // (queued with the metrics while offline)
    if (/^\d+$/.test(String(summary.sessionId)) && athleteId) {
      recordSessionProgress({
        sessionId: Number(summary.sessionId),
        athleteId,
        status: 'completed',
        drillsCompleted: summary.drillBreakdown.length,
        totalDrills: Math.max(totalDrills, summary.drillBreakdown.length),
        currentDrill: null,
        elapsedSeconds: summary.totalSeconds,
        playerLoadAU: summary.playerLoadAU,
        drillBreakdown: summary.drillBreakdown,
        recordedAt: summary.completedAt,
        verifyStatus: verify.verifyStatus,
        verifyReason: verify.verifyReason,
        verifyFails: verify.verifyFails,
      }).catch(() => undefined);
    }
  }

  private startInterval() {
    this.stopInterval();
    this.timer = setInterval(() => {
      this.tick();
    }, 1000);
  }

  private stopInterval() {
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
  }

  private tick() {
    if (!this.state.isActive || this.state.isPaused) return;

    // If watch is actively broadcasting live telemetry, watch data.secs is the master clock.
    // Only tick locally as a fallback if watch has stopped streaming for > 2000ms.
    const isWatchStreamingClock = Date.now() - this.lastWatchUpdateTimestamp < 2000;
    if (!isWatchStreamingClock) {
      this.state.elapsedSeconds += 1;
      this.state.currentDrillSeconds += 1;
      this.recalculateActiveDrillMetrics();
      this.notify();
    }
  }
}

export const trackingService = new TrackingService();
