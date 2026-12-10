import { useRouter } from 'expo-router';
import React, { useState } from 'react';
import { Alert, KeyboardAvoidingView, Platform, RefreshControl, ScrollView, Share, StyleSheet, View } from 'react-native';
import { Button, Dialog, Portal, Text, TextInput, useTheme } from 'react-native-paper';
import { SafeAreaView } from 'react-native-safe-area-context';
import { Banner, EmptyState, M3Card, SCREEN_PADDING, ScreenHeader } from '@/components/ui/m3';
import { createTeam, newTeamCode, renameTeam, useCoachTeams, type CoachTeam } from '@/lib/coachTeams';

/**
 * The coach's teams and their join codes. Athletes type a team's code when they sign
 * up (or after signing in) and are then on that team only; the coach sees one team at
 * a time everywhere else in the app.
 */
import TeamBanner from '@/components/coach/TeamBanner';
export default function CoachTeamsScreen() {
  return <CoachTeamsView />;
}

export function CoachTeamsView({ picker = false }: { picker?: boolean }) {
  const theme = useTheme();
  const router = useRouter();
  const { teams, activeTeamId, loading, error, reload, setActiveTeamId } = useCoachTeams();
  const [newName, setNewName] = useState('');
  const [creating, setCreating] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const [renaming, setRenaming] = useState<CoachTeam | null>(null);
  const [renameText, setRenameText] = useState('');
  const [busyTeam, setBusyTeam] = useState<number | null>(null);

  const handleCreate = async () => {
    const name = newName.trim();
    if (!name) return;
    setCreating(true);
    try {
      const team = await createTeam(name);
      setNewName('');
      Alert.alert(
        `${team.name} created`,
        `Team code: ${team.joinCode}\n\nAthletes enter this code when they sign up to join ${team.name}.`
      );
    } catch (e: any) {
      Alert.alert('Could not create the team', e.message);
    } finally {
      setCreating(false);
    }
  };

  const handleShare = (team: CoachTeam) => {
    Share.share({
      message: `Join ${team.name} on SmartAthlete: sign up as an athlete and enter the team code ${team.joinCode}`,
    }).catch(() => undefined);
  };

  const handleNewCode = (team: CoachTeam) => {
    Alert.alert(
      'Make a new code?',
      `${team.joinCode} will stop working. Athletes already on ${team.name} stay on it; new athletes need the new code.`,
      [
        { text: 'Cancel', style: 'cancel' },
        {
          text: 'New code',
          style: 'destructive',
          onPress: async () => {
            setBusyTeam(team.id);
            try {
              const code = await newTeamCode(team.id);
              Alert.alert('New team code', `${team.name}: ${code}`);
            } catch (e: any) {
              Alert.alert('Could not make a new code', e.message);
            } finally {
              setBusyTeam(null);
            }
          },
        },
      ]
    );
  };

  const handleRename = async () => {
    if (!renaming) return;
    const team = renaming;
    setRenaming(null);
    setBusyTeam(team.id);
    try {
      await renameTeam(team.id, renameText);
    } catch (e: any) {
      Alert.alert('Could not rename the team', e.message);
    } finally {
      setBusyTeam(null);
    }
  };

  const openTeam = async (team: CoachTeam) => {
    await setActiveTeamId(team.id);
    router.push('/coach/team-roster' as any);
  };

  return (
    <SafeAreaView edges={['top']} style={[styles.safeArea, { backgroundColor: theme.colors.background }]}>
      <KeyboardAvoidingView behavior={Platform.OS === 'ios' ? 'padding' : undefined} style={styles.flex}>
        <ScreenHeader
          title={picker ? "Athletes" : "Teams"}
          subtitle={picker ? "Choose a team to view its athletes" : "Codes your athletes use to join"}
          right={picker ? <Button onPress={() => router.push('/coach/teams')}>Team settings</Button> : undefined}
          onBack={router.canGoBack() ? () => router.back() : () => router.replace('/coach/home' as any)}
        />
        <ScrollView
          contentContainerStyle={styles.content}
          keyboardShouldPersistTaps="handled"
          refreshControl={
            <RefreshControl
              refreshing={refreshing}
              onRefresh={async () => {
                setRefreshing(true);
                await reload(true);
                setRefreshing(false);
              }}
            />
          }
        >
          {error ? (
            <Banner icon="cloud-alert-outline" tone="warn" text={error} action={{ label: 'Retry', onPress: () => reload(true) }} />
          ) : null}

          {!loading && !error && teams.length === 0 ? (
            <Banner
              icon="account-group-outline"
              tone="primary"
              title="Create your first team"
              text="Each team gets a code. Athletes enter it when they sign up, and you see only your own teams' athletes."
            />
          ) : null}

          {teams.map((team) => (
            <M3Card
              key={team.id}
              variant={team.id === activeTeamId ? 'tonal' : 'filled'}
              onPress={picker ? () => openTeam(team) : undefined}
              accessibilityLabel={`Open ${team.name}`}
            >
              <TeamBanner teamId={team.id} editable={!picker} />
              <View style={styles.teamTop}>
                <View style={styles.flex}>
                  <Text variant="titleMedium" style={{ fontWeight: '600' }} numberOfLines={1}>
                    {team.name}
                  </Text>
                  <Text variant="bodySmall" style={{ color: theme.colors.onSurfaceVariant }}>
                    {team.athleteCount === 1 ? '1 athlete' : `${team.athleteCount} athletes`}
                    {team.id === activeTeamId ? ' · showing now' : ''}
                  </Text>
                </View>
              </View>
              {picker ? <Text>View athletes</Text> : <>
                <Button onPress={() => openTeam(team)}>View athletes</Button>
              <Text variant="labelMedium" style={[styles.codeLabel, { color: theme.colors.onSurfaceVariant }]}>
                Team code
              </Text>
              <Text variant="headlineMedium" selectable style={styles.code} accessibilityLabel={`Team code ${team.joinCode.split('').join(' ')}`}>
                {team.joinCode}
              </Text>
              <View style={styles.actions}>
                <Button compact mode="contained-tonal" icon="share-variant" onPress={() => handleShare(team)}>
                  Share code
                </Button>
                <Button compact icon="refresh" onPress={() => handleNewCode(team)} loading={busyTeam === team.id} disabled={busyTeam === team.id}>
                  New code
                </Button>
                <Button
                  compact
                  icon="pencil-outline"
                  onPress={() => {
                    setRenameText(team.name);
                    setRenaming(team);
                  }}
                  disabled={busyTeam === team.id}
                >
                  Rename
                </Button>
              </View></>}
            </M3Card>
          ))}

          {!loading && error && teams.length === 0 ? (
            <EmptyState icon="cloud-alert-outline" title="Couldn't load your teams" body="Pull down to try again." />
          ) : null}

          {!picker && <M3Card variant="outlined">
            <Text variant="titleSmall" style={styles.newTitle}>
              New team
            </Text>
            <TextInput
              mode="outlined"
              label="Team name"
              placeholder="e.g. Men's Varsity"
              value={newName}
              onChangeText={setNewName}
              maxLength={60}
              disabled={creating}
              onSubmitEditing={handleCreate}
              style={styles.input}
            />
            <Button
              mode="contained"
              icon="plus"
              onPress={handleCreate}
              loading={creating}
              disabled={creating || !newName.trim()}
              style={styles.createButton}
            >
              Create team
            </Button>
          </M3Card>}
        </ScrollView>
      </KeyboardAvoidingView>

      <Portal>
        <Dialog visible={!!renaming} onDismiss={() => setRenaming(null)}>
          <Dialog.Title>Rename team</Dialog.Title>
          <Dialog.Content>
            <TextInput mode="outlined" label="Team name" value={renameText} onChangeText={setRenameText} maxLength={60} autoFocus />
          </Dialog.Content>
          <Dialog.Actions>
            <Button onPress={() => setRenaming(null)}>Cancel</Button>
            <Button onPress={handleRename} disabled={!renameText.trim()}>
              Save
            </Button>
          </Dialog.Actions>
        </Dialog>
      </Portal>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  safeArea: { flex: 1 },
  flex: { flex: 1 },
  content: { padding: SCREEN_PADDING, gap: 12, paddingBottom: 32 },
  teamTop: { flexDirection: 'row', alignItems: 'center' },
  codeLabel: { marginTop: 12 },
  code: { fontWeight: '700', letterSpacing: 3, fontVariant: ['tabular-nums'] },
  actions: { flexDirection: 'row', flexWrap: 'wrap', gap: 4, marginTop: 8, marginHorizontal: -4 },
  newTitle: { fontWeight: '600', marginBottom: 8 },
  input: { backgroundColor: 'transparent' },
  createButton: { marginTop: 12, alignSelf: 'flex-start' },
});
