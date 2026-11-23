import { useRouter } from 'expo-router';
import { useEffect, useState } from 'react';
import { StyleSheet, View } from 'react-native';
import { Image } from 'expo-image';
import { ActivityIndicator, Icon, Surface, Text, TouchableRipple, useTheme } from 'react-native-paper';
import { SafeAreaView } from 'react-native-safe-area-context';
import { supabase } from '@/lib/supabase';
import { clearCoachLogin, getSavedCoachEmail } from '@/lib/coachSession';
import { coachEntryRoute } from '@/lib/privacyConsent';
import { findAccountByEmail } from '@/lib/accountLookup';
import { getSignedInRole, hasStoredAuthSession, saveSignedInRole } from '@/lib/authRole';

export default function WelcomeScreen() {
  const theme = useTheme();
  const router = useRouter();
  const [checkingSession, setCheckingSession] = useState(true);

  useEffect(() => {
    let cancelled = false;

    const withTimeout = <T,>(p: Promise<T>, ms: number): Promise<T> =>
      Promise.race([
        p,
        new Promise<never>((_, reject) => setTimeout(() => reject(new Error('timeout')), ms)),
      ]);

    const restoreSession = async () => {
      // Role saved at sign-in: used whenever the server can't be reached, so an athlete
      // who opens the app offline is never sent to the coach side
      const savedRole = await getSignedInRole();
      const savedCoach = await getSavedCoachEmail();
      const offlineRole = savedRole ?? (savedCoach ? 'coach' : 'athlete');
      // Coaches see the privacy notice first until they agree (athletes: in device-check)
      const go = async (role: 'athlete' | 'coach') =>
        router.replace((role === 'athlete' ? '/athlete/device-check' : await coachEntryRoute()) as any);

      try {
        // Persisted Supabase session (time-limited: a stuck token refresh must not hang start-up)
        const {
          data: { session },
        } = await withTimeout(supabase.auth.getSession(), 8000);

        if (cancelled) return;

        if (session?.user) {
          const email = session.user.email ?? '';
          const athlete = await findAccountByEmail('tbl_athletes', email, 'id').catch(
            (error) => ({ data: null, error })
          );
          if (cancelled) return;

          if (athlete.data) {
            saveSignedInRole('athlete');
            go('athlete');
            return;
          }
          if (athlete.error) {
            // Couldn't check (no internet): don't guess "coach"
            go(offlineRole);
            return;
          }

          // Checked: not an athlete. Confirm it's a coach rather than assuming.
          const coach = await findAccountByEmail('tbl_coaches', email, 'id').catch(
            (error) => ({ data: null, error })
          );
          if (cancelled) return;
          if (coach.data) {
            saveSignedInRole('coach');
            go('coach');
            return;
          }
          if (coach.error) {
            go(offlineRole);
            return;
          }
          // Signed in but no profile in either table: show the welcome screen
        } else if (savedCoach) {
          // No Supabase auth session: fall back to a saved coach login
          const coach = await findAccountByEmail('tbl_coaches', savedCoach, 'id').catch(
            (error) => ({ data: null, error })
          );
          if (cancelled) return;
          if (coach.error) {
            // Offline: trust the saved coach login for now
            go('coach');
            return;
          }
          if (coach.data) {
            // Online but never really signed in: athletes' full names and the profile
            // picture need a Supabase login, so ask for the password once more
            await clearCoachLogin();
            if (!cancelled) router.replace('/coach-sign-in');
            return;
          }
        }
      } catch (err) {
        console.warn('Session restore error:', err);
        // Session check timed out: continue as whoever is signed in on this phone
        if (!cancelled && (savedRole || (await hasStoredAuthSession()))) {
          go(offlineRole);
          return;
        }
      }

      // No valid session found → show welcome screen
      if (!cancelled) {
        setCheckingSession(false);
      }
    };

    restoreSession();

    return () => {
      cancelled = true;
    };
  }, [router]);

  // ─── Loading state while checking persisted session ───
  if (checkingSession) {
    return (
      <SafeAreaView style={[styles.safeArea, { backgroundColor: theme.colors.background }]}>
        <View style={styles.loadingContainer}>
          <ActivityIndicator size="large" color={theme.colors.primary} />
          <Text
            variant="bodyMedium"
            style={[styles.loadingText, { color: theme.colors.onSurfaceVariant }]}
          >
            Loading…
          </Text>
        </View>
      </SafeAreaView>
    );
  }

  return (
    <SafeAreaView style={[styles.safeArea, { backgroundColor: theme.colors.background }]}>
      <View style={styles.container}>
        {/* ─── Branding ─── */}
        <View style={styles.header}>
          {/* Same artwork and tile colour as the launcher icon (app.json adaptiveIcon) */}
          <View style={styles.logoTile} accessible accessibilityRole="image" accessibilityLabel="SmartLit logo">
            <Image
              source={require('@/assets/images/android-icon-foreground.png')}
              style={styles.logoArt}
              contentFit="contain"
            />
          </View>
          <Text variant="headlineMedium" style={[styles.title, { color: theme.colors.onSurface }]}>
            SmartLit
          </Text>
          <Text variant="bodyLarge" style={{ color: theme.colors.onSurfaceVariant, textAlign: 'center' }}>
            Train smarter, track every session.
          </Text>
        </View>

        {/* ─── Role selection ─── */}
        <View style={styles.roleContainer}>
          <Text variant="titleMedium" style={[styles.sectionTitle, { color: theme.colors.onSurface }]}>
            Who are you?
          </Text>
          <RoleCard
            icon="account"
            title="I'm an athlete"
            body="Join sessions, check in and see how ready you are."
            onPress={() => router.push('/athlete-sign-in')}
            primary
          />
          <RoleCard
            icon="whistle"
            title="I'm a coach"
            body="Plan sessions and monitor your team."
            onPress={() => router.push('/coach-sign-in')}
          />
        </View>

        {/* ─── Footer ─── */}
        <View style={styles.footer}>
          <Text variant="bodySmall" style={{ color: theme.colors.onSurfaceVariant }}>
            © 2026 SmartLit. All Rights Reserved
          </Text>
        </View>
      </View>
    </SafeAreaView>
  );
}

