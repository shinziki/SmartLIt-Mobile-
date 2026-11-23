import { formatDrillTarget } from '@/lib/drillTargets';
import { AcwrPill } from '@/components/AcwrLegend';
import { EmptyState, M3Card, Meta, SectionHeader, StatTile, StatusChip, TileGrid } from '@/components/ui/m3';
import DetailSheet, { DetailContent, DetailRow } from '@/components/DetailSheet';
import { getCategoryConfig } from '@/components/DrillsEditor';
import PushStatusBanner from '@/components/PushStatusBanner';
import ReadinessRing from '@/components/ReadinessRing';
import FatigueCard from '@/components/FatigueCard';
import { computeFatigue } from '@/lib/fatigue';
import { checkAthleteAlerts } from '@/lib/trainingAlerts';
import WatchReadinessModal, { WatchTrackingCard } from '@/components/WatchReadinessModal';
import { getJerseyNumbersByAthlete } from '@/lib/coachService';
import { DeviceLink, getActiveDeviceLink } from '@/lib/deviceLink';
import { getProfilePhotoUrl } from '@/lib/profilePhoto';
import { cancelSessionReminders, scheduleSessionReminders, syncSessionReminders } from '@/lib/sessionReminders';
import {
  DbSession,
  SessionMetricRecord,
  acceptSession,
  cancelSessionAcceptance,
  fetchAthleteSessionHistory,
  getCurrentAthleteRecord,
  getUpcomingSessions,
  hasAthleteAccepted,
  isSessionEnded,
  AthleteRecord,
  compareSessionsBySchedule,
  getLocalFinishedSessionIds,
} from '@/lib/sessionService';
import { computeWorkload, getAcwrZone, getReadinessColor } from '@/lib/workload';
import { useFocusEffect } from '@react-navigation/native';
import { useRouter } from 'expo-router';
import React, { useCallback, useMemo, useState } from 'react';
import { Alert, RefreshControl, StyleSheet, View } from 'react-native';
import { ActivityIndicator, Avatar, Button, Icon, Surface, Text, TouchableRipple, useTheme } from 'react-native-paper';
import GrowBar from '@/components/ui/GrowBar';
import { SafeAreaView } from 'react-native-safe-area-context';
import { RevealScrollView } from '@/components/ui/Reveal';

// ─── Helpers ──────────────────────────────────────────────────

function getGreeting(): string {
  const hour = new Date().getHours();
  if (hour < 12) return 'Good morning,';
  if (hour < 17) return 'Good afternoon,';
  return 'Good evening,';
}

function getInitials(name: string): string {
  const parts = name.trim().split(/\s+/);
  if (parts.length >= 2) {
    return (parts[0][0] + parts[1][0]).toUpperCase();
  }
  return name.slice(0, 2).toUpperCase();
}

function startOfWeek(d: Date): Date {
  const x = new Date(d);
  x.setHours(0, 0, 0, 0);
  x.setDate(x.getDate() - ((x.getDay() + 6) % 7));
  return x;
}

interface HomeStats {
  lastLoad: number | null;
  weekSessions: number;
  weekJumps: number;
  weekDailyLoad: number[]; // Mon..Sun
  todayIndex: number; // 0 = Mon
  attendancePct: number | null;
  readiness: { value: number; label: string; sublabel: string };
  acwr: number | null;
}

