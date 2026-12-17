import AsyncStorage from '@react-native-async-storage/async-storage';
import {
  BoundaryStatus,
  DbSession,
  SessionDrill,
  markSessionFinished,
  getCurrentAthleteRecord,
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
import { cancelSessionReminders } from './sessionReminders';
import { notifySessionEnded } from './sessionNotifications';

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
  watchFinishedAt?: number;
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

  /** Paused for the rest between drills (session time still runs, drill time doesn't) */
  isResting: boolean;
  /** The watch finished the session on its own (its last drill record says so) */
  watchFinished: boolean;
  /** When elapsedSeconds / currentDrillSeconds were last brought up to date (ms since epoch) */
  clockAt: number;

  // Session-wide cumulative telemetry
  /** Session time: real time since the start, minus the athlete's own pauses (rests count) */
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
  watchRepsRejected: number;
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
  /** Sets finished in the current drill (drills with a sets × reps target) */
  setsDone: number;
  /** "Set done" taps in the current drill (drills whose sets the watch can't count) */
  setTaps: number;
  /** The watch says its heart-rate sensor isn't running (permission not granted on the watch) */
  watchHrSensorOff: boolean;
  /** The drill's count (reps / jumps) when the current set started; -1 = take it at the next check */
  setBase: number;
  /**
   * Reps done past the last set's target when it closed: they count toward the next set
   * (a fast athlete's count can pass the target before the set is seen to close).
   */
  setCarry?: number;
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
  /** Who ran it, and the watch's id for the run: drills the watch sends late are added to it */
  athleteId?: number;
  watchSessionId?: string | null;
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
const STORAGE_LAST_HANDOVER = '@smartathlete_last_handover_v1';
const STORAGE_ARMED_RUN = '@smartathlete_armed_run_v1';

/**
 * A session handed to the watch: the athlete starts it from the wrist and the phone stays
 * on the bench. The phone's side of the run starts when the watch reports it running.
 */
export interface ArmedRun {
  sid: string;
  session: DbSession | null;
  title: string;
  drills: SessionDrill[];
  totalDurationMinutes: number;
  athleteId?: number;
  athleteName?: string;
  watchName?: string;
  /** When the hand-over lapses (the session's end, epoch ms) */
  endsAt: number;
  /** When it was handed over (epoch ms) */
  armedAt?: number;
  /** When it was last written to the watch (epoch ms; unset while it waits in the outbox) */
  deliveredAt?: number;
}

// ─── Session clock ────────────────────────────────────────────
// Both clocks follow real time (Date.now), not a +1 per interval tick: a JS interval stops
// while the phone sleeps or the app is in the background, and copying the watch's count
// made the time jump back and forth whenever the two disagreed (pilot 2026-11-26).
/** The watch's clock is followed when it is this many seconds ahead */
const CLOCK_RESYNC_S = 2;
/** ...or this many packets in a row put it that far behind (a single stale packet doesn't) */
const CLOCK_BEHIND_PACKETS = 3;
/** A longer gap than this between clock updates isn't counted (device clock changed) */
const MAX_CLOCK_GAP_MS = 6 * 60 * 60 * 1000;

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
  isResting: false,
  watchFinished: false,
  setsDone: 0,
  setBase: 0,
  setCarry: 0,
  setTaps: 0,
  watchHrSensorOff: false,
  clockAt: 0,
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
  watchRepsRejected: 0,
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
  // Session clock (see "Session clock" above)
  private elapsedMs = 0;
  private drillMs = 0;
  private lastClockAt = 0;
  private watchBehindPackets = 0;
  private drillBehindPackets = 0;
  private persistTimeout: any = null;

  // Regime delta tracking baselines
  private drillBaselineSteps: number = 0;
  private drillBaselineMeters: number = 0;
  private drillBaselineJumps: number = 0;
  private drillBaselineReps: number = 0;
  private drillBaselineLoad: number = 0;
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

  // ─── Hand-over to the watch ───
  private armed: ArmedRun | null = null;
  private armedLoaded: Promise<void> | null = null;

  private loadArmed(): Promise<void> {
    if (!this.armedLoaded) {
      this.armedLoaded = AsyncStorage.getItem(STORAGE_ARMED_RUN)
        .then((raw) => {
          if (raw && !this.armed) this.armed = JSON.parse(raw);
        })
        .catch(() => undefined);
    }
    return this.armedLoaded;
  }

  /** The session waiting to be started from the watch (null when none, or it lapsed). */
  public async getArmedRun(): Promise<ArmedRun | null> {
    await this.loadArmed();
    if (this.armed && this.armed.endsAt > 0 && Date.now() > this.armed.endsAt) await this.clearArmedRun();
    return this.armed;
  }

  /** Same as getArmedRun, without waiting for storage (may miss one saved before a restart). */
  public peekArmedRun(): ArmedRun | null {
    return this.armed;
  }

  public async armForWatch(run: ArmedRun): Promise<void> {
    this.armed = { ...run, armedAt: run.armedAt ?? Date.now() };
    this.handOverDropped = false;
    // Keep the session mapping for delayed records even after its start permission expires.
    await AsyncStorage.multiSet([
      [STORAGE_ARMED_RUN, JSON.stringify(this.armed)],
      [STORAGE_LAST_HANDOVER, JSON.stringify(this.armed)],
    ]);
    this.armedListeners.forEach((l) => l());
  }

  public async clearArmedRun(): Promise<void> {
    this.armed = null;
    await AsyncStorage.removeItem(STORAGE_ARMED_RUN).catch(() => undefined);
    this.armedListeners.forEach((l) => l());
  }

  // The watch dropped the session handed to it (taken off the wrist, or its time ran out):
  // handing it over again needs a new face check
  private handOverDropped = false;
  private armedListeners = new Set<() => void>();

  public wasHandOverDropped(): boolean {
    return this.handOverDropped;
  }

  /** Called when the hand-over is given, taken back or dropped by the watch. */
  public subscribeArmed(listener: () => void): () => void {
    this.armedListeners.add(listener);
    return () => {
      this.armedListeners.delete(listener);
    };
  }

  /**
   * The watch's status says which session it holds to start from the wrist (`armedSid`).
   * If it no longer holds the one this phone handed it, the phone drops its copy too. A short
   * grace lets a hand-over still on its way arrive first.
   */
  public async noteWatchArmed(armedSid: string | null): Promise<boolean> {
    const run = await this.getArmedRun();
    if (!run || armedSid === run.sid || this.state.isActive) return false;
    // Counted from when it actually reached the watch: a hand-over queued while the watch was
    // away (check-in) is older than the grace by the time the watch connects, and the watch's
    // first status (sent before the queued hand-over is written) said it held nothing. The
    // phone then dropped its copy while the watch still got the session, and a run started
    // from the wrist was never followed (QA 2026-12-03).
    if (Date.now() - Math.max(run.armedAt ?? 0, run.deliveredAt ?? 0) < 20_000) return false;
    this.handOverDropped = true;
    await this.clearArmedRun();
    return true;
  }

  /** The hand-over `sid` was just written to the watch (starts noteWatchArmed's grace). */
  public noteArmDelivered(sid: string): void {
    if (this.armed?.sid !== sid) return;
    this.armed = { ...this.armed, deliveredAt: Date.now() };
    AsyncStorage.setItem(STORAGE_ARMED_RUN, JSON.stringify(this.armed)).catch(() => undefined);
  }

  /**
   * The watch reports it is running session `sid`. If that's the session handed to it, the
   * phone starts its side of the run (times follow the watch's). Returns true if it did.
   */
  public async startFromWatch(sid: string | null | undefined): Promise<boolean> {
    if (!sid) return false;
    await this.restored.catch(() => undefined);
    const run = await this.getArmedRun();
    if (!run || run.sid !== sid) return false;
    if (this.state.isActive && this.state.watchSessionId === sid) return false; // already started
    await this.clearArmedRun();
    this.startNewSession(
      (run.session as any) ?? ({
        id: 'live_session',
        title: run.title,
        drills: run.drills,
        totalDurationMinutes: run.totalDurationMinutes,
      } as any),
      run.athleteId,
      run.athleteName,
      run.watchName,
      sid
    );
    // The phone verified the athlete's face before handing the session over
    this.setVerifyStatus('verified', null);
    return true;
  }

  constructor() {
    this.restored = this.restoreFromStorage();
    // A session handed to the watch before the app closed (for peekArmedRun)
    this.loadArmed();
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
          // Carry on from the saved time: the time the app was closed counts too (the
          // watch kept the session going), unless the athlete had paused it
          this.elapsedMs = (this.state.elapsedSeconds || 0) * 1000;
          this.drillMs = (this.state.currentDrillSeconds || 0) * 1000;
          this.lastClockAt = this.state.clockAt || Date.now();
          this.advanceClock();
          this.startInterval();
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
      return true;
    } catch (err) {
      console.warn('[trackingService] Error persisting active state:', err);
      return false;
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

  /** Milliseconds since the phone itself moved to another drill (Infinity if it hasn't). */
  public msSinceLocalDrillChange(): number {
    return this.localDrillChangeAt > 0 ? Date.now() - this.localDrillChangeAt : Infinity;
  }

  /** Venue boundary changes (inside / near the edge / outside / auto-stopped). */
  /** Records how the session ended (the first reason given wins). */
  public setEndReason(reason: SessionEndReason) {
    if (!this.state.isActive || this.state.endReason) return;
    this.state.endReason = reason;
    this.schedulePersist();
    // Lets progressSync tell the coach at once (status "completed")
    this.notify();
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
  private applyWatchDrillRecord(rec: WatchDrillRecord): boolean {
    if (!this.state.isActive) return false;
    if (rec.sid !== this.state.watchSessionId) return false;
    this.state.watchRepsRejected = Math.max(this.state.watchRepsRejected, rec.repsRejected ?? 0);
    this.state.watchJumpsRejected = Math.max(this.state.watchJumpsRejected, rec.jumpsRejected ?? 0);
    if (this.state.pendingWatchRecords.some((r) => r.index === rec.index && r.done === rec.done)) return true;

    const idx = this.state.completedDrills.findIndex((d) => d.drillIndex === rec.index);
    if (idx >= 0) {
      const existing = this.state.completedDrills[idx];
      if (existing.recoveredFromWatch) return true; // already merged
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

    // The watch finished the session on its own: the phone ends it too (live-tracking shows
    // the effort rating), even if it never saw the "completed" packet (out of range)
    if (rec.done) {
      // Notified from here too: the live screen may not be open (phone on the bench, app in
      // the background), and that was the only place that said the session was over
      if (!this.state.watchFinished) {
        notifySessionEnded(
          'Session complete 🏁',
          `${this.state.sessionTitle} is finished. Open SmartLit and rate how hard it was to save your session.`,
          this.runKey()
        ).catch(() => undefined);
      }
      this.state.watchFinished = true;
      if (rec.finishedAt && rec.finishedAt <= Date.now() + 60000) this.state.watchFinishedAt = rec.finishedAt;
      this.state.isPaused = true;
      this.state.isResting = false;
      if (!this.state.endReason) this.state.endReason = 'completed';
    }
    // ...and take its final totals
    if (rec.done && rec.totals) {
      const t = rec.totals;
      this.state.steps = Math.max(this.state.steps, t.steps);
      this.state.meters = Math.max(this.state.meters, t.meters);
      this.state.jumps = Math.max(this.state.jumps, t.jumps);
      this.state.reps = Math.max(this.state.reps, t.reps);
      this.state.playerLoadAU = Math.max(this.state.playerLoadAU, t.load);
      if (t.secs > this.state.elapsedSeconds) {
        this.elapsedMs = t.secs * 1000;
        this.state.elapsedSeconds = t.secs;
      }
    }

    this.state.lastUpdatedAt = new Date().toISOString();
    this.notify();
    return true;
  }

  /**
   * A drill the watch stored while out of range, arriving when it isn't part of the running
   * session: usually the session was already saved (ended on the phone, then the watch came
   * back in range). It is added to that saved session, which is uploaded again. Before, such
   * a drill was confirmed to the watch and dropped, so it never showed up anywhere.
   * Resolves true once the watch may delete its copy.
   */
  public async applyLateWatchDrillRecord(rec: WatchDrillRecord): Promise<boolean> {
    await this.restored.catch(() => undefined);
    // A session started on the watch while the phone was away: start the phone's side now
    if (!this.state.isActive && !rec.done && this.peekArmedRun()?.sid === rec.sid) {
      await this.startFromWatch(rec.sid);
    }
    if (this.applyWatchDrillRecord(rec)) return this.persistActiveState();
    try {
      const raw = await AsyncStorage.getItem(STORAGE_COMPLETED_SESSIONS);
      const list: CompletedSessionMetrics[] = raw ? JSON.parse(raw) : [];
      const i = list.findIndex((s) => s.watchSessionId && s.watchSessionId === rec.sid);
      if (i < 0) {
        // A watch-only run can arrive after the scheduled end, when the handover
        // has already expired. Only a matching final record can restore it for rating.
        if (this.state.isActive || !rec.done || !rec.totals) return false;
        const saved = await AsyncStorage.getItem(STORAGE_LAST_HANDOVER);
        const run: ArmedRun | null = saved ? JSON.parse(saved) : this.peekArmedRun();
        if (!run?.session || run.sid !== rec.sid || !run.athleteId) return false;
        const athlete = await getCurrentAthleteRecord();
        if (this.state.isActive || athlete?.id !== run.athleteId) return false;
        this.beginFresh(run.session, run.athleteId, run.athleteName, run.watchName, run.sid);
        if (!this.applyWatchDrillRecord(rec)) return false;
        if (this.armed?.sid === run.sid) await this.clearArmedRun();
        return this.persistActiveState();
      }
      const before = list[i];
      const updated = this.mergeLateRecord(before, rec);
      if (updated === before) return true; // already saved and queued
      // Queue first. A failed write leaves the old history entry eligible for retry.
      await saveCompletedSessionMetrics(updated, updated.athleteId);
      const history: CompletedSessionMetrics[] = JSON.parse(
        (await AsyncStorage.getItem(STORAGE_COMPLETED_SESSIONS)) || '[]'
      );
      const position = history.findIndex((entry) => entry.watchSessionId === rec.sid);
      if (position < 0) return false;
      history[position] = updated;
      await AsyncStorage.setItem(STORAGE_COMPLETED_SESSIONS, JSON.stringify(history));
      if (/^\d+$/.test(String(updated.sessionId)) && updated.athleteId) {
        recordSessionProgress({
          sessionId: Number(updated.sessionId),
          athleteId: updated.athleteId,
          status: 'completed',
          drillsCompleted: updated.drillBreakdown.length,
          totalDrills: updated.drillBreakdown.length,
          currentDrill: null,
          elapsedSeconds: updated.totalSeconds,
          playerLoadAU: updated.playerLoadAU,
          drillBreakdown: updated.drillBreakdown,
          recordedAt: new Date().toISOString(),
        }).catch(() => undefined);
      }
      console.log('[trackingService] Late watch drill added to saved session', rec.sid, rec.index);
      return true;
    } catch (err) {
      // Storage failed: keep the watch's copy so it is sent again
      console.warn('[trackingService] Could not add late watch drill:', err);
      return false;
    }
  }

  /** A saved session with a late watch drill merged in (the same object when nothing changed). */
  private mergeLateRecord(summary: CompletedSessionMetrics, rec: WatchDrillRecord): CompletedSessionMetrics {
    const drills = [...(summary.drillBreakdown || [])];
    const idx = drills.findIndex((d) => d.drillIndex === rec.index);
    if (idx >= 0 && drills[idx].recoveredFromWatch) return summary;
    const base: CompletedDrillMetrics =
      idx >= 0
        ? drills[idx]
        : {
            drillIndex: rec.index,
            drillId: `drill-${rec.index}`,
            drillName: rec.name,
            category: 'Running',
            targetMetrics: getDrillTargetMetrics(null),
            durationFormatted: '0m 0s',
            totalSeconds: 0,
            steps: 0,
            meters: 0,
            jumps: 0,
            reps: 0,
            avgHeartRate: 0,
            maxHeartRate: 0,
            playerLoadAU: 0,
            hrRecoveryDrop: 0,
          };
    const merged = this.mergeWatchRecord(base, rec);
    if (idx >= 0) drills[idx] = merged;
    else drills.push(merged);
    drills.sort((a, b) => a.drillIndex - b.drillIndex);

    const sum = (k: 'steps' | 'meters' | 'jumps' | 'reps') => drills.reduce((t, d) => t + (Number(d[k]) || 0), 0);
    const t = rec.done ? rec.totals : undefined;
    const totalSeconds = Math.max(summary.totalSeconds, t?.secs ?? 0);
    const minutes = Math.floor(totalSeconds / 60);
    const out: CompletedSessionMetrics = {
      ...summary,
      drillBreakdown: drills,
      steps: Math.max(summary.steps, sum('steps'), t?.steps ?? 0),
      meters: Math.max(summary.meters, Math.round(sum('meters') * 10) / 10, t?.meters ?? 0),
      jumps: Math.max(summary.jumps, sum('jumps'), t?.jumps ?? 0),
      reps: Math.max(summary.reps ?? 0, sum('reps'), t?.reps ?? 0),
      maxHeartRate: Math.max(summary.maxHeartRate, rec.maxHeartRate > 30 ? rec.maxHeartRate : 0),
      avgHeartRate: summary.avgHeartRate > 30 ? summary.avgHeartRate : rec.avgHeartRate,
      sensorLoadAU: Math.max(summary.sensorLoadAU ?? 0, t?.load ?? 0),
      totalSeconds,
      durationFormatted:
        minutes >= 60 ? `${Math.floor(minutes / 60)}h ${minutes % 60}m` : `${minutes}m ${totalSeconds % 60}s`,
    };
    if (summary.sessionRpe != null) out.playerLoadAU = computeSessionLoadAU(summary.sessionRpe, totalSeconds / 60);
    if (out.endReason === 'ended_early' && rec.done) out.endReason = 'completed';
    return out;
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
    // Started (from the phone or the watch): no "start your session" reminders for it any
    // more. Before, only the Start sheet cancelled them, so a session started from the
    // watch still got "You haven't started yet"
    if (session?.id != null && /^\d+$/.test(String(session.id))) {
      cancelSessionReminders(session.id).catch(() => undefined);
    }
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

    this.elapsedMs = 0;
    this.drillMs = 0;
    this.lastClockAt = Date.now();
    this.state.clockAt = this.lastClockAt;
    this.watchBehindPackets = 0;
    this.drillBehindPackets = 0;
    this.recalculateActiveDrillMetrics();
    this.hrStats = new HrStats();
    this.hasWatchLoad = false;
    this.localDrillChangeAt = 0;
    this.lastWatchUpdateTimestamp = Date.now();
    this.startInterval();
    this.persistActiveState();
    this.notify();
  }

  /**
   * Pauses tracking. `rest`: the rest between drills, which still counts as session time
   * (drill time stops either way). A plain pause during a rest (e.g. the session ended)
   * stops the session time too.
   */
  public pauseTracking(opts: { rest?: boolean } = {}) {
    if (!this.state.isActive) return;
    const rest = !!opts.rest;
    if (this.state.isPaused && this.state.isResting === rest) return;
    this.advanceClock();
    this.state.isPaused = true;
    this.state.isResting = rest;
    this.persistActiveState();
    this.notify();
  }

  public resumeTracking() {
    if (!this.state.isActive || !this.state.isPaused) return;
    this.advanceClock();
    this.state.isPaused = false;
    this.state.isResting = false;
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

      this.advanceClock();
      this.state.currentDrillIndex += 1;
      this.resetDrillClock(0);
      this.localDrillChangeAt = Date.now();

      // Reset baseline for the newly active drill
      this.drillBaselineSteps = this.state.steps;
      this.drillBaselineMeters = this.state.meters;
      this.drillBaselineJumps = this.state.jumps;
      this.drillBaselineReps = this.state.reps;
      this.drillBaselineLoad = this.state.playerLoadAU;
      this.drillStartHr = this.state.heartRate > 30 ? this.state.heartRate : 0;
      this.drillHrStats = new HrStats(this.state.heartRate);
      this.resetMovementBaselines();
      this.state.watchGapInDrill = !this.state.isWatchConnected;

      this.state.setsDone = 0;
      this.state.setBase = 0;
      this.state.setCarry = 0;
      this.state.setTaps = 0;
      this.recalculateActiveDrillMetrics();
      this.persistActiveState();
      this.notify();
    }
  }

  public prevDrill() {
    if (!this.state.isActive) return;
    if (this.state.currentDrillIndex > 0) {
      this.advanceClock();
      this.state.currentDrillIndex -= 1;
      this.resetDrillClock(0);
      this.localDrillChangeAt = Date.now();

      this.drillBaselineSteps = this.state.steps;
      this.drillBaselineMeters = this.state.meters;
      this.drillBaselineJumps = this.state.jumps;
      this.drillBaselineReps = this.state.reps;
      this.drillBaselineLoad = this.state.playerLoadAU;
      this.drillStartHr = this.state.heartRate > 30 ? this.state.heartRate : 0;
      this.drillHrStats = new HrStats(this.state.heartRate);
      this.resetMovementBaselines();
      this.state.watchGapInDrill = !this.state.isWatchConnected;
      this.state.setsDone = 0;
      this.state.setBase = 0;
      this.state.setCarry = 0;
      this.state.setTaps = 0;

      this.recalculateActiveDrillMetrics();
      this.persistActiveState();
      this.notify();
    }
  }

  /** Identifies the running session (for showing its "complete" notification once). */
  public runKey(): string {
    return this.state.watchSessionId || this.state.startedAt || String(this.state.sessionId);
  }

  /**
   * A set of the current drill is finished at exactly `repsPerSet`. Reps already past that
   * (`count` went over the target before the set was seen to close: two fast reps in one
   * watch update, QA 2026-12-01) belong to the next set, not this one.
   */
  public completeSet(count: number, repsPerSet = 0) {
    if (!this.state.isActive) return;
    this.state.setsDone += 1;
    const base = Math.max(0, this.state.setBase);
    const carry = repsPerSet > 0 ? Math.min(Math.max(0, count - base - repsPerSet), repsPerSet - 1) : 0;
    this.state.setCarry = carry;
    this.state.setBase = Math.max(0, count - carry);
    this.persistActiveState();
    this.notify();
  }

  /** "Set done" tapped on the phone, for a drill whose sets the watch can't count. */
  public tapSetDone() {
    if (!this.state.isActive || this.state.isPaused) return;
    this.state.setTaps = (this.state.setTaps || 0) + 1;
    this.persistActiveState();
    this.notify();
  }

  /**
   * The next set starts now: it counts from `count` (reps done during the rest don't count),
   * plus the reps the last set carried over.
   */
  public startNextSet(count: number) {
    if (!this.state.isActive) return;
    this.state.setBase = Math.max(0, count - (this.state.setCarry || 0));
    this.state.setCarry = 0;
    this.persistActiveState();
    this.notify();
  }

  /**
   * Updates state with physical sensor readings and clock sync from watch BLE telemetry packet.
   */
  public updateFromWatch(data: {
    secs?: number;
    /** Time in the current drill on the watch (newer builds) */
    drillSecs?: number;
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
    /** Sets finished in the current drill on the watch (newer watch builds) */
    setsDone?: number;
    hrSensorOn?: boolean;
    setTaps?: number;
    blips?: number;
    hrAnomalies?: number;
    jumpsRejected?: number;
    repsRejected?: number;
    accBursts?: number;
    burstSpeed?: number;
    pitch?: number;
    roll?: number;
    orientationSecs?: [number, number, number, number];
  }) {
    if (!this.state.isActive) return;

    this.lastWatchUpdateTimestamp = Date.now();
    this.advanceClock();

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
    if (typeof data.repsRejected === 'number') {
      this.state.watchRepsRejected = Math.max(this.state.watchRepsRejected, data.repsRejected);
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
        this.state.setsDone = 0;
        this.state.setBase = 0;
        this.state.setCarry = 0;
        this.state.setTaps = 0;
        this.resetDrillClock(typeof data.drillSecs === 'number' && data.drillSecs >= 0 ? data.drillSecs : 0);
        this.drillBaselineSteps = this.state.steps;
        this.drillBaselineMeters = this.state.meters;
        this.drillBaselineJumps = this.state.jumps;
        this.drillBaselineReps = this.state.reps;
        this.drillBaselineLoad = this.state.playerLoadAU;
        this.drillStartHr = this.state.heartRate > 30 ? this.state.heartRate : 0;
        this.drillHrStats = new HrStats(this.state.heartRate);
      this.resetMovementBaselines();
      this.state.watchGapInDrill = !this.state.isWatchConnected;
      }
    }

    if (typeof data.hrSensorOn === 'boolean') this.state.watchHrSensorOff = !data.hrSensorOn;

    // Sets the watch finished on its own (phone out of range): the phone carries on from there
    if (
      typeof data.setsDone === 'number' &&
      data.drill === this.state.currentDrillIndex &&
      data.setsDone > this.state.setsDone
    ) {
      this.state.setsDone = data.setsDone;
      this.state.setBase = -1;
      this.state.setCarry = 0;
      this.state.setTaps = Math.max(this.state.setTaps || 0, data.setsDone);
    }
    // "Set done" tapped on the watch (sets it can't count)
    if (
      typeof data.setTaps === 'number' &&
      data.drill === this.state.currentDrillIndex &&
      data.setTaps > (this.state.setTaps || 0)
    ) {
      this.state.setTaps = data.setTaps;
    }

    // Keep the phone's clock with the watch's (see followWatchClock)
    if (typeof data.secs === 'number' && !isNaN(data.secs)) {
      this.followWatchClock(data.secs, data.drillSecs, data.drill);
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
    this.advanceClock();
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
      completedAt: new Date(this.state.watchFinishedAt ?? Date.now()).toISOString(),
      drillBreakdown: [...this.state.completedDrills],
      sprints: this.state.sprints,
      accelerations: this.state.accelerations,
      maxSpeedKmh: this.state.maxSpeedKmh,
      highSpeedSeconds: this.state.highSpeedSeconds,
      orientationSecs: this.state.orientationSecs,
      athleteId: this.state.athleteId,
      watchSessionId: this.state.watchSessionId,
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
    if (!this.state.isActive) return;
    if (this.advanceClock()) {
      this.recalculateActiveDrillMetrics();
      this.notify();
    }
  }

  /**
   * Brings the session and drill time up to now. Session time runs unless the athlete
   * paused (the rest between drills counts); drill time runs only while not paused.
   * Returns true when a shown second changed.
   */
  private advanceClock(now: number = Date.now()): boolean {
    if (!this.state.isActive) {
      this.lastClockAt = now;
      return false;
    }
    const dt = Math.min(Math.max(0, now - this.lastClockAt), MAX_CLOCK_GAP_MS);
    this.lastClockAt = now;
    if (!this.state.isPaused || this.state.isResting) this.elapsedMs += dt;
    if (!this.state.isPaused) this.drillMs += dt;
    this.state.clockAt = now;
    return this.publishClock();
  }

  private publishClock(): boolean {
    const elapsed = Math.floor(this.elapsedMs / 1000);
    const drill = Math.floor(this.drillMs / 1000);
    const changed = elapsed !== this.state.elapsedSeconds || drill !== this.state.currentDrillSeconds;
    this.state.elapsedSeconds = elapsed;
    this.state.currentDrillSeconds = drill;
    return changed;
  }

  /** A new drill starts (at `secs` into it when the watch was already in it). */
  private resetDrillClock(secs: number) {
    this.drillMs = Math.max(0, secs) * 1000;
    this.drillBehindPackets = 0;
    this.publishClock();
  }

  /**
   * The watch's session time (and drill time, newer watch builds). Followed at once when it
   * is ahead (the phone's app was asleep); when it's behind, only after several packets agree,
   * so one late or stale packet can't throw the time back. Watch builds that don't send their
   * drill time count time the old way and fall behind, so they never pull the phone back.
   */
  private followWatchClock(secs: number, drillSecs?: number, drill?: number) {
    const newWatch = typeof drillSecs === 'number' && drillSecs >= 0;
    const diff = secs - this.elapsedMs / 1000;
    if (diff >= CLOCK_RESYNC_S) {
      this.elapsedMs = secs * 1000;
      this.watchBehindPackets = 0;
    } else if (diff <= -CLOCK_RESYNC_S && newWatch) {
      this.watchBehindPackets += 1;
      if (this.watchBehindPackets >= CLOCK_BEHIND_PACKETS) {
        this.elapsedMs = secs * 1000;
        this.watchBehindPackets = 0;
      }
    } else {
      this.watchBehindPackets = 0;
    }

    // Drill time: only for the drill both are on, once a drill change has settled
    if (newWatch && drill === this.state.currentDrillIndex && Date.now() - this.localDrillChangeAt > 3000) {
      const watchDrill = drillSecs as number;
      const d = watchDrill - this.drillMs / 1000;
      if (d >= CLOCK_RESYNC_S) {
        this.drillMs = watchDrill * 1000;
        this.drillBehindPackets = 0;
      } else if (d <= -CLOCK_RESYNC_S) {
        this.drillBehindPackets += 1;
        if (this.drillBehindPackets >= CLOCK_BEHIND_PACKETS) {
          this.drillMs = watchDrill * 1000;
          this.drillBehindPackets = 0;
        }
      } else {
        this.drillBehindPackets = 0;
      }
    }
    this.publishClock();
  }
}

export const trackingService = new TrackingService();
