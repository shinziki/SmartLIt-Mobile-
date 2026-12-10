import { formatDrillTarget } from '@/lib/drillTargets';
import React, { useCallback, useState } from 'react';
import { RefreshControl, StyleSheet, View } from 'react-native';
import { Avatar, Icon, ProgressBar, Text, TouchableRipple, useTheme } from 'react-native-paper';
import GrowBar from '@/components/ui/GrowBar';
import { SafeAreaView } from 'react-native-safe-area-context';
import { RevealScrollView } from '@/components/ui/Reveal';
import { useFocusEffect } from '@react-navigation/native';
import { useRouter } from 'expo-router';
import TeamSwitcher from '@/components/coach/TeamSwitcher';
import { openAthleteDetail } from '@/lib/athleteDetailModal';
import { useActiveTeamChange, useLatestRequest } from '@/lib/coachTeams';

import DetailSheet, { DetailContent, DetailRow, DetailSection } from '@/components/DetailSheet';
import { Banner, EmptyState, ListGroup, ListRow, M3Card, Meta, SectionHeader, StatTile, TileGrid, Tone } from '@/components/ui/m3';
import LiveMonitorCard from '@/components/coach/LiveMonitorCard';
import { FatiguePill, READINESS_COLORS } from '@/components/coach/readiness';
import { AthleteSummary, getTeamOverview, Readiness, TeamOverview } from '@/lib/coachService';
import { checkCoachAlerts } from '@/lib/trainingAlerts';
import { getAthletePhotoUrls, getCachedCoachPhotoUrl, getCoachPhotoUrl } from '@/lib/profilePhoto';
import AthleteAvatar from '@/components/coach/AthleteAvatar';
import {
  DbSession,
  getCurrentCoachRecord,
  getUpcomingSessions,
  isSessionEnded,
} from '@/lib/sessionService';

/**
 * Coach Home — Dashboard overview with live stats and latest session.
 */

function getGreeting(): string {
  const hour = new Date().getHours();
  if (hour < 12) return 'Good morning,';
  if (hour < 17) return 'Good afternoon,';
  return 'Good evening,';
}

