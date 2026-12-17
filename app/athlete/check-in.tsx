import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  Alert,
  RefreshControl,
  StyleSheet,
  Vibration,
  View,
} from 'react-native';
import {
  ActivityIndicator,
  Button,
  Icon,
  Text,
  useTheme,
} from 'react-native-paper';
import { SafeAreaView } from 'react-native-safe-area-context';
import { RevealScrollView } from '@/components/ui/Reveal';
import Svg, { Circle, Line, Rect } from 'react-native-svg';
import { useFocusEffect, useIsFocused } from '@react-navigation/native';

import * as Location from 'expo-location';
import { useRouter } from 'expo-router';

import TrainingRegimeView from '@/components/TrainingRegimeView';
import { EmptyState, Initials, ListGroup, ListRow, M3Card, Meta, ScreenHeader, SectionHeader, StatusChip, Tone } from '@/components/ui/m3';
import VenueMapPreview from '@/components/VenueMapPreview';
import WatchReadinessModal, { WatchTrackingCard } from '@/components/WatchReadinessModal';
import { getJerseyNumbersByAthlete } from '@/lib/coachService';
import { DeviceLink, getActiveDeviceLink } from '@/lib/deviceLink';
import { sendSessionInfoToWatch } from '@/lib/ble-manager';
import {
  CHECK_IN_WINDOW_MINUTES,
  DbSession,
  acceptSession,
  cancelSessionAcceptance,
  flushOfflineQueue,
  getCheckInPhase,
  getCurrentAthleteRecord,
  getNextSessionForAthlete,
  getPendingCheckIns,
  hasAthleteAccepted,
  AthleteRecord,
  athleteLabel,
  formatCountdown,
  getSessionStartGate,
} from '@/lib/sessionService';
import { scheduleSessionReminders } from '@/lib/sessionReminders';
import { getPreciseLocation } from '@/lib/preciseLocation';
import { handSessionToWatch } from '@/lib/watchHandOver';
import { useNow } from '@/lib/useNow';
import { trackingService } from '@/lib/trackingService';
import { prefetchProfileFace } from '@/lib/faceMatch';
import { authenticateOwner, rememberVerifiedForSession, wasVerifiedForSession } from '@/lib/wearerVerification';

/** Reject GPS fixes less accurate than this (meters) when verifying attendance. */
const MAX_ACCEPTABLE_ACCURACY_M = 100;
/** Ignore cached fixes older than this (some phones hand back where the phone was hours ago first). */
const MAX_FIX_AGE_MS = 2 * 60 * 1000;
/**
 * Inside the venue only on a fix at least this precise, or as precise as the venue's radius
 * when that is larger. A 100 m-accurate fix "inside" a 40 m area could really be 100 m
 * away: the athlete could be checked in from outside the venue (pilot 2026-11-26).
 */
const MIN_INSIDE_ACCURACY_M = 25;
/** Automatic check-in waits for this many fixes in a row inside the area (not one GPS jump). */
const AUTO_CHECK_IN_FIXES = 2;
/** With no usable fix after this long, tell the athlete why instead of spinning forever. */
const NO_FIX_HINT_AFTER_MS = 25 * 1000;

/** Great-circle distance in meters between two coordinates. */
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

// ─── Location Radar Visualization ────────────────────────────

interface LocationRadarProps {
  venueName?: string;
  isHome?: boolean;
  radius?: number;
}

