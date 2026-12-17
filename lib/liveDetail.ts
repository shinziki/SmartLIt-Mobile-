import type { LiveTrackingState } from './trackingService';

/**
 * The athlete's live screen in numbers, uploaded with each progress snapshot
 * (tbl_session_progress.live_detail) so the coach's live athlete view can show the same
 * screen (components/LiveSessionView.tsx).
 */
export interface LiveDetail {
  repsRejected?: number;
  jumpsRejected?: number;
  drillIndex: number;
  drillSeconds: number;
  /** The current drill so far */
  drill: {
    steps: number;
    meters: number;
    jumps: number;
    reps: number;
    playerLoadAU: number;
    avgHeartRate: number;
    peakHeartRate: number;
    hrRecoveryDrop: number;
  };
  /** The whole session so far */
  totals: { steps: number; meters: number; jumps: number; reps: number };
  speedKmh: number | null;
  cadenceSpm: number | null;
  /** Sets finished in the drill, the count the current set started from, "Set done" taps */
  setsDone: number;
  setBase: number;
  setTaps: number;
  hrSensorOff: boolean;
  moving: boolean;
}

/** The live detail of the athlete's running session (for the view and for the upload). */
export function liveDetailOf(st: LiveTrackingState, drillSeconds: number = st.currentDrillSeconds): LiveDetail {
  const m = st.activeDrillMetrics;
  const current = !!m && m.drillIndex === st.currentDrillIndex;
  return {
    repsRejected: st.watchRepsRejected,
    jumpsRejected: st.watchJumpsRejected,
    drillIndex: st.currentDrillIndex,
    drillSeconds: Math.round(drillSeconds),
    drill: {
      steps: current ? m.steps : 0,
      meters: current ? Math.round(m.meters * 10) / 10 : 0,
      jumps: current ? m.jumps : 0,
      reps: current ? m.reps : 0,
      playerLoadAU: current ? m.playerLoadAU : 0,
      avgHeartRate: current ? m.avgHeartRate : 0,
      peakHeartRate: current ? m.peakHeartRate : 0,
      hrRecoveryDrop: current ? m.hrRecoveryDrop : 0,
    },
    totals: { steps: st.steps, meters: Math.round(st.meters * 10) / 10, jumps: st.jumps, reps: st.reps },
    speedKmh: st.speedKmh ?? null,
    cadenceSpm: st.cadenceSpm ?? null,
    setsDone: st.setsDone,
    setBase: st.setBase,
    setTaps: st.setTaps || 0,
    hrSensorOff: !!st.watchHrSensorOff,
    moving: st.isMoving,
  };
}