function computeHomeStats(
  history: SessionMetricRecord[],
  sessions: DbSession[],
  athleteId?: number
): HomeStats {
  const DAY = 24 * 60 * 60 * 1000;
  const now = new Date();
  const weekStart = startOfWeek(now).getTime();

  const weekDailyLoad = [0, 0, 0, 0, 0, 0, 0];
  let weekSessions = 0;
  let weekJumps = 0;

  for (const r of history) {
    const d = new Date(r.completedAt);
    const t = d.getTime();
    if (isNaN(t)) continue;

    if (t >= weekStart) {
      weekSessions += 1;
      weekJumps += r.jumps;
      weekDailyLoad[(d.getDay() + 6) % 7] += r.playerLoadAU;
    }

  }

  // ACWR = (1/7 Σ Lᵢ, 7d) ÷ (1/28 Σ Lᵢ, 28d), rest days count as 0.
  const wl = computeWorkload(
    history.map((r) => ({ completedAt: r.completedAt, load: r.playerLoadAU }))
  );
  let readiness: HomeStats['readiness'];
  if (wl.acwr === null) {
    readiness = { value: 0, label: 'No data', sublabel: 'finish a session first' };
  } else {
    const ratio = wl.acwr;
    const penalty = ratio > 1.3 ? (ratio - 1.3) * 150 : ratio < 0.8 ? (0.8 - ratio) * 50 : 0;
    const value = Math.max(0, Math.min(100, Math.round(100 - penalty)));
    readiness = {
      value,
      label: value >= 75 ? 'Good' : value >= 50 ? 'Moderate' : 'Low',
      sublabel: `${value}% ready`,
    };
  }

  // Attendance: finished sessions in the last 30 days that the athlete accepted or tracked.
  const pad = (n: number) => String(n).padStart(2, '0');
  const fmt = (x: Date) => `${x.getFullYear()}-${pad(x.getMonth() + 1)}-${pad(x.getDate())}`;
  const today = fmt(now);
  const from = fmt(new Date(now.getTime() - 30 * DAY));
  const past = sessions.filter((s) => s.date >= from && s.date < today);
  const trackedIds = new Set(history.filter((r) => r.sessionId != null).map((r) => String(r.sessionId)));
  let attendancePct: number | null = null;
  if (past.length > 0 && athleteId != null) {
    const attended = past.filter(
      (s) =>
        s.acceptedAthletes.some((a) => a.athleteId === athleteId) || trackedIds.has(String(s.id))
    ).length;
    attendancePct = Math.round((attended / past.length) * 100);
  }

  return {
    lastLoad: history[0] ? Math.round(history[0].playerLoadAU) : null,
    weekSessions,
    weekJumps,
    weekDailyLoad,
    todayIndex: (now.getDay() + 6) % 7,
    attendancePct,
    readiness,
    acwr: wl.acwr,
  };
}

// ─── Mini Bar Chart Component ────────────────────────────────

function MiniBarChart({
  values,
  highlightIndex,
  color,
}: {
  values: number[];
  highlightIndex: number;
  color: string;
}) {
  const max = Math.max(...values, 0);
  return (
    <View style={miniBarStyles.container}>
      {values.map((v, i) => (
        <GrowBar
          key={i}
          length={v > 0 ? Math.max(6, (v / max) * 28) : 3}
          delay={i * 30}
          style={[
            miniBarStyles.bar,
            { backgroundColor: color, opacity: i === highlightIndex ? 1 : v > 0 ? 0.45 : 0.2 },
          ]}
        />
      ))}
    </View>
  );
}

const miniBarStyles = StyleSheet.create({
  container: {
    flexDirection: 'row',
    alignItems: 'flex-end',
    gap: 2,
    height: 30,
  },
  bar: {
    width: 5,
    borderRadius: 3,
  },
});

// ─── Main Screen ─────────────────────────────────────────────

