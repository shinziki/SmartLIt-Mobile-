import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { Alert, RefreshControl, StyleSheet, View } from 'react-native';
import Animated, { useAnimatedRef, useScrollOffset } from 'react-native-reanimated';
import { ActivityIndicator, IconButton, Menu, Searchbar, useTheme } from 'react-native-paper';
import { SafeAreaView } from 'react-native-safe-area-context';
import { useFocusEffect, useIsFocused } from '@react-navigation/native';
import { useRouter } from 'expo-router';
import { Image } from 'expo-image';

import PhotoRequestsCard from '@/components/coach/PhotoRequestsCard';
import { LiveStatusPill, ReadinessPill } from '@/components/coach/readiness';
import { Banner, EmptyState, FilterChip, Initials, ListGroup, ListRow, ScreenHeader, StatusChip } from '@/components/ui/m3';
import { Reveal, RevealScope } from '@/components/ui/Reveal';
import { signOutOnThisPhone } from '@/lib/authRole';
import { clearCoachLogin } from '@/lib/coachSession';
import TeamBanner from '@/components/coach/TeamBanner';
import { useCoachTeams , removeAthleteFromTeam, useActiveTeamChange, useLatestRequest } from '@/lib/coachTeams';


import ArchiveAthleteDialog, { confirmRestoreAthlete } from '@/components/coach/ArchiveAthleteDialog';
import { archiveStatusText, subscribeRosterChange } from '@/lib/athleteArchive';
import { subscribeCoachLive } from '@/lib/coachLive';
import { getLiveProgressByAthlete, SessionProgress } from '@/lib/sessionService';
import { getAthletePhotoUrls } from '@/lib/profilePhoto';
import { AthleteSummary, getTeamOverview } from '@/lib/coachService';
import { getRealNameProblem, isMaskedName, REAL_NAME_PROBLEM_TEXT, RealNameProblem } from '@/lib/athleteNames';

/**
 * Coach Athletes — searchable roster with live load (AU) and readiness
 * status computed from tbl_athletes + tbl_session_metrics.
 */