/** Large tappable card for choosing a role: icon, title and one line about it. */
function RoleCard({
  icon,
  title,
  body,
  onPress,
  primary,
}: {
  icon: string;
  title: string;
  body: string;
  onPress: () => void;
  primary?: boolean;
}) {
  const theme = useTheme();
  const bg = primary ? theme.colors.primaryContainer : theme.colors.elevation.level2;
  const fg = primary ? theme.colors.onPrimaryContainer : theme.colors.onSurface;
  return (
    <Surface elevation={0} style={[styles.roleCard, { backgroundColor: bg }]}>
      <TouchableRipple onPress={onPress} style={styles.roleCard} accessibilityRole="button" accessibilityLabel={title}>
        <View style={styles.roleInner}>
          <View style={[styles.roleIcon, { backgroundColor: primary ? theme.colors.primary : theme.colors.secondaryContainer }]}>
            <Icon source={icon} size={24} color={primary ? theme.colors.onPrimary : theme.colors.onSecondaryContainer} />
          </View>
          <View style={{ flex: 1, gap: 2 }}>
            <Text variant="titleMedium" style={{ color: fg, fontWeight: '600' }}>
              {title}
            </Text>
            <Text variant="bodyMedium" style={{ color: primary ? fg : theme.colors.onSurfaceVariant }}>
              {body}
            </Text>
          </View>
          <Icon source="chevron-right" size={24} color={fg} />
        </View>
      </TouchableRipple>
    </Surface>
  );
}

const LOGO_SIZE = 96;

const styles = StyleSheet.create({
  safeArea: {
    flex: 1,
  },
  loadingContainer: {
    flex: 1,
    justifyContent: 'center',
    alignItems: 'center',
    gap: 16,
  },
  loadingText: {
    letterSpacing: 0.2,
  },
  container: {
    flex: 1,
    paddingHorizontal: 16,
    paddingVertical: 24,
    justifyContent: 'space-between',
  },
  header: {
    alignItems: 'center',
    marginTop: 40,
    gap: 4,
  },
  // Launcher-icon look: dark circle, artwork cropped to the adaptive icon's visible
  // area (the middle 72 of its 108 units, so the art is drawn at 1.5× and centred)
  logoTile: {
    width: LOGO_SIZE,
    height: LOGO_SIZE,
    borderRadius: LOGO_SIZE / 2,
    backgroundColor: '#05080A',
    overflow: 'hidden',
    alignItems: 'center',
    justifyContent: 'center',
  },
  logoArt: {
    width: LOGO_SIZE * 1.5,
    height: LOGO_SIZE * 1.5,
  },
  title: {
    fontWeight: '600',
    marginTop: 16,
  },
  roleContainer: {
    width: '100%',
    gap: 12,
  },
  sectionTitle: {
    fontWeight: '600',
    marginBottom: 4,
    marginLeft: 4,
  },
  roleCard: {
    borderRadius: 28,
    overflow: 'hidden',
  },
  roleInner: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 16,
    padding: 20,
  },
  roleIcon: {
    width: 48,
    height: 48,
    borderRadius: 24,
    alignItems: 'center',
    justifyContent: 'center',
  },
  footer: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 6,
    paddingTop: 8,
  },
});
