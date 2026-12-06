import React, { useCallback, useEffect, useState } from 'react';
import { drillCountsCones, drillCountsJumps, drillWatchCounts, formatCountVsTarget } from '@/lib/drillTargets';
import { Alert, RefreshControl, ScrollView, StyleSheet, View } from 'react-native';
import { Image } from 'expo-image';
import {
  ActivityIndicator,
  Button,
  Chip,
  Dialog,
  HelperText,
  Icon,
  IconButton,
  Portal,
  RadioButton,
  SegmentedButtons,
  Text,
  TextInput,
  useTheme,
} from 'react-native-paper';
import GrowBar from '@/components/ui/GrowBar';
import { moveAthleteToTeam, removeAthleteFromTeam, useCoachTeams } from '@/lib/coachTeams';
import {
  ARCHIVE_REASONS,
  ArchiveReason,
  ArchiveStatus,
  archiveAthlete,
  archiveStatusText,
  getArchiveStatus,
  restoreAthlete,
} from '@/lib/athleteArchive';

import { READINESS_COLORS, READINESS_TONE } from '@/components/coach/readiness';
import { Banner, EmptyState, Initials, ListGroup, ListRow, M3Card, ScreenHeader, SectionHeader, StatTile, StatusChip, TileGrid } from '@/components/ui/m3';
import { computeWorkload, getAcwrZone } from '@/lib/workload';
import FatigueCard from '@/components/FatigueCard';
import OrientationBar from '@/components/OrientationBar';
import { computeFatigue, hrRecoveryOf } from '@/lib/fatigue';
import {
  AthleteSessionRecord,
  JERSEY_NUMBER_PATTERN,
  classifyAcwr,
  getAthleteSessions,
  getTakenJerseyNumbers,
  setJerseyNumber,
} from '@/lib/coachService';
import {
  AthleticProfile,
  InjuryEntry,
  bmiOf,
  getAthleticProfile,
  getInjuries,
} from '@/lib/athleteProfile';

/** All valid basketball numbers in the order a coach would scan them. */
const ALL_JERSEY_NUMBERS = ['0', '00', ...Array.from({ length: 99 }, (_, i) => String(i + 1))];

function fmtDuration(totalSeconds: number): string {
  const h = Math.floor(totalSeconds / 3600);
  const m = Math.floor((totalSeconds % 3600) / 60);
  const s = Math.floor(totalSeconds % 60);
  const pad = (n: number) => String(n).padStart(2, '0');
  return h > 0 ? `${h}:${pad(m)}:${pad(s)}` : `${pad(m)}:${pad(s)}`;
}

function fmtDate(iso: string): string {
  const d = new Date(iso);
  return `${d.toLocaleDateString()} · ${d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}`;
}

function Stat({ label, value }: { label: string; value: string }) {
  const theme = useTheme();
  return (
    <View style={styles.stat}>
      <Text variant="titleSmall" style={{ fontWeight: '600', color: theme.colors.onSurface }}>{value}</Text>
      <Text variant="labelSmall" style={{ color: theme.colors.onSurfaceVariant }}>
        {label}
      </Text>
    </View>
  );
}

export interface AthleteDetailViewProps {
  id: string;
  name?: string;
  jersey?: string;
  /** Profile picture, when the opening screen already has it */
  photo?: string | null;
  /** 'modal': header with picture and ✕ (pop-up); 'screen': header with back arrow */
  mode: 'modal' | 'screen';
  /** ✕ / back, and after the athlete was moved or removed from the team */
  onClose: () => void;
}

/**
 * Coach view of one athlete: readiness, fatigue, every completed session with its recorded
 * metrics, and their profile. Shown in the centred pop-up (AthleteDetailModal) and, for old
 * links, as the athlete-detail screen.
 */