function LocationRadar({
  venueName = 'Ormoc Training Venue',
  isHome = false,
  radius = 100,
}: LocationRadarProps) {
  const theme = useTheme();
  const size = 260;
  const cx = size / 2;
  const cy = size / 2;

  if (isHome) {
    return (
      <View style={radarStyles.container}>
        <Svg width={size} height={170} viewBox={`0 0 ${size} 170`}>
          <Rect
            x={0}
            y={0}
            width={size}
            height={170}
            rx={20}
            ry={20}
            fill={theme.colors.primaryContainer}
            opacity={0.25}
          />
          {/* Gentle concentric rings */}
          <Circle
            cx={cx}
            cy={85}
            r={58}
            stroke={theme.colors.primary}
            strokeWidth={1.5}
            strokeDasharray="6,4"
            fill="none"
            opacity={0.35}
          />
          <Circle
            cx={cx}
            cy={85}
            r={30}
            stroke={theme.colors.primary}
            strokeWidth={1}
            fill={theme.colors.primary}
            opacity={0.1}
          />
          <Circle cx={cx} cy={85} r={8} fill={theme.colors.primary} />
        </Svg>

        <View
          style={[
            radarStyles.homeBadge,
            {
              backgroundColor: theme.colors.surface,
              borderColor: theme.colors.outlineVariant,
            },
          ]}
        >
          <Icon source="home-outline" size={16} color={theme.colors.primary} />
          <Text
            variant="labelMedium"
            style={{ color: theme.colors.primary, fontWeight: '700', marginLeft: 6 }}
          >
            At Home Training · No Geofence Required
          </Text>
        </View>
      </View>
    );
  }

  return (
    <View style={radarStyles.container}>
      <Svg width={size} height={size} viewBox={`0 0 ${size} ${size}`}>
        {/* Background fill */}
        <Rect
          x={0}
          y={0}
          width={size}
          height={size}
          rx={20}
          ry={20}
          fill={theme.colors.primaryContainer}
          opacity={0.25}
        />

        {/* Grid lines */}
        {[0.25, 0.5, 0.75, 1].map((fraction) => (
          <React.Fragment key={fraction}>
            <Line
              x1={cx * fraction}
              y1={0}
              x2={cx * fraction}
              y2={size}
              stroke={theme.colors.primary}
              strokeWidth={0.5}
              opacity={0.15}
            />
            <Line
              x1={cx + cx * fraction}
              y1={0}
              x2={cx + cx * fraction}
              y2={size}
              stroke={theme.colors.primary}
              strokeWidth={0.5}
              opacity={0.15}
            />
            <Line
              x1={0}
              y1={cy * fraction}
              x2={size}
              y2={cy * fraction}
              stroke={theme.colors.primary}
              strokeWidth={0.5}
              opacity={0.15}
            />
            <Line
              x1={0}
              y1={cy + cy * fraction}
              x2={size}
              y2={cy + cy * fraction}
              stroke={theme.colors.primary}
              strokeWidth={0.5}
              opacity={0.15}
            />
          </React.Fragment>
        ))}

        {/* Dashed concentric circles (geofence rings) */}
        <Circle
          cx={cx}
          cy={cy}
          r={95}
          stroke={theme.colors.primary}
          strokeWidth={1.5}
          strokeDasharray="6,4"
          fill="none"
          opacity={0.4}
        />
        <Circle
          cx={cx}
          cy={cy}
          r={60}
          stroke={theme.colors.primary}
          strokeWidth={1.5}
          strokeDasharray="6,4"
          fill="none"
          opacity={0.3}
        />

        {/* Inner zone fill */}
        <Circle
          cx={cx}
          cy={cy}
          r={60}
          fill={theme.colors.primary}
          opacity={0.08}
        />

        {/* User location dot */}
        <Circle cx={cx} cy={cy - 8} r={10} fill="#E8763E" opacity={0.9} />
        <Circle cx={cx} cy={cy - 8} r={5} fill="#F59E4E" />
      </Svg>

      {/* Venue label overlay */}
      <View
        style={[
          radarStyles.venueLabel,
          {
            backgroundColor: theme.colors.surface,
            borderColor: theme.colors.outlineVariant,
          },
        ]}
      >
        <Text
          variant="labelSmall"
          style={{ color: theme.colors.onSurface, fontWeight: '700', fontSize: 11 }}
          numberOfLines={1}
        >
          📍 {venueName}
        </Text>
        <Text
          variant="labelSmall"
          style={{ color: theme.colors.onSurfaceVariant, fontSize: 10, marginTop: 1 }}
        >
          Geofence: {radius}m radius
        </Text>
      </View>
    </View>
  );
}

const radarStyles = StyleSheet.create({
  container: {
    alignItems: 'center',
    justifyContent: 'center',
    marginTop: 8,
  },
  venueLabel: {
    position: 'absolute',
    bottom: 24,
    left: 20,
    right: 20,
    paddingHorizontal: 12,
    paddingVertical: 6,
    borderRadius: 8,
    borderWidth: 1,
  },
  homeBadge: {
    position: 'absolute',
    bottom: 20,
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: 12,
    paddingVertical: 7,
    borderRadius: 8,
    borderWidth: 1,
  },
});

// ─── Main Screen ─────────────────────────────────────────────

