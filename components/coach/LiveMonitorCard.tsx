import { Image } from 'expo-image';
import { useRouter } from 'expo-router';
import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Pressable, StyleSheet, View } from 'react-native';
import { Icon, Surface, Text, useTheme } from 'react-native-paper';

import { athletePresence, isMonitorWindow, Presence, presenceOrder, subscribeCoachLive } from '@/lib/coachLive';
import { getJerseyNumbersByAthlete } from '@/lib/coachService';
import { getProfilePhotoUrls } from '@/lib/profilePhoto';
import { DbSession, getSessionProgress, getUpcomingSessions, SessionProgress } from '@/lib/sessionService';
import { useActiveTeamChange } from '@/lib/coachTeams';
import { openAthleteDetail } from '@/lib/athleteDetailModal';
import { useNow } from '@/lib/useNow';

import SupervisionRequestCard from './SupervisionRequestCard';

/**
 * Coach Home: every session whose check-in is open or that is running, with each checked-in
 * athlete's status right now (training, paused, watch off, outside the venue, no signal,
 * finished...). Updates instantly through realtime; renders nothing when no session is on.
 */
export default function LiveMonitorCard({ teamSize, refreshKey }: { teamSize?: number; refreshKey?: number }) {
  const theme = useTheme();
  const router = useRouter();
  const [sessions, setSessions] = useState<DbSession[]>([]);
  const [progress, setProgress] = useState<Map<string, SessionProgress>>(new Map());
  const [photos, setPhotos] = useState<Map<string, string>>(new Map());
  const [jerseys, setJerseys] = useState<Map<number, string>>(new Map());
  // Re-evaluates "no signal" as time passes
  const now = useNow(15_000, sessions.length > 0);
  const sessionsRef = useRef<DbSession[]>([]);

  const loadProgress = useCallback(async (list: DbSession[]) => {
    if (list.length === 0) return setProgress(new Map());
    setProgress(await getSessionProgress(list.map((s) => s.id)));
  }, []);

  const loadSeq = useRef(0);
  const loadAll = useCallback(
    async (force = false) => {
      const seq = ++loadSeq.current;
      const all = await getUpcomingSessions({ force });
      // A newer load (another team picked meanwhile) wins
      if (seq !== loadSeq.current) return;
      const list = all.filter(isMonitorWindow);
      sessionsRef.current = list;
      setSessions(list);
      await loadProgress(list);
      const userIds = list.flatMap((s) => (s.acceptedAthletes || []).map((a) => a.userId).filter(Boolean) as string[]);
      getProfilePhotoUrls(userIds).then(setPhotos).catch(() => undefined);
      getJerseyNumbersByAthlete().then(setJerseys).catch(() => undefined);
    },
    [loadProgress]
  );

  useEffect(() => {
    loadAll().catch(() => undefined);
  }, [loadAll, refreshKey]);

  // Another team picked: its live sessions only (the dashboard reloads them through refreshKey)
  useActiveTeamChange(() => {
    loadSeq.current += 1;
    sessionsRef.current = [];
    setSessions([]);
    setProgress(new Map());
  });

  // Realtime: progress uploads refresh the statuses, check-ins refresh the roster
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | null = null;
    let reloadRoster = false;
    const unsubscribe = subscribeCoachLive(({ table }) => {
      if (table === 'attendees') reloadRoster = true;
      if (timer) return;
      timer = setTimeout(() => {
        timer = null;
        const roster = reloadRoster;
        reloadRoster = false;
        (roster ? loadAll(true) : loadProgress(sessionsRef.current)).catch(() => undefined);
      }, 400);
    });
    // Safety net if the realtime connection drops
    const poll = setInterval(() => loadProgress(sessionsRef.current).catch(() => undefined), 60_000);
    return () => {
      unsubscribe();
      clearInterval(poll);
      if (timer) clearTimeout(timer);
    };
  }, [loadAll, loadProgress]);

  if (sessions.length === 0) return null;

  return (
    <View style={{ gap: 12 }}>
      {sessions.map((session) => {
        const rows = (session.acceptedAthletes || [])
          .map((att) => ({
            att,
            presence: athletePresence(att, progress.get(`${session.id}:${att.athleteId}`), now.getTime()),
          }))
          .sort((a, b) => presenceOrder(a.presence) - presenceOrder(b.presence));
        const present = rows.filter((r) => r.presence.presentNow).length;
        const issues = rows.filter((r) => r.presence.issue).length;
        const finished = rows.filter((r) => r.presence.key === 'finished').length;
        const waiting = rows.filter((r) => r.presence.key === 'checked_in').length;
        const notIn = teamSize != null ? Math.max(0, teamSize - rows.length) : null;

        return (
          <Surface key={String(session.id)} style={[styles.card, { backgroundColor: theme.colors.elevation.level1 }]} elevation={0}>
            <Pressable onPress={() => router.push('/coach/sessions' as any)} style={styles.header}>
              <View style={styles.liveDot} />
              <View style={{ flex: 1 }}>
                <Text variant="titleMedium" style={{ fontWeight: '800', color: theme.colors.onSurface }} numberOfLines={1}>
                  Live · {session.title}
                </Text>
                <Text variant="bodySmall" style={{ color: theme.colors.onSurfaceVariant }}>
                  {session.startTime} – {session.endTime}
                  {session.venueName ? ` · ${session.venueName}` : session.locationType === 'at_home' ? ' · At home' : ''}
                </Text>
              </View>
              <Icon source="chevron-right" size={20} color={theme.colors.onSurfaceVariant} />
            </Pressable>

            <View style={styles.counts}>
              <Count n={present} label="present now" fg="#166534" bg="#DCFCE7" />
              {issues > 0 && <Count n={issues} label="need attention" fg="#B91C1C" bg="#FEE2E2" />}
              {waiting > 0 && <Count n={waiting} label="not started" fg="#334155" bg="#E2E8F0" />}
              {finished > 0 && <Count n={finished} label="finished" fg="#2E7D32" bg="#DCFCE7" />}
              {notIn != null && notIn > 0 && <Count n={notIn} label="not checked in" fg="#92400E" bg="#FEF3C7" />}
            </View>

            {/* Taken off a second time: the coach confirms the wearer */}
            {rows
              .filter(({ presence }) => presence.key === 'supervise')
              .map(({ att }) => (
                <SupervisionRequestCard
                  key={`sup-${att.athleteId}`}
                  sessionId={Number(session.id)}
                  athleteId={Number(att.athleteId)}
                  name={att.athleteName}
                  jersey={jerseys.get(Number(att.athleteId))}
                  photo={att.userId ? photos.get(att.userId) : undefined}
                  onDecided={() => loadProgress(sessionsRef.current).catch(() => undefined)}
                />
              ))}

            {rows.length === 0 ? (
              <Text variant="bodySmall" style={{ color: theme.colors.onSurfaceVariant, marginTop: 8 }}>
                No one has checked in yet.
              </Text>
            ) : (
              rows.map(({ att, presence }) => (
                <AthleteRow
                  key={att.athleteId}
                  name={att.athleteName}
                  jersey={jerseys.get(Number(att.athleteId))}
                  photo={att.userId ? photos.get(att.userId) : undefined}
                  presence={presence}
                  // The athlete's profile. Their live session opens only from the session's
                  // list of attended athletes (Sessions tab)
                  onPress={() =>
                    openAthleteDetail({
                      id: att.athleteId,
                      name: att.athleteName,
                      jersey: jerseys.get(Number(att.athleteId)) ?? '',
                      photo: att.userId ? photos.get(att.userId) : undefined,
                    })
                  }
                />
              ))
            )}
          </Surface>
        );
      })}
    </View>
  );
}

