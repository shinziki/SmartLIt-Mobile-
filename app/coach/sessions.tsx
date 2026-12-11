import { useFocusEffect } from '@react-navigation/native';
import TeamSwitcher from '@/components/coach/TeamSwitcher';
import { useActiveTeamChange, useLatestRequest } from '@/lib/coachTeams';
import { useRouter } from 'expo-router';
import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Alert, Pressable, RefreshControl, StyleSheet, View } from 'react-native';

import { openLiveAthlete } from '@/components/coach/readiness';
import { athletePresence, subscribeCoachLive } from '@/lib/coachLive';
import {
  ActivityIndicator,
  Button,
  Chip,
  Divider,
  FAB,
  Icon,
  IconButton,
  SegmentedButtons,
  Surface,
  Text,
  useTheme,
} from 'react-native-paper';
import { SafeAreaView } from 'react-native-safe-area-context';
import { RevealScrollView } from '@/components/ui/Reveal';
import { Banner, EmptyState, ScreenHeader } from '@/components/ui/m3';
import { Image } from 'expo-image';

import { getJerseyNumbersByAthlete } from '@/lib/coachService';
import { getProfilePhotoUrls } from '@/lib/profilePhoto';
import { VERIFY_REASON_LABEL, VerifyReason } from '@/lib/wearerVerification';

import {
  AthleteSessionResult,
  athleteSyncState,
  AthleteSyncState,
  DbSession,
  deleteSession,
  getSessionProgress,
  getSessionResults,
  getUpcomingSessions,
  invalidateSessionsCache,
  compareSessionsBySchedule,
  isSessionEnded,
  isSessionProgressAvailable,
  reviewWearerVerification,
  SessionOutcome,
  sessionOutcome,
  SessionProgress,
  VerifyStatus,
} from '../../lib/sessionService';

// ─── Wearer verification (is the athlete wearing their own watch?) ───

const VERIFY_BADGE: Record<Exclude<VerifyStatus, 'verified'>, { icon: string; color: string; bg: string; label: string }> = {
  checking: { icon: 'shield-alert-outline', color: '#92400E', bg: '#FEF3C7', label: 'Verifying wearer…' },
  unverified: { icon: 'shield-off-outline', color: '#B91C1C', bg: '#FEE2E2', label: 'Unverified wearer' },
  cleared: { icon: 'shield-check-outline', color: '#2E7D32', bg: '#DCFCE7', label: 'Cleared by coach' },
  absent: { icon: 'account-cancel-outline', color: '#7F1D1D', bg: '#FECACA', label: 'Marked absent' },
};

const reasonLabel = (r: string | null | undefined) =>
  r && r in VERIFY_REASON_LABEL ? VERIFY_REASON_LABEL[r as VerifyReason] : null;

/** Photo, or initials when the athlete has none. */
function AthleteAvatar({ name, photo }: { name: string; photo?: string }) {
  const initials = name
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((w) => w[0]?.toUpperCase())
    .join('');
  return photo ? (
    <Image source={{ uri: photo }} style={styles.avatar} contentFit="cover" />
  ) : (
    <View style={[styles.avatar, styles.avatarFallback]}>
      <Text style={styles.avatarInitials}>{initials || '?'}</Text>
    </View>
  );
}

// ─── How each athlete's session ended (from tbl_session_metrics) ───

const OUTCOME_BADGE: Record<SessionOutcome, { icon: string; color: string; bg: string; label: string }> = {
  completed: { icon: 'check-decagram', color: '#2E7D32', bg: '#DCFCE7', label: 'Completed' },
  ended_early: { icon: 'stop-circle-outline', color: '#92400E', bg: '#FEF3C7', label: 'Stopped early' },
  left_venue: { icon: 'map-marker-off-outline', color: '#B91C1C', bg: '#FEE2E2', label: 'Left venue' },
};

const fmtClock = (iso: string | null | undefined) => {
  const d = iso ? new Date(iso) : null;
  return d && !isNaN(d.getTime()) ? d.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' }) : '—';
};

const fmtDuration = (totalSeconds: number) => {
  const s = Math.max(0, Math.round(totalSeconds));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const pad = (n: number) => String(n).padStart(2, '0');
  return h > 0 ? `${h}:${pad(m)}:${pad(s % 60)}` : `${m}:${pad(s % 60)}`;
};

// ─── Athlete venue boundary (from tbl_session_progress) ───────