export default function CheckInScreen() {
  const theme = useTheme();
  const router = useRouter();
  // The scheduled session can leave the check-in window while the watch is recording.
  const [activeTitle, setActiveTitle] = useState<string | null>(() => {
    const run = trackingService.getState();
    return run.isActive ? run.sessionTitle || 'Training session' : null;
  });
  const [watchFinished, setWatchFinished] = useState(() => trackingService.getState().watchFinished);
  useEffect(() => trackingService.subscribe((run) => {
    setWatchFinished(run.watchFinished);
    setActiveTitle(run.isActive ? run.sessionTitle || 'Training session' : null);
  }), []);

  const [athleteRecord, setAthleteRecord] = useState<AthleteRecord | null>(null);
  // Teammates' jersey numbers, for the accepted-athletes list
  const [jerseyById, setJerseyById] = useState<Map<number, string>>(new Map());
  const [upcomingSession, setUpcomingSession] = useState<DbSession | null>(null);
  const [deviceLink, setDeviceLink] = useState<DeviceLink | null>(null);
  const [showWatchModal, setShowWatchModal] = useState(false);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [accepting, setAccepting] = useState(false);
  const [cancelling, setCancelling] = useState(false);
  const [showAttendees, setShowAttendees] = useState(false);
  const [pendingSync, setPendingSync] = useState(false);
  const lastFix = useRef<{ latitude: number; longitude: number; accuracy: number | null } | null>(
    null
  );

  const loadData = useCallback(async (isRefresh = false) => {
    try {
      if (isRefresh) setRefreshing(true);
      await flushOfflineQueue().catch(() => undefined);
      // Independent requests run together instead of one after another
      const [athlete, session, pend] = await Promise.all([
        getCurrentAthleteRecord({ force: isRefresh }),
        // Skips sessions this athlete already finished
        getNextSessionForAthlete({ force: isRefresh }),
        getPendingCheckIns(),
      ]);
      if (athlete) {
        setAthleteRecord(athlete);
        if (athlete.userId) {
          try {
            const link = await getActiveDeviceLink(athlete.userId);
            setDeviceLink(link);
          } catch {}
        }
      }
      // A check-in still waiting to sync (made offline / on a slow connection) is a check-in:
      // without it the athlete was shown "Check In" again and asked for another face check
      const mine = session
        ? pend.filter(
            (p) =>
              String(p.sessionId) === String(session.id) &&
              (!athlete || Number(p.athleteId) === Number(athlete.id))
          )
        : [];
      const missing = mine.filter(
        (p) => !(session?.acceptedAthletes ?? []).some((a) => Number(a.athleteId) === Number(p.athleteId))
      );
      setUpcomingSession(
        session && missing.length > 0
          ? {
              ...session,
              acceptedAthletes: [
                ...(session.acceptedAthletes ?? []),
                ...missing.map((p) => ({
                  athleteId: p.athleteId,
                  athleteName: p.athleteName,
                  username: p.username,
                  status: p.status,
                  acceptedAt: p.acceptedAt,
                })),
              ],
            }
          : session
      );
      getJerseyNumbersByAthlete().then(setJerseyById).catch(() => undefined);
      setPendingSync(mine.length > 0);
    } catch (err) {
      console.error('Failed to load check-in data:', err);
    } finally {
      setLoading(false);
      if (isRefresh) setRefreshing(false);
    }
  }, []);

  useFocusEffect(
    useCallback(() => {
      loadData(false);
    }, [loadData])
  );

  // ─── Live geofence tracking ───
  const [distance, setDistance] = useState<number | null>(null);
  // Athlete's latest trustworthy GPS fix (shown on the venue map)
  const [myPos, setMyPos] = useState<{ latitude: number; longitude: number } | null>(null);
  const [locStatus, setLocStatus] = useState<'checking' | 'denied' | 'ok'>('checking');
  // Accuracy (m) of the fix behind `distance`, shown next to it so a bad reading is obvious
  const [fixAccuracy, setFixAccuracy] = useState<number | null>(null);
  // No usable fix for a while (no GPS signal indoors, or a phone without Google Play services)
  const [noFixYet, setNoFixYet] = useState(false);
  const autoAttemptedFor = useRef<string | null>(null);
  // Fixes in a row that put the athlete inside the venue area (see AUTO_CHECK_IN_FIXES)
  const [insideFixes, setInsideFixes] = useState(0);
  // Check In pressed while the last fix said "outside": getting a fresh, precise one
  const [checkingLocation, setCheckingLocation] = useState(false);

  // Prepare the profile picture for face checks while online (they also work offline later)
  useEffect(() => {
    prefetchProfileFace();
  }, []);
  const checkInRef = useRef<(auto: boolean) => Promise<void>>(async () => {});

  const venueLat = upcomingSession?.latitude;
  const venueLng = upcomingSession?.longitude;
  const radius = upcomingSession?.geofenceRadius || 100;
  const sessionKey = upcomingSession ? String(upcomingSession.id) : null;
  const needsGeofence =
    !activeTitle &&
    !!upcomingSession &&
    upcomingSession.locationType === 'venue' &&
    venueLat != null &&
    venueLng != null;
  const alreadyIn = hasAthleteAccepted(upcomingSession, athleteRecord?.id);
  // Inside only when the fix is precise enough to tell (see MIN_INSIDE_ACCURACY_M)
  const insideAccuracyM = Math.max(MIN_INSIDE_ACCURACY_M, radius);
  const fixPreciseEnough = fixAccuracy == null || fixAccuracy <= insideAccuracyM;
  const insideGeofence = distance != null && distance <= radius && fixPreciseEnough;

  // The face check is done here, at check-in (Start doesn't open the camera). Checked in
  // without it (the automatic check-in's face check failed, or checked in on another phone):
  // the athlete verifies with "Verify face" before they can start.
  const [faceVerified, setFaceVerified] = useState<boolean | null>(null);
  const [verifyingFace, setVerifyingFace] = useState(false);
  useEffect(() => {
    let cancelled = false;
    setFaceVerified(null);
    if (!upcomingSession) return;
    wasVerifiedForSession(upcomingSession).then((v) => {
      if (!cancelled) setFaceVerified(v);
    });
    return () => {
      cancelled = true;
    };
  }, [sessionKey, alreadyIn]); // eslint-disable-line react-hooks/exhaustive-deps

  const handleVerifyFace = async () => {
    if (!upcomingSession || verifyingFace) return;
    setVerifyingFace(true);
    try {
      const owner = await authenticateOwner('Verify it’s you for this session');
      if (!owner.ok) {
        if (owner.reason !== 'cancelled') Alert.alert('Not Verified', owner.message);
        return;
      }
      await rememberVerifiedForSession(upcomingSession);
      setFaceVerified(true);
    } finally {
      setVerifyingFace(false);
    }
  };

  // Re-evaluate the check-in window every 15s
  const [nowTick, setNowTick] = useState(() => new Date());
  useEffect(() => {
    const t = setInterval(() => setNowTick(new Date()), 15000);
    return () => clearInterval(t);
  }, []);
  const windowInfo = upcomingSession ? getCheckInPhase(upcomingSession, nowTick) : null;

  // Checking in confirms attendance; tracking unlocks at the scheduled start time
  const now = useNow(1000, !!upcomingSession);
  const startGate = getSessionStartGate(upcomingSession, now);
  const fmtClock = (d: Date | null) =>
    d ? d.toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' }) : '';

  // Tell a checked-in athlete the moment the session can start
  const startWasLockedRef = useRef<boolean | null>(null);
  const checkedIn = hasAthleteAccepted(upcomingSession, athleteRecord?.id);
  useEffect(() => {
    const locked = !startGate.canStart;
    const wasLocked = startWasLockedRef.current;
    startWasLockedRef.current = locked;
    if (wasLocked === true && !locked && startGate.reason === 'ok' && checkedIn) {
      // The notification itself is scheduled ahead (sessionReminders.ts), so it also
      // comes with the app closed; here just buzz while the screen is open
      Vibration.vibrate([0, 400, 200, 400]);
    }
  }, [startGate.canStart, startGate.reason, checkedIn, upcomingSession?.title]);
  const windowPhase = windowInfo?.phase ?? 'not_open';
  const windowOpen = windowPhase === 'open' || windowPhase === 'late';
  const fmtTime = (d: Date | null) =>
    d ? d.toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' }) : '';

  // This tab stays mounted, so GPS would otherwise run on every screen. On screen: precise
  // and frequent. Hidden: slower updates only while an automatic check-in could still happen.
  const isFocused = useIsFocused();
  const gpsMode: 'off' | 'onScreen' | 'background' = !needsGeofence
    ? 'off'
    : isFocused
    ? 'onScreen'
    : windowOpen && !alreadyIn
    ? 'background'
    : 'off';

  useEffect(() => {
    if (gpsMode === 'off' || venueLat == null || venueLng == null) {
      setDistance(null);
      setFixAccuracy(null);
      setNoFixYet(false);
      setInsideFixes(0);
      return;
    }
    let sub: Location.LocationSubscription | null = null;
    let cancelled = false;
    let gotUsableFix = false;
    setNoFixYet(false);
    const noFixTimer = setTimeout(() => {
      if (!cancelled && !gotUsableFix) setNoFixYet(true);
    }, NO_FIX_HINT_AFTER_MS);

    (async () => {
      try {
        const { status } = await Location.requestForegroundPermissionsAsync();
        if (status !== 'granted') {
          if (!cancelled) setLocStatus('denied');
          return;
        }
        // distanceInterval 0: keep reporting while the phone stands still. With 5-10 m, a phone
        // that was already at the venue (not moving) got one early, rough fix and no more, so
        // it stayed "outside" and the automatic check-in (two fixes inside) never came
        // (pilot 2026-11-30).
        sub = await Location.watchPositionAsync(
          gpsMode === 'onScreen'
            ? { accuracy: Location.Accuracy.BestForNavigation, distanceInterval: 0, timeInterval: 2000 }
            : { accuracy: Location.Accuracy.High, distanceInterval: 0, timeInterval: 10000 },
          (pos) => {
            if (cancelled) return;
            setLocStatus('ok');
            lastFix.current = {
              latitude: pos.coords.latitude,
              longitude: pos.coords.longitude,
              accuracy: pos.coords.accuracy ?? null,
            };
            // Ignore spoofed (mock), very imprecise, or stale cached fixes
            if (
              (pos as any).mocked === true ||
              (pos.coords.accuracy != null && pos.coords.accuracy > MAX_ACCEPTABLE_ACCURACY_M) ||
              (pos.timestamp != null && Date.now() - pos.timestamp > MAX_FIX_AGE_MS)
            ) {
              setDistance(null);
              setFixAccuracy(null);
              setInsideFixes(0);
              return;
            }
            gotUsableFix = true;
            setNoFixYet(false);
            setFixAccuracy(pos.coords.accuracy ?? null);
            setMyPos({ latitude: pos.coords.latitude, longitude: pos.coords.longitude });
            const d = distanceMeters(pos.coords.latitude, pos.coords.longitude, venueLat, venueLng);
            setDistance(d);
            const r = radius;
            const inside =
              d <= r && (pos.coords.accuracy == null || pos.coords.accuracy <= Math.max(MIN_INSIDE_ACCURACY_M, r));
            setInsideFixes((n) => (inside ? n + 1 : 0));
          }
        );
        if (cancelled) sub.remove();
      } catch (err) {
        console.warn('Geofence watch failed:', err);
        if (!cancelled) setLocStatus('denied');
      }
    })();

    return () => {
      cancelled = true;
      clearTimeout(noFixTimer);
      sub?.remove();
    };
  }, [gpsMode, venueLat, venueLng, sessionKey, radius]);

  // Auto check-in the moment the athlete enters the geofence
  useEffect(() => {
    if (
      needsGeofence &&
      windowOpen &&
      insideGeofence &&
      insideFixes >= AUTO_CHECK_IN_FIXES &&
      !alreadyIn &&
      athleteRecord &&
      sessionKey &&
      autoAttemptedFor.current !== sessionKey
    ) {
      autoAttemptedFor.current = sessionKey;
      checkInRef.current(true);
    }
  }, [needsGeofence, windowOpen, insideGeofence, insideFixes, alreadyIn, athleteRecord, sessionKey]);

  const handleCheckIn = async (auto = false) => {
    if (!upcomingSession) return;

    if (!athleteRecord) {
      if (!auto) Alert.alert('Error', 'Unable to retrieve your Athlete ID. Please sign in again.');
      return;
    }

    if (!windowOpen) {
      if (!auto) {
        Alert.alert(
          windowPhase === 'ended' ? 'Session Ended' : 'Check-in Not Open Yet',
          windowPhase === 'ended'
            ? 'This session has already ended.'
            : `Check-in opens ${CHECK_IN_WINDOW_MINUTES} minutes before the start time (${fmtTime(windowInfo?.opensAt ?? null)}).`
        );
      }
      return;
    }

    if (needsGeofence && !insideGeofence) {
      // Automatic attempts stay quiet (it tries again as new fixes come in)
      if (auto) return;
      // Before saying "outside": a fresh GPS fix now, at the highest accuracy. The last fix
      // can be an old or rough one; the athlete standing in the venue shouldn't be told
      // they're outside because of it.
      setCheckingLocation(true);
      const fix = await getPreciseLocation({ maxWaitMs: 15_000 }).catch(() => null);
      setCheckingLocation(false);
      let dist = distance;
      let acc = fixAccuracy;
      if (fix && venueLat != null && venueLng != null) {
        dist = distanceMeters(fix.latitude, fix.longitude, venueLat, venueLng);
        acc = fix.accuracy;
        setDistance(dist);
        setFixAccuracy(acc);
        setMyPos({ latitude: fix.latitude, longitude: fix.longitude });
      }
      const precise = acc == null || acc <= insideAccuracyM;
      if (dist == null || dist > radius || !precise) {
        Alert.alert(
          'Outside Training Venue',
          dist == null
            ? 'Your location could not be verified. Enable location services and try again.'
            : dist <= radius && !precise
              ? `Your location is only accurate to about ${Math.round(acc ?? 0)}m, not enough to confirm you're inside the ${radius}m venue area. Step outside or near a window and try again.`
              : `You are about ${Math.round(dist)}m from the venue. Move within ${radius}m to be marked present.` +
                (dist > radius * 3
                  ? "\n\nIf you are at the venue, its pin may be in the wrong place: ask your coach to check it on the session's map."
                  : '')
        );
        return;
      }
      // Inside on the fresh fix: carry on with the check-in
    }

    // Only the athlete can check themselves in: face check against their profile picture
    // (the phone is already confirmed to be inside the venue area above)
    const owner = await authenticateOwner('Verify it’s you to check in');
    if (!owner.ok) {
      // Auto check-in: stay quiet; the Check In button is still there to try again
      if (!auto) Alert.alert('Check-in Not Verified', owner.message);
      return;
    }
    // This face check also covers starting the session (Start doesn't check again)
    await rememberVerifiedForSession(upcomingSession);
    setFaceVerified(true);

    setAccepting(true);
    try {
      const res = await acceptSession(
        upcomingSession.id,
        {
          athleteId: athleteRecord.id,
          athleteName: athleteRecord.fullName,
          username: athleteRecord.username,
          status: windowPhase === 'late' ? 'late' : 'accepted',
        },
        lastFix.current ?? undefined
      );
      setPendingSync(!!res.pending);

      if (!res.success) {
        autoAttemptedFor.current = null;
        Alert.alert('Check-in Failed', res.message || 'Your check-in could not be saved. Please try again.');
        return;
      }
      // Saved (or queued offline), but the refreshed session didn't come back: e.g. a
      // queued check-in, or a slow reload. Show this athlete as checked in all the same, so
      // they aren't left with no confirmation and asked for another face check.
      const session: DbSession = res.session ?? {
        ...upcomingSession,
        acceptedAthletes: [
          ...(upcomingSession.acceptedAthletes ?? []).filter(
            (a) => Number(a.athleteId) !== Number(athleteRecord.id)
          ),
          {
            athleteId: athleteRecord.id,
            athleteName: athleteRecord.fullName,
            username: athleteRecord.username,
            status: windowPhase === 'late' ? 'late' : 'accepted',
            acceptedAt: new Date().toISOString(),
          },
        ],
      };

      setUpcomingSession(session);
      // "Your session is starting" reminder at the start time, even with the app closed
      scheduleSessionReminders(session).catch(() => undefined);

      // Refresh device link. The check-in is already saved: a failure here (offline) must
      // not turn its confirmation into an error
      if (athleteRecord.userId) {
        const link = await getActiveDeviceLink(athleteRecord.userId).catch(() => null);
        if (link) setDeviceLink(link);
        // Watch home screen: this session's venue (or "At Home")
        if (link?.watch_node_id) {
          // Face check just passed: hand the session to the watch, so the athlete can start
          // it from the wrist at the start time (delivered when the watch is in range)
          handSessionToWatch({
            session,
            athleteId: athleteRecord.id,
            athleteName: athleteRecord.fullName,
            jerseyNumber: athleteRecord.jerseyNumber,
            watchName: link.watch_name,
          }).catch(() => undefined);
          sendSessionInfoToWatch(link.watch_node_id, {
            title: session.title,
            venueName: session.venueName,
            locationType: session.locationType,
            date: session.date,
            startTime: session.startTime,
          }).catch(() => undefined);
        }
      }

      Alert.alert(
        auto ? 'Attendance Recorded ✓' : 'Check-in Confirmed! ✓',
        `${auto ? 'You arrived within the venue geofence. ' : ''}${
          res.pending
            ? 'You appear to be offline, so your check-in (with its real arrival time) is saved on this phone and will sync to your Coach automatically once you have a connection.'
            : `Your check-in has been registered with your Coach under ${athleteLabel(athleteRecord)}.`
        }\n\n${
          getSessionStartGate(session).canStart
            ? 'The session has started — tap Start Session when your watch is ready.'
            : `The session starts at ${fmtClock(getSessionStartGate(session).startsAt)}. Start Session unlocks then; you can check your watch now.`
        }`,
        getSessionStartGate(session).canStart
          ? [
              { text: 'Later', style: 'cancel' },
              { text: 'Start Session', onPress: () => setShowWatchModal(true) },
            ]
          : [{ text: 'OK' }]
      );
    } catch (err: any) {
      autoAttemptedFor.current = null;
      Alert.alert('Error', err.message || 'Failed to check in for session.');
    } finally {
      setAccepting(false);
    }
  };
  checkInRef.current = handleCheckIn;

  const handleCancelCheckIn = () => {
    if (!upcomingSession || !athleteRecord) return;

    Alert.alert(
      'Cancel Check-in',
      'Are you sure you want to cancel your check-in for this session?',
      [
        { text: 'Keep Check-in', style: 'cancel' },
        {
          text: 'Cancel Check-in',
          style: 'destructive',
          onPress: async () => {
            setCancelling(true);
            try {
              const res = await cancelSessionAcceptance(upcomingSession.id, athleteRecord.id);
              if (res.success) {
                // No longer checked in: clear it from the watch home screen
                sendSessionInfoToWatch(deviceLink?.watch_node_id, null).catch(() => undefined);
              }
              if (res.success && res.session) {
                setUpcomingSession(res.session);
              }
            } catch (err: any) {
              Alert.alert('Error', err.message || 'Failed to cancel check-in.');
            } finally {
              setCancelling(false);
            }
          },
        },
      ]
    );
  };

  if (activeTitle) {
    return (
      <SafeAreaView edges={['top']} style={[styles.safeArea, { backgroundColor: theme.colors.background }]}>
        <ScreenHeader title="Check in" />
        <View style={ui.content}>
          <M3Card>
            <Text variant="labelLarge" style={{ color: theme.colors.primary }}>
              {watchFinished ? 'Session finished' : 'Session in progress'}
            </Text>
            <Text variant="titleLarge" style={{ marginVertical: 12 }}>{activeTitle}</Text>
            <Button
              mode="contained"
              icon="play"
              onPress={() => {
                if (trackingService.getState().isActive) router.navigate('/athlete/live-tracking');
              }}
            >
              {watchFinished ? 'Rate and save session' : 'Continue session'}
            </Button>
          </M3Card>
        </View>
      </SafeAreaView>
    );
  }

  if (loading) {
    return (
      <SafeAreaView
        style={[
          styles.safeArea,
          styles.loadingContainer,
          { backgroundColor: theme.colors.background },
        ]}
      >
        <ActivityIndicator size="large" color={theme.colors.primary} />
      </SafeAreaView>
    );
  }

  const isAccepted = hasAthleteAccepted(upcomingSession, athleteRecord?.id);
  const attendees = upcomingSession?.acceptedAthletes || [];
  const isHome = upcomingSession?.locationType === 'at_home';
  const venueDisplay = isHome
    ? 'At Home'
    : upcomingSession?.venueName || 'Ormoc Training Venue';

  const accText = fixAccuracy != null ? `, GPS ±${Math.round(fixAccuracy)} m` : '';
  // One line about where the athlete is, with a color that says "good / not yet / problem"
  const locationLine: { text: string; tone: Tone; icon: string } | null = !needsGeofence
    ? null
    : !windowOpen
      ? windowPhase === 'ended'
        ? { text: 'This session has ended', tone: 'neutral', icon: 'calendar-remove-outline' }
        : { text: `Check-in opens at ${fmtTime(windowInfo?.opensAt ?? null)}`, tone: 'neutral', icon: 'clock-outline' }
      : locStatus === 'denied'
        ? { text: 'Turn on location to check in at the venue', tone: 'bad', icon: 'map-marker-off-outline' }
        : distance == null
          ? noFixYet
            ? {
                text: 'Can’t get a precise location. Step outside or near a window, and make sure location is set to high accuracy.',
                tone: 'warn',
                icon: 'crosshairs-question',
              }
            : { text: 'Finding your location…', tone: 'neutral', icon: 'crosshairs-gps' }
          : insideGeofence
            ? { text: `You’re at the venue (${Math.round(distance)} m away${accText})`, tone: 'good', icon: 'map-marker-check-outline' }
            : distance <= radius && !fixPreciseEnough
            ? { text: `Location not precise enough yet${accText}. Step outside or near a window.`, tone: 'warn', icon: 'crosshairs-question' }
            : { text: `${Math.round(distance)} m away${accText}. Get within ${radius} m to check in.`, tone: 'warn', icon: 'map-marker-distance' };

  return (
    <SafeAreaView edges={['top']} style={[styles.safeArea, { backgroundColor: theme.colors.background }]}>
      <ScreenHeader title="Check in" />
      <RevealScrollView
        contentContainerStyle={ui.content}
        showsVerticalScrollIndicator={false}
        refreshControl={
          <RefreshControl
            refreshing={refreshing}
            onRefresh={() => loadData(true)}
            tintColor={theme.colors.primary}
            colors={[theme.colors.primary]}
          />
        }
      >
        {!upcomingSession ? (
          <EmptyState
            icon="calendar-blank-outline"
            title="No session to check in to"
            body="When your coach schedules training, you can check in here."
            action={{ label: 'Refresh', icon: 'refresh', onPress: () => loadData(true) }}
            style={{ paddingTop: 48 }}
          />
        ) : (
          <>
            {/* ─── Where and when ─── */}
            <M3Card>
              <Text variant="titleLarge" style={{ color: theme.colors.onSurface, fontWeight: '700' }}>
                {upcomingSession.title}
              </Text>
              <View style={{ gap: 6, marginTop: 8, marginBottom: 12 }}>
                <Meta icon="calendar-clock" text={`${upcomingSession.date} · ${upcomingSession.startTime}–${upcomingSession.endTime}`} />
                <Meta icon={isHome ? 'home-outline' : 'map-marker-outline'} text={isHome ? 'At home' : venueDisplay} />
              </View>
              {/* The venue the coach pinned, on a real map (illustration for at-home
                  sessions, or venues saved without coordinates) */}
              {!isHome && venueLat != null && venueLng != null ? (
                <VenueMapPreview
                  latitude={venueLat}
                  longitude={venueLng}
                  radius={upcomingSession.geofenceRadius || 100}
                  venueName={venueDisplay}
                  athletePosition={myPos}
                  inside={insideGeofence}
                />
              ) : (
                <LocationRadar venueName={venueDisplay} isHome={isHome} radius={upcomingSession.geofenceRadius || 100} />
              )}
              {locationLine && (
                <StatusChip icon={locationLine.icon} label={locationLine.text} tone={locationLine.tone} style={{ marginTop: 12, alignSelf: 'stretch', height: undefined, paddingVertical: 6 }} />
              )}
            </M3Card>

            {/* ─── Step 1: check in ─── */}
            <M3Card>
              <View style={ui.stepHead}>
                <StepNumber n={1} done={isAccepted} />
                <View style={{ flex: 1 }}>
                  <Text variant="titleMedium" style={{ color: theme.colors.onSurface, fontWeight: '600' }}>
                    {isAccepted ? 'Checked in' : 'Check in'}
                  </Text>
                  <Text variant="bodyMedium" style={{ color: theme.colors.onSurfaceVariant }}>
                    {isAccepted
                      ? pendingSync
                        ? 'Saved on your phone. It will reach your coach when you’re online.'
                        : 'Your coach can see you’re here.'
                      : `Opens ${CHECK_IN_WINDOW_MINUTES} min before ${upcomingSession.startTime}. After the start you’re marked late.`}
                  </Text>
                </View>
              </View>
              {isAccepted ? (
                <>
                  {faceVerified === false && (
                    <>
                      <Text variant="bodyMedium" style={{ color: theme.colors.error, marginTop: 12 }}>
                        Verify your face to start training: it’s checked here, not at Start.
                      </Text>
                      <Button
                        mode="contained"
                        icon="face-recognition"
                        onPress={handleVerifyFace}
                        loading={verifyingFace}
                        disabled={verifyingFace}
                        contentStyle={{ height: 48 }}
                        style={{ marginTop: 8 }}
                      >
                        {verifyingFace ? 'Verifying…' : 'Verify face'}
                      </Button>
                    </>
                  )}
                  <Button
                    mode="text"
                    compact
                    textColor={theme.colors.error}
                    onPress={handleCancelCheckIn}
                    loading={cancelling}
                    disabled={cancelling}
                    style={{ alignSelf: 'flex-start', marginLeft: 44 }}
                  >
                    Cancel check-in
                  </Button>
                </>
              ) : (
                <Button
                  mode="contained"
                  icon="map-marker-check-outline"
                  onPress={() => handleCheckIn(false)}
                  loading={accepting || checkingLocation}
                  disabled={accepting || checkingLocation || !windowOpen}
                  contentStyle={{ height: 48 }}
                  style={{ marginTop: 12 }}
                >
                  {checkingLocation
                    ? 'Checking your location…'
                    : accepting
                      ? 'Checking in…'
                      : windowPhase === 'late'
                        ? 'Check in (late)'
                        : 'Check in'}
                </Button>
              )}
            </M3Card>

            {/* ─── Step 2: start training with the watch ─── */}
            <M3Card>
              <View style={[ui.stepHead, { marginBottom: 12 }]}>
                <StepNumber n={2} done={false} disabled={!isAccepted} />
                <View style={{ flex: 1 }}>
                  <Text
                    variant="titleMedium"
                    style={{ color: isAccepted ? theme.colors.onSurface : theme.colors.onSurfaceVariant, fontWeight: '600' }}
                  >
                    Start training
                  </Text>
                  <Text variant="bodyMedium" style={{ color: theme.colors.onSurfaceVariant }}>
                    {!isAccepted
                      ? 'Available after you check in.'
                      : startGate.reason === 'ended'
                        ? 'This session has ended.'
                        : startGate.canStart
                          ? 'Your watch records the session.'
                          : `Opens at ${fmtClock(startGate.startsAt)} (in ${formatCountdown(startGate.startsAt!, now)}).`}
                  </Text>
                </View>
              </View>
              {isAccepted && (
                <WatchTrackingCard
                  deviceLink={deviceLink}
                  schedule={upcomingSession}
                  onVerifyPress={() => setShowWatchModal(true)}
                  onSetupPress={() => router.push('/athlete/smartwatch-setup' as any)}
                  onLiveTrackingPress={() => setShowWatchModal(true)}
                />
              )}
            </M3Card>

            {/* ─── Training plan ─── */}
            <TrainingRegimeView drills={upcomingSession.drills || []} title="Training plan" />

            {/* ─── Teammates ─── */}
            {attendees.length > 0 && (
              <>
                <SectionHeader
                  title={`Teammates going (${attendees.length})`}
                  action={{ label: showAttendees ? 'Hide' : 'Show', onPress: () => setShowAttendees(!showAttendees) }}
                />
                {showAttendees && (
                  <ListGroup>
                    {attendees.map((item, idx) => {
                      const isMe = item.athleteId === athleteRecord?.id;
                      const jersey = jerseyById.get(item.athleteId);
                      return (
                        <ListRow
                          key={idx}
                          title={`${item.athleteName}${isMe ? ' (you)' : ''}`}
                          subtitle={jersey ? `#${jersey}` : undefined}
                          left={<Initials name={item.athleteName} size={36} tone={isMe ? 'primary' : 'neutral'} />}
                        />
                      );
                    })}
                  </ListGroup>
                )}
              </>
            )}
          </>
        )}
      </RevealScrollView>

      {/* ─── Watch Readiness & Movement Tracking Modal ─── */}
      <WatchReadinessModal
        visible={showWatchModal}
        onDismiss={() => setShowWatchModal(false)}
        athleteId={athleteRecord?.id}
        jerseyNumber={athleteRecord?.jerseyNumber}
        athleteName={athleteRecord?.fullName}
        userId={athleteRecord?.userId}
        sessionTitle={upcomingSession?.title}
        drillCount={upcomingSession?.drills?.length}
        totalDurationMinutes={upcomingSession?.totalDurationMinutes}
        drills={upcomingSession?.drills}
        schedule={upcomingSession}
      />
    </SafeAreaView>
  );
}