function Count({ n, label, fg, bg }: { n: number; label: string; fg: string; bg: string }) {
  return (
    <View style={[styles.count, { backgroundColor: bg }]}>
      <Text style={{ color: fg, fontWeight: '800', fontSize: 12 }}>
        {n} {label}
      </Text>
    </View>
  );
}

function AthleteRow({
  name,
  jersey,
  photo,
  presence,
  onPress,
}: {
  name: string;
  jersey?: string;
  photo?: string;
  presence: Presence;
  onPress: () => void;
}) {
  const theme = useTheme();
  const initials = name
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((w) => w[0]?.toUpperCase())
    .join('');
  return (
    <Pressable
      onPress={onPress}
      style={({ pressed }) => [styles.row, { borderTopColor: theme.colors.outlineVariant, opacity: pressed ? 0.7 : 1 }]}
      accessibilityRole="button"
      accessibilityLabel={`${name}, ${presence.label}, open profile`}
    >
      {photo ? (
        <Image source={{ uri: photo }} style={styles.avatar} contentFit="cover" />
      ) : (
        <View style={[styles.avatar, styles.avatarFallback]}>
          <Text style={{ fontSize: 12, fontWeight: '800', color: '#334155' }}>{initials || '?'}</Text>
        </View>
      )}
      <View style={{ flex: 1 }}>
        <Text style={{ fontWeight: '700', color: theme.colors.onSurface }} numberOfLines={1}>
          {jersey ? `#${jersey} ` : ''}
          {name}
        </Text>
        {presence.detail ? (
          <Text variant="bodySmall" style={{ color: theme.colors.onSurfaceVariant }} numberOfLines={1}>
            {presence.detail}
          </Text>
        ) : null}
      </View>
      <View style={[styles.pill, { backgroundColor: presence.bg }]}>
        <Icon source={presence.icon} size={12} color={presence.fg} />
        <Text style={{ color: presence.fg, fontSize: 11, fontWeight: '700' }}>{presence.label}</Text>
      </View>
      <Icon source="chevron-right" size={18} color={theme.colors.onSurfaceVariant} />
    </Pressable>
  );
}

const styles = StyleSheet.create({
  card: { borderRadius: 18, padding: 14 },
  header: { flexDirection: 'row', alignItems: 'center', gap: 10 },
  liveDot: { width: 10, height: 10, borderRadius: 5, backgroundColor: '#22C55E' },
  counts: { flexDirection: 'row', flexWrap: 'wrap', gap: 6, marginTop: 10, marginBottom: 4 },
  count: { borderRadius: 999, paddingHorizontal: 10, paddingVertical: 4 },
  row: { flexDirection: 'row', alignItems: 'center', gap: 10, paddingVertical: 8, borderTopWidth: StyleSheet.hairlineWidth },
  avatar: { width: 36, height: 36, borderRadius: 18 },
  avatarFallback: { backgroundColor: '#CBD5E1', alignItems: 'center', justifyContent: 'center' },
  pill: { flexDirection: 'row', alignItems: 'center', gap: 4, borderRadius: 999, paddingHorizontal: 8, paddingVertical: 3, maxWidth: 170 },
});