const BOUNDARY_BADGE: Record<'near_edge' | 'outside' | 'stopped', { icon: string; color: string; bg: string; label: string }> = {
  near_edge: { icon: 'map-marker-alert-outline', color: '#92400E', bg: '#FEF3C7', label: 'Near edge' },
  outside: { icon: 'map-marker-off-outline', color: '#B91C1C', bg: '#FEE2E2', label: 'Outside venue' },
  stopped: { icon: 'stop-circle-outline', color: '#7F1D1D', bg: '#FECACA', label: 'Stopped · left venue' },
};

/** Boundary badge to show for a progress row, or null (inside / at home / not live). */
function boundaryOf(p: SessionProgress): keyof typeof BOUNDARY_BADGE | null {
  const b = p.boundaryStatus;
  if (b === 'stopped') return 'stopped';
  if ((b === 'near_edge' || b === 'outside') && athleteSyncState(p) === 'live') return b;
  return null;
}

// ─── Athlete sync status (from tbl_session_progress) ─────────

const SYNC_BADGE: Record<AthleteSyncState, { icon: string; color: string; bg: string; label: string }> = {
  live: { icon: 'access-point', color: '#1D4ED8', bg: '#DBEAFE', label: 'Live' },
  pending: { icon: 'cloud-sync-outline', color: '#92400E', bg: '#FEF3C7', label: 'Pending sync' },
  synced: { icon: 'cloud-check-outline', color: '#2E7D32', bg: '#DCFCE7', label: 'Synced' },
};

// ─── Session Card Component ──────────────────────────────────

interface SessionCardProps {
  session: DbSession;
  onDelete: (sessionId: string | number, sessionTitle: string) => void;
  /** Shown only for upcoming sessions; ended sessions can't be edited */
  onEdit?: (sessionId: string | number) => void;
  /** Live progress rows keyed "sessionId:athleteId" */
  progress: Map<string, SessionProgress>;
  /** Saved results keyed "sessionId:athleteId" */
  results: Map<string, AthleteSessionResult>;
  /** Jersey numbers by athlete id */
  jerseys: Map<number, string>;
  /** Profile photo URLs by the athlete's user id */
  photos: Map<string, string>;
  /** After the coach clears / marks absent an unverified athlete */
  onReviewed: () => void;
}

