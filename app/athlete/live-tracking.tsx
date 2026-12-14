import * as Location from 'expo-location';
import * as Speech from 'expo-speech';
import { useFocusEffect, useIsFocused } from '@react-navigation/native';
import { useRouter } from 'expo-router';
import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  Alert,
  Animated,
  BackHandler,
  Easing,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  Vibration,
  View,
} from 'react-native';
import {
  ActivityIndicator,
  Button,
  Chip,
  Divider,
  Icon,
  IconButton,
  Surface,
  Text,
  useTheme
} from 'react-native-paper';
import { SafeAreaView } from 'react-native-safe-area-context';

import { getCategoryConfig } from '@/components/DrillsEditor';
import LiveSessionView, { liveViewDataOf } from '@/components/LiveSessionView';
import WearerLockOverlay from '@/components/WearerLockOverlay';
import {
  MetricType,
  normalizeCategory,
  getDrillTargetMetrics,
} from '@/constants/regimes';
import { GEOFENCE_WARN_CMD } from '@/constants/ble';
import {
  pingWatch,
  sendActiveWorkoutToWatch,
  sendSessionControlCommand,
  sendSessionEndToWatch,
  sendSessionPauseToWatch,
  sendSessionRestToWatch,
  sendSetDoneToWatch,
  sendRejoinSessionToWatch,
  sendSessionResumeToWatch,
  startLiveTelemetrySubscription,
} from '@/lib/ble-manager';
import { getActiveDeviceLink } from '@/lib/deviceLink';
import { notifySessionEnded, notifySessionEvent, prepareSessionNotifications } from '@/lib/sessionNotifications';
import { createVenueBoundaryGuard } from '@/lib/venueBoundary';
import { wearerGuard } from '@/lib/wearerVerification';
import {
  getCurrentAthleteRecord,
  getNextSessionForAthlete,
  hasAthleteAccepted,
  subscribeSyncStatus,
  SyncStatus,
} from '@/lib/sessionService';
import {
  CompletedSessionMetrics,
  LiveTrackingState,
  trackingService
} from '@/lib/trackingService';
import { RPE_LABELS, computeSessionLoadAU } from '@/lib/workload';
import {
  drillCountsJumps,
  drillSetPlan,
  drillSetsByHand,
  formatCountVsTarget,
  formatRest,
  restAfterDrill,
  restBetweenSets,
} from '@/lib/drillTargets';

/** The drill's set plan (sets × reps per set), or null. */
function setPlanOf(drill: LiveTrackingState['drills'][number] | null | undefined) {
  return drill ? drillSetPlan({ ...drill, category: normalizeCategory(drill.category) }) : null;
}

/**
 * Reps (or jumps) the watch counted in the current drill. On drills whose sets the watch
 * can't count (runs, shuttles…), each "Set done" tap is one full set.
 */
function drillCountOf(st: LiveTrackingState): number {
  const drill = st.drills[st.currentDrillIndex];
  if (drill && drillSetsByHand(normalizeCategory(drill.category), drill.name)) {
    const plan = setPlanOf(drill);
    return plan ? (st.setTaps || 0) * plan.reps : 0;
  }
  const m = st.activeDrillMetrics;
  if (!drill || !m || m.drillIndex !== st.currentDrillIndex) return 0;
  return drillCountsJumps(normalizeCategory(drill.category)) ? m.jumps : m.reps;
}

/** Warn when the athlete is within the outer 15% of the venue radius. */
const BOUNDARY_WARN_RATIO = 0.85;
/** Re-arm the warning once the athlete is back inside 75% of the radius. */
const BOUNDARY_REARM_RATIO = 0.75;
/** How long the athlete may stay outside (after warning) before the session stops. */
const BOUNDARY_GRACE_MS = 10_000;
/**
 * In range but saying it runs no session this many times in a row (it reports every ~2 s):
 * the watch fell out of the session (back on its ready screen). More than one, so a status
 * sent just before the watch took in START_SESSION doesn't count.
 */
const OUT_OF_SYNC_STATUSES = 3;
/** How long to wait for the watch to report it is back in the session after a rejoin. */
const REJOIN_CONFIRM_MS = 8_000;

function distanceMeters(lat1: number, lon1: number, lat2: number, lon2: number): number {
  const R = 6371000;
  const toRad = (d: number) => (d * Math.PI) / 180;
  const dLat = toRad(lat2 - lat1);
  const dLon = toRad(lon2 - lon1);
  const a =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLon / 2) ** 2;
  return 2 * R * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
}

// ─── Format Helpers ───────────────────────────────────────────

