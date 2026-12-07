import React, { useEffect, useState } from 'react';
import {
  Alert,
  Animated,
  Easing,
  Platform,
  StyleSheet,
  View,
} from 'react-native';
import {
  ActivityIndicator,
  Button,
  Chip,
  Divider,
  Icon,
  IconButton,
  Modal,
  Portal,
  Surface,
  Text,
  useTheme,
} from 'react-native-paper';
import { useRouter } from 'expo-router';

import { DeviceLink, getActiveDeviceLink, updateDeviceLinkNodeId } from '@/lib/deviceLink';
import {
  findNearbyWatch,
  isBluetoothReady,
  pingWatch,
  PingWatchResult,
  reconnectWatchFresh,
  sendStartSessionToWatch,
  sendWearerIdentityToWatch,
  subscribeWatchLink,
  WatchLinkStatus,
} from '@/lib/ble-manager';
import { DbSession, formatCountdown, getSessionStartGate } from '@/lib/sessionService';
import { handSessionToWatch, takeSessionBackFromWatch } from '@/lib/watchHandOver';
import { cancelSessionReminders } from '@/lib/sessionReminders';
import { trackingService } from '@/lib/trackingService';
import { useNow } from '@/lib/useNow';
import { authenticateOwner, rememberVerifiedForSession, wasVerifiedForSession } from '@/lib/wearerVerification';

type SessionSchedule =
  | (Pick<DbSession, 'date' | 'startTime' | 'endTime'> &
      Partial<Pick<DbSession, 'id' | 'venueName' | 'locationType'>>)
  | null
  | undefined;

const fmtClock = (d: Date) => d.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });

/** Live Bluetooth connection to the athlete's watch. */
function useWatchLinkStatus(): WatchLinkStatus {
  const [status, setStatus] = useState<WatchLinkStatus>('idle');
  useEffect(() => subscribeWatchLink(setStatus), []);
  return status;
}

const LINK_CHIP: Record<WatchLinkStatus, { label: string; icon: string; fg: string; bg: string }> = {
  connected: { label: 'Connected', icon: 'bluetooth-connect', fg: '#2E7D32', bg: '#E8F5E9' },
  connecting: { label: 'Connecting…', icon: 'bluetooth-settings', fg: '#1D4ED8', bg: '#DBEAFE' },
  disconnected: { label: 'Not in range', icon: 'bluetooth-off', fg: '#92400E', bg: '#FEF3C7' },
  idle: { label: 'Linked', icon: 'check', fg: '#2E7D32', bg: '#E8F5E9' },
};

interface WatchReadinessModalProps {
  visible: boolean;
  onDismiss: () => void;
  athleteId?: number;
  /** Shown instead of the athlete ID when the coach has assigned one */
  jerseyNumber?: string | null;
  athleteName?: string;
  userId?: string;
  sessionTitle?: string;
  drillCount?: number;
  totalDurationMinutes?: number;
  drills?: Array<{
    name: string;
    durationMinutes: number;
    category?: string;
  }>;
  /** Scheduled session: tracking can't start before its start time */
  schedule?: SessionSchedule;
}