export default function CoachHomeScreen() {
  const theme = useTheme();
  const router = useRouter();

  const [coachName, setCoachName] = useState('Coach');
  const [photoUrl, setPhotoUrl] = useState<string | null>(null);
  // Athletes' profile pictures, by athlete id (same as the Athletes tab)
  const [athletePhotos, setAthletePhotos] = useState<Map<number, string>>(new Map());
  const [nextSession, setNextSession] = useState<DbSession | null>(null);
  const [overview, setOverview] = useState<TeamOverview | null>(null);
  // The card whose details are open
  const [detail, setDetail] = useState<DetailContent | null>(null);
  const [refreshing, setRefreshing] = useState(false);
  // Reloads the live monitor on focus / pull to refresh
  const [liveKey, setLiveKey] = useState(0);
  // Another team was picked: its data is on the way (the old team's is cleared)
  const [switchingTeam, setSwitchingTeam] = useState(false);
  const beginRequest = useLatestRequest();

  const loadDashboardData = useCallback(async (isRefresh = false) => {
    const isLatest = beginRequest();
    setLiveKey((k) => k + 1);
    try {
      const loadCoachName = async () => {
        const coach = await getCurrentCoachRecord();
        if (coach) setCoachName(coach.fullName || 'Coach');
      };

      // Header photo: the remembered one at once, then the current one from the server
      // (works without a verified Auth login too, see getCoachPhotoUrl)
      getCachedCoachPhotoUrl().then((cached) => cached && setPhotoUrl((cur) => cur ?? cached));
      getCoachPhotoUrl().then(setPhotoUrl).catch(() => undefined);
      getAthletePhotoUrls().then(setAthletePhotos).catch(() => undefined);

      // All dashboard sections load in parallel instead of one after another
      const [, allSessions, teamOverview] = await Promise.all([
        loadCoachName(),
        getUpcomingSessions({ force: isRefresh }),
        getTeamOverview(),
      ]);

      // A newer load (another team picked meanwhile) wins
      if (!isLatest()) return;

      // Same pick as getLatestUpcomingSession, without fetching the sessions twice
      setNextSession(allSessions.find((s) => !isSessionEnded(s)) ?? null);

      setOverview(teamOverview);
      // Notification Module: high load / recovery alerts for flagged athletes (once a day each)
      checkCoachAlerts(teamOverview.athletes).catch(() => undefined);
    } catch (err) {
      console.warn('Error loading coach dashboard data:', err);
    } finally {
      if (isLatest()) {
        setRefreshing(false);
        setSwitchingTeam(false);
      }
    }
  }, [beginRequest]);

  useFocusEffect(
    useCallback(() => {
      loadDashboardData();
    }, [loadDashboardData])
  );

  // Another team picked (here or on any coach screen): show its data right away
  useActiveTeamChange(() => {
    setOverview(null);
    setNextSession(null);
    setSwitchingTeam(true);
    loadDashboardData(true);
  });

  const total = overview?.athletes.length ?? 0;
  const counts = overview?.readinessCounts;
  const sportCoachInitials =
    coachName
      .split(' ')
      .filter(Boolean)
      .slice(0, 2)
      .map((p) => p[0])
      .join('')
      .toUpperCase() || 'C';

  const acwr = overview?.teamAcwr ?? null;
  const acwrZone: { label: string; color: string } =
    acwr === null
      ? { label: 'No data yet', color: theme.colors.onSurfaceVariant }
      : acwr > 1.5
        ? { label: 'High risk', color: READINESS_COLORS.watch.fg }
        : acwr > 1.3 || acwr < 0.8
          ? { label: 'Watch zone', color: READINESS_COLORS.moderate.fg }
          : { label: 'Optimal', color: READINESS_COLORS.ready.fg };
  const acwrTone: Tone = acwr === null ? 'neutral' : acwr > 1.5 ? 'bad' : acwr > 1.3 || acwr < 0.8 ? 'warn' : 'good';

  const delta = (v: number | null, suffix: string) =>
    v === null ? 'No change data' : `${v >= 0 ? '↑' : '↓'} ${Math.abs(v)}${suffix} vs last wk`;
  const deltaColor = (v: number | null) =>
    v === null ? theme.colors.onSurfaceVariant : v >= 0 ? READINESS_COLORS.ready.fg : READINESS_COLORS.watch.fg;
  const deltaTone = (v: number | null): Tone => (v === null ? 'neutral' : v >= 0 ? 'good' : 'bad');

  const bars: { key: Readiness; label: string }[] = [
    { key: 'ready', label: 'Ready' },
    { key: 'moderate', label: 'Moderate' },
    { key: 'watch', label: 'Watch' },
    { key: 'baseline', label: 'New' },
  ];

  const bigStats = [
    {
      label: 'ATTENDANCE',
      value: overview?.attendancePct != null ? `${overview.attendancePct}%` : '—',
      sub: delta(overview?.attendanceDelta ?? null, '%'),
      color: deltaColor(overview?.attendanceDelta ?? null),
      tone: deltaTone(overview?.attendanceDelta ?? null),
    },
    {
      label: 'AVG LOAD',
      value: overview?.avgLoad != null ? `${overview.avgLoad}` : '—',
      sub: delta(overview?.avgLoadDeltaPct ?? null, '%'),
      color: deltaColor(overview?.avgLoadDeltaPct ?? null),
      tone: 'neutral' as Tone,
    },
    {
      label: 'ACWR',
      value: acwr !== null ? acwr.toFixed(2) : '—',
      sub: acwrZone.label,
      color: acwrZone.color,
      tone: acwrTone,
    },
    {
      label: 'FLAGGED',
      value: String(overview?.flagged.length ?? 0),
      sub: (overview?.flagged.length ?? 0) > 0 ? 'High load' : 'All clear',
      color: (overview?.flagged.length ?? 0) > 0 ? READINESS_COLORS.watch.fg : READINESS_COLORS.ready.fg,
      tone: ((overview?.flagged.length ?? 0) > 0 ? 'bad' : 'good') as Tone,
    },
  ];

  // ─── Card details ───
  const athletes = overview?.athletes ?? [];
  const openAthlete = (a: AthleteSummary) => () => {
    // From a card's details sheet: let it close first, then the athlete's pop-up opens
    const fromSheet = detail != null;
    setDetail(null);
    const show = () =>
      openAthleteDetail({ id: a.id, name: a.fullName, jersey: a.jerseyNumber, photo: athletePhotos.get(a.id) });
    if (fromSheet) setTimeout(show, 350);
    else show();
  };
  const who = (a: AthleteSummary) => `${a.jerseyNumber ? `#${a.jerseyNumber} ` : ''}${a.fullName}`;
  const READINESS_LABEL: Record<Readiness, string> = {
    ready: 'Ready',
    moderate: 'Moderate',
    watch: 'Watch',
    baseline: 'Building baseline (< 28 days of history)',
    nodata: 'No data yet',
  };
  const athleteRow = (a: AthleteSummary, value: string, sub?: string): DetailRow => ({
    label: who(a),
    sub,
    value,
    color: READINESS_COLORS[a.readiness]?.fg,
    onPress: openAthlete(a),
  });
  const statDetail = (label: string): DetailContent => {
    const stat = bigStats.find((b) => b.label === label)!;
    if (label === 'ATTENDANCE') {
      const lastWeek =
        overview?.attendancePct != null && overview.attendanceDelta != null
          ? overview.attendancePct - overview.attendanceDelta
          : null;
      const byAttendance = [...athletes].sort((a, b) => a.sessionsLast7 - b.sessionsLast7);
      return {
        title: 'Attendance',
        icon: 'account-check-outline',
        value: stat.value,
        valueColor: stat.color,
        caption: 'Sessions held in the last 7 days that athletes trained in',
        sections: [
          {
            title: 'Compared with last week',
            rows: [
              { label: 'This week', value: stat.value },
              { label: 'Last week', value: lastWeek != null ? `${lastWeek}%` : '—' },
              { label: 'Change', value: stat.sub.replace(' vs last wk', ''), color: stat.color },
            ],
          },
          {
            title: 'Sessions per athlete (7 days)',
            rows: byAttendance.map((a) =>
              athleteRow(a, String(a.sessionsLast7), a.sessionsLast7 === 0 ? 'No sessions this week' : undefined)
            ),
            empty: 'No athletes yet.',
          },
        ],
      };
    }
    if (label === 'AVG LOAD') {
      const byLoad = [...athletes].sort((a, b) => b.acuteLoad - a.acuteLoad);
      return {
        title: 'Average session load',
        icon: 'weight-lifter',
        value: `${stat.value} AU`,
        caption: 'Average Player Load per completed session this week',
        sections: [
          { title: 'Compared with last week', rows: [{ label: 'Change', value: stat.sub.replace(' vs last wk', ''), color: stat.color }] },
          {
            title: 'Acute load (AU/day, last 7 days)',
            rows: byLoad.map((a) =>
              athleteRow(a, a.acuteLoad.toFixed(1), `Last session ${a.lastLoadAu ?? '—'} AU · chronic ${a.chronicLoad.toFixed(1)} AU/day`)
            ),
            empty: 'No athletes yet.',
          },
          { title: 'About', text: 'Player Load (AU) = session RPE × minutes. A sudden rise compared with an athlete’s usual week raises injury risk.' },
        ],
      };
    }
    if (label === 'ACWR') {
      const byAcwr = [...athletes].sort((a, b) => (b.acwr ?? -1) - (a.acwr ?? -1));
      return {
        title: 'Team workload ratio (ACWR)',
        icon: 'chart-bell-curve',
        value: stat.value,
        valueColor: stat.color,
        caption: stat.sub,
        sections: [
          {
            title: 'Per athlete',
            rows: byAcwr.map((a) =>
              athleteRow(a, a.acwr != null ? a.acwr.toFixed(2) : '—', READINESS_LABEL[a.readiness])
            ),
            empty: 'No athletes yet.',
          },
          {
            title: 'Zones',
            rows: [
              { label: 'Below 0.80', sub: 'Undertraining', value: 'Moderate', color: '#FBBF24' },
              { label: '0.80 – 1.30', sub: 'Optimal loading', value: 'Ready', color: '#34D399' },
              { label: '1.30 – 1.50', sub: 'Elevated', value: 'Moderate', color: '#FBBF24' },
              { label: 'Above 1.50', sub: 'High injury risk', value: 'Watch', color: '#F87171' },
            ],
            text: 'ACWR = last 7 days’ load ÷ the 28-day average. The team value is the average of athletes with enough history.',
          },
        ],
      };
    }
    // FLAGGED
    return {
      title: 'Flagged athletes',
      icon: 'alert-outline',
      value: stat.value,
      valueColor: stat.color,
      caption: stat.sub === 'All clear' ? 'No athlete is in the high-risk zone' : 'ACWR above 1.50: high injury risk',
      sections: [
        {
          title: 'Athletes',
          rows: (overview?.flagged ?? []).map((a) =>
            athleteRow(a, a.acwr != null ? a.acwr.toFixed(2) : '—', `Acute ${a.acuteLoad.toFixed(1)} AU/day · chronic ${a.chronicLoad.toFixed(1)} AU/day`)
          ),
          empty: 'All clear.',
        },
        { title: 'What to do', text: 'Consider a lighter session or extra rest for flagged athletes until their ratio comes back under 1.30.' },
      ],
    };
  };

  const readinessDetail = (): DetailContent => ({
    title: 'Team readiness',
    icon: 'heart-pulse',
    value: `${counts?.ready ?? 0}/${total}`,
    caption: 'athletes ready to train',
    sections: (['watch', 'moderate', 'ready', 'baseline', 'nodata'] as Readiness[]).map((k): DetailSection => ({
      title: `${READINESS_LABEL[k]} (${athletes.filter((a) => a.readiness === k).length})`,
      rows: athletes
        .filter((a) => a.readiness === k)
        .map((a) => athleteRow(a, a.acwr != null ? `ACWR ${a.acwr.toFixed(2)}` : '—')),
      empty: 'None',
    })).concat([{ title: 'Note', text: 'Coaching decision-support estimates only — not medical assessments.' }]),
  });

  const nextSessionDetail = (sess: DbSession): DetailContent => ({
    title: sess.title,
    icon: sess.locationType === 'at_home' ? 'home' : 'map-marker',
    caption: `${sess.date} · ${sess.startTime}–${sess.endTime}`,
    sections: [
      {
        title: 'Details',
        rows: [
          { label: 'Location', value: sess.locationType === 'at_home' ? 'At home' : sess.venueName || 'Venue', icon: 'map-marker-outline' },
          { label: 'Planned', value: `${sess.drills.length} drills · ${sess.totalDurationMinutes} min`, icon: 'clock-outline' },
          ...(sess.geofenceRadius && sess.locationType !== 'at_home'
            ? [{ label: 'Venue area', value: `${sess.geofenceRadius} m radius`, icon: 'map-marker-radius-outline' }]
            : []),
        ],
      },
      {
        title: `Drills (${sess.drills.length})`,
        rows: sess.drills.map((d, i) => ({ label: `${i + 1}. ${d.name}`, sub: String(d.category ?? ''), value: `${d.durationMinutes} min${formatDrillTarget(d) ? ` · ${formatDrillTarget(d, true)}` : ''}` })),
        empty: 'No drills added.',
      },
      {
        title: `Accepted (${sess.acceptedAthletes.length})`,
        rows: sess.acceptedAthletes.map((a) => ({ label: a.athleteName, icon: 'account-check-outline', color: '#2E7D32' })),
        empty: 'No one has accepted yet.',
      },
    ],
    action: { label: 'Open in Sessions', icon: 'calendar', onPress: () => router.push('/coach/sessions' as any) },
  });

  // Athletes who need a look today: high workload first, then high fatigue (each once)
  const attention: { a: AthleteSummary; reason: string; tone: 'bad' | 'warn' }[] = [];
  for (const a of overview?.flagged ?? []) {
    attention.push({ a, reason: `High workload · ACWR ${a.acwr?.toFixed(2) ?? '—'}`, tone: 'bad' });
  }
  for (const a of overview?.recoveryNeeded ?? []) {
    if (!attention.some((x) => x.a.id === a.id)) {
      attention.push({ a, reason: `High fatigue · ${a.fatigue.score ?? '—'}/100`, tone: 'warn' });
    }
  }
  const byFatigue = [...athletes].sort((a, b) => (b.fatigue.score ?? -1) - (a.fatigue.score ?? -1));
  const fatigueDetail = (): DetailContent => ({
    title: 'Team fatigue',
    icon: 'battery-heart-variant',
    caption: 'Highest first',
    sections: [
      {
        title: 'Athletes',
        rows: byFatigue.map((a) =>
          ({
            label: who(a),
            sub: a.fatigue.recommendation,
            value: a.fatigue.score != null ? `${a.fatigue.score}` : '—',
            color: a.fatigue.color,
            onPress: openAthlete(a),
          })
        ),
        empty: 'No athletes yet.',
        text: 'Estimate from load, movement, heart-rate and rest data — not a medical diagnosis.',
      },
    ],
  });
  const firstName = coachName.replace(/^coach\s+/i, '').split(' ')[0] || 'Coach';

  return (
    <SafeAreaView edges={['top']} style={[styles.safeArea, { backgroundColor: theme.colors.background }]}>
      <RevealScrollView
        contentContainerStyle={styles.content}
        showsVerticalScrollIndicator={false}
        refreshControl={
          <RefreshControl
            refreshing={refreshing}
            colors={[theme.colors.primary]}
            tintColor={theme.colors.primary}
            onRefresh={() => {
              setRefreshing(true);
              loadDashboardData(true);
            }}
          />
        }
      >
        {/* ─── Header ─── */}
        <View style={styles.header}>
          <View style={{ flex: 1 }}>
            <Text variant="bodyLarge" style={{ color: theme.colors.onSurfaceVariant }}>
              {getGreeting().replace(',', '')}
            </Text>
            <Text variant="headlineMedium" numberOfLines={1} style={[styles.nameText, { color: theme.colors.onSurface }]}>
              Coach {firstName}
            </Text>
          </View>
          <TouchableRipple
            onPress={() => router.push('/coach/profile' as any)}
            borderless
            style={{ borderRadius: 24 }}
            accessibilityLabel="Open profile"
          >
            {photoUrl ? (
              <Avatar.Image size={48} source={{ uri: photoUrl }} />
            ) : (
              <Avatar.Text
                size={48}
                label={sportCoachInitials}
                style={{ backgroundColor: theme.colors.primaryContainer }}
                color={theme.colors.onPrimaryContainer}
                labelStyle={{ fontWeight: '600', fontSize: 18 }}
              />
            )}
          </TouchableRipple>
        </View>

        {/* ─── Team being shown (a coach can run several) ─── */}
        <View style={styles.teamRow}>
          <TeamSwitcher />
        </View>
        {switchingTeam && (
          <ProgressBar indeterminate color={theme.colors.primary} style={styles.teamProgress} />
        )}

        {/* ─── New coach: nothing yet ─── */}
        {overview && total === 0 && (
          <M3Card variant="outlined">
            <EmptyState
              icon="account-group-outline"
              title="Welcome to SmartLit"
              body="Athletes appear here once they join with your team's code. Share it from Teams & codes."
              action={{ label: 'Share team code', icon: 'share-variant', onPress: () => router.push('/coach/teams' as any) }}
              style={{ paddingVertical: 8 }}
            />
          </M3Card>
        )}

        {/* ─── Needs attention ─── */}
        {total > 0 &&
          (attention.length > 0 ? (
            <>
              <SectionHeader title={`Needs attention (${attention.length})`} />
              <ListGroup>
                {attention.slice(0, 5).map(({ a, reason, tone }) => (
                  <ListRow
                    key={a.id}
                    title={who(a)}
                    subtitle={reason}
                    left={<AthleteAvatar name={a.fullName} photo={athletePhotos.get(a.id)} tone={tone} />}
                    onPress={openAthlete(a)}
                  />
                ))}
              </ListGroup>
            </>
          ) : (
            <Banner icon="check-circle-outline" tone="good" text="Everyone is in a healthy range today." />
          ))}

        {/* ─── Live monitor: who is present and training right now ─── */}
        <LiveMonitorCard teamSize={overview?.athletes.length} refreshKey={liveKey} />

        {/* ─── Next session ─── */}
        <SectionHeader title="Next session" action={{ label: 'All sessions', onPress: () => router.push('/coach/sessions' as any) }} />
        {!nextSession ? (
          <M3Card key="no-session" variant="outlined">
            <EmptyState
              icon="calendar-clock"
              title="Nothing scheduled"
              action={{ label: 'Schedule a session', icon: 'calendar-plus', onPress: () => router.push('/coach/add-session' as any) }}
              style={{ paddingVertical: 4 }}
            />
          </M3Card>
        ) : (
          <M3Card key={`session-${nextSession.id}`} variant="tonal" onPress={() => setDetail(nextSessionDetail(nextSession))} accessibilityLabel={`Next session ${nextSession.title}`}>
            <View style={{ gap: 8 }}>
              <View style={styles.rowBetween}>
                <Text variant="titleLarge" numberOfLines={2} style={{ color: theme.colors.onPrimaryContainer, fontWeight: '700', flex: 1 }}>
                  {nextSession.title}
                </Text>
                <Icon source="chevron-right" size={20} color={theme.colors.onPrimaryContainer} />
              </View>
              <Meta
                icon="calendar-clock"
                text={`${nextSession.date} · ${nextSession.startTime}–${nextSession.endTime}`}
                color={theme.colors.onPrimaryContainer}
              />
              <Meta
                icon={nextSession.locationType === 'at_home' ? 'home-outline' : 'map-marker-outline'}
                text={nextSession.locationType === 'at_home' ? 'At home' : nextSession.venueName || 'Venue'}
                color={theme.colors.onPrimaryContainer}
              />
              <Meta
                icon="account-check-outline"
                text={`${nextSession.acceptedAthletes.length} of ${total} accepted · ${nextSession.drills.length} drills`}
                color={theme.colors.onPrimaryContainer}
              />
            </View>
          </M3Card>
        )}

        {/* ─── Team at a glance ─── */}
        <SectionHeader title="Team this week" />
        <TileGrid>
          {bigStats.map((s) => (
            <StatTile
              key={s.label}
              icon={STAT_META[s.label].icon}
              label={STAT_META[s.label].label}
              value={s.value}
              sub={s.sub}
              subTone={s.tone}
              tone={s.label === 'FLAGGED' && (overview?.flagged.length ?? 0) > 0 ? 'bad' : 'primary'}
              onPress={() => setDetail(statDetail(s.label))}
            />
          ))}
        </TileGrid>

        {/* ─── Team readiness: one stacked bar + legend ─── */}
        {total > 0 && (
          <>
            <SectionHeader title="Readiness" />
            <M3Card onPress={() => setDetail(readinessDetail())} accessibilityLabel="Team readiness details">
              <View style={styles.rowBetween}>
                <Text variant="titleMedium" style={{ color: theme.colors.onSurface }}>
                  <Text style={{ fontWeight: '700' }}>{counts?.ready ?? 0}</Text> of {total} ready to train
                </Text>
                <Icon source="chevron-right" size={20} color={theme.colors.onSurfaceVariant} />
              </View>
              <View style={[styles.stackTrack, { backgroundColor: theme.colors.surfaceVariant }]}>
                <GrowBar axis="x" length={100} style={styles.stackFill}>
                  {bars.map((b) => {
                    const n = counts?.[b.key] ?? 0;
                    return n > 0 ? (
                      <View key={b.key} style={{ flex: n, backgroundColor: READINESS_COLORS[b.key].fg }} />
                    ) : null;
                  })}
                </GrowBar>
              </View>
              <View style={styles.legend}>
                {bars.map((b) => (
                  <View key={b.key} style={styles.legendItem}>
                    <View style={[styles.dot, { backgroundColor: READINESS_COLORS[b.key].fg }]} />
                    <Text variant="labelMedium" style={{ color: theme.colors.onSurfaceVariant }}>
                      {b.label} {counts?.[b.key] ?? 0}
                    </Text>
                  </View>
                ))}
              </View>
            </M3Card>
          </>
        )}

        {/* ─── Fatigue: top 3, rest in the sheet ─── */}
        {byFatigue.length > 0 && (
          <>
            <SectionHeader
              title="Highest fatigue"
              action={byFatigue.length > 3 ? { label: 'See all', onPress: () => setDetail(fatigueDetail()) } : undefined}
            />
            <ListGroup>
              {byFatigue.slice(0, 3).map((a) => (
                <ListRow
                  key={a.id}
                  title={who(a)}
                  subtitle={a.fatigue.recommendation}
                  left={<AthleteAvatar name={a.fullName} photo={athletePhotos.get(a.id)} />}
                  right={<FatiguePill fatigue={a.fatigue} />}
                  onPress={openAthlete(a)}
                  chevron={false}
                />
              ))}
            </ListGroup>
          </>
        )}
      </RevealScrollView>
      <DetailSheet content={detail} onClose={() => setDetail(null)} />
    </SafeAreaView>
  );
}