function formatDuration(totalSecs: number): string {
  const m = Math.floor(totalSecs / 60);
  const s = totalSecs % 60;
  return `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
}

function formatMeters(meters: number): string {
  if (meters >= 1000) {
    return `${(meters / 1000).toFixed(2)} km`;
  }
  if (meters < 10) {
    return `${meters.toFixed(1)} m`;
  }
  return `${Math.round(meters)} m`;
}


// ─── Main Screen ──────────────────────────────────────────────

export default function LiveTrackingScreen() {
  const theme = useTheme();
  const router = useRouter();

  const [state, setState] = useState<LiveTrackingState>(trackingService.getState());
  const [initLoading, setInitLoading] = useState(!state.isActive);
  const [summaryData, setSummaryData] = useState<CompletedSessionMetrics | null>(null);
  const [watchNodeId, setWatchNodeId] = useState<string | undefined>(undefined);

  // Session RPE (CR-10) collected right after the session; AU = RPE × minutes
  const [rpePromptVisible, setRpePromptVisible] = useState(false);
  const [selectedRpe, setSelectedRpe] = useState<number | null>(null);

  // Toggle for Collapsible All-Sensors Telemetry

  // Venue geofence for the active session (null for at-home sessions)
  const [venueFence, setVenueFence] = useState<{
    latitude: number;
    longitude: number;
    radius: number;
    name: string;
  } | null>(null);

  // Rest countdown (seconds) shown between drills; null when not resting
  const [restRemaining, setRestRemaining] = useState<number | null>(null);
  // For callbacks set up once (watch reconnect): tells the watch it is a rest, not a pause
  const restRemainingRef = useRef<number | null>(null);
  restRemainingRef.current = restRemaining;
  /** When the current rest ends (ms since epoch): the countdown follows the real clock */
  const restEndsAtRef = useRef(0);
  /** The drill the current rest came after (the rest's "next drill" is the one after it). */
  const restAfterDrillRef = useRef<number | null>(null);
  /** The current rest: between two sets of a drill, or after the drill */
  const restKindRef = useRef<'set' | 'drill' | null>(null);
  const restStartedAtRef = useRef(0);

  // Short notice in the watch pill (e.g. "Watch back in the session" after Reconnect)
  const [pingFeedback, setPingFeedback] = useState<string | null>(null);

  // Test zone override (no longer set from the screen; kept for the drill timing logic)
  const [testZoneOverride, setTestZoneOverride] = useState<string | null>(null);



  // Pulse animation for live sync indicator
  const pulseAnim = useRef(new Animated.Value(1)).current;

  // Upload state of this session's data (tracking continues offline either way)
  const [sync, setSync] = useState<SyncStatus>({ pending: 0, lastSyncedAt: null });
  useEffect(() => subscribeSyncStatus(setSync), []);

  // Guard against late/polled packets after session finish
  const sessionEndedRef = useRef(false);
  const confirmMinimize = useCallback(() => {
    const current = trackingService.getState();
    if (!current.isActive || sessionEndedRef.current) return;
    Alert.alert(
      'Minimize this session?',
      'Your progress will stay here. Tap Continue session in Check in to return.',
      [
        { text: 'Stay here', style: 'cancel' },
        {
          text: 'Minimize',
          onPress: () => {
            const latest = trackingService.getState();
            if (latest.isActive && latest.startedAt === current.startedAt && !sessionEndedRef.current) {
              router.navigate('/athlete/check-in');
            }
          },
        },
      ],
      { cancelable: true }
    );
  }, [router]);

  useFocusEffect(useCallback(() => {
    const back = BackHandler.addEventListener('hardwareBackPress', () => {
      if (summaryData) return false;
      // Also keep the rating and save steps open until the result is ready.
      confirmMinimize();
      return true;
    });
    return () => back.remove();
  }, [confirmMinimize, summaryData]));
  const hasLivePacketRef = useRef(false);
  // The session ended on the phone but the watch is still running it (its END was lost,
  // e.g. while it sat on its "watch was taken off" lock screen): keep re-sending END
  // whenever the watch shows it's still active, until it stops.
  const lastEndResendRef = useRef(0);
  const resendEndIfWatchStillRunning = (nodeId?: string) => {
    const now = Date.now();
    if (now - lastEndResendRef.current < 3000) return;
    lastEndResendRef.current = now;
    sendSessionEndToWatch(nodeId);
  };

  // Identifies the current run. This screen is a tab, so it stays mounted between
  // sessions: everything tied to the previous run must be cleared when a new one starts.
  const runKey = state.isActive ? state.startedAt : '';
  const lastRunKeyRef = useRef(runKey);
  useEffect(() => {
    if (!runKey || runKey === lastRunKeyRef.current) return;
    lastRunKeyRef.current = runKey;
    prepareSessionNotifications().catch(() => undefined);
    sessionEndedRef.current = false;
    hasLivePacketRef.current = false;
    setRpePromptVisible(false);
    setSelectedRpe(null);
    setSummaryData(null);
    setRestRemaining(null);
    setTestZoneOverride(null);
    setVenueFence(null);
    testZoneIdxRef.current = 0;
  }, [runKey]);

  // Subscribe to trackingService state updates
  useEffect(() => {
    const unsubscribe = trackingService.subscribe((updated) => {
      setState(updated);
    });
    return unsubscribe;
  }, []);

  // Fetch watch link node id
  useEffect(() => {
    let cancelled = false;
    const fetchWatchLink = async () => {
      try {
        const athlete = await getCurrentAthleteRecord();
        if (athlete?.userId && !cancelled) {
          const link = await getActiveDeviceLink(athlete.userId);
          if (link?.watch_node_id && !cancelled) {
            setWatchNodeId(link.watch_node_id);
          }
        }
      } catch (err) {
        console.warn('Error fetching device link for live tracking:', err);
      }
    };
    fetchWatchLink();
    return () => {
      cancelled = true;
    };
  }, []);

  // Watch Bluetooth link: false while the watch is out of range (it keeps recording)
  const [watchInRange, setWatchInRange] = useState(true);
  // Drills the watch says it still holds (from its sync status)
  const [watchPending, setWatchPending] = useState(0);

  // ─── Watch out of sync ───
  // Connected, but the watch isn't running this session (back on its ready screen: its app
  // restarted, or it never got START). Not the same as out of range, where the watch keeps
  // recording. The session is paused until "Reconnect watch" pings the watch and puts it
  // back into the session where the phone is.
  const [watchOutOfSync, setWatchOutOfSync] = useState(false);
  const watchOutOfSyncRef = useRef(false);
  const [resyncing, setResyncing] = useState(false);
  const [resyncFeedback, setResyncFeedback] = useState<string | null>(null);
  // Latest "is the watch in this session" from its status / telemetry
  const watchInSessionRef = useRef(true);
  const notInSessionStreakRef = useRef(0);
  // This screen paused the session because the watch dropped out (resume once it's back)
  const pausedForResyncRef = useRef(false);
  // "Continue without watch" chosen: no new hold until the watch is seen in the session again
  const outOfSyncDismissedRef = useRef(false);

  const markWatchOutOfSync = (outOfSync: boolean) => {
    watchOutOfSyncRef.current = outOfSync;
    setWatchOutOfSync(outOfSync);
  };

  // Live BLE telemetry subscription: locks time and sensor data to watch
  useEffect(() => {
    if (!runKey) return;
    let wasConnected = true;
    // Fresh run: nothing known yet about the watch dropping out
    watchInSessionRef.current = true;
    notInSessionStreakRef.current = 0;
    pausedForResyncRef.current = false;
    outOfSyncDismissedRef.current = false;
    markWatchOutOfSync(false);
    setResyncFeedback(null);

    /** The watch reported whether it runs a session; flags it once it has clearly left this one. */
    const noteWatchInSession = (inSession: boolean) => {
      watchInSessionRef.current = inSession;
      if (inSession) {
        notInSessionStreakRef.current = 0;
        outOfSyncDismissedRef.current = false;
        return;
      }
      const st = trackingService.getState();
      if (!st.isActive || sessionEndedRef.current || watchOutOfSyncRef.current || outOfSyncDismissedRef.current) return;
      notInSessionStreakRef.current += 1;
      if (notInSessionStreakRef.current < OUT_OF_SYNC_STATUSES) return;
      // Hold the session until the watch is back in it
      markWatchOutOfSync(true);
      if (!st.isPaused) {
        pausedForResyncRef.current = true;
        trackingService.pauseTracking();
      }
      Vibration.vibrate([0, 400, 150, 400]);
      notifySessionEvent(
        'Watch left the session ⌚',
        'Your watch is no longer recording this session. Open the app and tap Reconnect watch to continue.'
      );
    };

    const unsubscribe = startLiveTelemetrySubscription(
      watchNodeId,
      (telemetry) => {
        if (sessionEndedRef.current) {
          // Still getting live packets after the end: the watch never got END
          if (!telemetry.completed) resendEndIfWatchStillRunning(watchNodeId);
          return;
        }
        // Drop packets from a different run (e.g. the watch's last packet of the previous session)
        const expectedSid = trackingService.getState().watchSessionId;
        if (telemetry.sid && expectedSid && telemetry.sid !== expectedSid) return;

        if (telemetry.completed) {
          // The watch reached the end of the last drill first (or End was pressed on it)
          if (!hasLivePacketRef.current) return;
          // "Plan finished" right after the phone moved to a new drill (e.g. rest skipped into
          // the last drill) can't be true: the watch judged the new drill on the old one's
          // time. Don't end the session for it (pilot 2026-11-27)
          if (telemetry.endReason !== 'ended_early' && trackingService.msSinceLocalDrillChange() < 5000) return;
          trackingService.setEndReason(telemetry.endReason ?? 'completed');
          sessionEndedRef.current = true;
          trackingService.updateFromWatch(telemetry);
          trackingService.pauseTracking();
          Vibration.vibrate([0, 600, 200, 600]);
          Speech.speak('Session complete. Great work.', { language: 'en-US' });
          notifySessionEnded(
            'Session complete 🏁',
            `${trackingService.getState().sessionTitle} is finished. Rate how hard it was to save your session.`,
            trackingService.runKey()
          );
          setRpePromptVisible(true);
          return;
        }

        hasLivePacketRef.current = true;
        // Live packets for this run: the watch is in the session
        if (telemetry.sid || !expectedSid) noteWatchInSession(true);
        trackingService.updateFromWatch(telemetry);
        // The watch skipped the rest between sets (its Skip rest): start the next set here too.
        // A few seconds' grace: packets sent before the watch got the rest still say "running".
        if (
          restKindRef.current === 'set' &&
          telemetry.paused === false &&
          Date.now() - restStartedAtRef.current > 4000
        ) {
          endRestRef.current();
        }
      },
      undefined,
      {
        // Drills the watch recorded on its own while out of range
        onDrillRecord: (record) => trackingService.applyWatchDrillRecord(record),
        onWatchSyncStatus: (status) => {
          if (sessionEndedRef.current && status.active) resendEndIfWatchStillRunning(watchNodeId);
          setWatchPending(status.pending);
          trackingService.applyWatchSyncStatus(status);
          noteWatchInSession(status.active);
        },
        onConnectionChange: (connected) => {
          setWatchInRange(connected);
          trackingService.setWatchConnected(connected);
          if (connected && !wasConnected) {
            const st = trackingService.getState();
            if (sessionEndedRef.current) {
              // Ended on the phone while apart: stop the watch too (it still sends its drills)
              sendSessionEndToWatch(watchNodeId);
            } else if (st.isActive) {
              // Back in range: the phone leads again — same drill, same pause state
              const drill = st.drills[st.currentDrillIndex];
              if (drill) {
                sendActiveWorkoutToWatch(st.currentDrillIndex, drill, getDrillTargetMetrics(drill), watchNodeId);
              }
              const rest = restRemainingRef.current;
              if (st.isPaused && rest != null && rest > 0) sendSessionRestToWatch(rest, watchNodeId);
              else if (st.isPaused) sendSessionPauseToWatch(watchNodeId);
              else sendSessionResumeToWatch(watchNodeId);
            }
          }
          wasConnected = connected;
        },
      }
    );

    return () => {
      unsubscribe();
    };
    // Re-subscribe per run: starting a session reconnects to the watch
  }, [watchNodeId, runKey]);

  // The watch finished the session on its own (its last drill record says so; e.g. started
  // from the wrist with the phone on the bench): end it here too and ask for the RPE
  useEffect(() => {
    if (!state.isActive || !state.watchFinished || sessionEndedRef.current) return;
    sessionEndedRef.current = true;
    trackingService.setEndReason('completed');
    trackingService.pauseTracking();
    Vibration.vibrate([0, 600, 200, 600]);
    notifySessionEnded(
      'Session complete 🏁',
      `${state.sessionTitle} is finished. Rate how hard it was to save your session.`,
      trackingService.runKey()
    );
    setRpePromptVisible(true);
  }, [state.isActive, state.watchFinished, state.sessionTitle]);

  // Wearer verification: watch taken off / random identity checks during the run
  useEffect(() => {
    if (!runKey) return;
    wearerGuard.start(watchNodeId);
    return () => wearerGuard.stop();
  }, [watchNodeId, runKey]);

  // Opened without a running session: never start one here. Sessions start only from Start
  // in WatchReadinessModal, after the face check. (Starting here let "Start training" on
  // Home begin a session with no face check at all.) Waits for a run saved before the app
  // closed to be restored first, so reopening a running session still works.
  useEffect(() => {
    let cancelled = false;
    trackingService.restored
      .catch(() => undefined)
      .then(() => {
        if (cancelled) return;
        if (!trackingService.getState().isActive) {
          router.replace('/athlete/home' as any);
          return;
        }
        setInitLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  // For each run: load the scheduled session (drills, venue fence) and the watch link
  useEffect(() => {
    if (!runKey) return;
    let cancelled = false;

    const init = async () => {
      try {
        const [athlete, session] = await Promise.all([
          getCurrentAthleteRecord(),
          getNextSessionForAthlete(),
        ]);

        if (cancelled) return;

        let watchName = 'Wear OS Watch';
        if (athlete?.userId) {
          const link = await getActiveDeviceLink(athlete.userId);
          if (link?.watch_name) watchName = link.watch_name;
          if (link?.watch_node_id) setWatchNodeId(link.watch_node_id);
        }

        if (session) {
          if (
            session.locationType === 'venue' &&
            session.latitude != null &&
            session.longitude != null
          ) {
            setVenueFence({
              latitude: session.latitude,
              longitude: session.longitude,
              radius: session.geofenceRadius || 100,
              name: session.venueName || 'the training venue',
            });
          }
          const current = trackingService.getState();
          // A placeholder run only joins the session the athlete checked in to
          if (
            (!current.sessionId || current.sessionId === 'live_session') &&
            hasAthleteAccepted(session, athlete?.id)
          ) {
            // The workout-sync effect below tells the watch about the first drill
            trackingService.startTracking(
              session,
              athlete?.id,
              athlete?.fullName,
              watchName
            );
          }
        }
      } catch (err) {
        console.warn('Background athlete/session fetch error:', err);
      }
    };

    init();

    return () => {
      cancelled = true;
    };
  }, [runKey]);

  // Seconds left before an athlete outside the venue has their session stopped (null = inside)
  const [boundaryCountdown, setBoundaryCountdown] = useState<number | null>(null);

  // ── Venue boundary guard: warn near the edge, auto-stop if athlete stays outside ──
  // (rules and timing in lib/venueBoundary.ts)
  useEffect(() => {
    if (!venueFence || !state.isActive) return;
    let sub: Location.LocationSubscription | null = null;
    let cancelled = false;

    const speak = (text: string) => {
      try {
        Speech.stop();
        Speech.speak(text, { language: 'en-US', rate: 0.95, pitch: 1.0, volume: 1.0 });
      } catch (e) {
        console.warn('Speech failed:', e);
      }
    };

    const warn = (msg: string, spoken: string) => {
      Vibration.vibrate([0, 500, 200, 500]);
      speak(spoken);
      Alert.alert('⚠️ Venue Boundary Warning', msg);
      sendSessionControlCommand(GEOFENCE_WARN_CMD, watchNodeId);
    };

    const graceSeconds = Math.round(BOUNDARY_GRACE_MS / 1000);
    const guard = createVenueBoundaryGuard({
      radius: venueFence.radius,
      graceMs: BOUNDARY_GRACE_MS,
      warnRatio: BOUNDARY_WARN_RATIO,
      rearmRatio: BOUNDARY_REARM_RATIO,
      onEdgeWarning: (toEdge) =>
        warn(
          `You are about to leave ${venueFence.name} (${toEdge}m from the edge). Stay inside the area.`,
          'Warning. You are about to leave the training area. Please stay inside.'
        ),
      onOutsideWarning: () =>
        warn(
          `You have left ${venueFence.name}. Return inside the ${venueFence.radius}m area within ${graceSeconds} seconds or your session will stop.`,
          'Warning. You are outside the training area. Return now or your session will stop.'
        ),
      onCountdown: setBoundaryCountdown,
      // Shared with the coach (uploaded with the session progress)
      onStatus: (status, distance) => trackingService.setBoundaryStatus(status, distance),
      onStop: () => {
        if (cancelled || sessionEndedRef.current) return;
        trackingService.setBoundaryStatus('stopped', null);
        trackingService.setEndReason('left_venue');
        sessionEndedRef.current = true;
        sendSessionEndToWatch(watchNodeId);
        trackingService.pauseTracking();
        Vibration.vibrate(1500);
        Speech.stop();
        Speech.speak('Session stopped. You left the training area.', { language: 'en-US' });
        notifySessionEnded(
          'Session stopped',
          'You stayed outside the venue boundary, so the session was stopped automatically.'
        );
        Alert.alert(
          'Session Stopped',
          'You stayed outside the venue boundary after a warning, so the session was stopped automatically.'
        );
        setRpePromptVisible(true);
      },
    });

    (async () => {
      try {
        const { status } = await Location.requestForegroundPermissionsAsync();
        if (status !== 'granted' || cancelled) return;
        sub = await Location.watchPositionAsync(
          // distanceInterval 0: keep reporting while standing still, so a return is seen quickly
          { accuracy: Location.Accuracy.High, distanceInterval: 0, timeInterval: 2000 },
          (pos) => {
            if (cancelled || sessionEndedRef.current) return;
            if ((pos as any).mocked === true) return;
            if (pos.coords.accuracy != null && pos.coords.accuracy > 50) return; // ignore poor fixes
            guard.update(
              distanceMeters(
                pos.coords.latitude,
                pos.coords.longitude,
                venueFence.latitude,
                venueFence.longitude
              )
            );
          }
        );
        if (cancelled) sub.remove();
      } catch (err) {
        console.warn('Venue boundary guard failed:', err);
      }
    })();

    return () => {
      cancelled = true;
      sub?.remove();
      guard.dispose();
      setBoundaryCountdown(null);
    };
  }, [venueFence, state.isActive, watchNodeId]);

  // Tell the watch which workout is running whenever it changes (phone advance,
  // watch advance echoed back, or the session's drills loading), so the watch
  // switches to the sensors that suit that workout.
  useEffect(() => {
    if (state.isActive && state.drills.length > 0) {
      const active = state.drills[state.currentDrillIndex];
      if (active) {
        sendActiveWorkoutToWatch(
          state.currentDrillIndex,
          active,
          getDrillTargetMetrics(active),
          watchNodeId
        );
      }
    }
  }, [state.isActive, state.currentDrillIndex, state.drills, watchNodeId]);

  // Animations: this tab stays mounted, so only animate while it's on screen
  const isFocused = useIsFocused();
  useEffect(() => {
    if (!isFocused) return;
    const pulse = Animated.loop(
      Animated.sequence([
        Animated.timing(pulseAnim, {
          toValue: 1.25,
          duration: 900,
          easing: Easing.inOut(Easing.ease),
          useNativeDriver: true,
        }),
        Animated.timing(pulseAnim, {
          toValue: 1,
          duration: 900,
          easing: Easing.inOut(Easing.ease),
          useNativeDriver: true,
        }),
      ])
    );
    // (The heart and drill icons animate in LiveSessionView)
    pulse.start();
    return () => pulse.stop();
  }, [isFocused, pulseAnim]);

  /** The watch is back in the session: lift the hold and carry on together. */
  const finishResync = () => {
    notInSessionStreakRef.current = 0;
    markWatchOutOfSync(false);
    const st = trackingService.getState();
    const drill = st.drills[st.currentDrillIndex];
    // Sensors for the current workout (the rejoin already put the watch on this drill)
    if (drill) sendActiveWorkoutToWatch(st.currentDrillIndex, drill, getDrillTargetMetrics(drill), watchNodeId);
    if (pausedForResyncRef.current) {
      pausedForResyncRef.current = false;
      trackingService.resumeTracking();
      sendSessionResumeToWatch(watchNodeId);
    }
  };

  /**
   * "Reconnect watch": 1) ping — the watch must echo this ping's token, which proves the
   * link works both ways; 2) put the watch back into this session at the phone's time,
   * drill and totals; 3) wait until the watch reports it is running the session, then resume.
   */
  const handleReconnectWatch = async () => {
    if (resyncing) return;
    setResyncing(true);
    try {
      setResyncFeedback('Pinging watch…');
      let rtt: number;
      try {
        // Pings, and opens a fresh connection when the current one gets no answer
        rtt = (await pingWatch(watchNodeId, (status) => setResyncFeedback(status))).rttMs;
      } catch {
        setResyncFeedback('Watch didn’t answer. Open the SmartLit app on the watch, keep it next to the phone, then try again.');
        return;
      }

      const st = trackingService.getState();
      if (!st.isActive || sessionEndedRef.current) return;
      setResyncFeedback(`Watch answered in ${rtt} ms · putting it back in the session…`);
      watchInSessionRef.current = false;
      await sendRejoinSessionToWatch(
        watchNodeId,
        {
          sid: st.watchSessionId ?? undefined,
          title: st.sessionTitle,
          drillCount: st.drills.length || 1,
          totalDurationMinutes: st.drills.reduce((sum, d) => sum + (d.durationMinutes || 0), 0),
          drills: st.drills,
        },
        {
          secs: st.elapsedSeconds,
          drill: st.currentDrillIndex,
          drillSecs: st.currentDrillSeconds,
          // Rejoins paused; the hold is lifted on both devices at the same moment below
          paused: st.isPaused,
          steps: st.steps,
          meters: st.meters,
          jumps: st.jumps,
          reps: st.reps,
          load: st.playerLoadAU,
          accelerations: st.accelerations,
        }
      );

      // The watch reports its status every ~2 s; live packets also count
      const deadline = Date.now() + REJOIN_CONFIRM_MS;
      while (Date.now() < deadline && !watchInSessionRef.current) {
        await new Promise((r) => setTimeout(r, 400));
      }
      if (!watchInSessionRef.current) {
        setResyncFeedback('The watch answered but didn’t rejoin. Try again.');
        return;
      }
      finishResync();
      Vibration.vibrate(150);
      setResyncFeedback(null);
      setPingFeedback('✓ Watch back in the session');
      setTimeout(() => setPingFeedback(null), 4000);
    } finally {
      setResyncing(false);
    }
  };

  /** Watch unusable (flat, left behind): carry on with the phone alone. */
  const handleContinueWithoutWatch = () => {
    Alert.alert(
      'Continue without the watch?',
      'Heart rate, steps and other watch data won’t be recorded until the watch is back in the session.',
      [
        { text: 'Cancel', style: 'cancel' },
        {
          text: 'Continue',
          onPress: () => {
            markWatchOutOfSync(false);
            setResyncFeedback(null);
            // Don't hold the session again unless the watch rejoins and then drops out again
            outOfSyncDismissedRef.current = true;
            if (pausedForResyncRef.current) {
              pausedForResyncRef.current = false;
              trackingService.resumeTracking();
            }
          },
        },
      ]
    );
  };

  const handlePauseResume = () => {
    // Resuming needs the watch back in the session first
    if (state.isPaused && watchOutOfSync) {
      handleReconnectWatch();
      return;
    }
    if (state.isPaused) {
      trackingService.resumeTracking();
      sendSessionResumeToWatch(watchNodeId);
    } else {
      trackingService.pauseTracking();
      sendSessionPauseToWatch(watchNodeId);
    }
  };

  const handleEndSession = () => {
    Alert.alert(
      'End Training Session',
      `Complete tracking for "${state.sessionTitle}"? Segmented metrics for ${state.drills.length || 1} regime(s) will be finalized.`,
      [
        { text: 'Keep Tracking', style: 'cancel' },
        {
          text: 'Finish & Save',
          style: 'destructive',
          onPress: async () => {
            if (sessionEndedRef.current) return;
            // Pressed End: early unless every drill is already done (decided when saved)
            const st = trackingService.getState();
            if (st.drills.length === 0 || st.completedDrills.length < st.drills.length) {
              trackingService.setEndReason('ended_early');
            }
            sessionEndedRef.current = true;
            sendSessionEndToWatch(watchNodeId);
            trackingService.pauseTracking();
            setRpePromptVisible(true);
          },
        },
      ]
    );
  };

  const handleSubmitRpe = async () => {
    if (selectedRpe === null) return;
    // Drills recorded on the watch while out of range aren't on the phone yet
    const waiting = trackingService.drillsAwaitingWatch();
    if (waiting > 0) {
      const them = waiting === 1 ? 'it' : 'them';
      Alert.alert(
        'Watch data not synced yet',
        watchInRange
          ? `Still receiving ${waiting} drill${waiting === 1 ? '' : 's'} the watch recorded while out of range. Wait a few seconds, then save again.`
          : `${waiting} drill${waiting === 1 ? ' was' : 's were'} recorded on the watch while it was out of range. Bring the watch close to the phone to add ${them} to this session, or save now without ${them}.`,
        [
          { text: 'Wait for watch', style: 'cancel' },
          { text: 'Save without', style: 'destructive', onPress: () => saveSession(selectedRpe) },
        ]
      );
      return;
    }
    await saveSession(selectedRpe);
  };

  const saveSession = async (rpe: number) => {
    setRpePromptVisible(false);
    const summary = await trackingService.stopTracking(rpe);
    setSummaryData(summary);
  };

  // The workout-sync effect sends the new drill to the watch
  const handleNextDrill = () => {
    trackingService.nextDrill();
  };

  const handlePrevDrill = () => {
    trackingService.prevDrill();
  };

  const testZoneIdxRef = useRef(0);

  // Per-zone timer: the drill's own time (pauses and rests excluded, kept with the watch's
  // drill time). The test zone override times from when it was picked.
  const zoneKey = `${runKey}|${state.currentDrillIndex}|${testZoneOverride ?? ''}`;
  const zoneAnchorRef = useRef({ key: zoneKey, at: state.elapsedSeconds - state.currentDrillSeconds });
  if (zoneAnchorRef.current.key !== zoneKey) {
    zoneAnchorRef.current = { key: zoneKey, at: state.elapsedSeconds };
  }
  const zoneSeconds = testZoneOverride
    ? Math.max(0, state.elapsedSeconds - zoneAnchorRef.current.at)
    : state.currentDrillSeconds;

  // ── Enforce allocated drill duration: rest between drills, auto-finish after the last one ──
  const endRest = () => {
    setRestRemaining(null);
    const kind = restKindRef.current;
    restKindRef.current = null;
    if (sessionEndedRef.current) return;
    // Move on only from the drill the rest came after. Next Drill pressed on the watch during
    // the rest already moved on (see the effect below): moving again skipped a drill unmeasured
    const restAfter = restAfterDrillRef.current;
    restAfterDrillRef.current = null;
    const sameDrill = restAfter == null || trackingService.getState().currentDrillIndex === restAfter;
    // Rest between sets: the next set of the same drill, counted from now
    const nextSet = kind === 'set' && sameDrill;
    if (nextSet) trackingService.startNextSet(drillCountOf(trackingService.getState()));
    else if (sameDrill) handleNextDrill();
    if (watchOutOfSyncRef.current) {
      // Next drill waits for the watch: Reconnect resumes it
      pausedForResyncRef.current = true;
      Vibration.vibrate([0, 400, 200, 400]);
      Speech.speak('Rest is over. Reconnect your watch to continue.', { language: 'en-US' });
      return;
    }
    trackingService.resumeTracking();
    sendSessionResumeToWatch(watchNodeId);
    Vibration.vibrate([0, 400, 200, 400]);
    Speech.speak(
      nextSet ? `Rest is over. Set ${trackingService.getState().setsDone + 1}, go.` : 'Rest is over. Next drill starting.',
      { language: 'en-US' }
    );
  };
  const endRestRef = useRef(endRest);
  endRestRef.current = endRest;

  // The drill changed during the rest (Next Drill on the watch, which the phone follows):
  // the athlete is starting it now, so the rest is over and tracking resumes. Otherwise both
  // devices stayed paused through the new drill and it was never measured.
  useEffect(() => {
    if (restRemaining == null) return;
    const restAfter = restAfterDrillRef.current;
    if (restAfter == null || state.currentDrillIndex === restAfter) return;
    endRestRef.current();
  }, [state.currentDrillIndex, restRemaining]);

  useEffect(() => {
    if (
      !state.isActive ||
      state.isPaused ||
      restRemaining != null ||
      sessionEndedRef.current ||
      testZoneOverride
    ) {
      return;
    }
    const drill = state.drills[state.currentDrillIndex];
    if (!drill) return;
    const timeUp = !!drill.durationMinutes && drill.durationMinutes > 0 && zoneSeconds >= drill.durationMinutes * 60;
    // The coach's sets × reps: one set at a time (3 × 10 = three sets of 10 with a rest
    // between them, not one count to 30). After the last set the drill is over even with
    // time left.
    const plan = setPlanOf(drill);
    let setsDone = state.setsDone;
    if (plan && !timeUp && setsDone < plan.sets) {
      const done = drillCountOf(state);
      // Sets finished on the watch while out of range: the next one counts from here
      if (state.setBase < 0) {
        trackingService.startNextSet(done);
        return;
      }
      if (done - state.setBase < plan.reps) return;
      setsDone += 1;
      trackingService.completeSet(done, plan.reps);
      if (setsDone < plan.sets) {
        const rest = restBetweenSets(drill);
        sendSetDoneToWatch(setsDone, rest, watchNodeId);
        if (rest <= 0) {
          Vibration.vibrate([0, 300, 150, 300]);
          Speech.speak(`Set ${setsDone} done. Set ${setsDone + 1}, go.`, { language: 'en-US' });
          return;
        }
        // Rest between sets: both devices pause (session time still counts), then the same drill
        trackingService.pauseTracking({ rest: true });
        restKindRef.current = 'set';
        restStartedAtRef.current = Date.now();
        restAfterDrillRef.current = state.currentDrillIndex;
        restEndsAtRef.current = Date.now() + rest * 1000;
        setRestRemaining(rest);
        Vibration.vibrate([0, 500, 200, 500]);
        Speech.speak(`Set ${setsDone} done. Rest for ${formatRest(rest)}.`, { language: 'en-US' });
        return;
      }
    }
    const targetReached = plan != null && setsDone >= plan.sets;
    if (!timeUp && !targetReached) return;
    const finished = targetReached && !timeUp ? 'Last set done.' : 'Drill complete.';

    const isLastDrill = state.currentDrillIndex >= state.drills.length - 1;
    if (isLastDrill) {
      // Final drill finished → session is complete on both devices
      trackingService.setEndReason('completed');
      sessionEndedRef.current = true;
      sendSessionEndToWatch(watchNodeId);
      trackingService.pauseTracking();
      Vibration.vibrate([0, 600, 200, 600]);
      Speech.speak(`${targetReached && !timeUp ? 'Last set done. ' : ''}Session complete. Great work.`, { language: 'en-US' });
      notifySessionEnded(
        'Session complete 🏁',
        `${state.sessionTitle} is finished. Rate how hard it was to save your session.`,
        trackingService.runKey()
      );
      setRpePromptVisible(true);
    } else {
      // The rest the coach set on this drill (3 minutes if none)
      const rest = restAfterDrill(drill);
      if (rest <= 0) {
        // No rest: straight on to the next drill (the watch follows the drill change)
        handleNextDrill();
        Vibration.vibrate([0, 400, 200, 400]);
        Speech.speak(`${finished} Next drill starting.`, { language: 'en-US' });
        return;
      }
      // Drill time is up (or its target is done) → pause both devices and start the rest
      // countdown. The rest is part of the session: its time still counts.
      trackingService.pauseTracking({ rest: true });
      sendSessionRestToWatch(rest, watchNodeId);
      restKindRef.current = 'drill';
      restStartedAtRef.current = Date.now();
      restAfterDrillRef.current = state.currentDrillIndex;
      restEndsAtRef.current = Date.now() + rest * 1000;
      setRestRemaining(rest);
      Vibration.vibrate([0, 500, 200, 500]);
      Speech.speak(`${finished} Rest for ${formatRest(rest)}.`, { language: 'en-US' });
    }
  }, [zoneSeconds, state.isActive, state.isPaused, state.currentDrillIndex, state.drills, state.activeDrillMetrics, state.setsDone, state.setBase, state.setTaps, restRemaining, testZoneOverride]);

  // Rest countdown, from the real clock: a 1-s timer chain stalls while the phone sleeps,
  // which stretched the rest and kept both devices paused far longer than planned
  const resting = restRemaining != null;
  useEffect(() => {
    if (!resting) return;
    const update = () => {
      const left = Math.max(0, Math.ceil((restEndsAtRef.current - Date.now()) / 1000));
      setRestRemaining((r) => (r == null ? r : left));
    };
    update();
    const t = setInterval(update, 500);
    return () => clearInterval(t);
  }, [resting]);
  useEffect(() => {
    if (restRemaining != null && restRemaining <= 0) endRestRef.current();
  }, [restRemaining]);

  const handleCloseSummary = () => {
    setSummaryData(null);
    router.replace('/athlete/home' as any);
  };

  if (initLoading) {
    return (
      <SafeAreaView
        style={[styles.safeArea, styles.center, { backgroundColor: theme.colors.background }]}
      >
        <ActivityIndicator size="large" color={theme.colors.primary} />
        <Text variant="bodyMedium" style={{ marginTop: 16, color: theme.colors.onSurfaceVariant }}>
          Connecting to Wear OS Watch & initializing telemetry…
        </Text>
      </SafeAreaView>
    );
  }

  // Active Drill & Regime Configuration
  const currentDrill =
    state.drills.length > 0 && state.drills[state.currentDrillIndex]
      ? state.drills[state.currentDrillIndex]
      : null;

  return (
    <SafeAreaView style={[styles.safeArea, { backgroundColor: theme.colors.background }]}>
      {/* ─── Top Header Bar ─── */}
      <View style={styles.topBar}>
        <IconButton
          icon="chevron-down"
          size={24}
          onPress={confirmMinimize}
          accessibilityLabel="Minimize tracking"
        />

        <View style={styles.headerTitleGroup}>
          <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
            <Text
              variant="titleMedium"
              numberOfLines={1}
              style={{ fontWeight: '800', color: theme.colors.onSurface, flexShrink: 1 }}
            >
              {state.sessionTitle || 'Session'}
            </Text>
            <View
              style={{
                backgroundColor: theme.colors.primaryContainer,
                paddingHorizontal: 8,
                paddingVertical: 2,
                borderRadius: 8,
              }}
            >
              <Text
                style={{
                  fontWeight: '800',
                  color: theme.colors.onPrimaryContainer,
                  fontSize: 12,
                  fontFamily: Platform.OS === 'ios' ? 'Menlo' : 'monospace',
                }}
              >
                {formatDuration(state.elapsedSeconds)}
              </Text>
            </View>
          </View>
          {/* Watch status only: no ping once the session is running */}
          <View style={styles.watchPill}>
            <Animated.View
              style={[
                styles.pulseDot,
                {
                  backgroundColor: !state.isWatchOnWrist
                    ? '#EF4444'
                    : state.isPaused
                      ? '#FFA000'
                      : state.isMoving
                        ? '#2E7D32'
                        : '#64748B',
                  transform: [
                    {
                      scale: !state.isWatchOnWrist || state.isPaused || !state.isMoving ? 1 : pulseAnim,
                    },
                  ],
                },
              ]}
            />
            <Text
              variant="labelSmall"
              style={{
                color: !state.isWatchOnWrist
                  ? '#DC2626'
                  : state.isPaused
                    ? '#C67C00'
                    : state.isMoving
                      ? '#2E7D32'
                      : '#64748B',
                fontWeight: '700',
                fontSize: 11,
              }}
            >
              {pingFeedback
                  ? pingFeedback
                  : !state.isWatchOnWrist
                    ? 'Watch off wrist · counts held'
                    : state.isPaused
                      ? 'Paused'
                      : state.isMoving
                        ? `Active · ${state.watchName}`
                        : `Still · ${state.watchName}`}
            </Text>
          </View>
        </View>

        {/* Keeps the title centred (Finish Session is in the bottom bar) */}
        <View style={{ width: 48 }} />
      </View>

      {/* ─── Outside the venue: session stops when the countdown ends ─── */}
      {boundaryCountdown != null && state.isActive && (
        <View style={[styles.syncRow, { backgroundColor: '#FEE2E2' }]}>
          <Icon source="map-marker-alert-outline" size={14} color="#991B1B" />
          <Text style={{ fontSize: 12, fontWeight: '700', color: '#991B1B', flexShrink: 1 }}>
            Outside the venue · go back in — session stops in {boundaryCountdown}s
          </Text>
        </View>
      )}

      {/* ─── Watch out of range: it keeps recording and syncs when back ─── */}
      {!watchInRange && state.isActive && (
        <View style={[styles.syncRow, { backgroundColor: '#FEE2E2' }]}>
          <Icon source="watch-variant" size={14} color="#991B1B" />
          <Text style={{ fontSize: 12, fontWeight: '600', color: '#991B1B', flexShrink: 1 }}>
            Watch out of range · it keeps recording and syncs once it is back near the phone
          </Text>
        </View>
      )}
      {/* ─── Watch dropped out of the session (back on its ready screen): reconnect to resume ─── */}
      {watchOutOfSync && state.isActive && (
        <Surface
          style={[styles.resyncCard, { backgroundColor: theme.colors.errorContainer }]}
          elevation={0}
          accessibilityRole="alert"
        >
          <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
            <Icon source="watch-vibrate-off" size={20} color={theme.colors.onErrorContainer} />
            <Text variant="titleSmall" style={{ fontWeight: '700', color: theme.colors.onErrorContainer, flexShrink: 1 }}>
              Watch isn’t in this session
            </Text>
          </View>
          <Text variant="bodySmall" style={{ color: theme.colors.onErrorContainer, marginTop: 4 }}>
            {resyncFeedback ??
              'The watch went back to its ready screen, so nothing is being recorded. The session is paused until the watch is back. Keep the watch next to the phone and tap Reconnect.'}
          </Text>
          <View style={{ flexDirection: 'row', gap: 8, marginTop: 10 }}>
            <Button
              mode="contained"
              icon="watch-import"
              onPress={handleReconnectWatch}
              loading={resyncing}
              disabled={resyncing}
              style={{ flex: 1, borderRadius: 12 }}
              accessibilityLabel="Reconnect watch and resume session"
            >
              Reconnect watch
            </Button>
            <Button
              mode="text"
              onPress={handleContinueWithoutWatch}
              disabled={resyncing}
              textColor={theme.colors.onErrorContainer}
            >
              Continue without
            </Button>
          </View>
        </Surface>
      )}
      {watchInRange && state.isActive && state.completedDrills.some((d) => d.watchGap) && (
        <View style={[styles.syncRow, { backgroundColor: '#DBEAFE' }]}>
          <Icon source="sync" size={14} color="#1D4ED8" />
          <Text style={{ fontSize: 12, fontWeight: '600', color: '#1D4ED8', flexShrink: 1 }}>
            Getting drills recorded on the watch…
          </Text>
        </View>
      )}

      {/* ─── Sync status: data is kept on the phone while offline ─── */}
      {sync.pending > 0 && (
        <View
          style={[
            styles.syncRow,
            { backgroundColor: sync.pending > 0 ? '#FEF3C7' : '#E8F5E9' },
          ]}
        >
          <Icon
            source={sync.pending > 0 ? 'cloud-off-outline' : 'cloud-check-outline'}
            size={14}
            color={sync.pending > 0 ? '#92400E' : '#2E7D32'}
          />
          <Text style={{ fontSize: 12, fontWeight: '600', color: sync.pending > 0 ? '#92400E' : '#2E7D32' }}>
            {sync.pending > 0
              ? 'No internet · saved on phone, syncs automatically when online'
              : `Synced ${new Date(sync.lastSyncedAt!).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })}`}
          </Text>
        </View>
      )}

      <ScrollView
        contentContainerStyle={styles.scrollContent}
        showsVerticalScrollIndicator={false}
      >
        {/* Drill, its two main numbers, heart rate, totals: the same view the coach sees */}
        <LiveSessionView
          data={liveViewDataOf(state, zoneSeconds)}
          controls={{
            onPrevDrill: handlePrevDrill,
            onNextDrill: handleNextDrill,
            onSetDone: () => trackingService.tapSetDone(),
            setDoneDisabled: state.isPaused || restRemaining != null,
          }}
        />
      </ScrollView>

      {/* ─── Bottom Action Controls ─── */}
      <Surface
        style={[
          styles.bottomBar,
          {
            backgroundColor: theme.colors.elevation.level2,
            borderTopColor: theme.colors.outlineVariant,
          },
        ]}
        elevation={2}
      >
        <Button
          mode={state.isPaused ? 'contained' : 'outlined'}
          icon={state.isPaused ? (watchOutOfSync ? 'watch-import' : 'play') : 'pause'}
          onPress={handlePauseResume}
          loading={resyncing}
          disabled={resyncing}
          style={styles.controlButton}
          contentStyle={{ height: 50 }}
          labelStyle={{ fontWeight: '700', fontSize: 15 }}
        >
          {state.isPaused ? (watchOutOfSync ? 'Reconnect & Resume' : 'Resume Tracking') : 'Pause'}
        </Button>

        <Button
          mode="contained"
          icon="flag-checkered"
          buttonColor={theme.colors.error}
          textColor="#FFFFFF"
          onPress={handleEndSession}
          style={styles.controlButton}
          contentStyle={{ height: 50 }}
          labelStyle={{ fontWeight: '700', fontSize: 15 }}
        >
          Finish Session
        </Button>
      </Surface>

      {/* ─── Rest between drills ─── */}
      {restRemaining != null && !rpePromptVisible && !summaryData && (
        <View style={styles.summaryOverlay}>
          <Surface style={[styles.summaryCard, { backgroundColor: theme.colors.surface }]} elevation={5}>
            <Text variant="titleLarge" style={{ fontWeight: '800', color: theme.colors.onSurface }}>
              {restKindRef.current === 'set' ? 'Rest between sets' : 'Rest Time'}
            </Text>
            <Text variant="bodySmall" style={{ color: theme.colors.onSurfaceVariant, marginTop: 4 }}>
              {restKindRef.current === 'set'
                ? `Set ${state.setsDone} of ${setPlanOf(currentDrill)?.sets ?? '?'} done. The next set starts automatically.`
                : 'Drill complete. Next drill starts automatically.'}
            </Text>
            <Text variant="displayMedium" style={{ fontWeight: '800', textAlign: 'center', marginVertical: 20 }}>
              {formatDuration(restRemaining)}
            </Text>
            <Button mode="contained" onPress={() => endRestRef.current()}>
              {restKindRef.current === 'set' ? `Skip Rest & Start Set ${state.setsDone + 1}` : 'Skip Rest & Start Next Drill'}
            </Button>
          </Surface>
        </View>
      )}

      {/* ─── Watch locked: verify it's the athlete wearing it ─── */}
      <WearerLockOverlay hidden={rpePromptVisible || !!summaryData} />

      {/* ─── Session RPE prompt (CR-10) ─── */}
      {rpePromptVisible && !summaryData && (
        <View style={styles.summaryOverlay}>
          <Surface style={[styles.summaryCard, { backgroundColor: theme.colors.surface }]} elevation={5}>
            <Text variant="titleLarge" style={{ fontWeight: '800', color: theme.colors.onSurface }}>
              How hard was that session?
            </Text>
            <Text variant="bodySmall" style={{ color: theme.colors.onSurfaceVariant, marginTop: 4 }}>
              Rate your perceived exertion (CR-10). Session Load (AU) = RPE × minutes.
            </Text>
            <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8, marginTop: 16 }}>
              {[0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10].map((n) => (
                <Pressable
                  key={n}
                  onPress={() => setSelectedRpe(n)}
                  style={{
                    width: 48,
                    height: 48,
                    borderRadius: 24,
                    alignItems: 'center',
                    justifyContent: 'center',
                    backgroundColor:
                      selectedRpe === n ? theme.colors.primary : theme.colors.elevation.level2,
                  }}
                >
                  <Text
                    style={{
                      fontWeight: '800',
                      color: selectedRpe === n ? '#FFFFFF' : theme.colors.onSurface,
                    }}
                  >
                    {n}
                  </Text>
                </Pressable>
              ))}
            </View>
            <Text variant="bodyMedium" style={{ marginTop: 12, color: theme.colors.onSurface }}>
              {selectedRpe === null
                ? 'Select a value from 0 to 10'
                : `${RPE_LABELS[selectedRpe]} · ${computeSessionLoadAU(
                    selectedRpe,
                    state.elapsedSeconds / 60
                  )} AU`}
            </Text>
            {/* Drills recorded on the watch while out of range */}
            {trackingService.drillsAwaitingWatch() > 0 && (
              <View style={[styles.syncRow, { marginHorizontal: 0, marginTop: 12, backgroundColor: watchInRange ? '#DBEAFE' : '#FEF3C7' }]}>
                {watchInRange ? (
                  <ActivityIndicator size={12} color="#1D4ED8" />
                ) : (
                  <Icon source="watch-variant" size={14} color="#92400E" />
                )}
                <Text style={{ fontSize: 12, fontWeight: '600', flexShrink: 1, color: watchInRange ? '#1D4ED8' : '#92400E' }}>
                  {watchInRange
                    ? `Syncing drills from the watch… ${watchPending > 0 ? `${watchPending} left` : ''}`
                    : `Bring the watch near the phone to sync ${trackingService.drillsAwaitingWatch()} drill${trackingService.drillsAwaitingWatch() === 1 ? '' : 's'}`}
                </Text>
              </View>
            )}
            <Button
              mode="contained"
              disabled={selectedRpe === null}
              onPress={handleSubmitRpe}
              style={{ marginTop: 16 }}
            >
              Save Session
            </Button>
          </Surface>
        </View>
      )}

      {/* ─── Completed Session Summary Dialog with Regime Breakdown ─── */}
      {summaryData && (
        <View style={styles.summaryOverlay}>
          <Surface style={[styles.summaryCard, { backgroundColor: theme.colors.surface }]} elevation={5}>
            <ScrollView showsVerticalScrollIndicator={false} style={{ maxHeight: 520 }}>
              <View style={styles.summaryHeader}>
                <View style={styles.summaryTrophy}>
                  <Icon source="trophy" size={32} color="#F59E0B" />
                </View>
                <Text variant="headlineSmall" style={{ fontWeight: '800', color: theme.colors.onSurface }}>
                  Session Completed!
                </Text>
                <Text variant="bodyMedium" style={{ color: theme.colors.onSurfaceVariant, marginTop: 2 }}>
                  {summaryData.sessionTitle} · {summaryData.date}
                </Text>
              </View>

              <Divider style={{ marginVertical: 14 }} />

              {/* Overall Session Highlights */}
              <View style={styles.summaryStatsRow}>
                <View style={styles.summaryCol}>
                  <Text variant="labelSmall" style={{ color: theme.colors.onSurfaceVariant }}>
                    Total time
                  </Text>
                  <Text variant="titleMedium" style={{ fontWeight: '800', color: theme.colors.onSurface }}>
                    {summaryData.durationFormatted}
                  </Text>
                </View>

                <View style={styles.summaryCol}>
                  <Text variant="labelSmall" style={{ color: theme.colors.onSurfaceVariant }}>
                    Distance
                  </Text>
                  <Text variant="titleMedium" style={{ fontWeight: '800', color: theme.colors.primary }}>
                    {formatMeters(summaryData.meters)}
                  </Text>
                </View>

                <View style={styles.summaryCol}>
                  <Text variant="labelSmall" style={{ color: theme.colors.onSurfaceVariant }}>
                    Steps
                  </Text>
                  <Text variant="titleMedium" style={{ fontWeight: '800', color: theme.colors.primary }}>
                    {summaryData.steps.toLocaleString()}
                  </Text>
                </View>
              </View>

              <View style={[styles.summaryStatsRow, { marginTop: 10 }]}>
                <View style={styles.summaryCol}>
                  <Text variant="labelSmall" style={{ color: theme.colors.onSurfaceVariant }}>
                    JUMPS
                  </Text>
                  <Text variant="titleMedium" style={{ fontWeight: '700', color: '#8E24AA' }}>
                    {summaryData.jumps}
                  </Text>
                </View>

                <View style={styles.summaryCol}>
                  <Text variant="labelSmall" style={{ color: theme.colors.onSurfaceVariant }}>
                    Avg HR
                  </Text>
                  <Text variant="titleMedium" style={{ fontWeight: '700', color: '#D32F2F' }}>
                    {summaryData.avgHeartRate} bpm
                  </Text>
                </View>

                <View style={styles.summaryCol}>
                  <Text variant="labelSmall" style={{ color: theme.colors.onSurfaceVariant }}>
                    Session load
                  </Text>
                  <Text variant="titleMedium" style={{ fontWeight: '700', color: '#F59E0B' }}>
                    {summaryData.playerLoadAU} AU
                  </Text>
                </View>
              </View>

              {/* ─── Regime-by-Regime Scorecard ─── */}
              {summaryData.drillBreakdown && summaryData.drillBreakdown.length > 0 && (
                <View style={{ marginTop: 20 }}>
                  <Text
                    variant="titleSmall"
                    style={{ fontWeight: '800', color: theme.colors.onSurface, marginBottom: 8 }}
                  >
                    Regime Specific Performance Breakdown
                  </Text>

                  {summaryData.drillBreakdown.map((drill, idx) => {
                    const catConfig = getCategoryConfig(drill.category);

                    return (
                      <Surface
                        key={drill.drillId || idx}
                        style={[
                          styles.summaryDrillCard,
                          {
                            backgroundColor: theme.colors.elevation.level1,
                            borderColor: catConfig.color + '33',
                          },
                        ]}
                        elevation={0}
                      >
                        <View style={styles.summaryDrillTop}>
                          <Chip
                            compact
                            style={{ backgroundColor: catConfig.bgColor }}
                            textStyle={{ color: catConfig.color, fontWeight: '800', fontSize: 10 }}
                          >
                            {drill.category}
                          </Chip>
                          <Text
                            variant="labelMedium"
                            style={{ fontWeight: '700', color: theme.colors.onSurface, flex: 1 }}
                            numberOfLines={1}
                          >
                            {drill.drillName}
                          </Text>
                          <Text variant="labelSmall" style={{ color: theme.colors.onSurfaceVariant }}>
                            {drill.durationFormatted}
                          </Text>
                        </View>

                        {/* Targeted Readings for this specific regime */}
                        <View style={styles.summaryDrillMetricsRow}>
                          {getDrillTargetMetrics(drill).map((m) => {
                            const reading: Record<MetricType, [string, string]> = {
                              heartRate: ['♥ Avg / Peak HR', `${drill.avgHeartRate} / ${drill.maxHeartRate} bpm`],
                              steps: ['👟 Steps', `${drill.steps}`],
                              distance: ['📍 Distance', formatMeters(drill.meters)],
                              speed: [
                                '💨 Avg speed',
                                `${drill.totalSeconds > 0 ? ((drill.meters / drill.totalSeconds) * 3.6).toFixed(1) : '0.0'} km/h`,
                              ],
                              jumps: ['⬆ Jumps', formatCountVsTarget(drill.jumps, { sets: drill.sets, reps: drill.targetReps })],
                              reps: ['🔁 Reps', formatCountVsTarget(drill.reps, { sets: drill.sets, reps: drill.targetReps })],
                              playerLoad: ['⚡ Load', `${drill.playerLoadAU} AU`],
                              recovery: ['📉 HR Drop', `-${drill.hrRecoveryDrop} BPM`],
                            };
                            const [label, value] = reading[m] ?? ['', ''];
                            if (!label) return null;
                            return (
                              <Text key={m} variant="bodySmall" style={styles.drillReadingBadge}>
                                {label}: <Text style={{ fontWeight: '700' }}>{value}</Text>
                              </Text>
                            );
                          })}
                        </View>
                      </Surface>
                    );
                  })}
                </View>
              )}

              <Button
                mode="contained"
                onPress={handleCloseSummary}
                style={{ marginTop: 24, borderRadius: 14 }}
                contentStyle={{ height: 48 }}
                labelStyle={{ fontWeight: '700', fontSize: 16 }}
              >
                Done — Return Home
              </Button>
            </ScrollView>
          </Surface>
        </View>
      )}
    </SafeAreaView>
  );
}

// ─── Styles ───────────────────────────────────────────────────

const styles = StyleSheet.create({
  setByHandRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    marginTop: 10,
  },
  syncRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    marginHorizontal: 16,
    marginBottom: 6,
    paddingHorizontal: 10,
    paddingVertical: 5,
    borderRadius: 10,
  },
  safeArea: {
    flex: 1,
  },
  center: {
    justifyContent: 'center',
    alignItems: 'center',
    padding: 24,
  },
  topBar: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: 8,
    paddingVertical: 4,
  },
  headerTitleGroup: {
    alignItems: 'center',
  },
  watchPill: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    marginTop: 2,
  },
  pulseDot: {
    width: 8,
    height: 8,
    borderRadius: 4,
  },
  scrollContent: {
    padding: 16,
    paddingBottom: 32,
    gap: 14,
  },

  // Regime Banner
  regimeBanner: {
    borderRadius: 18,
    padding: 16,
    borderWidth: 1.5,
    gap: 8,
  },
  regimeBannerTop: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
  },
  regimeIconBadge: {
    width: 42,
    height: 42,
    borderRadius: 21,
    alignItems: 'center',
    justifyContent: 'center',
    shadowColor: '#000',
    shadowOpacity: 0.08,
    shadowRadius: 4,
    elevation: 2,
  },

  // Hero Row (Regime Specific 2 Hero Metrics)
  heroRow: {
    flexDirection: 'row',
    gap: 12,
  },
  heroCard: {
    flex: 1,
    borderRadius: 20,
    padding: 16,
    borderWidth: 1.5,
    justifyContent: 'space-between',
    minHeight: 148,
  },
  heroHeaderRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
  },
  heroIconBadge: {
    width: 32,
    height: 32,
    borderRadius: 16,
    alignItems: 'center',
    justifyContent: 'center',
  },
  heroMetricLabel: {
    fontWeight: '600',
    fontSize: 11,
  },
  heroMetricValue: {
    fontWeight: '900',
    letterSpacing: -1,
  },
  heroSubRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
  },

  // Tertiary Readings Strip
  tertiaryStrip: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-around',
    paddingVertical: 10,
    paddingHorizontal: 14,
    borderRadius: 14,
    flexWrap: 'wrap',
    gap: 12,
  },
  tertiaryItem: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
  },

  // Heart Rate Zone Guidance Card
  gaugeCard: {
    borderRadius: 16,
    padding: 14,
    borderWidth: 1,
    gap: 10,
  },
  gaugeHeader: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
  },
  zoneBar: {
    flexDirection: 'row',
    height: 10,
    borderRadius: 5,
    overflow: 'hidden',
    gap: 4,
    marginVertical: 4,
  },
  zoneSegment: {
    flex: 1,
    borderRadius: 4,
  },
  zoneFooter: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
  },

  // Drill Stepper Card
  drillProgressBar: {
    height: 8,
    borderRadius: 4,
  },
  drillControls: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
  },

  // Collapsible All-Sensors Drawer
  allSensorsCard: {
    borderRadius: 16,
    padding: 14,
    borderWidth: 1,
  },
  allSensorsHeader: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
  },
  allSensorsGrid: {
    paddingTop: 4,
  },
  sensorRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
  },
  sensorCol: {
    flex: 1,
    alignItems: 'center',
  },
  sensorLabel: {
    fontWeight: '600',
    fontSize: 11,
    color: '#64748B',
  },
  sensorVal: {
    fontWeight: '800',
    marginTop: 2,
  },

  // Bottom Control Bar
  bottomBar: {
    flexDirection: 'row',
    gap: 12,
    paddingHorizontal: 16,
    paddingVertical: 12,
    borderTopWidth: 1,
  },
  controlButton: {
    flex: 1,
    borderRadius: 14,
  },
  resyncCard: {
    marginHorizontal: 16,
    marginBottom: 8,
    padding: 12,
    borderRadius: 14,
  },

  // Summary Dialog Overlay
  summaryOverlay: {
    ...StyleSheet.absoluteFillObject,
    backgroundColor: 'rgba(0, 0, 0, 0.65)',
    justifyContent: 'center',
    alignItems: 'center',
    padding: 20,
    zIndex: 999,
  },
  summaryCard: {
    width: '100%',
    borderRadius: 24,
    padding: 22,
  },
  summaryHeader: {
    alignItems: 'center',
  },
  summaryTrophy: {
    width: 60,
    height: 60,
    borderRadius: 30,
    backgroundColor: '#FEF3C7',
    alignItems: 'center',
    justifyContent: 'center',
    marginBottom: 10,
  },
  summaryStatsRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
  },
  summaryCol: {
    flex: 1,
    alignItems: 'center',
  },
  summaryDrillCard: {
    borderRadius: 12,
    padding: 10,
    borderWidth: 1,
    marginBottom: 8,
    gap: 6,
  },
  summaryDrillTop: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
  },
  summaryDrillMetricsRow: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 10,
    paddingTop: 2,
  },
  drillReadingBadge: {
    color: '#475569',
    fontSize: 11,
  },
});