export default function WatchReadinessModal({
  visible,
  onDismiss,
  athleteId,
  jerseyNumber,
  athleteName,
  userId,
  sessionTitle = 'Training Session',
  drillCount,
  totalDurationMinutes,
  drills,
  schedule,
}: WatchReadinessModalProps) {
  const theme = useTheme();
  const router = useRouter();
  const [startingSession, setStartingSession] = useState(false);
  const now = useNow(1000, visible);
  const gate = getSessionStartGate(schedule, now);
  const linkStatus = useWatchLinkStatus();

  const [loading, setLoading] = useState(true);
  const [deviceLink, setDeviceLink] = useState<DeviceLink | null>(null);
  const [btReady, setBtReady] = useState(true);
  const [pulseAnim] = useState(new Animated.Value(1));

  // Ping & Find Watch States
  const [pinging, setPinging] = useState(false);
  const [findingWatch, setFindingWatch] = useState(false);
  const [pingResult, setPingResult] = useState<PingWatchResult | null>(null);
  const [pingError, setPingError] = useState<string | null>(null);
  const [statusMsg, setStatusMsg] = useState<string | null>(null);
  // The session was handed to the watch: the athlete starts it from the wrist
  const [handingOver, setHandingOver] = useState(false);
  const [handedOver, setHandedOver] = useState(false);

  useEffect(() => {
    if (visible) {
      checkWatchReadiness();
      // Already handed to the watch earlier (sheet reopened)
      trackingService.getArmedRun().then((run) => setHandedOver(!!run)).catch(() => undefined);

      // Subtle pulse animation on watch icon
      Animated.loop(
        Animated.sequence([
          Animated.timing(pulseAnim, {
            toValue: 1.15,
            duration: 1000,
            easing: Easing.inOut(Easing.ease),
            useNativeDriver: true,
          }),
          Animated.timing(pulseAnim, {
            toValue: 1,
            duration: 1000,
            easing: Easing.inOut(Easing.ease),
            useNativeDriver: true,
          }),
        ])
      ).start();
    }
  }, [visible, userId]);

  const checkWatchReadiness = async () => {
    setLoading(true);
    try {
      if (userId) {
        const link = await getActiveDeviceLink(userId);
        setDeviceLink(link);
      }

      // Check Bluetooth
      try {
        const ready = await isBluetoothReady();
        setBtReady(ready);
      } catch {
        setBtReady(false);
      }
    } catch (err) {
      console.warn('Error checking watch readiness:', err);
    } finally {
      setLoading(false);
    }
  };

  const handlePairWatch = () => {
    onDismiss();
    router.push('/athlete/smartwatch-setup' as any);
  };

  const handlePingWatch = async () => {
    setPinging(true);
    setPingError(null);
    setStatusMsg('Pinging watch…');
    try {
      const res = await pingWatch(deviceLink?.watch_node_id, (msg) => setStatusMsg(msg));
      setPingResult(res);
      setStatusMsg(`Connected! ${res.rttMs}ms RTT (Watch Vibrated)`);
      if (userId && res.watchId && res.watchId !== deviceLink?.watch_node_id) {
        await updateDeviceLinkNodeId(userId, res.watchId, res.watchName);
        setDeviceLink((prev) => (prev ? { ...prev, watch_node_id: res.watchId } : null));
      }
      // The watch answered: hand it the session so the athlete can start from the wrist
      // (only when the face check for this session already passed, e.g. at check-in)
      if (!handedOver && gate.reason !== 'ended' && (await wasVerifiedForSession(schedule))) {
        await handOver();
      }
    } catch (err: any) {
      setPingResult(null);
      setPingError(err?.message || 'Watch not responding. Ensure watch screen is active.');
      setStatusMsg(null);
    } finally {
      setPinging(false);
    }
  };

  const handleFindWatch = async () => {
    setFindingWatch(true);
    setPingError(null);
    setStatusMsg('Searching for nearby SmartLit watch…');
    try {
      const found = await findNearbyWatch((msg) => setStatusMsg(msg));
      if (found) {
        setStatusMsg(`Found ${found.name}! Pinging…`);
        const res = await pingWatch(found.id, (msg) => setStatusMsg(msg));
        setPingResult(res);
        setStatusMsg(`Connected to ${found.name} (${res.rttMs}ms RTT)!`);
        if (userId) {
          await updateDeviceLinkNodeId(userId, found.id, found.name);
          setDeviceLink((prev) =>
            prev
              ? { ...prev, watch_node_id: found.id, watch_name: found.name }
              : {
                  id: 'temp',
                  watch_node_id: found.id,
                  watch_name: found.name,
                  paired_at: new Date().toISOString(),
                }
          );
        }
      } else {
        setPingError('No SmartLit watch found nearby. Check that watch display is on.');
        setStatusMsg(null);
      }
    } catch (err: any) {
      setPingError(err?.message || 'Failed to scan for nearby watch.');
      setStatusMsg(null);
    } finally {
      setFindingWatch(false);
    }
  };

  /**
   * The athlete proves it's them once per session. A face check that passed at check-in
   * covers Start (no second camera check right before training). With no passed check for
   * this session (checked in from Home, or on another phone), the face check runs here:
   * the session never starts (or is handed to the watch) without one.
   */
  const ensureFaceVerified = async (why: string): Promise<boolean> => {
    if (await wasVerifiedForSession(schedule)) return true;
    setStatusMsg('Face check: verify it’s you…');
    const owner = await authenticateOwner(why);
    setStatusMsg(null);
    if (!owner.ok) {
      setPingError(owner.reason === 'cancelled' ? 'Face check cancelled. Verify your face to start.' : owner.message);
      return false;
    }
    await rememberVerifiedForSession(schedule);
    return true;
  };

  const startData = (sid: string) => ({
    sid,
    title: sessionTitle || 'Training Session',
    drillCount: drillCount || drills?.length || 1,
    totalDurationMinutes: totalDurationMinutes || 30,
    drills: drills || [],
    venueName: schedule?.venueName,
    locationType: schedule?.locationType,
    date: schedule?.date,
    startTime: schedule?.startTime,
  });

  /**
   * Sends START to the watch, connecting first if needed. Tried twice: a watch that was
   * asleep often misses the first attempt (that's what made a ping seem required before
   * Start). Returns false if the watch couldn't be reached.
   */
  const deliverStart = async (sid: string): Promise<boolean> => {
    if (!deviceLink?.watch_node_id) return false;
    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        setStatusMsg(attempt === 0 ? 'Starting the session on your watch…' : 'Watch didn’t answer, trying again…');
        await sendStartSessionToWatch(deviceLink.watch_node_id, startData(sid));
        // Name and jersey on the watch screen, so the coach can see whose watch it is
        await sendWearerIdentityToWatch(
          { name: athleteName || 'Athlete', jersey: jerseyNumber ?? null },
          deviceLink.watch_node_id
        ).catch(() => undefined);
        setStatusMsg(null);
        return true;
      } catch (err) {
        console.warn(`Start not delivered to the watch (attempt ${attempt + 1}):`, err);
        // The connection may be stale (watch app restarted): a new one for the second try
        if (attempt === 0) {
          setStatusMsg('Reconnecting to your watch…');
          await reconnectWatchFresh(deviceLink.watch_node_id).catch(() => undefined);
        }
      }
    }
    setStatusMsg(null);
    return false;
  };

  /** Starts the phone's run and opens the live screen. */
  const beginRunOnPhone = (sid: string) => {
    // Start a fresh run on the phone right away (clearing any earlier unfinished run)
    // so the timer and data start in sync with the watch
    // Tied to the scheduled session the athlete checked in to, so the result is saved to it
    // (a placeholder run used to be attached to whichever session was next at upload time)
    trackingService.startNewSession(
      {
        ...(schedule ?? {}),
        id: schedule?.id ?? 'live_session',
        title: sessionTitle || 'Training Session',
        drills: drills || [],
        totalDurationMinutes: totalDurationMinutes || 30,
      } as any,
      athleteId,
      athleteName,
      deviceLink?.watch_name || 'Wear OS Watch',
      sid
    );
    trackingService.setVerifyStatus('verified', null);
    setStartingSession(false);
    onDismiss();
    router.push('/athlete/live-tracking' as any);
  };

  // Pinging is optional: Start connects to the watch by itself
  const handleStartTracking = async () => {
    // Checked in early: tracking only starts at the scheduled time
    if (!getSessionStartGate(schedule).canStart) return;
    setStartingSession(true);
    setPingError(null);
    if (!(await ensureFaceVerified('Verify it’s you to start this session'))) {
      setStartingSession(false);
      return;
    }
    // Starting here: no longer waiting on the watch
    if (handedOver) {
      await trackingService.clearArmedRun();
      setHandedOver(false);
    }
    // Starting now: no "start your session" reminders for it any more
    cancelSessionReminders(schedule?.id).catch(() => undefined);
    // New id per run: the phone ignores watch packets that don't carry it
    const sid = `${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
    if (!deviceLink?.watch_node_id || (await deliverStart(sid))) {
      beginRunOnPhone(sid);
      return;
    }
    // Couldn't reach the watch: say so instead of starting a run the watch isn't part of
    setStartingSession(false);
    Alert.alert(
      'Watch not reachable',
      'Open SmartLit on the watch, wake its screen and keep it near the phone, then try again.',
      [
        { text: 'Start on phone only', style: 'destructive', onPress: () => beginRunOnPhone(sid) },
        { text: 'Try again', onPress: () => handleStartTracking() },
      ]
    );
  };

  /**
   * After a successful ping: hand the session to the watch. The athlete starts it from the
   * wrist when it's time; the phone can stay on the bench (SmartLit open) and picks the run
   * up when the watch reports it, or later from what the watch recorded.
   */
  /** Sends the session to the watch (face check already passed). */
  const handOver = async () => {
    if (!schedule) return;
    await handSessionToWatch({
      session: {
        ...schedule,
        title: sessionTitle || 'Training Session',
        drills: (drills || []) as any,
        totalDurationMinutes: totalDurationMinutes || 30,
      },
      athleteId,
      athleteName,
      jerseyNumber,
      watchName: deviceLink?.watch_name,
    });
    setHandedOver(true);
  };

  // Hand-over given, taken back, or dropped by the watch (taken off): shown as it happens
  useEffect(() => {
    if (!visible) return;
    return trackingService.subscribeArmed(() => {
      trackingService.getArmedRun().then((run) => setHandedOver(!!run)).catch(() => undefined);
    });
  }, [visible]);

  // Connected by itself (no ping needed): hand the session over as soon as the watch is in
  // reach, when this session's face check already passed and the watch hasn't dropped one
  const watchReachable = linkStatus === 'connected' || !!pingResult?.success;
  useEffect(() => {
    if (!visible || !watchReachable || handedOver || handingOver || gate.reason === 'ended') return;
    if (trackingService.wasHandOverDropped()) return;
    let cancelled = false;
    wasVerifiedForSession(schedule).then((ok) => {
      if (ok && !cancelled) handOver().catch(() => undefined);
    });
    return () => {
      cancelled = true;
    };
  }, [visible, watchReachable, handedOver]); // eslint-disable-line react-hooks/exhaustive-deps

  const handleHandOver = async () => {
    if (!deviceLink?.watch_node_id || gate.reason === 'ended') return;
    setHandingOver(true);
    setPingError(null);
    try {
      // The watch dropped the last hand-over (taken off the wrist): verify the wearer again
      if (trackingService.wasHandOverDropped()) {
        setStatusMsg('Face check: verify it’s you…');
        const owner = await authenticateOwner('Verify it’s you to hand the session to your watch');
        setStatusMsg(null);
        if (!owner.ok) {
          setPingError(owner.reason === 'cancelled' ? 'Face check cancelled.' : owner.message);
          return;
        }
      } else if (!(await ensureFaceVerified('Verify it’s you to hand the session to your watch'))) return;
      setStatusMsg('Sending the session to your watch…');
      await handOver();
      setStatusMsg(null);
    } catch (err: any) {
      setStatusMsg(null);
      setPingError(`Couldn’t hand the session to the watch: ${err?.message || 'not reachable'}. Ping again, then retry.`);
    } finally {
      setHandingOver(false);
    }
  };

  const handleTakeBack = async () => {
    setHandedOver(false);
    await takeSessionBackFromWatch();
  };

  return (
    <Portal>
      <Modal
        visible={visible}
        onDismiss={onDismiss}
        contentContainerStyle={[
          styles.modalContainer,
          { backgroundColor: theme.colors.surface },
        ]}
      >
        {/* ─── Top Check-in Confirmation Banner ─── */}
        <View style={styles.confirmHeader}>
          <View style={styles.checkIconWrap}>
            <Icon source="check-circle" size={28} color="#2E7D32" />
          </View>
          <View style={{ flex: 1 }}>
            <Text
              variant="titleMedium"
              style={{ color: '#1B5E3B', fontWeight: '800', fontSize: 16 }}
            >
              Check-in Confirmed! ✓
            </Text>
            {athleteId !== undefined && (
              <Text
                variant="bodySmall"
                style={{ color: '#2E7D32', fontWeight: '600', marginTop: 1 }}
              >
                Registered with Coach under {jerseyNumber ? `#${jerseyNumber}` : `Athlete ID #${athleteId}`}
              </Text>
            )}
          </View>
        </View>

        <Divider style={{ marginVertical: 12 }} />

        {/* ─── Watch Movement Tracking Section ─── */}
        <View style={styles.watchSectionHeader}>
          <Animated.View
            style={[
              styles.watchIconCircle,
              {
                backgroundColor: deviceLink
                  ? theme.colors.primaryContainer
                  : '#FFEBEE',
                transform: [{ scale: pulseAnim }],
              },
            ]}
          >
            <Icon
              source={deviceLink ? 'watch-vibrate' : 'watch-variant'}
              size={32}
              color={deviceLink ? theme.colors.primary : '#D32F2F'}
            />
          </Animated.View>

          <View style={{ flex: 1 }}>
            <Text
              variant="titleMedium"
              style={{ color: theme.colors.onSurface, fontWeight: '700' }}
            >
              Watch Movement Tracking
            </Text>
            <Text
              variant="bodySmall"
              style={{ color: theme.colors.onSurfaceVariant, marginTop: 2, lineHeight: 16 }}
            >
              Your Wear OS watch will record all drill movements, jumps, and exercise intensity.
            </Text>
          </View>
        </View>

        {loading ? (
          <View style={styles.loadingBox}>
            <ActivityIndicator size="small" color={theme.colors.primary} />
            <Text variant="bodySmall" style={{ color: theme.colors.onSurfaceVariant }}>
              Checking smartwatch readiness…
            </Text>
          </View>
        ) : deviceLink ? (
          /* ─── Device Linked & Ready State ─── */
          <View style={styles.contentWrap}>
            {/* Device Info Surface */}
            <Surface
              style={[
                styles.deviceStatusCard,
                {
                  backgroundColor: theme.colors.elevation.level1,
                  borderColor: '#A5D6A7',
                },
              ]}
              elevation={0}
            >
              <View style={styles.deviceRow}>
                <View style={{ flex: 1 }}>
                  <Text
                    variant="labelSmall"
                    style={{ color: theme.colors.onSurfaceVariant, fontWeight: '600' }}
                  >
                    Linked watch
                  </Text>
                  <Text
                    variant="titleSmall"
                    style={{ color: theme.colors.onSurface, fontWeight: '700', marginTop: 1 }}
                  >
                    {deviceLink.watch_name || 'Wear OS Smartwatch'}
                  </Text>
                </View>

                <Chip
                  compact
                  icon={LINK_CHIP[linkStatus].icon}
                  style={{ backgroundColor: LINK_CHIP[linkStatus].bg }}
                  textStyle={{ color: LINK_CHIP[linkStatus].fg, fontSize: 11, fontWeight: '700' }}
                >
                  {LINK_CHIP[linkStatus].label}
                </Chip>
              </View>
              {linkStatus === 'disconnected' && (
                <Text variant="labelSmall" style={{ color: '#92400E', marginTop: 6 }}>
                  Open SmartLit on the watch and keep it near the phone — it reconnects
                  automatically (no internet needed).
                </Text>
              )}

              {!btReady && (
                <View style={styles.btWarningRow}>
                  <Icon source="bluetooth-off" size={16} color="#D32F2F" />
                  <Text variant="labelSmall" style={{ color: '#D32F2F', flex: 1 }}>
                    Bluetooth appears off. Turn it on to sync live telemetry.
                  </Text>
                </View>
              )}
            </Surface>

            {/* ─── Ping & Connection Verification Card ─── */}
            <Surface
              style={[
                styles.pingCard,
                {
                  backgroundColor: pingResult?.success
                    ? '#F0FDF4'
                    : pingError
                    ? '#FEF2F2'
                    : theme.colors.elevation.level1,
                  borderColor: pingResult?.success
                    ? '#86EFAC'
                    : pingError
                    ? '#FECACA'
                    : theme.colors.outlineVariant,
                },
              ]}
              elevation={0}
            >
              <View style={styles.pingRow}>
                <View style={{ flex: 1 }}>
                  <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
                    <Icon
                      source={
                        pingResult?.success
                          ? 'check-decagram'
                          : pingError
                          ? 'alert-circle'
                          : 'broadcast'
                      }
                      size={18}
                      color={
                        pingResult?.success
                          ? '#16A34A'
                          : pingError
                          ? '#DC2626'
                          : theme.colors.primary
                      }
                    />
                    <Text
                      variant="labelMedium"
                      style={{
                        fontWeight: '700',
                        color: pingResult?.success
                          ? '#15803D'
                          : pingError
                          ? '#B91C1C'
                          : theme.colors.onSurface,
                      }}
                    >
                      {pingResult?.success
                        ? 'Watch Connection Verified ✓'
                        : pingError
                        ? 'Connection Attention Needed'
                        : 'Verify Watch Connection'}
                    </Text>
                  </View>

                  <Text
                    variant="bodySmall"
                    style={{
                      color: pingResult?.success
                        ? '#166534'
                        : pingError
                        ? '#991B1B'
                        : theme.colors.onSurfaceVariant,
                      marginTop: 3,
                      lineHeight: 16,
                    }}
                  >
                    {statusMsg ||
                      pingError ||
                      'Optional: ping to check the watch answers (it buzzes). After a ping you can start the session from the watch.'}
                  </Text>
                </View>

                <Button
                  mode={pingResult?.success ? 'outlined' : 'contained-tonal'}
                  compact
                  icon="vibrate"
                  onPress={handlePingWatch}
                  loading={pinging}
                  disabled={pinging || findingWatch}
                  contentStyle={{ height: 36 }}
                  labelStyle={{ fontSize: 12, fontWeight: '700' }}
                >
                  {pinging ? 'Pinging…' : 'Ping Watch'}
                </Button>
              </View>

              {/* Fallback Find button if ping had error */}
              {pingError && (
                <View style={{ marginTop: 8, paddingTop: 8, borderTopWidth: 1, borderTopColor: '#FEE2E2' }}>
                  <Button
                    mode="contained"
                    compact
                    icon="radar"
                    onPress={handleFindWatch}
                    loading={findingWatch}
                    disabled={findingWatch || pinging}
                    style={{ backgroundColor: '#DC2626' }}
                    labelStyle={{ fontSize: 12, fontWeight: '700', color: '#FFFFFF' }}
                  >
                    Find / Reconnect Nearby Watch
                  </Button>
                </View>
              )}
            </Surface>

            {/* ─── Start from the watch (after a successful ping) ─── */}
            {handedOver ? (
              <Surface
                style={[styles.pingCard, { backgroundColor: '#F0FDF4', borderColor: '#86EFAC' }]}
                elevation={0}
              >
                <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
                  <Icon source="watch-import" size={18} color="#16A34A" />
                  <Text variant="labelMedium" style={{ fontWeight: '700', color: '#15803D' }}>
                    Handed to your watch ✓
                  </Text>
                </View>
                <Text variant="bodySmall" style={{ color: '#166534', marginTop: 3, lineHeight: 16 }}>
                  Start the session from the watch{gate.reason === 'early' && gate.startsAt ? ` at ${fmtClock(gate.startsAt)}` : ''}.
                  You can leave the phone on the bench with SmartLit open. Taking the watch off before
                  you start cancels it.
                </Text>
                <View style={{ flexDirection: 'row', gap: 8, marginTop: 8 }}>
                  <Button mode="contained" compact onPress={onDismiss} labelStyle={{ fontSize: 12, fontWeight: '700' }}>
                    Done
                  </Button>
                  <Button mode="text" compact onPress={handleTakeBack} labelStyle={{ fontSize: 12 }}>
                    Take back
                  </Button>
                </View>
              </Surface>
            ) : (
              watchReachable &&
              gate.reason !== 'ended' && (
                <Button
                  mode="contained-tonal"
                  icon="watch-import"
                  onPress={handleHandOver}
                  loading={handingOver}
                  disabled={handingOver || startingSession}
                  contentStyle={{ height: 44 }}
                  labelStyle={{ fontWeight: '700' }}
                >
                  Start from the watch instead
                </Button>
              )
            )}

            {/* Preparation Checklist */}
            <View style={styles.instructionsBox}>
              <Text
                variant="labelMedium"
                style={{ color: theme.colors.onSurface, fontWeight: '700', marginBottom: 8 }}
              >
                Movement Tracking Checklist:
              </Text>

              <View style={styles.checkItem}>
                <Icon source="check-circle-outline" size={18} color="#2E7D32" />
                <Text variant="bodySmall" style={styles.checkItemText}>
                  <Text style={{ fontWeight: '700' }}>Wear snugly on wrist: </Text>
                  Sensors track accelerations, lateral bounds, and vertical jumps.
                </Text>
              </View>

              <View style={styles.checkItem}>
                <Icon source="check-circle-outline" size={18} color="#2E7D32" />
                <Text variant="bodySmall" style={styles.checkItemText}>
                  <Text style={{ fontWeight: '700' }}>Open SmartLit on watch: </Text>
                  Ensure watch display shows the active session.
                </Text>
              </View>

              <View style={styles.checkItem}>
                <Icon source="check-circle-outline" size={18} color="#2E7D32" />
                <Text variant="bodySmall" style={styles.checkItemText}>
                  <Text style={{ fontWeight: '700' }}>Live telemetry: </Text>
                  Movement load will transmit directly to your Coach.
                </Text>
              </View>
            </View>

            {/* Action Buttons */}
            <View style={styles.actionButtons}>
              <Button
                mode="contained"
                icon="check-bold"
                onPress={handleStartTracking}
                loading={startingSession}
                disabled={startingSession || !gate.canStart}
                style={styles.primaryButton}
                contentStyle={{ height: 48 }}
                labelStyle={{ fontWeight: '700', fontSize: 15 }}
              >
                {gate.reason === 'early' && gate.startsAt
                  ? `Starts at ${fmtClock(gate.startsAt)} · in ${formatCountdown(gate.startsAt, now)}`
                  : gate.reason === 'ended'
                  ? 'Session has ended'
                  : 'Watch is Ready — Start Tracking'}
              </Button>
              {gate.reason === 'early' && (
                <Text
                  variant="bodySmall"
                  style={{ textAlign: 'center', color: theme.colors.onSurfaceVariant }}
                >
                  You can check your watch now. Tracking unlocks when the session starts.
                </Text>
              )}

              <Button
                mode="text"
                compact
                icon="cog-outline"
                onPress={handlePairWatch}
                labelStyle={{ fontSize: 12 }}
              >
                Manage Smartwatch Settings
              </Button>
            </View>
          </View>
        ) : (
          /* ─── No Device Linked Warning ─── */
          <View style={styles.contentWrap}>
            <Surface
              style={[
                styles.deviceStatusCard,
                {
                  backgroundColor: '#FFF3E0',
                  borderColor: '#FFE0B2',
                },
              ]}
              elevation={0}
            >
              <View style={{ flexDirection: 'row', alignItems: 'center', gap: 10 }}>
                <Icon source="alert-circle" size={24} color="#E65100" />
                <View style={{ flex: 1 }}>
                  <Text
                    variant="titleSmall"
                    style={{ color: '#E65100', fontWeight: '700' }}
                  >
                    No Smartwatch Linked
                  </Text>
                  <Text
                    variant="bodySmall"
                    style={{ color: '#8D4004', marginTop: 2, lineHeight: 16 }}
                  >
                    The watch is required to track your training movements, jump count, and
                    drill intensity.
                  </Text>
                </View>
              </View>
            </Surface>

            <View style={styles.actionButtons}>
              <Button
                mode="contained"
                icon="radar"
                onPress={handleFindWatch}
                loading={findingWatch}
                disabled={findingWatch}
                style={styles.primaryButton}
                contentStyle={{ height: 48 }}
                labelStyle={{ fontWeight: '700', fontSize: 15 }}
              >
                Scan & Find Nearby Watch
              </Button>

              <Button
                mode="outlined"
                icon="bluetooth-connect"
                onPress={handlePairWatch}
                style={{ borderRadius: 14 }}
                contentStyle={{ height: 44 }}
                labelStyle={{ fontWeight: '700', fontSize: 14 }}
              >
                Pair Smartwatch via Code
              </Button>

              <Button
                mode="outlined"
                onPress={onDismiss}
                style={{ borderRadius: 12, marginTop: 4 }}
                labelStyle={{ fontSize: 13 }}
              >
                Continue Without Movement Tracking
              </Button>
            </View>
          </View>
        )}
      </Modal>
    </Portal>
  );
}