function SessionCard({ session, onDelete, onEdit, progress, results, jerseys, photos, onReviewed }: SessionCardProps) {
  const router = useRouter();
  const theme = useTheme();
  const [showAttendees, setShowAttendees] = useState(false);
  // Athletes whose result details are open
  const [expanded, setExpanded] = useState<Set<number>>(new Set());
  const toggleExpanded = (athleteId: number) =>
    setExpanded((prev) => {
      const next = new Set(prev);
      if (next.has(athleteId)) next.delete(athleteId);
      else next.add(athleteId);
      return next;
    });
  const venueLabel =
    session.locationType === 'at_home'
      ? 'At home'
      : session.venueName || 'Venue';

  const attendees = session.acceptedAthletes || [];
  const progressOf = (athleteId: number) => progress.get(`${session.id}:${athleteId}`);
  const pendingCount = attendees.filter((a) => {
    const p = progressOf(a.athleteId);
    return p && athleteSyncState(p) === 'pending';
  }).length;
  // Live counts shown on the card itself (no need to open the roster)
  const liveCount = attendees.filter((a) => {
    const p = progressOf(a.athleteId);
    return p && athleteSyncState(p) === 'live';
  }).length;
  const syncedCount = attendees.filter((a) => {
    const p = progressOf(a.athleteId);
    return p && athleteSyncState(p) === 'synced';
  }).length;
  const unverifiedCount = attendees.filter((a) => progressOf(a.athleteId)?.verifyStatus === 'unverified').length;

  const reviewWearer = (athleteId: number, name: string, reason: string | null) => {
    const why = reasonLabel(reason);
    Alert.alert(
      'Unverified wearer',
      `${name}'s watch could not be confirmed as worn by ${name}${why ? ` (${why})` : ''}.\n\nCheck with the athlete, then decide.`,
      [
        { text: 'Later', style: 'cancel' },
        {
          text: 'Mark absent',
          style: 'destructive',
          onPress: async () => {
            const res = await reviewWearerVerification(Number(session.id), athleteId, 'absent');
            if (!res.success) Alert.alert('Could not save', res.message ?? 'Try again.');
            onReviewed();
          },
        },
        {
          text: 'Keep attendance',
          onPress: async () => {
            const res = await reviewWearerVerification(Number(session.id), athleteId, 'cleared');
            if (!res.success) Alert.alert('Could not save', res.message ?? 'Try again.');
            onReviewed();
          },
        },
      ]
    );
  };

  const outsideCount = attendees.filter((a) => {
    const p = progressOf(a.athleteId);
    return p && boundaryOf(p) === 'outside';
  }).length;
  const nearEdgeCount = attendees.filter((a) => {
    const p = progressOf(a.athleteId);
    return p && boundaryOf(p) === 'near_edge';
  }).length;
  const ended = isSessionEnded(session);

  return (
    <Surface
      style={[
        styles.sessionCard,
        { backgroundColor: theme.colors.elevation.level2 },
      ]}
      elevation={0}
    >
      {/* Top Row: Title and Edit / Delete Buttons */}
      <View style={styles.cardTopRow}>
        <View style={styles.titleWithBadge}>
          <Text
            variant="titleMedium"
            style={[styles.sessionTitle, { color: theme.colors.onSurface }]}
            numberOfLines={1}
          >
            {session.title}
          </Text>
        </View>

        {onEdit && !ended && (
          <IconButton
            icon="pencil-outline"
            size={20}
            iconColor={theme.colors.primary}
            style={styles.deleteButton}
            onPress={() => onEdit(session.id)}
            accessibilityLabel={`Edit session ${session.title}`}
          />
        )}
        <IconButton
          icon="trash-can-outline"
          size={20}
          iconColor={theme.colors.error}
          style={styles.deleteButton}
          onPress={() => onDelete(session.id, session.title)}
          accessibilityLabel={`Delete session ${session.title}`}
        />
      </View>

      {/* Date & Time */}
      <Text
        variant="bodyMedium"
        style={[styles.sessionMeta, { color: theme.colors.onSurfaceVariant }]}
      >
        {session.date} · {session.startTime}–{session.endTime}
      </Text>

      {/* Venue & Drills Summary */}
      <View style={styles.venueAndDrillsRow}>
        <Icon
          source={session.locationType === 'at_home' ? 'home-outline' : 'map-marker-outline'}
          size={18}
          color={theme.colors.onSurfaceVariant}
        />
        <Text
          variant="bodyMedium"
          style={{ color: theme.colors.onSurfaceVariant, flex: 1 }}
          numberOfLines={1}
        >
          {venueLabel}
        </Text>
        {session.drills && session.drills.length > 0 && (
          <Chip
            compact
            icon="clipboard-list-outline"
            style={{ backgroundColor: theme.colors.elevation.level2 }}
            textStyle={{ fontSize: 11, fontWeight: '600' }}
          >
            {session.drills.length} drills ({session.totalDurationMinutes}m)
          </Chip>
        )}
      </View>

      <Divider style={{ marginVertical: 10 }} />

      {/* Accepted Athletes Section with Athlete ID Numbers */}
      <View style={styles.attendeesSection}>
        <View style={styles.attendeesHeaderRow}>
          <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
            <Icon
              source={attendees.length > 0 ? 'account-check' : 'account-clock-outline'}
              size={18}
              color={attendees.length > 0 ? theme.colors.primary : theme.colors.onSurfaceVariant}
            />
            <Text
              variant="labelLarge"
              style={{ color: attendees.length > 0 ? theme.colors.primary : theme.colors.onSurfaceVariant }}
            >
              {attendees.length} accepted
            </Text>
            {liveCount > 0 && (
              <View style={[styles.syncChip, { backgroundColor: SYNC_BADGE.live.bg }]}>
                <Icon source={SYNC_BADGE.live.icon} size={12} color={SYNC_BADGE.live.color} />
                <Text style={[styles.syncChipText, { color: SYNC_BADGE.live.color }]}>
                  {liveCount} live
                </Text>
              </View>
            )}
            {syncedCount > 0 && (
              <View style={[styles.syncChip, { backgroundColor: SYNC_BADGE.synced.bg }]}>
                <Icon source={SYNC_BADGE.synced.icon} size={12} color={SYNC_BADGE.synced.color} />
                <Text style={[styles.syncChipText, { color: SYNC_BADGE.synced.color }]}>
                  {syncedCount} synced
                </Text>
              </View>
            )}
            {unverifiedCount > 0 && (
              <View style={[styles.syncChip, { backgroundColor: VERIFY_BADGE.unverified.bg }]}>
                <Icon source={VERIFY_BADGE.unverified.icon} size={12} color={VERIFY_BADGE.unverified.color} />
                <Text style={[styles.syncChipText, { color: VERIFY_BADGE.unverified.color }]}>
                  {unverifiedCount} to review
                </Text>
              </View>
            )}
            {outsideCount > 0 && (
              <View style={[styles.syncChip, { backgroundColor: BOUNDARY_BADGE.outside.bg }]}>
                <Icon source={BOUNDARY_BADGE.outside.icon} size={12} color={BOUNDARY_BADGE.outside.color} />
                <Text style={[styles.syncChipText, { color: BOUNDARY_BADGE.outside.color }]}>
                  {outsideCount} outside venue
                </Text>
              </View>
            )}
            {nearEdgeCount > 0 && (
              <View style={[styles.syncChip, { backgroundColor: BOUNDARY_BADGE.near_edge.bg }]}>
                <Icon source={BOUNDARY_BADGE.near_edge.icon} size={12} color={BOUNDARY_BADGE.near_edge.color} />
                <Text style={[styles.syncChipText, { color: BOUNDARY_BADGE.near_edge.color }]}>
                  {nearEdgeCount} near edge
                </Text>
              </View>
            )}
            {pendingCount > 0 && (
              <View style={[styles.syncChip, { backgroundColor: SYNC_BADGE.pending.bg }]}>
                <Icon source={SYNC_BADGE.pending.icon} size={12} color={SYNC_BADGE.pending.color} />
                <Text style={[styles.syncChipText, { color: SYNC_BADGE.pending.color }]}>
                  {pendingCount} pending sync
                </Text>
              </View>
            )}
          </View>

          {attendees.length > 0 && (
            <Button
              mode="text"
              compact
              onPress={() => setShowAttendees(!showAttendees)}
            >
              {showAttendees ? 'Hide' : 'Roster'}
            </Button>
          )}
        </View>

        {/* Accepted athletes: check-in time, how their session went, and details */}
        {attendees.length > 0 && showAttendees && (
          <View style={styles.attendeesList}>
            {attendees.map((att, idx) => {
              const result = results.get(`${session.id}:${att.athleteId}`);
              const outcome = result ? sessionOutcome(result, session.drills?.length ?? 0) : null;
              const open = expanded.has(att.athleteId);
              // Training now: tapping the athlete opens their live session (the same screen they
              // see, in real time). This list is the only place the coach opens it from.
              // Afterwards the tap shows how their session went.
              const liveProgress = progressOf(att.athleteId);
              const watchLive = liveProgress?.status === 'in_progress' && att.status !== 'absent';
              return (
              <Pressable
                key={`${att.athleteId}-${idx}`}
                onPress={() =>
                  watchLive && liveProgress
                    ? openLiveAthlete(router, liveProgress, att.athleteName)
                    : result && toggleExpanded(att.athleteId)
                }
                accessibilityRole={watchLive || result ? 'button' : undefined}
                accessibilityLabel={
                  watchLive
                    ? `${att.athleteName}: open live session`
                    : result
                      ? `${att.athleteName}: ${open ? 'hide' : 'show'} session details`
                      : undefined
                }
                style={[
                  styles.attendeeCard,
                  { backgroundColor: theme.colors.elevation.level4 },
                ]}
              >
              <View style={styles.attendeePill}>
                <AthleteAvatar name={att.athleteName} photo={att.userId ? photos.get(att.userId) : undefined} />
                <View style={[styles.athleteIdBadge, { backgroundColor: theme.colors.secondaryContainer }]}>
                  <Text style={[styles.athleteIdText, { color: theme.colors.onSecondaryContainer }]}>
                    {jerseys.get(Number(att.athleteId)) ? `#${jerseys.get(Number(att.athleteId))}` : `ID #${att.athleteId}`}
                  </Text>
                </View>
                <Text
                  variant="bodySmall"
                  style={{ color: theme.colors.onSurface, fontWeight: '600', flex: 1 }}
                  numberOfLines={1}
                >
                  {att.athleteName}
                </Text>
                {(() => {
                  const p = progressOf(att.athleteId);
                  // Same live status as the coach's Home monitor
                  const presence = athletePresence(att, p);
                  // Started: tap the status for the athlete's live screen
                  const presenceChip = (
                    <Pressable
                      disabled={!p}
                      onPress={() => p && openLiveAthlete(router, p, att.athleteName)}
                      hitSlop={6}
                      accessibilityRole={p ? 'button' : undefined}
                      accessibilityLabel={p ? `${presence.label}: open live view` : undefined}
                      style={({ pressed }) => [
                        styles.syncChip,
                        { backgroundColor: presence.bg, opacity: pressed ? 0.7 : 1 },
                      ]}
                    >
                      <Icon source={presence.icon} size={12} color={presence.fg} />
                      <Text style={[styles.syncChipText, { color: presence.fg }]}>
                        {presence.label}
                        {presence.detail ? ` · ${presence.detail}` : ''}
                      </Text>
                      {p && <Icon source="chevron-right" size={12} color={presence.fg} />}
                    </Pressable>
                  );
                  if (!p) return presenceChip;
                  // Outside / stopped are in the status above; only "near the edge" is extra
                  const zone = boundaryOf(p) === 'near_edge' ? ('near_edge' as const) : null;
                  const vs = p.verifyStatus && p.verifyStatus !== 'verified' ? p.verifyStatus : null;
                  return (
                    <View style={{ alignItems: 'flex-end', gap: 3 }}>
                      {vs && (
                        <Pressable
                          disabled={vs !== 'unverified'}
                          onPress={() => reviewWearer(att.athleteId, att.athleteName, p.verifyReason ?? null)}
                          style={[styles.syncChip, { backgroundColor: VERIFY_BADGE[vs].bg }]}
                        >
                          <Icon source={VERIFY_BADGE[vs].icon} size={12} color={VERIFY_BADGE[vs].color} />
                          <Text style={[styles.syncChipText, { color: VERIFY_BADGE[vs].color }]}>
                            {VERIFY_BADGE[vs].label}
                            {vs === 'unverified' && reasonLabel(p.verifyReason) ? ` · ${reasonLabel(p.verifyReason)}` : ''}
                            {vs === 'unverified' ? ' · Review' : ''}
                          </Text>
                        </Pressable>
                      )}
                      {presenceChip}
                      {zone && (
                        <View style={[styles.syncChip, { backgroundColor: BOUNDARY_BADGE[zone].bg }]}>
                          <Icon source={BOUNDARY_BADGE[zone].icon} size={12} color={BOUNDARY_BADGE[zone].color} />
                          <Text style={[styles.syncChipText, { color: BOUNDARY_BADGE[zone].color }]}>
                            {BOUNDARY_BADGE[zone].label}
                            {p.boundaryMeters != null ? ` · ${p.boundaryMeters}m` : ''}
                          </Text>
                        </View>
                      )}
                      {(p.jumpsRejected ?? 0) > 0 && (
                        <Pressable
                          onPress={() =>
                            Alert.alert(
                              'Jumps not counted',
                              `${p.jumpsRejected} jump-like movement${p.jumpsRejected === 1 ? ' was' : 's were'} not counted for ${att.athleteName}: the watch saw no real leg push / foot landing (e.g. the arm swung up and down), the heart rate didn't rise like it does when jumping, or (plyometrics) the jumps weren't an unbroken run of quick rebounds.`
                            )
                          }
                          style={[styles.syncChip, { backgroundColor: '#FEF3C7' }]}
                        >
                          <Icon source="debug-step-over" size={12} color="#B45309" />
                          <Text style={[styles.syncChipText, { color: '#B45309' }]}>
                            {p.jumpsRejected} jump{p.jumpsRejected === 1 ? '' : 's'} not counted
                          </Text>
                        </Pressable>
                      )}
                    </View>
                  );
                })()}
              </View>

              {/* Check-in time */}
              <Text variant="labelSmall" style={[styles.attendeeLine, { color: theme.colors.onSurfaceVariant }]}>
                Checked in {fmtClock(att.acceptedAt)}
                {att.status === 'absent' ? ' · Marked absent' : att.status === 'late' ? ' · Late' : ' · On time'}
              </Text>

              {/* How their session went */}
              {result && outcome ? (
                <View style={styles.resultRow}>
                  <View style={[styles.syncChip, { backgroundColor: OUTCOME_BADGE[outcome].bg }]}>
                    <Icon source={OUTCOME_BADGE[outcome].icon} size={12} color={OUTCOME_BADGE[outcome].color} />
                    <Text style={[styles.syncChipText, { color: OUTCOME_BADGE[outcome].color }]}>
                      {OUTCOME_BADGE[outcome].label}
                      {(session.drills?.length ?? 0) > 0
                        ? ` · ${result.drillsDone}/${session.drills.length} drills`
                        : ''}
                    </Text>
                  </View>
                  <Text variant="labelSmall" style={{ color: theme.colors.onSurfaceVariant, flexShrink: 1 }}>
                    {fmtDuration(result.totalSeconds)}
                    {result.sessionRpe != null ? ` · RPE ${result.sessionRpe} · ${Math.round(result.playerLoadAU)} AU` : ''}
                    {result.endReason == null ? ' · estimated' : ''}
                  </Text>
                  <Icon source={open ? 'chevron-up' : 'chevron-down'} size={16} color={theme.colors.onSurfaceVariant} />
                </View>
              ) : ended && !progressOf(att.athleteId) ? (
                <Text variant="labelSmall" style={[styles.attendeeLine, { color: theme.colors.onSurfaceVariant, fontStyle: 'italic' }]}>
                  No session recorded
                </Text>
              ) : null}

              {/* Details (tap the row) */}
              {result && open && (
                <View style={[styles.resultDetails, { borderTopColor: theme.colors.outlineVariant }]}>
                  <Text variant="labelSmall" style={{ color: theme.colors.onSurface }}>
                    Finished {fmtClock(result.completedAt)} · Avg HR {result.avgHeartRate || '—'} · Max HR{' '}
                    {result.maxHeartRate || '—'}
                  </Text>
                  <Text variant="labelSmall" style={{ color: theme.colors.onSurface }}>
                    {result.steps} steps · {Math.round(result.meters)} m · {result.jumps} jumps
                  </Text>
                  {result.drillNames.map((d, i) => (
                    <Text key={i} variant="labelSmall" style={{ color: theme.colors.onSurfaceVariant }}>
                      {i + 1}. {d.name} · {fmtDuration(d.seconds)}
                    </Text>
                  ))}
                </View>
              )}
              </Pressable>
              );
            })}
          </View>
        )}
      </View>
    </Surface>
  );
}