export default function AthleteHomeScreen() {
  const theme = useTheme();
  const router = useRouter();
  const [homePhotoUrl, setHomePhotoUrl] = useState<string | null>(null);

  const [athleteName, setAthleteName] = useState<string>('Athlete');
  const [athleteRecord, setAthleteRecord] = useState<AthleteRecord | null>(null);
  // Teammates' jersey numbers, for the accepted-athletes list
  const [jerseyById, setJerseyById] = useState<Map<number, string>>(new Map());
  const [upcomingSession, setUpcomingSession] = useState<DbSession | null>(null);
  const [allSessions, setAllSessions] = useState<DbSession[]>([]);
  const [history, setHistory] = useState<SessionMetricRecord[]>([]);
  const [deviceLink, setDeviceLink] = useState<DeviceLink | null>(null);
  const [showWatchModal, setShowWatchModal] = useState(false);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [accepting, setAccepting] = useState(false);
  const [cancelling, setCancelling] = useState(false);
  // The card whose details are open
  const [detail, setDetail] = useState<DetailContent | null>(null);

  const loadData = useCallback(async (isRefresh = false) => {
    try {
      if (isRefresh) setRefreshing(true);
      const athlete = await getCurrentAthleteRecord({ force: isRefresh });
      getJerseyNumbersByAthlete().then(setJerseyById).catch(() => undefined);
      if (athlete) {
        setAthleteRecord(athlete);
        setAthleteName(athlete.fullName);
        if (athlete.userId) {
          // Load the profile photo for the header avatar
          getProfilePhotoUrl(athlete.userId).then(setHomePhotoUrl).catch(() => undefined);
        }
      }

      // Independent requests run together instead of one after another
      const [link, sessions, historyRes] = await Promise.all([
        athlete?.userId ? getActiveDeviceLink(athlete.userId) : Promise.resolve(null),
        getUpcomingSessions({ force: isRefresh }),
        fetchAthleteSessionHistory(athlete?.id),
      ]);
      if (athlete?.userId) setDeviceLink(link);
      setAllSessions(sessions);
      // Only sessions that haven't ended and that the athlete hasn't finished (completed
      // or ended early), including ones whose results haven't uploaded yet
      const finishedIds = await getLocalFinishedSessionIds(athlete?.id);
      historyRes.data.forEach((h) => h.sessionId != null && finishedIds.add(String(h.sessionId)));
      const upcoming = sessions
        .filter((s) => !isSessionEnded(s) && !finishedIds.has(String(s.id)))
        .sort(compareSessionsBySchedule);
      setUpcomingSession(upcoming[0] ?? null);
      setHistory(historyRes.data);
      // Notification Module: high load / recovery / weekly goal alerts (each shown once)
      if (athlete?.id != null) {
        checkAthleteAlerts({
          athleteId: athlete.id,
          history: historyRes.data.map((r) => ({ ...r, load: r.playerLoadAU })),
        }).catch(() => undefined);
      }
      // "Your session is starting" reminders, even with the app closed
      syncSessionReminders(sessions, athlete?.id, finishedIds).catch(() => undefined);
    } catch (err) {
      console.error('Failed to load athlete home data:', err);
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

  const handleAcceptSession = async () => {
    if (!upcomingSession) return;

    if (!athleteRecord) {
      Alert.alert('Error', 'Unable to retrieve your athlete ID. Please re-login.');
      return;
    }

    setAccepting(true);
    try {
      const res = await acceptSession(upcomingSession.id, {
        athleteId: athleteRecord.id,
        athleteName: athleteRecord.fullName,
        username: athleteRecord.username,
      });

      if (res.success && res.session) {
        setUpcomingSession(res.session);
        scheduleSessionReminders(res.session).catch(() => undefined);

        if (athleteRecord.userId) {
          const link = await getActiveDeviceLink(athleteRecord.userId);
          setDeviceLink(link);
        }

        // Next step: make sure the watch is ready to record the session
        setShowWatchModal(true);
      }
    } catch (err: any) {
      Alert.alert('Error', err.message || 'Failed to accept session.');
    } finally {
      setAccepting(false);
    }
  };

  const handleCancelAcceptance = () => {
    if (!upcomingSession || !athleteRecord) return;

    Alert.alert(
      'Withdraw from session?',
      'Your coach will see that you are no longer coming.',
      [
        { text: 'Stay in', style: 'cancel' },
        {
          text: 'Withdraw',
          style: 'destructive',
          onPress: async () => {
            setCancelling(true);
            try {
              const res = await cancelSessionAcceptance(upcomingSession.id, athleteRecord.id);
              if (res.success) cancelSessionReminders(upcomingSession.id).catch(() => undefined);
              if (res.success && res.session) {
                setUpcomingSession(res.session);
              }
            } catch (err: any) {
              Alert.alert('Error', err.message || 'Failed to withdraw acceptance.');
            } finally {
              setCancelling(false);
            }
          },
        },
      ]
    );
  };

  const stats = useMemo(() => {
    const sessions = allSessions.map((s) =>
      upcomingSession && s.id === upcomingSession.id ? upcomingSession : s
    );
    return computeHomeStats(history, sessions, athleteRecord?.id);
  }, [history, allSessions, upcomingSession, athleteRecord?.id]);

  const fatigue = useMemo(
    () => computeFatigue(history.map((r) => ({ ...r, load: r.playerLoadAU }))),
    [history]
  );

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

  // ─── Card details ───
  const DAY_NAMES = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];
  const fmtWhen = (iso: string) =>
    new Date(iso).toLocaleString([], { weekday: 'short', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });
  const fmtMins = (sec: number) => `${Math.round(sec / 60)} min`;
  const weekStartMs = startOfWeek(new Date()).getTime();
  const thisWeek = history.filter((r) => new Date(r.completedAt).getTime() >= weekStartMs);
  const sessionHistoryRow = (r: SessionMetricRecord, value: string): DetailRow => ({
    label: r.sessionTitle || 'Session',
    sub: `${fmtWhen(r.completedAt)} · ${fmtMins(r.totalSeconds)}`,
    value,
    onPress: () => {
      setDetail(null);
      router.push('/athlete/history' as any);
    },
  });

  const readinessDetail = (): DetailContent => {
    const wl = computeWorkload(history.map((r) => ({ completedAt: r.completedAt, load: r.playerLoadAU })));
    const zone = getAcwrZone(wl.acwr);
    return {
      title: 'Today’s readiness',
      icon: 'heart-pulse',
      value: wl.acwr === null ? '—' : `${stats.readiness.value}%`,
      valueColor: getReadinessColor(stats.readiness.label),
      caption: wl.acwr === null ? 'Finish a few sessions to see your readiness' : `${stats.readiness.label} · ${zone.label}`,
      sections: [
        {
          title: 'Your workload',
          rows: [
            { label: 'Last 7 days', value: `${Math.round(wl.acuteTotal)} AU`, icon: 'calendar-week' },
            { label: 'Weekly average (28 days)', value: `${Math.round(wl.chronicTotal / 4)} AU`, icon: 'calendar-month' },
            { label: 'Workload ratio (ACWR)', value: wl.acwr !== null ? wl.acwr.toFixed(2) : '—', color: zone.color, icon: 'scale-balance' },
          ],
        },
        {
          title: 'What it means',
          rows: [
            { label: 'Below 0.80', sub: 'Undertraining: you can train harder', color: '#2196F3', value: '•' },
            { label: '0.80 – 1.30', sub: 'Optimal: keep it up', color: '#10B981', value: '•' },
            { label: '1.30 – 1.50', sub: 'Elevated: take care, recover well', color: '#F59E0B', value: '•' },
            { label: 'Above 1.50', sub: 'High risk: rest or train lighter', color: '#EF4444', value: '•' },
          ],
          text: 'Readiness compares your last 7 days of training with your usual (28-day) week. A sudden jump in training raises injury risk. Coaching estimate — not a medical result.',
        },
      ],
    };
  };

  const lastSessionDetail = (): DetailContent => {
    const r = history[0];
    if (!r) {
      return {
        title: 'Last session',
        icon: 'history',
        value: '--',
        caption: 'No finished sessions yet',
        sections: [{ title: 'Tip', text: 'Your results appear here after you finish a session with your watch.' }],
      };
    }
    return {
      title: r.sessionTitle || 'Last session',
      icon: 'history',
      value: `${Math.round(r.playerLoadAU)} AU`,
      caption: fmtWhen(r.completedAt),
      sections: [
        {
          title: 'Results',
          rows: [
            { label: 'Duration', value: fmtMins(r.totalSeconds), icon: 'timer-outline' },
            { label: 'Effort (RPE)', value: r.sessionRpe != null ? `${r.sessionRpe}/10` : '—', icon: 'gauge' },
            { label: 'Average heart rate', value: r.avgHeartRate ? `${Math.round(r.avgHeartRate)} bpm` : '—', icon: 'heart-outline' },
            { label: 'Max heart rate', value: r.maxHeartRate ? `${Math.round(r.maxHeartRate)} bpm` : '—', icon: 'heart-flash' },
            { label: 'Steps', value: r.steps.toLocaleString(), icon: 'shoe-print' },
            { label: 'Distance', value: r.meters >= 1000 ? `${(r.meters / 1000).toFixed(2)} km` : `${Math.round(r.meters)} m`, icon: 'map-marker-distance' },
            { label: 'Jumps', value: String(r.jumps), icon: 'arrow-up-bold-outline' },
            ...(r.sprints != null ? [{ label: 'Sprints', value: String(r.sprints), icon: 'run-fast' }] : []),
            ...(r.accelerations != null ? [{ label: 'Accelerations', value: String(r.accelerations), icon: 'speedometer' }] : []),
            ...(r.maxSpeedKmh ? [{ label: 'Top speed', value: `${r.maxSpeedKmh.toFixed(1)} km/h`, icon: 'speedometer-medium' }] : []),
            { label: 'Calories', value: r.caloriesBurned ? `${Math.round(r.caloriesBurned)} kcal` : '—', icon: 'fire' },
            ...(r.watchName ? [{ label: 'Watch', value: r.watchName, icon: 'watch' }] : []),
          ],
        },
      ],
      action: { label: 'See all history', icon: 'history', onPress: () => router.push('/athlete/history' as any) },
    };
  };

  const weekDetail = (): DetailContent => ({
    title: 'This week',
    icon: 'calendar-week',
    value: `${stats.weekSessions}`,
    caption: `${stats.weekSessions === 1 ? 'session' : 'sessions'} since Monday · ${Math.round(stats.weekDailyLoad.reduce((a, b) => a + b, 0))} AU total`,
    sections: [
      {
        title: 'Load per day',
        rows: stats.weekDailyLoad.map((load, i) => ({
          label: DAY_NAMES[i] + (i === stats.todayIndex ? ' (today)' : ''),
          value: load > 0 ? `${Math.round(load)} AU` : i > stats.todayIndex ? '' : 'Rest',
          color: load > 0 ? theme.colors.primary : theme.colors.onSurfaceVariant,
        })),
      },
      {
        title: 'Sessions',
        rows: thisWeek.map((r) => sessionHistoryRow(r, `${Math.round(r.playerLoadAU)} AU`)),
        empty: 'No sessions yet this week.',
      },
    ],
  });

  const attendanceDetail = (): DetailContent => {
    const DAY = 24 * 60 * 60 * 1000;
    const pad = (n: number) => String(n).padStart(2, '0');
    const fmt = (x: Date) => `${x.getFullYear()}-${pad(x.getMonth() + 1)}-${pad(x.getDate())}`;
    const now = new Date();
    const today = fmt(now);
    const from = fmt(new Date(now.getTime() - 30 * DAY));
    const tracked = new Set(history.filter((r) => r.sessionId != null).map((r) => String(r.sessionId)));
    const past = allSessions
      .filter((x) => x.date >= from && x.date < today)
      .sort((a, b) => b.date.localeCompare(a.date));
    const rows: DetailRow[] = past.map((x) => {
      const mine = x.acceptedAthletes.find((a) => a.athleteId === athleteRecord?.id);
      const trained = tracked.has(String(x.id));
      const status = mine?.status === 'absent' ? 'Absent' : trained ? 'Trained' : mine ? 'Checked in' : 'Missed';
      return {
        label: x.title,
        sub: `${x.date} · ${x.startTime}`,
        value: status,
        color: status === 'Missed' || status === 'Absent' ? '#EF4444' : '#10B981',
        icon: status === 'Missed' || status === 'Absent' ? 'close-circle-outline' : 'check-circle-outline',
      };
    });
    const attended = rows.filter((r) => r.value !== 'Missed' && r.value !== 'Absent').length;
    return {
      title: 'Attendance',
      icon: 'account-check-outline',
      value: stats.attendancePct !== null ? `${stats.attendancePct}%` : '--',
      caption: past.length ? `${attended} of ${past.length} sessions in the last 30 days` : 'No sessions in the last 30 days',
      sections: [{ title: 'Last 30 days', rows, empty: 'No sessions yet.' }],
    };
  };

  const jumpsDetail = (): DetailContent => {
    const best = thisWeek.reduce<SessionMetricRecord | null>((b, r) => (!b || r.jumps > b.jumps ? r : b), null);
    return {
      title: 'Jumps this week',
      icon: 'arrow-up-bold-outline',
      value: String(stats.weekJumps),
      caption: best && best.jumps > 0 ? `Most in one session: ${best.jumps} (${best.sessionTitle || 'session'})` : 'Counted by your watch during sessions',
      sections: [
        {
          title: 'Per session',
          rows: thisWeek.map((r) => sessionHistoryRow(r, `${r.jumps}`)),
          empty: 'No sessions yet this week.',
        },
      ],
    };
  };

  const upcomingDetail = (sess: DbSession): DetailContent => ({
    title: sess.title,
    icon: sess.locationType === 'at_home' ? 'home' : 'map-marker',
    caption: `${sess.date} · ${sess.startTime}–${sess.endTime}`,
    sections: [
      {
        title: 'Details',
        rows: [
          { label: 'Location', value: sess.locationType === 'at_home' ? 'At home' : sess.venueName || 'Venue', icon: 'map-marker-outline' },
          ...(sess.coachName ? [{ label: 'Coach', value: sess.coachName, icon: 'whistle-outline' }] : []),
          { label: 'Planned', value: `${sess.drills.length} drills · ${sess.totalDurationMinutes} min`, icon: 'clock-outline' },
          {
            label: 'Your status',
            value: hasAthleteAccepted(sess, athleteRecord?.id) ? 'Accepted' : 'Not accepted yet',
            color: hasAthleteAccepted(sess, athleteRecord?.id) ? '#10B981' : '#F59E0B',
            icon: 'account-check-outline',
          },
        ],
      },
      {
        title: `Drills (${sess.drills.length})`,
        rows: sess.drills.map((d, i) => ({
          label: `${i + 1}. ${d.name}`,
          sub: getCategoryConfig(d.category).label,
          value: `${d.durationMinutes} min${formatDrillTarget(d) ? ` · ${formatDrillTarget(d, true)}` : ''}`,
        })),
        empty: 'No drills added yet.',
      },
      {
        title: `Teammates accepted (${sess.acceptedAthletes.length})`,
        rows: sess.acceptedAthletes.map((a) => ({
          label: a.athleteName,
          value: jerseyById.get(a.athleteId) ? `#${jerseyById.get(a.athleteId)}` : '',
          icon: 'account-check-outline',
          color: '#2E7D32',
        })),
        empty: 'No one yet.',
      },
    ],
  });

  const initials = getInitials(athleteName);
  const isAccepted = hasAthleteAccepted(upcomingSession, athleteRecord?.id);
  const attendees = upcomingSession?.acceptedAthletes || [];
  const hasReadiness = stats.acwr !== null;
  const readinessColor = getReadinessColor(stats.readiness.label);
  const readinessHint = !hasReadiness
    ? 'Finish a few sessions to see how ready you are.'
    : stats.readiness.label === 'Good'
      ? 'Your training load is in a healthy range.'
      : stats.readiness.label === 'Moderate'
        ? 'Your load changed quickly. Recover well.'
        : 'Your load is high. Consider a lighter day.';

  return (
    <SafeAreaView edges={['top']} style={[styles.safeArea, { backgroundColor: theme.colors.background }]}>
      <RevealScrollView
        contentContainerStyle={styles.scrollContent}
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
        {/* ─── Header ─── */}
        <View style={styles.header}>
          <View style={{ flex: 1 }}>
            <Text variant="bodyLarge" style={{ color: theme.colors.onSurfaceVariant }}>
              {getGreeting().replace(',', '')}
            </Text>
            <Text variant="headlineMedium" numberOfLines={1} style={[styles.athleteName, { color: theme.colors.onSurface }]}>
              {athleteName.split(' ')[0]}
            </Text>
          </View>
          <TouchableRipple
            onPress={() => router.push('/athlete/profile' as any)}
            borderless
            style={{ borderRadius: 24 }}
            accessibilityLabel="Open profile"
          >
            {homePhotoUrl ? (
              <Avatar.Image size={48} source={{ uri: homePhotoUrl }} />
            ) : (
              <Avatar.Text
                size={48}
                label={initials}
                style={{ backgroundColor: theme.colors.primaryContainer }}
                color={theme.colors.onPrimaryContainer}
                labelStyle={{ fontWeight: '600', fontSize: 18 }}
              />
            )}
          </TouchableRipple>
        </View>

        <PushStatusBanner />

        {/* ─── Next session: the main thing to act on ─── */}
        {!upcomingSession ? (
          <M3Card variant="outlined">
            <EmptyState
              icon="calendar-blank-outline"
              title="No sessions yet"
              body="When your coach schedules training, it shows up here."
              action={{ label: 'See past sessions', icon: 'history', onPress: () => router.push('/athlete/history' as any) }}
              style={{ paddingVertical: 8 }}
            />
          </M3Card>
        ) : (
          <Surface elevation={0} style={[styles.sessionCard, { backgroundColor: theme.colors.primaryContainer }]}>
            <TouchableRipple
              onPress={() => setDetail(upcomingDetail(upcomingSession))}
              style={styles.sessionTop}
              accessibilityLabel={`Next session: ${upcomingSession.title}. Open details`}
            >
              <View style={{ gap: 10 }}>
                <View style={styles.rowBetween}>
                  <Text variant="labelLarge" style={{ color: theme.colors.onPrimaryContainer }}>
                    Next session
                  </Text>
                  <Icon source="chevron-right" size={20} color={theme.colors.onPrimaryContainer} />
                </View>
                <Text variant="titleLarge" style={{ color: theme.colors.onPrimaryContainer, fontWeight: '700' }} numberOfLines={2}>
                  {upcomingSession.title}
                </Text>
                <View style={{ gap: 6 }}>
                  <Meta
                    icon="calendar-clock"
                    text={`${upcomingSession.date} · ${upcomingSession.startTime}–${upcomingSession.endTime}`}
                    color={theme.colors.onPrimaryContainer}
                  />
                  <Meta
                    icon={upcomingSession.locationType === 'at_home' ? 'home-outline' : 'map-marker-outline'}
                    text={upcomingSession.locationType === 'at_home' ? 'At home' : upcomingSession.venueName || 'Venue'}
                    color={theme.colors.onPrimaryContainer}
                  />
                  <Meta
                    icon="clipboard-list-outline"
                    text={`${upcomingSession.drills.length} drills · ${upcomingSession.totalDurationMinutes} min · ${attendees.length} going`}
                    color={theme.colors.onPrimaryContainer}
                  />
                </View>
              </View>
            </TouchableRipple>

            <View style={styles.sessionActions}>
              {isAccepted ? (
                <>
                  <View style={styles.rowBetween}>
                    <StatusChip icon="check-circle" label="You’re in" tone="good" />
                    <Button
                      compact
                      mode="text"
                      textColor={theme.colors.error}
                      onPress={handleCancelAcceptance}
                      loading={cancelling}
                      disabled={cancelling}
                    >
                      Withdraw
                    </Button>
                  </View>
                  <WatchTrackingCard
                    deviceLink={deviceLink}
                    schedule={upcomingSession}
                    onVerifyPress={() => setShowWatchModal(true)}
                    onSetupPress={() => router.push('/athlete/smartwatch-setup' as any)}
                  />
                </>
              ) : (
                <Button
                  mode="contained"
                  icon="check"
                  onPress={handleAcceptSession}
                  loading={accepting}
                  disabled={accepting}
                  contentStyle={{ height: 48 }}
                >
                  Accept session
                </Button>
              )}
            </View>
          </Surface>
        )}

        {/* ─── How you're doing ─── */}
        <SectionHeader title="How you’re doing" />
        <M3Card onPress={() => setDetail(readinessDetail())} accessibilityLabel="Readiness details">
          <View style={styles.readinessRow}>
            <ReadinessRing
              value={stats.readiness.value}
              size={88}
              strokeWidth={9}
              label={hasReadiness ? `${stats.readiness.value}%` : '—'}
              color={readinessColor}
            />
            <View style={{ flex: 1, gap: 4 }}>
              <Text variant="titleMedium" style={{ color: theme.colors.onSurface, fontWeight: '600' }}>
                Readiness
                {hasReadiness ? (
                  <Text style={{ color: readinessColor, fontWeight: '700' }}> · {stats.readiness.label}</Text>
                ) : null}
              </Text>
              <Text variant="bodyMedium" style={{ color: theme.colors.onSurfaceVariant }}>
                {readinessHint}
              </Text>
              <AcwrPill acwr={stats.acwr} compact style={{ alignSelf: 'flex-start', marginTop: 4 }} />
            </View>
            <Icon source="chevron-right" size={20} color={theme.colors.onSurfaceVariant} />
          </View>
        </M3Card>

        <FatigueCard
          fatigue={fatigue}
          onPress={() =>
            setDetail({
              title: 'Fatigue estimate',
              icon: 'battery-heart-variant',
              value: fatigue.score != null ? `${fatigue.score}` : '—',
              valueColor: fatigue.color,
              caption: `${fatigue.label} · ${fatigue.recommendation}`,
              sections: [
                {
                  title: 'Indicators',
                  rows: fatigue.factors.map((f) => ({ label: f.label, sub: f.detail, value: `${f.points}/${f.max}` })),
                  empty: 'Not enough data yet.',
                  text: 'Combines training load (ACWR), changes in your movement intensity and accelerations, heart-rate trends and rest days, compared with your own usual level. Decision-support estimate — not a medical diagnosis.',
                },
              ],
            })
          }
        />

        {/* ─── This week ─── */}
        <SectionHeader title="This week" action={{ label: 'History', onPress: () => router.push('/athlete/history' as any) }} />
        <TileGrid>
          <StatTile
            icon="calendar-week"
            label={stats.weekSessions === 1 ? 'Session' : 'Sessions'}
            value={stats.weekSessions}
            onPress={() => setDetail(weekDetail())}
          >
            <MiniBarChart values={stats.weekDailyLoad} highlightIndex={stats.todayIndex} color={theme.colors.primary} />
          </StatTile>
          <StatTile
            icon="lightning-bolt-outline"
            label="Last session load"
            value={stats.lastLoad !== null ? stats.lastLoad : '—'}
            unit={stats.lastLoad !== null ? 'AU' : undefined}
            onPress={() => setDetail(lastSessionDetail())}
          />
          <StatTile
            icon="account-check-outline"
            label="Attendance (30 days)"
            value={stats.attendancePct !== null ? stats.attendancePct : '—'}
            unit={stats.attendancePct !== null ? '%' : undefined}
            onPress={() => setDetail(attendanceDetail())}
          />
          <StatTile
            icon="arrow-up-bold-outline"
            label="Jumps"
            value={stats.weekJumps}
            onPress={() => setDetail(jumpsDetail())}
          />
        </TileGrid>
      </RevealScrollView>

      <DetailSheet content={detail} onClose={() => setDetail(null)} />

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
    padding: 16,
    paddingBottom: 32,
    gap: 12,
  },
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
    paddingVertical: 4,
  },
  athleteName: {
    fontWeight: '600',
  },
  rowBetween: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
  },
  sessionCard: {
    borderRadius: 28,
    overflow: 'hidden',
  },
  sessionTop: {
    padding: 20,
    paddingBottom: 12,
  },
  sessionActions: {
    paddingHorizontal: 20,
    paddingBottom: 20,
    gap: 12,
  },
  readinessRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 16,
  },
});