// ─── Companion Card Component for Check-in / Home Screen ───────

interface WatchTrackingCardProps {
  deviceLink: DeviceLink | null;
  onVerifyPress: () => void;
  onSetupPress: () => void;
  onLiveTrackingPress?: () => void;
  /** Scheduled session: Live Tracker can't start one before its start time */
  schedule?: SessionSchedule;
}

export function WatchTrackingCard({
  deviceLink,
  onVerifyPress,
  onSetupPress,
  onLiveTrackingPress,
  schedule,
}: WatchTrackingCardProps) {
  const theme = useTheme();
  const router = useRouter();
  const now = useNow(1000);
  const linkStatus = useWatchLinkStatus();
  // A session already running can always be reopened, straight to its live screen: no
  // readiness check (ping / connect) again once it has started
  const running = trackingService.getState().isActive;
  const gate = running
    ? { canStart: true, reason: 'ok' as const, startsAt: null }
    : getSessionStartGate(schedule, now);

  const linked = !!deviceLink;
  const statusText = deviceLink
    ? `${deviceLink.watch_name || 'Wear OS watch'} · ${
        linkStatus === 'connected'
          ? 'Connected'
          : linkStatus === 'connecting'
          ? 'Connecting…'
          : linkStatus === 'disconnected'
          ? 'Not in range'
          : 'Linked'
      }`
    : 'Pair your watch so your training is recorded';

  return (
    <View
      style={[
        styles.trackingCard,
        { backgroundColor: theme.colors.elevation.level3 },
      ]}
    >
      <View style={styles.trackingLeft}>
        <View
          style={[
            styles.trackingIconBadge,
            { backgroundColor: linked ? theme.colors.primaryContainer : theme.colors.surfaceVariant },
          ]}
        >
          <Icon
            source={linked ? 'watch-vibrate' : 'watch-variant'}
            size={22}
            color={linked ? theme.colors.onPrimaryContainer : theme.colors.onSurfaceVariant}
          />
        </View>
        <View style={{ flex: 1 }}>
          <Text variant="titleSmall" style={{ color: theme.colors.onSurface, fontWeight: '600' }}>
            {linked ? 'Watch ready' : 'Watch needed'}
          </Text>
          <Text variant="bodySmall" style={{ color: theme.colors.onSurfaceVariant }} numberOfLines={2}>
            {statusText}
          </Text>
        </View>
        {linked && !running ? (
          <IconButton
            icon="information-outline"
            size={20}
            onPress={onVerifyPress}
            accessibilityLabel="Check watch readiness"
            style={{ margin: 0 }}
          />
        ) : null}
      </View>

      {linked ? (
        <Button
          mode="contained"
          icon="play"
          onPress={
            // A running session reopens; a new one goes through Start (face check first)
            running
              ? () => router.push('/athlete/live-tracking' as any)
              : onLiveTrackingPress || onVerifyPress
          }
          disabled={!gate.canStart}
          contentStyle={{ height: 44 }}
        >
          {gate.reason === 'early' && gate.startsAt
            ? `Starts at ${fmtClock(gate.startsAt)}`
            : gate.reason === 'ended'
            ? 'Session ended'
            : running
            ? 'Back to session'
            : 'Start training'}
        </Button>
      ) : (
        <Button mode="contained-tonal" icon="plus" onPress={onSetupPress} contentStyle={{ height: 44 }}>
          Pair watch
        </Button>
      )}
    </View>
  );
}