const STAT_META: Record<string, { label: string; icon: string }> = {
  ATTENDANCE: { label: 'Attendance', icon: 'account-check-outline' },
  'AVG LOAD': { label: 'Avg session load', icon: 'lightning-bolt-outline' },
  ACWR: { label: 'Workload ratio', icon: 'scale-balance' },
  FLAGGED: { label: 'High risk', icon: 'alert-outline' },
};

const styles = StyleSheet.create({
  teamRow: { flexDirection: 'row', marginTop: -4, marginBottom: 8 },
  teamProgress: { borderRadius: 2, marginBottom: 8 },
  safeArea: { flex: 1 },
  content: { padding: 16, paddingBottom: 32, gap: 12 },
  header: { flexDirection: 'row', alignItems: 'center', gap: 12, paddingVertical: 4 },
  nameText: { fontWeight: '600' },
  rowBetween: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 8 },
  stackTrack: { height: 12, borderRadius: 6, overflow: 'hidden', marginTop: 14 },
  stackFill: { flexDirection: 'row', height: '100%', gap: 2 },
  legend: { flexDirection: 'row', flexWrap: 'wrap', gap: 14, marginTop: 12 },
  legendItem: { flexDirection: 'row', alignItems: 'center', gap: 6 },
  dot: { width: 10, height: 10, borderRadius: 5 },
});
