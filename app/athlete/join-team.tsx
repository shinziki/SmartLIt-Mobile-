import { signOutOnThisPhone } from '@/lib/authRole';
import {
  formatJoinCode,
  isCompleteJoinCode,
  joinTeam,
  teamForCode,
  teamProblemMessage,
  type Team,
} from '@/lib/teams';
import { useRouter } from 'expo-router';
import { useRef, useState } from 'react';
import { Alert, KeyboardAvoidingView, Platform, ScrollView, StyleSheet, View } from 'react-native';
import { Avatar, Button, HelperText, Text, TextInput, useTheme } from 'react-native-paper';
import { SafeAreaView } from 'react-native-safe-area-context';

/**
 * Shown after sign-in to an athlete who isn't on a team yet (accounts from before team
 * codes, or a sign-up whose code stopped working). Coaches only see athletes on their
 * own teams, so nothing else in the app is useful until the athlete joins one.
 */
export default function JoinTeamScreen() {
  const theme = useTheme();
  const router = useRouter();
  const [code, setCode] = useState('');
  const [team, setTeam] = useState<Team | null>(null);
  const [message, setMessage] = useState('');
  const [checking, setChecking] = useState(false);
  const [joining, setJoining] = useState(false);
  const latestCode = useRef('');

  const handleChange = async (value: string) => {
    const formatted = formatJoinCode(value);
    latestCode.current = formatted;
    setCode(formatted);
    setTeam(null);
    setMessage('');
    if (!isCompleteJoinCode(formatted)) return;
    setChecking(true);
    const result = await teamForCode(formatted);
    setChecking(false);
    if (latestCode.current !== formatted) return;
    setTeam(result.team);
    setMessage(result.problem ? teamProblemMessage(result.problem) : '');
  };

  const handleJoin = async () => {
    if (!isCompleteJoinCode(code)) {
      setMessage('Enter the 6-character team code from your coach.');
      return;
    }
    setJoining(true);
    const result = await joinTeam(code);
    setJoining(false);
    if (!result.team) {
      setMessage(teamProblemMessage(result.problem ?? 'unknown'));
      return;
    }
    Alert.alert('Welcome to the team', `You're on ${result.team.name}.`, [
      // device-check carries on with consent, watch setup and Home
      { text: 'Continue', onPress: () => router.replace('/athlete/device-check' as any) },
    ]);
  };

  const handleSignOut = async () => {
    await signOutOnThisPhone();
    router.replace('/' as any);
  };

  return (
    <SafeAreaView style={[styles.safeArea, { backgroundColor: theme.colors.background }]}>
      <KeyboardAvoidingView
        behavior={Platform.OS === 'ios' ? 'padding' : 'height'}
        style={styles.flex}
      >
        <ScrollView contentContainerStyle={styles.scrollContent} keyboardShouldPersistTaps="handled">
          <Avatar.Icon
            size={64}
            icon="account-group-outline"
            style={{ backgroundColor: theme.colors.primaryContainer }}
            color={theme.colors.onPrimaryContainer}
          />
          <Text variant="headlineSmall" style={[styles.title, { color: theme.colors.onBackground }]}>
            Join your team
          </Text>
          <Text variant="bodyMedium" style={[styles.subtitle, { color: theme.colors.onSurfaceVariant }]}>
            Enter the team code your coach gave you. Your sessions and results are shared
            only with your team&apos;s coach.
          </Text>

          <TextInput
            mode="outlined"
            label="Team code"
            placeholder="ABC-123"
            value={code}
            onChangeText={handleChange}
            autoCapitalize="characters"
            autoCorrect={false}
            autoFocus
            maxLength={7}
            left={<TextInput.Icon icon="account-group-outline" />}
            right={
              checking ? (
                <TextInput.Icon icon="timer-sand" />
              ) : team ? (
                <TextInput.Icon icon="check-circle" color={theme.colors.primary} />
              ) : undefined
            }
            error={!!message}
            disabled={joining}
            outlineStyle={styles.inputOutline}
            style={styles.input}
            onSubmitEditing={handleJoin}
          />
          <HelperText type={message ? 'error' : 'info'} visible>
            {message ? message : team ? `Team: ${team.name}` : 'Codes are 6 letters and numbers.'}
          </HelperText>

          <Button
            mode="contained"
            onPress={handleJoin}
            loading={joining}
            disabled={joining || checking || !isCompleteJoinCode(code)}
            style={styles.joinButton}
            contentStyle={styles.joinButtonContent}
          >
            {team ? `Join ${team.name}` : 'Join team'}
          </Button>

          <View style={styles.signOutRow}>
            <Button mode="text" compact onPress={handleSignOut} disabled={joining}>
              Sign out
            </Button>
          </View>
        </ScrollView>
      </KeyboardAvoidingView>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  safeArea: { flex: 1 },
  flex: { flex: 1 },
  scrollContent: {
    flexGrow: 1,
    paddingHorizontal: 24,
    paddingTop: 48,
    paddingBottom: 24,
  },
  title: { fontWeight: '400', marginTop: 16, marginBottom: 4 },
  subtitle: { marginBottom: 20 },
  input: { backgroundColor: 'transparent' },
  inputOutline: { borderRadius: 4 },
  joinButton: { marginTop: 12, borderRadius: 24 },
  joinButtonContent: { paddingVertical: 6 },
  signOutRow: { alignItems: 'center', marginTop: 16 },
});