/** Numbered step marker; turns into a check when the step is done. */
function StepNumber({ n, done, disabled }: { n: number; done: boolean; disabled?: boolean }) {
  const theme = useTheme();
  const bg = done ? theme.colors.primary : disabled ? theme.colors.surfaceVariant : theme.colors.primaryContainer;
  const fg = done ? theme.colors.onPrimary : disabled ? theme.colors.onSurfaceVariant : theme.colors.onPrimaryContainer;
  return (
    <View style={[ui.step, { backgroundColor: bg }]}>
      {done ? <Icon source="check" size={18} color={fg} /> : <Text variant="labelLarge" style={{ color: fg, fontWeight: '700' }}>{n}</Text>}
    </View>
  );
}

const ui = StyleSheet.create({
  content: { padding: 16, paddingTop: 4, paddingBottom: 32, gap: 12 },
  stepHead: { flexDirection: 'row', alignItems: 'flex-start', gap: 12 },
  step: { width: 32, height: 32, borderRadius: 16, alignItems: 'center', justifyContent: 'center' },
});

// ─── Styles ──────────────────────────────────────────────────

const styles = StyleSheet.create({
  safeArea: {
    flex: 1,
  },
  loadingContainer: {
    justifyContent: 'center',
    alignItems: 'center',
  },
  scrollContent: {
    padding: 20,
    paddingBottom: 36,
    gap: 16,
  },
  titleRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'flex-start',
    marginBottom: 4,
  },
  pageTitle: {
    fontWeight: '700',
  },

  // Session + Location card
  sessionCard: {
    borderRadius: 20,
  },
  sessionHeaderRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'flex-start',
    marginBottom: 8,
  },
  emptyContent: {
    alignItems: 'center',
    paddingVertical: 36,
    paddingHorizontal: 16,
  },

  // Status row
  statusRow: {
    flexDirection: 'row',
    alignItems: 'center',
    marginTop: 14,
    gap: 8,
  },
  statusDot: {
    width: 10,
    height: 10,
    borderRadius: 5,
  },

  // Accepted Banner
  acceptedBanner: {
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: '#E8F5E9',
    borderColor: '#A5D6A7',
    borderWidth: 1,
    borderRadius: 14,
    padding: 14,
    gap: 12,
  },

  // Check-in button
  checkInButton: {
    borderRadius: 16,
    marginTop: 2,
  },
  checkInButtonContent: {
    height: 56,
  },
  checkInButtonLabel: {
    fontSize: 16,
    fontWeight: '700',
    letterSpacing: 0.3,
  },

  // Disclaimer
  disclaimer: {
    textAlign: 'center',
    fontStyle: 'italic',
    lineHeight: 18,
    paddingHorizontal: 16,
  },

  // Window status
  windowCard: {
    borderRadius: 16,
  },
  windowCardContent: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    gap: 12,
  },
  windowCardText: {
    flex: 1,
    flexShrink: 1,
  },

  // Accepted Teammates Roster
  rosterCard: {
    borderRadius: 16,
    borderWidth: 1,
    padding: 16,
  },
  rosterHeader: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
  },
  rosterList: {
    gap: 10,
  },
  attendeeRow: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingVertical: 4,
  },
});