export default function TeamRosterScreen() {
  const theme = useTheme();
  const router = useRouter();
  const { activeTeam } = useCoachTeams();
  const [athletes, setAthletes] = useState<AthleteSummary[]>([]);
  // Withdrawn / season finished: kept with their history, off the active roster
  const [archived, setArchived] = useState<AthleteSummary[]>([]);
  const [query, setQuery] = useState('');
  const [filter, setFilter] = useState<'all' | 'attention' | 'live' | 'archived'>('all');
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // Quick actions on a row (⋮ or long-press): archive / restore the account, remove from team
  const [menuFor, setMenuFor] = useState<number | null>(null);
  const [archiveTarget, setArchiveTarget] = useState<{ id: number; name: string } | null>(null);
  // Athletes training right now (sessions still running)
  const [live, setLive] = useState<Map<number, SessionProgress>>(new Map());
  const isFocused = useIsFocused();
  // Rows slide in when the tab opens and scale in as they scroll into view
  const listRef = useAnimatedRef<Animated.FlatList<AthleteSummary>>();
  const scrollY = useScrollOffset(listRef);

  useEffect(() => {
    if (!isFocused) return;
    let cancelled = false;
    const refresh = () =>
      getLiveProgressByAthlete()
        .then((m) => !cancelled && setLive(m))
        .catch(() => undefined);
    refresh();
    // Instantly on every upload / check-in, with a slower poll as a safety net
    const unsubscribe = subscribeCoachLive(() => refresh());
    const id = setInterval(refresh, 60_000);
    return () => {
      cancelled = true;
      unsubscribe();
      clearInterval(id);
    };
  }, [isFocused]);

  // Reloads the profile picture requests along with the list
  const [photoRefresh, setPhotoRefresh] = useState(0);
  // Athletes' profile pictures, by athlete id
  const [photos, setPhotos] = useState<Map<number, string>>(new Map());

  // Full names couldn't be loaded (shown above the list with how to fix it)
  const [nameProblem, setNameProblem] = useState<RealNameProblem | null>(null);

  const beginRequest = useLatestRequest();
  const load = useCallback(async () => {
    const isLatest = beginRequest();
    setPhotoRefresh((n) => n + 1);
    // Also after the coach approves a new picture (pull to refresh / back on this tab)
    getAthletePhotoUrls().then(setPhotos).catch(() => undefined);
    try {
      const overview = await getTeamOverview();
      if (!isLatest()) return;
      setAthletes(overview.athletes);
      setArchived(overview.archived);
      setNameProblem([...overview.athletes, ...overview.archived].some((a) => isMaskedName(a.fullName)) ? getRealNameProblem() : null);
      setError(null);
    } catch (err: any) {
      console.warn('Error loading athletes:', err);
      if (isLatest()) setError(err?.message ?? 'Failed to load athletes');
    } finally {
      if (isLatest()) {
        setLoading(false);
        setRefreshing(false);
      }
    }
  }, [beginRequest]);

  // Another team picked (on any coach screen): its roster replaces this one at once
  useActiveTeamChange(() => {
    setAthletes([]);
    setArchived([]);
    setError(null);
    setLoading(true);
    load();
  });

  useFocusEffect(
    useCallback(() => {
      load();
    }, [load])
  );

  // An athlete archived or restored in the details pop-up moves list right away
  useEffect(() => subscribeRosterChange(() => load()), [load]);
  // The Archived chip goes away with its last athlete: back to everyone
  useEffect(() => {
    if (filter === 'archived' && !loading && archived.length === 0) setFilter('all');
  }, [filter, loading, archived.length]);

  // The saved login has no Supabase session: sign in once more to get one
  const signInAgain = async () => {
    await clearCoachLogin();
    await signOutOnThisPhone().catch(() => undefined);
    router.replace('/coach-sign-in' as any);
  };

  const needsAttention = (a: AthleteSummary) => a.readiness === 'watch' || a.fatigue.level === 'high';
  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    const base =
      filter === 'attention'
        ? athletes.filter(needsAttention)
        : filter === 'live'
          ? athletes.filter((a) => live.has(a.id))
          : filter === 'archived'
            ? archived
            : athletes;
    if (!q) return base;
    // "23" or "#23" finds the athlete wearing that number
    const num = q.replace(/^#/, '');
    return base.filter(
      (a) =>
        a.fullName.toLowerCase().includes(q) ||
        a.username.toLowerCase().includes(q) ||
        a.jerseyNumber === num
    );
  }, [athletes, archived, query, filter, live]);
  const attentionCount = athletes.filter(needsAttention).length;

  // Off the team entirely (they can join another team with its code); same as in the details
  const confirmRemove = (a: AthleteSummary) =>
    Alert.alert(
      'Remove from team?',
      `${a.fullName} will no longer appear in your lists, and you won't see their training. They can join a team again with a team code.`,
      [
        { text: 'Cancel', style: 'cancel' },
        {
          text: 'Remove',
          style: 'destructive',
          onPress: async () => {
            try {
              await removeAthleteFromTeam(a.id);
              load();
            } catch (err: any) {
              Alert.alert('Could not remove the athlete', err?.message ?? 'Please try again.');
            }
          },
        },
      ]
    );

  const rowMenu = (item: AthleteSummary) => (
    <Menu
      visible={menuFor === item.id}
      onDismiss={() => setMenuFor(null)}
      anchor={
        <IconButton
          icon="dots-vertical"
          size={20}
          onPress={() => setMenuFor(item.id)}
          accessibilityLabel={`Actions for ${item.fullName}`}
          style={styles.menuButton}
        />
      }
    >
      {item.archive ? (
        <Menu.Item
          leadingIcon="archive-arrow-up-outline"
          title="Restore account"
          onPress={() => {
            setMenuFor(null);
            confirmRestoreAthlete({ id: item.id, name: item.fullName });
          }}
        />
      ) : (
        <Menu.Item
          leadingIcon="archive-outline"
          title="Archive account"
          onPress={() => {
            setMenuFor(null);
            setArchiveTarget({ id: item.id, name: item.fullName });
          }}
        />
      )}
      <Menu.Item
        leadingIcon="account-remove-outline"
        title="Remove from team"
        onPress={() => {
          setMenuFor(null);
          confirmRemove(item);
        }}
      />
    </Menu>
  );

  const renderItem = ({ item, index }: { item: AthleteSummary; index: number }) => {
    const progress = live.get(item.id);
    const details = item.archive ? [archiveStatusText(item.archive)] : [
      item.position || item.team || (item.username ? `@${item.username}` : null),
      item.lastLoadAu !== null ? `${item.lastLoadAu} AU last` : 'No sessions yet',
      item.fatigue.score != null ? `Fatigue ${item.fatigue.score}` : null,
    ].filter(Boolean);
    return (
      <Reveal index={index}>
      <ListGroup style={styles.rowCard}>
        <ListRow
          title={`${item.jerseyNumber ? `#${item.jerseyNumber}  ` : ''}${item.fullName}`}
          subtitle={details.join(' · ')}
          left={
            photos.get(item.id) ? (
              <Image source={{ uri: photos.get(item.id) }} style={styles.avatar} contentFit="cover" transition={150} />
            ) : (
              <Initials name={item.fullName} tone={item.readiness === 'watch' ? 'bad' : 'primary'} />
            )
          }
          right={
            <View style={styles.rowRight}>
              {item.archive ? (
                <StatusChip icon="archive-outline" label="Archived" />
              ) : (
                <View style={{ alignItems: 'flex-end', gap: 4 }}>
                  <ReadinessPill status={item.readiness} />
                  {progress && (
                    <LiveStatusPill progress={progress} />
                  )}
                </View>
              )}
              {rowMenu(item)}
            </View>
          }
          onLongPress={() => setMenuFor(item.id)}
          onPress={() =>
            router.push({ pathname: '/coach/athlete-detail', params: {
              id: String(item.id), name: item.fullName, jersey: item.jerseyNumber ?? '',
              teamId: String(activeTeam?.id ?? ''), photo: photos.get(item.id) ?? '',
            } })
          }
          chevron={false}
        />
      </ListGroup>
      </Reveal>
    );
  };

  return (
    <SafeAreaView edges={['top']} style={[styles.safeArea, { backgroundColor: theme.colors.background }]}>
      <View style={styles.container}>
        <ScreenHeader
          title={activeTeam?.name ?? "Team roster"}
          subtitle={loading ? undefined : `${athletes.length} on this team`}
          onBack={() => router.navigate('/coach/athletes')}
          style={{ paddingHorizontal: 0 }}
        />

        <Searchbar
          placeholder="Search name or #number"
          value={query}
          onChangeText={setQuery}
          style={[styles.search, { backgroundColor: theme.colors.elevation.level3 }]}
          inputStyle={{ minHeight: 0 }}
        />

        <View style={styles.filters}>
          {(
            [
              { key: 'all', label: 'All' },
              { key: 'attention', label: `Needs attention${attentionCount ? ` (${attentionCount})` : ''}` },
              { key: 'live', label: `Training now${live.size ? ` (${live.size})` : ''}` },
              ...(archived.length ? [{ key: 'archived' as const, label: `Archived (${archived.length})` }] : []),
            ] as const
          ).map((f) => (
            <FilterChip key={f.key} label={f.label} selected={filter === f.key} onPress={() => setFilter(f.key)} />
          ))}
        </View>

        {loading ? (
          <View style={styles.center}>
            <ActivityIndicator />
          </View>
        ) : (
          <RevealScope scrollY={scrollY}>
          <Animated.FlatList
            ref={listRef}
            data={filtered}
            keyExtractor={(a) => String(a.id)}
            renderItem={renderItem}
            // Full width, padding inside: rows sliding in aren't cut off at the edge
            style={styles.listView}
            contentContainerStyle={styles.list}
            keyboardShouldPersistTaps="handled"
            showsVerticalScrollIndicator={false}
            ListHeaderComponent={
              <>
                {activeTeam && <TeamBanner teamId={activeTeam.id} />}
                {nameProblem && (
                  <Banner
                    icon="account-alert-outline"
                    tone={nameProblem === 'not_signed_in' ? 'info' : 'warn'}
                    text={
                      nameProblem === 'not_signed_in'
                        ? 'Sign in again to see athletes’ full names.'
                        : REAL_NAME_PROBLEM_TEXT[nameProblem]
                    }
                    action={
                      nameProblem === 'not_signed_in'
                        ? { label: 'Sign in', onPress: signInAgain }
                        : undefined
                    }
                    style={{ marginBottom: 12 }}
                  />
                )}
                <PhotoRequestsCard
                  refreshKey={photoRefresh}
                  onReviewed={() => getAthletePhotoUrls().then(setPhotos).catch(() => undefined)}
                />
              </>
            }
            refreshControl={
              <RefreshControl
                refreshing={refreshing}
                onRefresh={() => {
                  setRefreshing(true);
                  load();
                }}
                colors={[theme.colors.primary]}
              />
            }
            ListEmptyComponent={
              <EmptyState
                icon={error ? 'cloud-alert-outline' : filter === 'live' ? 'run' : filter === 'archived' ? 'archive-outline' : 'account-group-outline'}
                title={
                  error
                    ? 'Couldn’t load athletes'
                    : query
                      ? 'No matches'
                      : filter === 'attention'
                        ? 'No one needs attention'
                        : filter === 'live'
                          ? 'No one is training right now'
                          : filter === 'archived'
                            ? 'No archived athletes'
                            : 'No athletes yet'
                }
                body={error ?? (filter === 'all' && !query ? 'Athletes appear here once they register in the app.' : undefined)}
              />
            }
          />
          </RevealScope>
        )}
      </View>
      <ArchiveAthleteDialog athlete={archiveTarget} onDismiss={() => setArchiveTarget(null)} />
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  safeArea: { flex: 1 },
  container: { flex: 1, paddingHorizontal: 16 },
  search: { marginBottom: 12, borderRadius: 28, elevation: 0 },
  filters: { flexDirection: 'row', flexWrap: 'wrap', gap: 8, marginBottom: 12 },
  listView: { marginHorizontal: -16 },
  list: { gap: 8, paddingBottom: 24, paddingHorizontal: 16, flexGrow: 1 },
  rowCard: {},
  // Same size as Initials
  avatar: { width: 40, height: 40, borderRadius: 20 },
  rowRight: { flexDirection: 'row', alignItems: 'center' },
  // Pulled in so the row keeps its right padding
  menuButton: { margin: 0, marginRight: -8 },
  center: { flex: 1, alignItems: 'center', justifyContent: 'center', paddingTop: 60 },
});