// ─── Styles ────────────────────────────────────────────────────

const styles = StyleSheet.create({
  modalContainer: {
    margin: 20,
    borderRadius: 24,
    padding: 22,
    elevation: 8,
  },
  confirmHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
  },
  checkIconWrap: {
    width: 44,
    height: 44,
    borderRadius: 22,
    backgroundColor: '#E8F5E9',
    alignItems: 'center',
    justifyContent: 'center',
  },
  watchSectionHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 14,
    marginBottom: 14,
  },
  watchIconCircle: {
    width: 52,
    height: 52,
    borderRadius: 26,
    alignItems: 'center',
    justifyContent: 'center',
  },
  loadingBox: {
    paddingVertical: 28,
    alignItems: 'center',
    gap: 8,
  },
  contentWrap: {
    gap: 14,
  },
  deviceStatusCard: {
    padding: 14,
    borderRadius: 14,
    borderWidth: 1,
    gap: 8,
  },
  deviceRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
  },
  btWarningRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    marginTop: 4,
  },
  instructionsBox: {
    borderRadius: 14,
    borderWidth: 1,
    borderColor: '#E2E8F0',
    padding: 12,
    marginBottom: 10,
    gap: 8,
  },
  pingCard: {
    borderRadius: 14,
    borderWidth: 1,
    padding: 12,
    marginBottom: 10,
  },
  pingRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 8,
  },
  checkItem: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    gap: 8,
  },
  checkItemText: {
    flex: 1,
    color: '#334155',
    lineHeight: 18,
  },
  actionButtons: {
    gap: 6,
    marginTop: 4,
  },
  primaryButton: {
    borderRadius: 14,
  },

  // Companion Card Styles
  trackingCard: {
    borderRadius: 16,
    padding: 12,
    gap: 12,
  },
  trackingCardContent: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 12,
    paddingVertical: 10,
  },
  trackingLeft: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
  },
  trackingIconBadge: {
    width: 40,
    height: 40,
    borderRadius: 20,
    alignItems: 'center',
    justifyContent: 'center',
  },
  pulseDot: {
    width: 8,
    height: 8,
    borderRadius: 4,
  },
});
