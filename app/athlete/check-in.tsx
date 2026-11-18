import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  Alert,
  RefreshControl,
  ScrollView,
  StyleSheet,
  Vibration,
  View,
} from 'react-native';
import {
  ActivityIndicator,
  Avatar,
  Button,
  Card,
  Chip,
  Divider,
  Icon,
  Surface,
  Text,
  useTheme,
} from 'react-native-paper';
import { SafeAreaView } from 'react-native-safe-area-context';
import Svg, { Circle, Line, Rect } from 'react-native-svg';
import { useFocusEffect, useIsFocused } from '@react-navigation/native';

import * as Location from 'expo-location';
import { useRouter } from 'expo-router';

import TrainingRegimeView from '@/components/TrainingRegimeView';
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
import { useNow } from '@/lib/useNow';
import { prefetchProfileFace } from '@/lib/faceMatch';
import { authenticateOwner, rememberVerifiedForSession, sessionVerifyKey } from '@/lib/wearerVerification';

/** Reject GPS fixes less accurate than this (meters) when verifying attendance. */
const MAX_ACCEPTABLE_ACCURACY_M = 100;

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
      setUpcomingSession(session);
      getJerseyNumbersByAthlete().then(setJerseyById).catch(() => undefined);
      setPendingSync(
        !!session && pend.some((p) => String(p.sessionId) === String(session.id))
      );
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
  const autoAttemptedFor = useRef<string | null>(null);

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
    !!upcomingSession &&
    upcomingSession.locationType === 'venue' &&
    venueLat != null &&
    venueLng != null;
  const alreadyIn = hasAthleteAccepted(upcomingSession, athleteRecord?.id);
  const insideGeofence = distance != null && distance <= radius;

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
      return;
    }
    let sub: Location.LocationSubscription | null = null;
    let cancelled = false;

    (async () => {
      try {
        const { status } = await Location.requestForegroundPermissionsAsync();
        if (status !== 'granted') {
          if (!cancelled) setLocStatus('denied');
          return;
        }
        sub = await Location.watchPositionAsync(
          gpsMode === 'onScreen'
            ? { accuracy: Location.Accuracy.High, distanceInterval: 5, timeInterval: 3000 }
            : { accuracy: Location.Accuracy.High, distanceInterval: 10, timeInterval: 10000 },
          (pos) => {
            if (cancelled) return;
            setLocStatus('ok');
            lastFix.current = {
              latitude: pos.coords.latitude,
              longitude: pos.coords.longitude,
              accuracy: pos.coords.accuracy ?? null,
            };
            // Ignore spoofed (mock) or very imprecise fixes
            if (
              (pos as any).mocked === true ||
              (pos.coords.accuracy != null && pos.coords.accuracy > MAX_ACCEPTABLE_ACCURACY_M)
            ) {
              setDistance(null);
              return;
            }
            setMyPos({ latitude: pos.coords.latitude, longitude: pos.coords.longitude });
            setDistance(
              distanceMeters(pos.coords.latitude, pos.coords.longitude, venueLat, venueLng)
            );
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
      sub?.remove();
    };
  }, [gpsMode, venueLat, venueLng, sessionKey]);

  // Auto check-in the moment the athlete enters the geofence
  useEffect(() => {
    if (
      needsGeofence &&
      windowOpen &&
      insideGeofence &&
      !alreadyIn &&
      athleteRecord &&
      sessionKey &&
      autoAttemptedFor.current !== sessionKey
    ) {
      autoAttemptedFor.current = sessionKey;
      checkInRef.current(true);
    }
  }, [needsGeofence, windowOpen, insideGeofence, alreadyIn, athleteRecord, sessionKey]);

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
      Alert.alert(
        'Outside Training Venue',
        distance != null
          ? `You are about ${Math.round(distance)}m from the venue. Move within ${radius}m to be marked present.`
          : 'Your location could not be verified. Enable location services and try again.'
      );
      return;
    }

    // Only the athlete can check themselves in: face check against their profile picture
    // (the phone is already confirmed to be inside the venue area above)
    const owner = await authenticateOwner('Verify it’s you to check in');
    if (!owner.ok) {
      // Auto check-in: stay quiet; the Check In button is still there to try again
      if (!auto) Alert.alert('Check-in Not Verified', owner.message);
      return;
    }
    // This face check also covers starting the session (no second check at Start)
    await rememberVerifiedForSession(sessionVerifyKey(upcomingSession));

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

      if (res.success && res.session) {
        setUpcomingSession(res.session);
        // "Your session is starting" reminder at the start time, even with the app closed
        scheduleSessionReminders(res.session).catch(() => undefined);

        // Refresh device link
        if (athleteRecord.userId) {
          const link = await getActiveDeviceLink(athleteRecord.userId);
          setDeviceLink(link);
          // Watch home screen: this session's venue (or "At Home")
          if (link?.watch_node_id) {
            sendSessionInfoToWatch(link.watch_node_id, {
              title: res.session.title,
              venueName: res.session.venueName,
              locationType: res.session.locationType,
              date: res.session.date,
              startTime: res.session.startTime,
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
            getSessionStartGate(res.session).canStart
              ? 'The session has started — tap Start Session when your watch is ready.'
              : `The session starts at ${fmtClock(getSessionStartGate(res.session).startsAt)}. Start Session unlocks then; you can check your watch now.`
          }`,
          getSessionStartGate(res.session).canStart
            ? [
                { text: 'Later', style: 'cancel' },
                { text: 'Start Session', onPress: () => setShowWatchModal(true) },
              ]
            : [{ text: 'OK' }]
        );
      }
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

  return (
    <SafeAreaView
      style={[styles.safeArea, { backgroundColor: theme.colors.background }]}
    >
      <ScrollView
        contentContainerStyle={styles.scrollContent}
        showsVerticalScrollIndicator={false}
        refreshControl={
          <RefreshControl
            refreshing={refreshing}
            onRefresh={() => loadData(true)}
            tintColor={theme.colors.primary}
          />
        }
      >
        {/* ─── Page Title & Athlete Identity ─── */}
        <View style={styles.titleRow}>
          <View>
            <Text
              variant="headlineLarge"
              style={[styles.pageTitle, { color: theme.colors.onBackground }]}
            >
              Check In
            </Text>
            {athleteRecord && (
              <Text
                variant="labelMedium"
                style={{ color: theme.colors.primary, fontWeight: '700' }}
              >
                Logged in as {athleteRecord.fullName} · {athleteLabel(athleteRecord)}
              </Text>
            )}
          </View>
        </View>

        {/* ─── If No Upcoming Session ─── */}
        {!upcomingSession ? (
          <Card
            mode="elevated"
            style={[
              styles.sessionCard,
              { backgroundColor: theme.colors.elevation.level1 },
            ]}
          >
            <Card.Content style={styles.emptyContent}>
              <Icon
                source="calendar-blank-outline"
                size={54}
                color={theme.colors.outlineVariant}
              />
              <Text
                variant="titleMedium"
                style={{ color: theme.colors.onSurface, fontWeight: '700', marginTop: 12 }}
              >
                No Scheduled Session
              </Text>
              <Text
                variant="bodySmall"
                style={{
                  color: theme.colors.onSurfaceVariant,
                  textAlign: 'center',
                  marginTop: 4,
                  lineHeight: 18,
                }}
              >
                Your coach has not scheduled any training sessions yet. Once a session is
                created, you can view the training regime and check in here.
              </Text>
              <Button
                mode="outlined"
                icon="refresh"
                onPress={() => loadData(true)}
                style={{ marginTop: 16, borderRadius: 12 }}
              >
                Refresh Sessions
              </Button>
            </Card.Content>
          </Card>
        ) : (
          <>
            {/* ─── Session + Location Card ─── */}
            <Card
              mode="elevated"
              style={[
                styles.sessionCard,
                { backgroundColor: theme.colors.elevation.level1 },
              ]}
            >
              <Card.Content>
                {/* Session title & timing */}
                <View style={styles.sessionHeaderRow}>
                  <View style={{ flex: 1 }}>
                    <Text
                      variant="titleLarge"
                      style={{ color: theme.colors.onSurface, fontWeight: '700' }}
                    >
                      {upcomingSession.title}
                    </Text>
                    <Text
                      variant="bodyMedium"
                      style={{ color: theme.colors.onSurfaceVariant, marginTop: 3 }}
                    >
                      {upcomingSession.date} · {upcomingSession.startTime}–{upcomingSession.endTime}
                    </Text>
                    <Text
                      variant="bodySmall"
                      style={{ color: theme.colors.primary, fontWeight: '600', marginTop: 2 }}
                    >
                      {isHome ? '🏠 At Home Session' : `📍 ${venueDisplay}`}
                    </Text>
                  </View>

                  <Chip
                    compact
                    style={{ backgroundColor: theme.colors.primaryContainer }}
                    textStyle={{
                      color: theme.colors.primary,
                      fontSize: 11,
                      fontWeight: '700',
                    }}
                  >
                    {upcomingSession.totalDurationMinutes} min
                  </Chip>
                </View>

                {/* Location Radar Visualization */}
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
                  <LocationRadar
                    venueName={venueDisplay}
                    isHome={isHome}
                    radius={upcomingSession.geofenceRadius || 100}
                  />
                )}

                {/* Status indicator row */}
                <View style={styles.statusRow}>
                  <View
                    style={[
                      styles.statusDot,
                      {
                        backgroundColor: isAccepted
                          ? '#2E7D32'
                          : theme.colors.primary,
                      },
                    ]}
                  />
                  <Text
                    variant="bodyMedium"
                    style={{ color: theme.colors.onSurface, fontWeight: '600' }}
                  >
                    {isHome
                      ? 'Remote Home Training Active'
                      : 'Training Venue Geofence Active'}
                  </Text>
                  {!isHome && (
                    <Text
                      variant="bodyMedium"
                      style={{ color: theme.colors.onSurfaceVariant, marginLeft: 4 }}
                    >
                      (± {upcomingSession.geofenceRadius || 100}m)
                    </Text>
                  )}
                </View>
                {needsGeofence && (
                  <Text
                    variant="bodySmall"
                    style={{
                      marginTop: 6,
                      fontWeight: '600',
                      color: insideGeofence ? '#2E7D32' : theme.colors.onSurfaceVariant,
                    }}
                  >
                    {!windowOpen
                      ? windowPhase === 'ended'
                        ? 'Session has ended'
                        : `Check-in opens at ${fmtTime(windowInfo?.opensAt ?? null)}`
                      : locStatus === 'denied'
                      ? '⚠️ Location permission denied — enable it to be auto-marked present.'
                      : distance == null
                      ? 'Locating you…'
                      : insideGeofence
                      ? `✓ You are inside the geofence (${Math.round(distance)}m from venue)`
                      : `You are ${Math.round(distance)}m from the venue — get within ${radius}m to check in automatically.`}
                  </Text>
                )}
              </Card.Content>
            </Card>

            {/* ─── Acceptance Status Banner ─── */}
            {isAccepted ? (
              <>
                <View style={styles.acceptedBanner}>
                  <Icon source="check-circle" size={24} color="#2E7D32" />
                  <View style={{ flex: 1 }}>
                    <Text style={{ color: '#1B5E3B', fontWeight: '700', fontSize: 14 }}>
                      Checked In & Accepted ✓
                    </Text>
                    <Text style={{ color: '#2E7D32', fontSize: 12, marginTop: 2 }}>
                      {pendingSync
                        ? '⏳ Saved offline — will sync to your Coach when online'
                        : `Confirmed with Coach under ${athleteLabel(athleteRecord)} (${athleteRecord?.fullName})`}
                    </Text>
                  </View>
                  <Button
                    mode="text"
                    compact
                    textColor="#C62828"
                    onPress={handleCancelCheckIn}
                    loading={cancelling}
                    disabled={cancelling}
                    labelStyle={{ fontSize: 12, fontWeight: '700' }}
                  >
                    Cancel
                  </Button>
                </View>

                {/* Smartwatch Movement Tracking Card */}
                <WatchTrackingCard
                  deviceLink={deviceLink}
                  schedule={upcomingSession}
                  onVerifyPress={() => setShowWatchModal(true)}
                  onSetupPress={() => router.push('/athlete/smartwatch-setup' as any)}
                />
              </>
            ) : null}

            {/* ─── Check In / Acceptance Action Button ─── */}
            {isAccepted ? (
              <Button
                mode="contained"
                icon="check"
                disabled
                style={[styles.checkInButton, { backgroundColor: '#2E7D32' }]}
                contentStyle={styles.checkInButtonContent}
                labelStyle={[styles.checkInButtonLabel, { color: '#FFFFFF' }]}
              >
                Checked In · {athleteLabel(athleteRecord)}
              </Button>
            ) : (
              <Button
                mode="contained"
                icon="clipboard-check-outline"
                onPress={() => handleCheckIn(false)}
                loading={accepting}
                disabled={accepting || !windowOpen}
                style={styles.checkInButton}
                contentStyle={styles.checkInButtonContent}
                labelStyle={styles.checkInButtonLabel}
              >
                {accepting
                  ? 'Confirming Check-in...'
                  : `Check In Now (${athleteLabel(athleteRecord)})`}
              </Button>
            )}

            {/* ─── Start Session (unlocks at the scheduled start time) ─── */}
            {isAccepted && startGate.reason !== 'ended' && (
              <Button
                mode="contained"
                icon={startGate.canStart ? 'play-circle-outline' : 'clock-outline'}
                onPress={() => setShowWatchModal(true)}
                disabled={!startGate.canStart}
                style={[styles.checkInButton, { marginTop: 10 }]}
                contentStyle={styles.checkInButtonContent}
                labelStyle={styles.checkInButtonLabel}
              >
                {startGate.canStart
                  ? 'Start Session'
                  : `Start Session · opens ${fmtClock(startGate.startsAt)} (in ${formatCountdown(startGate.startsAt!, now)})`}
              </Button>
            )}

            {/* ─── Disclaimer ─── */}
            <Text
              variant="bodySmall"
              style={[styles.disclaimer, { color: theme.colors.onSurfaceVariant }]}
            >
              Check-in confirms you are at the venue. Tracking starts with Start Session at the scheduled time.
            </Text>

            {/* ─── Training Regime Breakdown (Live from Database) ─── */}
            <TrainingRegimeView
              drills={upcomingSession.drills || []}
              title={`${upcomingSession.title} Regime`}
            />

            {/* ─── Window Status Card ─── */}
            <Card
              mode="outlined"
              style={[
                styles.windowCard,
                { borderColor: theme.colors.outlineVariant },
              ]}
            >
              <Card.Content style={styles.windowCardContent}>
                {/* Text wraps beside the chip instead of pushing it off screen */}
                <View style={styles.windowCardText}>
                  <Text
                    variant="titleSmall"
                    style={{ color: theme.colors.onSurface, fontWeight: '700' }}
                  >
                    Check-in Window
                  </Text>
                  <Text
                    variant="bodySmall"
                    style={{ color: theme.colors.onSurfaceVariant, marginTop: 2 }}
                  >
                    Opens {CHECK_IN_WINDOW_MINUTES} min prior to {upcomingSession.startTime}. Arriving after the start is marked Late.
                  </Text>
                </View>
                <Chip
                  compact
                  icon="clock-check-outline"
                  style={{ backgroundColor: theme.colors.primaryContainer, flexShrink: 0 }}
                  textStyle={{
                    color: theme.colors.primary,
                    fontSize: 12,
                    fontWeight: '700',
                  }}
                >
                  {isAccepted
                    ? 'Checked In'
                    : windowPhase === 'not_open'
                    ? 'Not Open'
                    : windowPhase === 'late'
                    ? 'Late'
                    : windowPhase === 'ended'
                    ? 'Closed'
                    : 'Active'}
                </Chip>
              </Card.Content>
            </Card>

            {/* ─── Accepted Athletes Roster (With Athlete IDs) ─── */}
            {attendees.length > 0 && (
              <Surface
                style={[
                  styles.rosterCard,
                  {
                    backgroundColor: theme.colors.elevation.level1,
                    borderColor: theme.colors.outlineVariant,
                  },
                ]}
                elevation={0}
              >
                <View style={styles.rosterHeader}>
                  <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
                    <Icon source="account-multiple-check" size={20} color={theme.colors.primary} />
                    <Text
                      variant="titleSmall"
                      style={{ color: theme.colors.onSurface, fontWeight: '700' }}
                    >
                      Accepted Teammates ({attendees.length})
                    </Text>
                  </View>
                  <Button
                    compact
                    mode="text"
                    onPress={() => setShowAttendees(!showAttendees)}
                    labelStyle={{ fontSize: 12 }}
                  >
                    {showAttendees ? 'Hide' : 'Show All'}
                  </Button>
                </View>

                {showAttendees && (
                  <View style={styles.rosterList}>
                    <Divider style={{ marginVertical: 8 }} />
                    {attendees.map((item, idx) => {
                      const isMe = item.athleteId === athleteRecord?.id;
                      return (
                        <View key={idx} style={styles.attendeeRow}>
                          <Avatar.Text
                            size={28}
                            label={item.athleteName.slice(0, 2).toUpperCase()}
                            style={{
                              backgroundColor: isMe
                                ? theme.colors.primary
                                : theme.colors.elevation.level3,
                            }}
                            color={isMe ? '#FFFFFF' : theme.colors.onSurface}
                            labelStyle={{ fontSize: 11, fontWeight: '700' }}
                          />
                          <View style={{ flex: 1, marginLeft: 10 }}>
                            <Text
                              variant="bodyMedium"
                              style={{
                                color: theme.colors.onSurface,
                                fontWeight: isMe ? '700' : '500',
                              }}
                            >
                              {item.athleteName} {isMe ? '(You)' : ''}
                            </Text>
                            <Text
                              variant="labelSmall"
                              style={{ color: theme.colors.primary, fontWeight: '700' }}
                            >
                              {jerseyById.get(item.athleteId)
                                ? `#${jerseyById.get(item.athleteId)}`
                                : `Athlete ID #${item.athleteId}`}
                            </Text>
                          </View>
                          <Chip
                            compact
                            style={{ backgroundColor: '#E8F5E9' }}
                            textStyle={{ color: '#2E7D32', fontSize: 10, fontWeight: '700' }}
                          >
                            Accepted
                          </Chip>
                        </View>
                      );
                    })}
                  </View>
                )}
              </Surface>
            )}
          </>
        )}
      </ScrollView>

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
