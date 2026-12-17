import { liveDetailOf } from './liveDetail';
import { recordSessionProgress } from './sessionService';
import { LiveTrackingState, trackingService } from './trackingService';

/**
 * Keeps the coach informed about a live session, with or without internet.
 *
 * Sends a progress snapshot when a session starts, whenever a drill finishes or changes,
 * and every minute while it runs. Tracking itself never depends on the network: when a
 * snapshot can't be uploaded it is stored on the phone (recordSessionProgress) and the
 * app's background sync uploads it once the connection returns. The final "completed"
 * snapshot is sent by trackingService.stopTracking().
 */

// Every 5 s while training (heart rate, time, load for the coach's live view on the phone
// and the web portal), and immediately on any change below. Was 10 s: the coach's live view
// lagged behind the athlete (demo prep 2026-12-07).
const HEARTBEAT_MS = 5_000;
/**
 * A new rep, jump, set or step count reaches the coach's live athlete view this soon
 * (not only with the 10 s heartbeat), at most this often.
 */
const COUNT_UPDATE_MS = 1_000;

/** What the coach's live view counts: a change here is sent within COUNT_UPDATE_MS. */
function countsKey(s: LiveTrackingState): string {
  const m = s.activeDrillMetrics;
  return `${s.watchRepsRejected}|${s.watchJumpsRejected}|${m?.jumps}|${m?.reps}|${Math.floor((m?.steps ?? 0) / 10)}|${s.setsDone}|${s.setTaps}|${s.isMoving}`;
}

function snapshotKey(s: LiveTrackingState): string {
  // A boundary change (e.g. athlete walked outside) is sent immediately for the coach
  return `${s.sessionId}|${s.startedAt}|${s.endReason}|${s.completedDrills.length}|${s.currentDrillIndex}|${s.boundaryStatus}|${s.verifyStatus}|${s.verifyFails}|${s.isWatchOnWrist}|${s.isWatchConnected}|${s.isPaused}|${s.isResting}|${s.watchLocked}|${s.supervision}|${s.supervisionRequestedAt}`;
}

function canSync(s: LiveTrackingState): s is LiveTrackingState & { athleteId: number } {
  // Placeholder runs ("live_session") have no server session to attach progress to yet
  return s.isActive && !!s.athleteId && /^\d+$/.test(String(s.sessionId));
}

function send(s: LiveTrackingState & { athleteId: number }) {
  const current = s.drills[s.currentDrillIndex];
  recordSessionProgress({
    sessionId: Number(s.sessionId),
    athleteId: s.athleteId,
    // Ended (End pressed, plan finished, left the venue): "completed" at once, so the coach's
    // live view and their "finished" push don't wait for the athlete's RPE rating (the phone
    // is often in the bag). stopTracking() sends the final numbers after the rating.
    status: s.endReason ? 'completed' : 'in_progress',
    drillsCompleted: s.completedDrills.length,
    totalDrills: s.drills.length,
    currentDrill: current?.name ?? null,
    elapsedSeconds: s.elapsedSeconds,
    playerLoadAU: s.playerLoadAU,
    // The drill-by-drill backup: everything finished so far
    drillBreakdown: s.completedDrills,
    recordedAt: new Date().toISOString(),
    boundaryStatus: s.boundaryStatus,
    boundaryMeters: s.boundaryMeters,
    ...(s.verifyStatus
      ? { verifyStatus: s.verifyStatus, verifyReason: s.verifyReason, verifyFails: s.verifyFails }
      : {}),
    // Taken off again: the coach confirms the wearer (supabase_supervision.sql)
    ...(s.supervision
      ? { supervision: { status: s.supervision, requestedAt: s.supervisionRequestedAt } }
      : {}),
    // What the coach's live monitor shows (watch taken off = locked, not counting)
    live: {
      onWrist: s.isWatchOnWrist && !s.watchLocked,
      heartRate: s.isWatchOnWrist && s.heartRate > 30 ? Math.round(s.heartRate) : null,
      watchConnected: s.isWatchConnected,
      paused: s.isPaused,
    },
    // Jump-like movements the watch didn't count (arm swing / no heart-rate rise)
    jumpsRejected: s.watchJumpsRejected,
    // The athlete's live screen in numbers, for the coach's live athlete view
    liveDetail: liveDetailOf(s),
  }).catch(() => undefined);
}

/** Starts watching the tracking service. Returns a function that stops it. */
export function startProgressSync(): () => void {
  let lastKey = '';
  let lastCounts = '';
  let lastSentAt = 0;

  const unsubscribe = trackingService.subscribe((s) => {
    if (!canSync(s)) {
      lastKey = '';
      return;
    }
    const key = snapshotKey(s);
    const counts = countsKey(s);
    if (key !== lastKey || (counts !== lastCounts && Date.now() - lastSentAt >= COUNT_UPDATE_MS)) {
      lastKey = key;
      lastCounts = counts;
      lastSentAt = Date.now();
      send(s);
    }
  });

  // Heartbeat: lets the coach tell "live" apart from "phone went offline"
  const timer = setInterval(() => {
    const s = trackingService.getState();
    if (canSync(s) && Date.now() - lastSentAt >= HEARTBEAT_MS - 1000) {
      lastSentAt = Date.now();
      send(s);
    }
  }, HEARTBEAT_MS);

  return () => {
    unsubscribe();
    clearInterval(timer);
  };
}