export default function AthleteDetailView({ id, name, jersey, photo, mode, onClose }: AthleteDetailViewProps) {
  const theme = useTheme();
  const athleteId = Number(id);

  // Jersey number assignment
  const [jerseyNumber, setJerseyNumberState] = useState<string | null>(jersey || null);
  const [jerseyDialogOpen, setJerseyDialogOpen] = useState(false);
  const [jerseyInput, setJerseyInput] = useState('');
  const [takenNumbers, setTakenNumbers] = useState<Map<string, { athleteId: number; name: string }>>(
    new Map()
  );
  const [savingJersey, setSavingJersey] = useState(false);
  const [jerseyError, setJerseyError] = useState<string | null>(null);
  const [sessions, setSessions] = useState<AthleteSessionRecord[]>([]);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [expanded, setExpanded] = useState<number | null>(null);
  const [athletic, setAthletic] = useState<AthleticProfile | null>(null);
  const [injuries, setInjuries] = useState<InjuryEntry[]>([]);
  // Team membership (an athlete is on one of the coach's teams; see supabase_teams.sql)
  const { teams, activeTeamId } = useCoachTeams();
  const [teamDialogOpen, setTeamDialogOpen] = useState(false);
  const [teamChoice, setTeamChoice] = useState<number | null>(null);
  const [savingTeam, setSavingTeam] = useState(false);
  const [tab, setTab] = useState<'overview' | 'sessions' | 'profile'>('overview');
  // Archived (withdrawn / season finished): history stays, off the active roster
  const [archive, setArchive] = useState<ArchiveStatus | null>(null);
  const [archiveDialogOpen, setArchiveDialogOpen] = useState(false);
  const [archiveReason, setArchiveReason] = useState<ArchiveReason>('season_finished');
  const [savingArchive, setSavingArchive] = useState(false);

  // This screen stays loaded between visits: when another athlete is opened, clear the
  // previous athlete's data first so it never shows under the new name
  useEffect(() => {
    setJerseyNumberState(jersey || null);
    setSessions([]);
    setAthletic(null);
    setInjuries([]);
    setError(null);
    setExpanded(null);
    setTab('overview');
    setArchive(null);
    setLoading(true);
  }, [id, jersey]);

  const load = useCallback(async () => {
    try {
      getAthleticProfile(Number(id)).then(setAthletic).catch(() => undefined);
      getInjuries(Number(id)).then(setInjuries).catch(() => undefined);
      getArchiveStatus(Number(id)).then(setArchive).catch(() => undefined);
      setSessions(await getAthleteSessions(Number(id)));
      setError(null);
    } catch (err: any) {
      setError(err?.message ?? 'Failed to load sessions');
    } finally {
      setLoading(false);
      setRefreshing(false);
    }
  }, [id]);

  // While open: check again every 20 s, so a session the athlete just finished (uploaded
  // late on a weak connection) appears without closing the details
  useEffect(() => {
    load();
    const timer = setInterval(load, 20_000);
    return () => clearInterval(timer);
  }, [load]);

  const openJerseyDialog = async () => {
    setJerseyInput(jerseyNumber ?? '');
    setJerseyError(null);
    setJerseyDialogOpen(true);
    try {
      setTakenNumbers(await getTakenJerseyNumbers());
    } catch (err: any) {
      setJerseyError(err?.message ?? 'Could not load the numbers already in use.');
    }
  };

  // Move to another of the coach's teams. The athlete then leaves this team's screens.
  const saveTeam = async () => {
    if (teamChoice == null || teamChoice === activeTeamId) {
      setTeamDialogOpen(false);
      return;
    }
    setSavingTeam(true);
    try {
      await moveAthleteToTeam(athleteId, teamChoice);
      setTeamDialogOpen(false);
      const to = teams.find((t) => t.id === teamChoice)?.name ?? 'the other team';
      Alert.alert('Athlete moved', `${name || 'The athlete'} is now on ${to}.`, [
        { text: 'OK', onPress: onClose },
      ]);
    } catch (err: any) {
      Alert.alert('Could not move the athlete', err?.message ?? 'Please try again.');
    } finally {
      setSavingTeam(false);
    }
  };

  // Off the team entirely; they can join another team with its code
  const confirmRemoveFromTeam = () => {
    Alert.alert(
      'Remove from team?',
      `${name || 'The athlete'} will no longer appear in your lists, and you won't see their training. They can join a team again with a team code.`,
      [
        { text: 'Cancel', style: 'cancel' },
        {
          text: 'Remove',
          style: 'destructive',
          onPress: async () => {
            setSavingTeam(true);
            try {
              await removeAthleteFromTeam(athleteId);
              setTeamDialogOpen(false);
              onClose();
            } catch (err: any) {
              Alert.alert('Could not remove the athlete', err?.message ?? 'Please try again.');
            } finally {
              setSavingTeam(false);
            }
          },
        },
      ]
    );
  };

  // Withdrawn or season finished: off the roster, records kept, can be restored
  const saveArchive = async () => {
    setSavingArchive(true);
    try {
      await archiveAthlete(athleteId, archiveReason);
      setArchive(await getArchiveStatus(athleteId));
      setArchiveDialogOpen(false);
    } catch (err: any) {
      Alert.alert('Could not archive the athlete', err?.message ?? 'Please try again.');
    } finally {
      setSavingArchive(false);
    }
  };

  const confirmRestore = () => {
    Alert.alert(
      'Restore to the roster?',
      `${name || 'The athlete'} will be back on your active roster and can check in to sessions again.`,
      [
        { text: 'Cancel', style: 'cancel' },
        {
          text: 'Restore',
          onPress: async () => {
            setSavingArchive(true);
            try {
              await restoreAthlete(athleteId);
              setArchive(null);
            } catch (err: any) {
              Alert.alert('Could not restore the athlete', err?.message ?? 'Please try again.');
            } finally {
              setSavingArchive(false);
            }
          },
        },
      ]
    );
  };

  const saveJersey = async (value: string | null) => {
    setSavingJersey(true);
    setJerseyError(null);
    try {
      await setJerseyNumber(athleteId, value);
      setJerseyNumberState(value);
      setJerseyDialogOpen(false);
    } catch (err: any) {
      setJerseyError(err?.message ?? 'Could not save the jersey number.');
    } finally {
      setSavingJersey(false);
    }
  };

  // Live feedback while typing
  const trimmedInput = jerseyInput.trim();
  const holder = takenNumbers.get(trimmedInput);
  const takenByOther = holder && holder.athleteId !== athleteId ? holder : null;
  const inputInvalid = trimmedInput !== '' && !JERSEY_NUMBER_PATTERN.test(trimmedInput);
  const freeSuggestions = ALL_JERSEY_NUMBERS.filter((n) => !takenNumbers.has(n)).slice(0, 8);

  // ─── Summary numbers (same formulas as the team overview) ───
  const fatigue = computeFatigue(
    sessions.map((s) => ({
      completedAt: s.completedAt,
      load: s.playerLoadAu,
      totalSeconds: s.totalSeconds,
      meters: s.meters,
      jumps: s.jumps,
      avgHeartRate: s.avgHeartRate || null,
      sprints: s.sprints,
      accelerations: s.accelerations,
      hrRecovery: hrRecoveryOf(s.drills),
    }))
  );
  const wl = computeWorkload(sessions.map((s) => ({ completedAt: s.completedAt, load: s.playerLoadAu })));
  const readiness = classifyAcwr(wl.acwr, sessions.length > 0);
  const zone = getAcwrZone(wl.acwr);
  const weekAgo = Date.now() - 7 * 24 * 60 * 60 * 1000;
  const sessions7 = sessions.filter((s) => new Date(s.completedAt).getTime() >= weekAgo).length;
  const avg = (xs: number[]) => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : null);
  const withHr = sessions.filter((s) => s.avgHeartRate > 0);
  const withRpe = sessions.filter((s) => s.sessionRpe != null);
  const avgDuration = avg(sessions.map((s) => s.totalSeconds));
  const avgHr = avg(withHr.map((s) => s.avgHeartRate));
  const avgMeters = avg(sessions.map((s) => s.meters));
  const avgJumps = avg(sessions.map((s) => s.jumps));
  const avgRpe = avg(withRpe.map((s) => s.sessionRpe as number));
  const topSpeed = sessions.reduce((m, s) => Math.max(m, s.maxSpeedKmh ?? 0), 0);
  const recent = sessions.slice(0, 10).reverse();
  const maxRecent = Math.max(1, ...recent.map((s) => s.playerLoadAu));
  const subtitle = [jerseyNumber ? `#${jerseyNumber}` : null, athletic?.team, athletic?.position].filter(Boolean).join(' · ');

  return (
    <>
      {mode === 'screen' ? (
        <ScreenHeader title={name || 'Athlete'} subtitle={subtitle || undefined} onBack={onClose} />
      ) : (
        <View style={[styles.modalHeader, { borderBottomColor: theme.colors.outlineVariant }]}>
          {photo ? (
            <Image source={{ uri: photo }} style={styles.modalPhoto} contentFit="cover" accessibilityIgnoresInvertColors />
          ) : (
            <Initials name={name || 'Athlete'} size={48} />
          )}
          <View style={{ flex: 1, minWidth: 0 }}>
            <Text variant="titleLarge" numberOfLines={1} style={{ fontWeight: '700', color: theme.colors.onSurface }} accessibilityRole="header">
              {name || 'Athlete'}
            </Text>
            {subtitle ? (
              <Text variant="bodyMedium" numberOfLines={1} style={{ color: theme.colors.onSurfaceVariant }}>
                {subtitle}
              </Text>
            ) : null}
          </View>
          <IconButton icon="close" size={24} onPress={onClose} accessibilityLabel="Close athlete details" style={{ margin: 0 }} />
        </View>
      )}

      <Portal>
        <Dialog visible={teamDialogOpen} onDismiss={() => !savingTeam && setTeamDialogOpen(false)}>
          <Dialog.Title>Team</Dialog.Title>
          <Dialog.Content>
            {teams.length > 1 ? (
              <RadioButton.Group onValueChange={(v) => setTeamChoice(Number(v))} value={String(teamChoice ?? '')}>
                {teams.map((t) => (
                  <RadioButton.Item key={t.id} label={t.name} value={String(t.id)} disabled={savingTeam} />
                ))}
              </RadioButton.Group>
            ) : (
              <Text variant="bodyMedium">
                Athletes join with your team code. To move athletes between teams, create another team in Teams &amp; codes.
              </Text>
            )}
          </Dialog.Content>
          <Dialog.Actions>
            <Button onPress={confirmRemoveFromTeam} disabled={savingTeam} textColor={theme.colors.error}>
              Remove
            </Button>
            <View style={{ flex: 1 }} />
            <Button onPress={() => setTeamDialogOpen(false)} disabled={savingTeam}>Cancel</Button>
            {teams.length > 1 ? (
              <Button onPress={saveTeam} loading={savingTeam} disabled={savingTeam}>Move</Button>
            ) : null}
          </Dialog.Actions>
        </Dialog>
        <Dialog visible={archiveDialogOpen} onDismiss={() => !savingArchive && setArchiveDialogOpen(false)}>
          <Dialog.Title>Archive athlete</Dialog.Title>
          <Dialog.Content>
            <Text variant="bodyMedium" style={{ marginBottom: 8 }}>
              {name || 'The athlete'} leaves your active roster, team stats and session alerts, and can’t check in to
              new sessions. Their sessions and records stay here, and you can restore them anytime.
            </Text>
            <RadioButton.Group onValueChange={(v) => setArchiveReason(v as ArchiveReason)} value={archiveReason}>
              {ARCHIVE_REASONS.map((r) => (
                <RadioButton.Item key={r.value} label={r.label} value={r.value} disabled={savingArchive} />
              ))}
            </RadioButton.Group>
          </Dialog.Content>
          <Dialog.Actions>
            <Button onPress={() => setArchiveDialogOpen(false)} disabled={savingArchive}>Cancel</Button>
            <Button onPress={saveArchive} loading={savingArchive} disabled={savingArchive}>Archive</Button>
          </Dialog.Actions>
        </Dialog>
        <Dialog visible={jerseyDialogOpen} onDismiss={() => !savingJersey && setJerseyDialogOpen(false)}>
          <Dialog.Title>Jersey number</Dialog.Title>
          <Dialog.Content>
            <TextInput
              mode="outlined"
              label="Number"
              value={jerseyInput}
              onChangeText={(t) => setJerseyInput(t.replace(/[^0-9]/g, '').slice(0, 2))}
              keyboardType="number-pad"
              maxLength={2}
              left={<TextInput.Affix text="#" />}
              error={inputInvalid || !!takenByOther}
              autoFocus
            />
            <HelperText type={inputInvalid || takenByOther || jerseyError ? 'error' : 'info'} visible>
              {inputInvalid
                ? 'Use 0, 00, or a number from 1 to 99.'
                : takenByOther
                ? `#${trimmedInput} is worn by ${takenByOther.name}.`
                : jerseyError ?? 'Each number belongs to one athlete.'}
            </HelperText>
            {freeSuggestions.length > 0 && (
              <View style={styles.chips}>
                {freeSuggestions.map((n) => (
                  <Chip key={n} compact onPress={() => setJerseyInput(n)} selected={trimmedInput === n}>
                    #{n}
                  </Chip>
                ))}
              </View>
            )}
          </Dialog.Content>
          <Dialog.Actions>
            {jerseyNumber && (
              <Button textColor={theme.colors.error} onPress={() => saveJersey(null)} disabled={savingJersey}>
                Remove
              </Button>
            )}
            <Button onPress={() => setJerseyDialogOpen(false)} disabled={savingJersey}>
              Cancel
            </Button>
            <Button
              onPress={() => saveJersey(trimmedInput)}
              loading={savingJersey}
              disabled={savingJersey || !trimmedInput || inputInvalid || !!takenByOther}
            >
              Save
            </Button>
          </Dialog.Actions>
        </Dialog>
      </Portal>

      {loading ? (
        <View style={styles.center}>
          <ActivityIndicator />
        </View>
      ) : (
        <ScrollView
          contentContainerStyle={styles.list}
          refreshControl={
            <RefreshControl
              refreshing={refreshing}
              colors={[theme.colors.primary]}
              onRefresh={() => {
                setRefreshing(true);
                load();
              }}
            />
          }
        >
          {archive && (
            <Banner
              icon="archive-outline"
              tone="info"
              title={`Archived · ${archiveStatusText(archive)}`}
              text="Off your active roster and session alerts; can't check in to new sessions. Their records stay here."
              action={{ label: 'Restore', onPress: confirmRestore, loading: savingArchive }}
            />
          )}

          {/* ─── At a glance ─── */}
          <TileGrid>
            <StatTile
              icon="heart-pulse"
              label="Readiness"
              value={READINESS_COLORS[readiness].label}
              sub={wl.acwr != null ? `ACWR ${wl.acwr.toFixed(2)}` : readiness === 'baseline' ? `${wl.baselineDays}/28 days of data` : undefined}
              subTone={READINESS_TONE[readiness]}
              tone={READINESS_TONE[readiness] === 'neutral' ? 'primary' : READINESS_TONE[readiness]}
            />
            <StatTile
              icon="battery-heart-variant"
              label="Fatigue"
              value={fatigue.score ?? '—'}
              unit={fatigue.score != null ? '/100' : undefined}
              sub={fatigue.label}
              subTone={fatigue.level === 'high' ? 'bad' : fatigue.level === 'moderate' ? 'warn' : fatigue.level === 'low' ? 'good' : 'neutral'}
            />
            <StatTile icon="lightning-bolt-outline" label="Load, last 7 days" value={Math.round(wl.acuteTotal)} unit="AU" sub={`Usual week ${Math.round(wl.chronicTotal / 4)} AU`} />
            <StatTile icon="calendar-check" label="Sessions, last 7 days" value={sessions7} sub={`${sessions.length} in total`} />
          </TileGrid>

          <SegmentedButtons
            value={tab}
            onValueChange={(v) => setTab(v as typeof tab)}
            buttons={[
              { value: 'overview', label: 'Overview', icon: 'view-dashboard-outline' },
              { value: 'sessions', label: 'Sessions', icon: 'format-list-bulleted' },
              { value: 'profile', label: 'Profile', icon: 'account-outline' },
            ]}
          />

          {tab === 'overview' && (
            <>
              {sessions.length === 0 ? (
                <EmptyState
                  icon={error ? 'cloud-alert-outline' : 'clipboard-text-outline'}
                  title={error ? 'Couldn’t load sessions' : 'No sessions yet'}
                  body={error ?? 'Data appears here after this athlete finishes a session with their watch.'}
                />
              ) : (
                <>
                  <FatigueCard fatigue={fatigue} detailed />

                  <SectionHeader title="Load trend" />
                  <M3Card>
                    <View style={styles.chart}>
                      {recent.map((s, i) => (
                        <View key={s.id} style={styles.chartCol}>
                          <GrowBar
                            length={Math.max(4, (s.playerLoadAu / maxRecent) * 100)}
                            delay={i * 30}
                            style={{ width: '70%', borderRadius: 6, backgroundColor: theme.colors.primary }}
                          />
                          <Text variant="labelSmall" style={{ color: theme.colors.onSurfaceVariant }} numberOfLines={1}>
                            {new Date(s.completedAt).toLocaleDateString([], { month: 'numeric', day: 'numeric' })}
                          </Text>
                        </View>
                      ))}
                    </View>
                    <Text variant="bodySmall" style={{ color: theme.colors.onSurfaceVariant, marginTop: 8 }}>
                      Last {recent.length} sessions · {zone.label}
                    </Text>
                  </M3Card>

                  <SectionHeader title="Averages per session" />
                  <ListGroup>
                    <ListRow icon="timer-outline" title="Duration" right={<Value text={avgDuration != null ? fmtDuration(avgDuration) : '—'} />} />
                    <ListRow icon="heart-outline" title="Heart rate" right={<Value text={avgHr != null ? `${Math.round(avgHr)} bpm` : '—'} />} />
                    <ListRow icon="gauge" title="Effort (RPE)" right={<Value text={avgRpe != null ? `${avgRpe.toFixed(1)} / 10` : '—'} />} />
                    <ListRow icon="map-marker-distance" title="Distance" right={<Value text={avgMeters != null ? `${Math.round(avgMeters)} m` : '—'} />} />
                    <ListRow icon="arrow-up-bold-outline" title="Jumps" right={<Value text={avgJumps != null ? `${Math.round(avgJumps)}` : '—'} />} />
                    <ListRow icon="speedometer" title="Top speed (best)" right={<Value text={topSpeed > 0 ? `${topSpeed.toFixed(1)} km/h` : '—'} />} />
                  </ListGroup>
                </>
              )}
            </>
          )}

          {tab === 'sessions' &&
            (sessions.length === 0 ? (
              <EmptyState icon="clipboard-text-outline" title="No sessions yet" body={error ?? undefined} />
            ) : (
              sessions.map((s) => {
                const open = expanded === s.id;
                return (
                  <M3Card key={s.id} onPress={() => setExpanded(open ? null : s.id)} accessibilityLabel={`${s.title}, ${open ? 'collapse' : 'expand'}`}>
                    <View style={styles.cardHead}>
                      <View style={{ flex: 1 }}>
                        <Text variant="titleMedium" style={{ fontWeight: '600', color: theme.colors.onSurface }} numberOfLines={1}>
                          {s.title}
                        </Text>
                        <Text variant="bodySmall" style={{ color: theme.colors.onSurfaceVariant }}>
                          {fmtDate(s.completedAt)}
                        </Text>
                      </View>
                      <StatusChip label={`${s.playerLoadAu} AU`} tone="primary" />
                      <Icon source={open ? 'chevron-up' : 'chevron-down'} size={20} color={theme.colors.onSurfaceVariant} />
                    </View>

                    <View style={styles.statRow}>
                      <Stat label="Duration" value={fmtDuration(s.totalSeconds)} />
                      <Stat label="Avg HR" value={s.avgHeartRate ? `${s.avgHeartRate}` : '—'} />
                      <Stat label="Distance" value={`${Math.round(s.meters)} m`} />
                      <Stat label="RPE" value={s.sessionRpe !== null ? `${s.sessionRpe}` : '—'} />
                    </View>

                    {open && (
                      <View style={{ gap: 12, marginTop: 4 }}>
                        <View style={styles.statRow}>
                          <Stat label="Max HR" value={s.maxHeartRate ? `${s.maxHeartRate}` : '—'} />
                          <Stat label="Steps" value={`${s.steps}`} />
                          <Stat label="Jumps" value={`${s.jumps}`} />
                          <Stat label="Calories" value={`${s.calories}`} />
                        </View>
                        {(s.sprints != null || s.accelerations != null) && (
                          <View style={styles.statRow}>
                            <Stat label="Sprints" value={s.sprints != null ? `${s.sprints}` : '—'} />
                            <Stat label="Accels" value={s.accelerations != null ? `${s.accelerations}` : '—'} />
                            <Stat label="Top speed" value={s.maxSpeedKmh ? `${s.maxSpeedKmh.toFixed(1)}` : '—'} />
                            <Stat label="m/min" value={s.totalSeconds >= 60 ? `${Math.round(s.meters / (s.totalSeconds / 60))}` : '—'} />
                          </View>
                        )}
                        <OrientationBar value={s.orientationSecs} />
                        {(s.watchLoadAu != null || s.watchName) && (
                          <Text variant="bodySmall" style={{ color: theme.colors.onSurfaceVariant }}>
                            {[s.watchName ? `Watch: ${s.watchName}` : null, s.watchLoadAu != null ? `Accelerometer load ${s.watchLoadAu.toFixed(1)} AU` : null]
                              .filter(Boolean)
                              .join(' · ')}
                          </Text>
                        )}
                        {s.drills.length > 0 && (
                          <Text variant="titleSmall" style={{ color: theme.colors.primary, fontWeight: '600' }}>
                            Drills ({s.drills.length})
                          </Text>
                        )}
                        {s.drills.map((d, i) => (
                          <View key={i} style={[styles.drill, { borderColor: theme.colors.outlineVariant }]}>
                            <View style={styles.cardHead}>
                              <Text variant="bodyLarge" style={{ fontWeight: '600', flex: 1, color: theme.colors.onSurface }} numberOfLines={1}>
                                {d.drillName}
                              </Text>
                              <Text variant="labelLarge" style={{ color: theme.colors.onSurfaceVariant }}>
                                {Math.round(d.playerLoadAU || 0)} AU
                              </Text>
                            </View>
                            <View style={styles.statRow}>
                              <Stat label="Time" value={d.durationFormatted || fmtDuration(d.totalSeconds || 0)} />
                              <Stat label="Avg HR" value={d.avgHeartRate ? `${d.avgHeartRate}` : '—'} />
                              <Stat label="HR recovery" value={d.hrRecoveryDrop ? `${d.hrRecoveryDrop}` : '—'} />
                              <Stat label="Distance" value={`${Math.round(d.meters || 0)} m`} />
                            </View>
                            <View style={styles.statRow}>
                              <Stat label="Steps" value={`${d.steps || 0}`} />
                              <Stat
                                label={drillCountsJumps(d.category) && d.targetReps ? 'Jumps / target' : 'Jumps'}
                                value={drillCountsJumps(d.category) ? formatCountVsTarget(d.jumps, { sets: d.sets, reps: d.targetReps }) : `${d.jumps || 0}`}
                              />
                              <Stat
                                label={drillCountsCones(d.drillName) ? (d.targetReps ? 'Cones / target' : 'Cones') : drillWatchCounts(d.category) && !drillCountsJumps(d.category) && d.targetReps ? 'Reps / target' : 'Reps'}
                                value={drillWatchCounts(d.category, d.drillName) && !drillCountsJumps(d.category) ? formatCountVsTarget(d.reps, { sets: d.sets, reps: d.targetReps }) : `${d.reps || 0}`}
                              />
                              <Stat label="Max HR" value={d.maxHeartRate ? `${d.maxHeartRate}` : '—'} />
                            </View>
                          </View>
                        ))}
                      </View>
                    )}
                  </M3Card>
                );
              })
            ))}

          {tab === 'profile' && (
            <>
              <ListGroup>
                <ListRow
                  icon="tshirt-crew-outline"
                  title="Jersey number"
                  subtitle={jerseyNumber ? `#${jerseyNumber}` : 'Not assigned'}
                  onPress={openJerseyDialog}
                  right={<Text variant="labelLarge" style={{ color: theme.colors.primary }}>{jerseyNumber ? 'Change' : 'Assign'}</Text>}
                  chevron={false}
                />
                <ListRow
                  icon="account-group-outline"
                  title="Team"
                  subtitle={athletic?.team || 'Not assigned'}
                  onPress={() => {
                    setTeamChoice(activeTeamId);
                    setTeamDialogOpen(true);
                  }}
                  right={<Text variant="labelLarge" style={{ color: theme.colors.primary }}>Change</Text>}
                  chevron={false}
                />
                <ListRow
                  icon="archive-outline"
                  title="Roster status"
                  subtitle={archive ? `Archived · ${archiveStatusText(archive)}` : 'Active'}
                  onPress={
                    savingArchive
                      ? undefined
                      : archive
                        ? confirmRestore
                        : () => {
                            setArchiveReason('season_finished');
                            setArchiveDialogOpen(true);
                          }
                  }
                  right={
                    <Text variant="labelLarge" style={{ color: theme.colors.primary }}>
                      {archive ? 'Restore' : 'Archive'}
                    </Text>
                  }
                  chevron={false}
                />
                <ListRow icon="basketball" title="Position" right={<Value text={athletic?.position || '—'} />} />
                <ListRow icon="human-male-height" title="Height" right={<Value text={athletic?.heightCm ? `${athletic.heightCm} cm` : '—'} />} />
                <ListRow icon="scale-bathroom" title="Weight" right={<Value text={athletic?.weightKg ? `${athletic.weightKg} kg` : '—'} />} />
                {athletic && bmiOf(athletic) != null ? (
                  <ListRow icon="calculator-variant-outline" title="BMI" right={<Value text={String(bmiOf(athletic))} />} />
                ) : null}
              </ListGroup>

              <SectionHeader title="Injury history" />
              {!athletic?.injuryConsent ? (
                <Banner icon="lock-outline" tone="neutral" text="This athlete hasn’t shared their injury history." />
              ) : injuries.length === 0 ? (
                <Banner icon="check-circle-outline" tone="good" text="No injuries listed." />
              ) : (
                <ListGroup>
                  {injuries.map((inj) => (
                    <ListRow
                      key={inj.id}
                      icon="bandage"
                      title={`${inj.injury}${inj.bodyPart ? ` (${inj.bodyPart})` : ''}`}
                      subtitle={inj.injuredOn ?? undefined}
                      right={<StatusChip label={inj.status === 'recovering' ? 'Recovering' : 'Recovered'} tone={inj.status === 'recovering' ? 'warn' : 'good'} />}
                    />
                  ))}
                </ListGroup>
              )}
            </>
          )}
        </ScrollView>
      )}
    </>
  );
}

function Value({ text }: { text: string }) {
  const theme = useTheme();
  return (
    <Text variant="bodyLarge" style={{ color: theme.colors.onSurface, fontWeight: '600' }}>
      {text}
    </Text>
  );
}

const styles = StyleSheet.create({
  modalHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
    paddingLeft: 16,
    paddingRight: 8,
    paddingVertical: 12,
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  modalPhoto: { width: 48, height: 48, borderRadius: 24 },
  chips: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  list: { padding: 16, paddingTop: 4, gap: 12, flexGrow: 1, paddingBottom: 32 },
  center: { flex: 1, alignItems: 'center', justifyContent: 'center', paddingTop: 60 },
  cardHead: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  statRow: { flexDirection: 'row', justifyContent: 'space-between', marginTop: 12 },
  stat: { flex: 1, alignItems: 'flex-start' },
  drill: { borderTopWidth: StyleSheet.hairlineWidth, paddingTop: 12 },
  chart: { flexDirection: 'row', alignItems: 'flex-end', height: 124, gap: 4 },
  chartCol: { flex: 1, alignItems: 'center', justifyContent: 'flex-end', gap: 4 },
});
