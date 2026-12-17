import { useIsFocused } from '@react-navigation/native';
import { useLocalSearchParams, useRouter } from 'expo-router';
import { openAthleteDetail } from '@/lib/athleteDetailModal';
import React, { useCallback, useEffect, useState } from 'react';
import { ScrollView, StyleSheet, View } from 'react-native';
import { ActivityIndicator, Icon, IconButton, Surface, Text, useTheme } from 'react-native-paper';
import { SafeAreaView } from 'react-native-safe-area-context';

import LiveSessionView, { formatDuration, LiveViewData } from '@/components/LiveSessionView';
import { athletePresence, subscribeCoachLive } from '@/lib/coachLive';
import { DbSession, getSessionProgress, getUpcomingSessions, SessionProgress } from '@/lib/sessionService';

/** The clocks keep running between uploads (every ~3-10 s), for at most this long. */
const MAX_EXTRAPOLATE_S = 30;

/**
 * Coach: one athlete's session, live. The same screen the athlete sees on their phone,
 * from what their phone uploads (tbl_session_progress, refreshed the moment a new snapshot
 * arrives). Opened only from a session's list of attended athletes (Sessions tab): tap the athlete.
 */
export default function CoachLiveAthleteScreen() {
  const theme = useTheme();
  const router = useRouter();
  const isFocused = useIsFocused();
  const params = useLocalSearchParams<{ sessionId: string; athleteId: string; name?: string }>();
  const sessionId = String(params.sessionId ?? '');
  const athleteId = Number(params.athleteId);

  const [session, setSession] = useState<DbSession | null>(null);
  const [progress, setProgress] = useState<SessionProgress | null>(null);
  const [loading, setLoading] = useState(true);
  const [now, setNow] = useState(Date.now());

  const loadProgress = useCallback(async () => {
    const map = await getSessionProgress([sessionId]);
    const p = [...map.values()].find((x) => x.athleteId === athleteId) ?? null;
    setProgress(p);
  }, [sessionId, athleteId]);

  // The screen stays mounted between visits: opened for another athlete, drop the last one's
  // numbers so they never show under the new name
  useEffect(() => {
    setProgress(null);
    setLoading(true);
  }, [sessionId, athleteId]);

  useEffect(() => {
    if (!isFocused) return;
    let cancelled = false;
    (async () => {
      const sessions = await getUpcomingSessions().catch(() => [] as DbSession[]);
      if (!cancelled) setSession(sessions.find((s) => String(s.id) === sessionId) ?? null);
      await loadProgress().catch(() => undefined);
      if (!cancelled) setLoading(false);
    })();
    // A new snapshot from this athlete's phone: show it at once; a slow poll as a safety net
    const unsubscribe = subscribeCoachLive(({ table, row }) => {
      if (table === 'progress' && String(row?.session_id) === sessionId && Number(row?.athlete_id) === athleteId) {
        loadProgress().catch(() => undefined);
      }
    });
    const poll = setInterval(() => loadProgress().catch(() => undefined), 15_000);
    const tick = setInterval(() => setNow(Date.now()), 1_000);
    return () => {
      cancelled = true;
      unsubscribe();
      clearInterval(poll);
      clearInterval(tick);
    };
  }, [isFocused, sessionId, athleteId, loadProgress]);

  const name = params.name || `Athlete #${athleteId}`;
  const presence = progress ? athletePresence(null, progress, now) : null;
  const finished = progress?.status === 'completed';
  const detail = progress?.liveDetail ?? null;
  const drills = session?.drills ?? [];

  // Seconds since the snapshot was taken: the clocks run on while the athlete is training
  const age =
    progress && !finished && presence?.presentNow && !progress.live?.paused
      ? Math.min(MAX_EXTRAPOLATE_S, Math.max(0, (now - Date.parse(progress.recordedAt)) / 1000))
      : 0;
  const updatedAgo = progress?.syncedAt ? Math.max(0, Math.round((now - Date.parse(progress.syncedAt)) / 1000)) : null;

  // Same states and colors as the watch pill on the athlete's live screen
  const watch =
    progress && !finished && presence?.presentNow
      ? progress.live?.onWrist === false
        ? { label: 'Watch off wrist · counts held', color: '#DC2626' }
        : progress.live?.paused
          ? { label: 'Paused', color: '#C67C00' }
          : detail?.moving
            ? { label: 'Active · moving', color: '#2E7D32' }
            : { label: detail ? 'Still' : 'Training', color: '#64748B' }
      : null;

  const data: LiveViewData | null = progress
    ? {
        drillIndex:
          detail?.drillIndex ?? Math.max(0, Math.min(progress.drillsCompleted, Math.max(0, drills.length - 1))),
        drillSeconds: (detail?.drillSeconds ?? 0) + age,
        drill: detail?.drill ?? {
          steps: 0,
          meters: 0,
          jumps: 0,
          reps: 0,
          playerLoadAU: 0,
          avgHeartRate: 0,
          peakHeartRate: 0,
          hrRecoveryDrop: 0,
        },
        totals: detail?.totals ?? { steps: 0, meters: 0, jumps: 0, reps: 0 },
        speedKmh: detail?.speedKmh ?? null,
        cadenceSpm: detail?.cadenceSpm ?? null,
        setsDone: detail?.setsDone ?? 0,
        setBase: detail?.setBase ?? 0,
        setTaps: detail?.setTaps ?? 0,
        hrSensorOff: detail?.hrSensorOff ?? false,
        moving: detail?.moving ?? false,
        drills,
        elapsedSeconds: progress.elapsedSeconds + age,
        heartRate: progress.live?.heartRate ?? 0,
        onWrist: progress.live?.onWrist ?? true,
        paused: !!progress.live?.paused,
        playerLoadAU: progress.playerLoadAU,
        jumpsRejected: progress.jumpsRejected ?? detail?.jumpsRejected ?? 0,
        repsRejected: detail?.repsRejected,
      }
    : null;

  return (
    <SafeAreaView style={[styles.safeArea, { backgroundColor: theme.colors.background }]}>
      {/* ─── Header: who, which session, and their live status ─── */}
      <View style={styles.topBar}>
        <IconButton icon="chevron-left" size={26} onPress={() => router.back()} accessibilityLabel="Back" />
        <View style={{ flex: 1 }}>
          <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
            <Text variant="titleMedium" numberOfLines={1} style={{ fontWeight: '800', color: theme.colors.onSurface, flexShrink: 1 }}>
              {name}
            </Text>
            {data && (
              <View style={[styles.timePill, { backgroundColor: theme.colors.primaryContainer }]}>
                <Text style={[styles.timeText, { color: theme.colors.onPrimaryContainer }]}>
                  {formatDuration(data.elapsedSeconds)}
                </Text>
              </View>
            )}
          </View>
          <Text variant="labelSmall" numberOfLines={1} style={{ color: theme.colors.onSurfaceVariant }}>
            {session?.title ?? 'Session'}
            {updatedAgo != null && !finished ? ` · updated ${updatedAgo < 5 ? 'just now' : `${updatedAgo}s ago`}` : ''}
          </Text>
          {/* The athlete's watch right now, as on their own screen's header */}
          {watch && (
            <View style={styles.watchRow}>
              <View style={[styles.watchDot, { backgroundColor: watch.color }]} />
              <Text style={{ color: watch.color, fontWeight: '700', fontSize: 11 }} numberOfLines={1}>
                {watch.label}
              </Text>
            </View>
          )}
        </View>
        <IconButton
          icon="account-circle-outline"
          size={24}
          onPress={() => openAthleteDetail({ id: athleteId, name })}
          accessibilityLabel={`Open ${name}'s profile`}
        />
      </View>

      {presence && (
        <View style={[styles.statusRow, { backgroundColor: presence.bg }]}>
          <Icon source={presence.icon} size={14} color={presence.fg} />
          <Text style={[styles.statusText, { color: presence.fg }]} numberOfLines={2}>
            {presence.label}
            {presence.detail ? ` · ${presence.detail}` : ''}
          </Text>
        </View>
      )}

      {loading ? (
        <View style={styles.center}>
          <ActivityIndicator size="large" />
        </View>
      ) : !data ? (
        <View style={styles.center}>
          <Icon source="timer-sand" size={40} color={theme.colors.onSurfaceVariant} />
          <Text variant="titleMedium" style={{ marginTop: 12, fontWeight: '700', color: theme.colors.onSurface }}>
            Not started yet
          </Text>
          <Text variant="bodySmall" style={{ marginTop: 4, color: theme.colors.onSurfaceVariant, textAlign: 'center' }}>
            {name}&apos;s live session shows here as soon as their phone starts tracking.
          </Text>
        </View>
      ) : (
        <ScrollView contentContainerStyle={styles.scrollContent} showsVerticalScrollIndicator={false}>
          {!detail && !finished && (
            <Surface style={[styles.note, { backgroundColor: theme.colors.surfaceVariant }]} elevation={0}>
              <Icon source="information-outline" size={16} color={theme.colors.onSurfaceVariant} />
              <Text variant="bodySmall" style={{ flex: 1, color: theme.colors.onSurfaceVariant }}>
                Only time, heart rate and load are coming through. Drill counts need the latest
                athlete app and supabase_coach_live_view.sql run in Supabase.
              </Text>
            </Surface>
          )}
          <LiveSessionView data={data} totalsOpen />
        </ScrollView>
      )}
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  safeArea: { flex: 1 },
  topBar: { flexDirection: 'row', alignItems: 'center', paddingHorizontal: 4, paddingVertical: 4 },
  timePill: { paddingHorizontal: 8, paddingVertical: 2, borderRadius: 8 },
  timeText: { fontWeight: '800', fontSize: 12, fontVariant: ['tabular-nums'] },
  watchRow: { flexDirection: 'row', alignItems: 'center', gap: 6, marginTop: 2 },
  watchDot: { width: 8, height: 8, borderRadius: 4 },
  statusRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    marginHorizontal: 16,
    marginBottom: 8,
    paddingHorizontal: 12,
    paddingVertical: 8,
    borderRadius: 12,
  },
  statusText: { fontSize: 12, fontWeight: '700', flexShrink: 1 },
  center: { flex: 1, alignItems: 'center', justifyContent: 'center', padding: 32 },
  scrollContent: { padding: 16, paddingTop: 4, gap: 14, paddingBottom: 32 },
  note: { flexDirection: 'row', alignItems: 'center', gap: 8, padding: 12, borderRadius: 12 },
});