// ─── Main Screen ──────────────────────────────────────────────

export default function CoachSessionsScreen() {
  const theme = useTheme();
  const router = useRouter();

  const [sessions, setSessions] = useState<DbSession[]>([]);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [tick, setTick] = useState(0);
  const [progress, setProgress] = useState<Map<string, SessionProgress>>(new Map());
  const [results, setResults] = useState<Map<string, AthleteSessionResult>>(new Map());
  const [jerseys, setJerseys] = useState<Map<number, string>>(new Map());
  const [photos, setPhotos] = useState<Map<string, string>>(new Map());

  // Jersey numbers and photos on the roster, so the coach can match faces to watches
  const attendeeUsersKey = Array.from(
    new Set(sessions.flatMap((s) => (s.acceptedAthletes || []).map((a) => a.userId).filter(Boolean) as string[]))
  )
    .sort()
    .join(',');
  useEffect(() => {
    getJerseyNumbersByAthlete().then(setJerseys).catch(() => undefined);
  }, [sessions.length]);
  useEffect(() => {
    if (!attendeeUsersKey) return;
    getProfilePhotoUrls(attendeeUsersKey.split(',')).then(setPhotos).catch(() => undefined);
  }, [attendeeUsersKey]);

  // Re-evaluate every 30s so sessions end automatically once their end time passes.
  useEffect(() => {
    const id = setInterval(() => setTick((t) => t + 1), 30000);
    return () => clearInterval(id);
  }, []);

  // Athletes' live status and venue boundary: refreshed the moment an athlete's phone
  // uploads (realtime), with the 30 s tick as a safety net
  const sessionIdsKey = sessions.map((s) => s.id).join(',');
  const [fastTick, setFastTick] = useState(0);
  // A new check-in arrives: reload the roster (set below, once loadSessions exists)
  const loadSessionsRef = useRef<(() => void) | null>(null);
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | null = null;
    const unsubscribe = subscribeCoachLive(({ table }) => {
      if (table === 'attendees') invalidateSessionsCache();
      if (timer) return;
      timer = setTimeout(() => {
        timer = null;
        if (table === 'attendees') loadSessionsRef.current?.();
        setFastTick((t) => t + 1);
      }, 400);
    });
    return () => {
      unsubscribe();
      if (timer) clearTimeout(timer);
    };
  }, []);

  useEffect(() => {
    if (!sessionIdsKey) return;
    let cancelled = false;
    // Saved results (completed / stopped early / left venue), refreshed with progress
    getSessionResults(sessionIdsKey.split(','))
      .then((map) => !cancelled && setResults(map))
      .catch(() => undefined);
    getSessionProgress(sessionIdsKey.split(','))
      .then((map) => {
        if (cancelled) return;
        // (Alerts for leaving the venue / unverified wearers come from the coach layout)
        setProgress(map);
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
    // Refetch follows the ids, the 30 s tick and realtime changes
  }, [sessionIdsKey, tick, fastTick]);

  const [view, setView] = useState<'upcoming' | 'ended'>('upcoming');
  // Upcoming: the next one on top. Ended: the most recent on top. (By date and start time:
  // the date alone left sessions on the same day in any order.)
  const activeSessions = sessions.filter((s) => !isSessionEnded(s)).sort(compareSessionsBySchedule);
  const endedSessions = sessions.filter((s) => isSessionEnded(s)).sort((a, b) => compareSessionsBySchedule(b, a));

  const beginRequest = useLatestRequest();
  const loadSessions = useCallback(async (isRefresh = false) => {
    const isLatest = beginRequest();
    try {
      if (isRefresh) setRefreshing(true);
      const data = await getUpcomingSessions({ force: isRefresh });
      if (isLatest()) setSessions(data);
    } catch (err) {
      console.error('Failed to load sessions:', err);
    } finally {
      if (isLatest()) {
        setLoading(false);
        setRefreshing(false);
      }
    }
  }, [beginRequest]);

  // Another team picked (on any coach screen): its sessions replace these at once
  useActiveTeamChange(() => {
    setSessions([]);
    setLoading(true);
    loadSessions(false);
  });

  useFocusEffect(
    useCallback(() => {
      loadSessions(false);
    }, [loadSessions])
  );
  loadSessionsRef.current = () => loadSessions(false);

  const handleEditSession = (sessionId: string | number) => {
    router.push({ pathname: '/coach/add-session', params: { id: String(sessionId) } } as any);
  };

  const handleDeleteSession = (sessionId: string | number, sessionTitle: string) => {
    Alert.alert(
      'Delete session?',
      `"${sessionTitle}" and its check-ins, live progress, and recorded results will be permanently deleted.`,
      [
        { text: 'Cancel', style: 'cancel' },
        {
          text: 'Delete',
          style: 'destructive',
          onPress: async () => {
            try {
              const res = await deleteSession(sessionId);
              if (res.success) {
                setSessions((prev) => prev.filter((s) => s.id !== sessionId));
              } else {
                Alert.alert('Error', res.error || 'Failed to delete session.');
              }
            } catch (err: any) {
              Alert.alert('Error', err.message || 'Failed to delete session.');
            }
          },
        },
      ]
    );
  };

  const shown = view === 'upcoming' ? activeSessions : endedSessions;

  return (
    <SafeAreaView edges={['top']} style={[styles.safeArea, { backgroundColor: theme.colors.background }]}>
      <View style={styles.wrapper}>
        <ScreenHeader title="Sessions" right={<TeamSwitcher />} />

        {!loading && sessions.length > 0 && (
          <SegmentedButtons
            value={view}
            onValueChange={(v) => setView(v as 'upcoming' | 'ended')}
            style={styles.segments}
            buttons={[
              { value: 'upcoming', label: `Upcoming (${activeSessions.length})` },
              { value: 'ended', label: `Past (${endedSessions.length})` },
            ]}
          />
        )}

        <RevealScrollView
          contentContainerStyle={styles.scrollContent}
          showsVerticalScrollIndicator={false}
          refreshControl={
            <RefreshControl
              refreshing={refreshing}
              onRefresh={() => loadSessions(true)}
              tintColor={theme.colors.primary}
              colors={[theme.colors.primary]}
            />
          }
        >
          {loading ? (
            <View style={styles.loadingContainer}>
              <ActivityIndicator size="large" color={theme.colors.primary} />
            </View>
          ) : sessions.length === 0 ? (
            <EmptyState
              icon="calendar-blank-outline"
              title="No sessions yet"
              body="Create a session to plan drills and see who shows up."
              action={{ label: 'New session', icon: 'plus', onPress: () => router.push('/coach/add-session' as any) }}
              style={{ paddingTop: 60 }}
            />
          ) : (
            <>
              {isSessionProgressAvailable() === false && (
                <Banner
                  icon="database-alert-outline"
                  tone="warn"
                  text="Live status needs a database update (supabase_session_progress.sql)."
                  style={{ marginBottom: 12 }}
                />
              )}
              {shown.length === 0 && (
                <EmptyState
                  icon={view === 'upcoming' ? 'calendar-clock' : 'calendar-check'}
                  title={view === 'upcoming' ? 'Nothing scheduled' : 'No past sessions'}
                />
              )}
              {shown.map((session) => (
                <SessionCard
                  key={String(session.id)}
                  session={session}
                  onDelete={handleDeleteSession}
                  onEdit={view === 'upcoming' ? handleEditSession : undefined}
                  progress={progress}
                  results={results}
                  jerseys={jerseys}
                  photos={photos}
                  onReviewed={() => setTick((t) => t + 1)}
                />
              ))}
            </>
          )}
        </RevealScrollView>

        <FAB
          icon="plus"
          label="New session"
          style={[styles.fab, { backgroundColor: theme.colors.primaryContainer }]}
          color={theme.colors.onPrimaryContainer}
          onPress={() => router.push('/coach/add-session' as any)}
        />
      </View>
    </SafeAreaView>
  );
}

// ─── Styles ───────────────────────────────────────────────────

const styles = StyleSheet.create({
  avatar: { width: 30, height: 30, borderRadius: 15 },
  avatarFallback: { backgroundColor: '#CBD5E1', alignItems: 'center', justifyContent: 'center' },
  avatarInitials: { fontSize: 12, fontWeight: '800', color: '#334155' },
  safeArea: {
    flex: 1,
  },
  wrapper: {
    flex: 1,
  },
  header: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    paddingHorizontal: 20,
    paddingTop: 16,
    paddingBottom: 8,
  },
  headerTitle: {
    fontWeight: '700',
  },
  fab: {
    position: 'absolute',
    right: 16,
    bottom: 16,
    borderRadius: 16,
  },
  segments: {
    marginHorizontal: 16,
    marginBottom: 12,
  },
  scrollContent: {
    paddingHorizontal: 16,
    paddingBottom: 96,
    flexGrow: 1,
  },
  loadingContainer: {
    paddingVertical: 60,
    alignItems: 'center',
    justifyContent: 'center',
  },
  sectionLabel: {
    fontWeight: '700',
    letterSpacing: 0.8,
    marginBottom: 12,
    marginTop: 8,
  },

  // ─── Session Card ───
  sessionCard: {
    borderRadius: 16,
    padding: 16,
    marginBottom: 12,
  },
  cardTopRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    marginBottom: 6,
  },
  titleWithBadge: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    marginRight: 4,
  },
  sessionTitle: {
    fontWeight: '700',
    flexShrink: 1,
  },
  deleteButton: {
    margin: 0,
    width: 32,
    height: 32,
  },
  sessionMeta: {
    marginBottom: 6,
  },
  venueAndDrillsRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    gap: 8,
  },

  // ─── Attendees ───
  attendeesSection: {
    gap: 8,
  },
  attendeesHeaderRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
  },
  attendeesList: {
    gap: 6,
    marginTop: 4,
  },
  setupNotice: {
    backgroundColor: '#FEF3C7',
    alignSelf: 'stretch',
    marginBottom: 12,
    paddingVertical: 6,
  },
  syncChip: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    paddingHorizontal: 8,
    paddingVertical: 2,
    borderRadius: 10,
  },
  syncChipText: {
    fontSize: 11,
    fontWeight: '700',
  },
  // One athlete in the roster: name row, check-in line, result, details
  attendeeCard: {
    borderRadius: 10,
    paddingVertical: 6,
    paddingHorizontal: 10,
    gap: 3,
  },
  attendeePill: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
  },
  attendeeLine: {
    marginLeft: 2,
  },
  resultRow: {
    flexDirection: 'row',
    alignItems: 'center',
    flexWrap: 'wrap',
    gap: 6,
  },
  resultDetails: {
    borderTopWidth: StyleSheet.hairlineWidth,
    marginTop: 4,
    paddingTop: 4,
    gap: 2,
  },
  athleteIdBadge: {
    paddingHorizontal: 7,
    paddingVertical: 2,
    borderRadius: 6,
  },
  athleteIdText: {
    fontSize: 11,
    fontWeight: '700',
  },

  // ─── Empty State ───
  emptyContainer: {
    alignItems: 'center',
    justifyContent: 'center',
    paddingVertical: 60,
    paddingHorizontal: 24,
    gap: 12,
  },
  emptyTitle: {
    fontWeight: '700',
    marginTop: 8,
  },
  emptySubtitle: {
    textAlign: 'center',
    lineHeight: 20,
    marginBottom: 8,
  },
  emptyButton: {
    borderRadius: 12,
  },
});
