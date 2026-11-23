import { saveSignedInRole } from '@/lib/authRole';
import { saveCoachLogin } from '@/lib/coachSession';
import { findAccountByEmail, loginEmailForUsername, signInWithAccountPassword } from '@/lib/accountLookup';
import { hashPassword, verifyPassword } from '@/lib/privacy';
import { supabase } from '@/lib/supabase';
import { useRouter } from 'expo-router';
import React, { useState } from 'react';
import {
  KeyboardAvoidingView,
  Platform,
  ScrollView,
  StyleSheet,
  View,
} from 'react-native';
import {
  Avatar,
  Button,
  Icon,
  IconButton,
  Snackbar,
  Text,
  TextInput,
  useTheme,
} from 'react-native-paper';
import { SafeAreaView } from 'react-native-safe-area-context';
import { coachEntryRoute } from '@/lib/privacyConsent';

export default function CoachSignInScreen() {
  const theme = useTheme();
  const router = useRouter();
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [secureTextEntry, setSecureTextEntry] = useState(true);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [snackbarVisible, setSnackbarVisible] = useState(false);

  const handleSignIn = async () => {
    const input = username.trim();

    if (!input || !password.trim()) {
      const errMsg = 'Please enter both credentials.';
      setError(errMsg);
      setSnackbarVisible(true);
      return;
    }

    setLoading(true);
    setError('');

    try {
      const isEmail = input.includes('@');

      // 1. Look up coach in tbl_coaches
      // '*' works before and after the privacy migration
      const { data: coachData, error: lookupError } = isEmail
        ? await findAccountByEmail('tbl_coaches', input, '*')
        : await supabase.from('tbl_coaches').select('*').ilike('username', input).maybeSingle();

      if (lookupError) {
        console.error('Supabase lookup error:', lookupError.message);
      }

      // Couldn't check (slow / no connection): that's not "no account", say so
      if (!coachData && lookupError) {
        setError(
          "Couldn't reach the server to check your account. Check your internet connection and try again."
        );
        setSnackbarVisible(true);
        setLoading(false);
        return;
      }

      if (!coachData) {
        const errMsg = 'No coach account found with that username or email.';
        setError(errMsg);
        setSnackbarVisible(true);
        setLoading(false);
        return;
      }

      // 2. Validate against the password hash in tbl_coaches
      const check = verifyPassword(password, coachData.password);
      if (!check.ok) {
        setError('Invalid username or password.');
        setSnackbarVisible(true);
        setLoading(false);
        return;
      }
      if (check.needsUpgrade) {
        // Older row still holding a plain-text password: store it hashed from now on
        const passwordHash = hashPassword(password);
        await supabase
          .from('tbl_coaches')
          .update({ password: passwordHash, confirmPassword: passwordHash })
          .eq('id', coachData.id);
      }

      // 3. Sign in with Supabase Auth (the table only has a masked email)
      const loginEmail = isEmail
        ? input
        : await loginEmailForUsername(input, 'coach', coachData.email);
      if (loginEmail) {
        // Repairs an unconfirmed or out-of-sync Auth login, so the coach always gets a real
        // session (needed for athletes' full names and changing the profile picture)
        const signInError = await signInWithAccountPassword('coach', input, loginEmail, password);
        if (signInError) {
          console.warn('Supabase Auth error:', signInError.message);
        }
      }

      // Persist coach login so it survives app restarts (email hash if the email is unknown)
      await saveCoachLogin(loginEmail ?? coachData.email_hash ?? coachData.email);
      await saveSignedInRole('coach');

      // Success → the privacy notice (until agreed), then the coach dashboard
      router.replace((await coachEntryRoute()) as any);
    } catch (err: any) {
      const errMsg = err.message || 'An unexpected error occurred.';
      setError(errMsg);
      setSnackbarVisible(true);
    } finally {
      setLoading(false);
    }
  };

  return (
    <SafeAreaView style={[styles.safeArea, { backgroundColor: theme.colors.background }]}>
      <KeyboardAvoidingView
        behavior={Platform.OS === 'ios' ? 'padding' : 'height'}
        style={styles.keyboardAvoid}
      >
        <ScrollView
          contentContainerStyle={styles.scrollContent}
          keyboardShouldPersistTaps="handled"
          showsVerticalScrollIndicator={false}
        >
          {/* ─── Branding Section ─── */}
          {router.canGoBack() && (
            <IconButton icon="arrow-left" onPress={() => router.back()} accessibilityLabel="Back" style={styles.backButton} />
          )}
          <View style={styles.brandingSection}>
            <Avatar.Icon
              size={64}
              icon="whistle"
              style={{ backgroundColor: theme.colors.primaryContainer }}
              color={theme.colors.onPrimaryContainer}
            />
          </View>

          {/* ─── Form Section ─── */}
          <View style={styles.formSection}>
            <Text
              variant="headlineSmall"
              style={[styles.formTitle, { color: theme.colors.onBackground }]}
            >
              Coach sign in
            </Text>
            <Text
              variant="bodyMedium"
              style={[styles.formSubtitle, { color: theme.colors.onSurfaceVariant }]}
            >
              Welcome to SmartLit
            </Text>

            {/* Username Input */}
            <TextInput
              mode="outlined"
              label="Username or Email"
              value={username}
              onChangeText={setUsername}
              keyboardType="default"
              autoCapitalize="none"
              autoComplete="username"
              left={<TextInput.Icon icon="account-outline" />}
              style={styles.input}
              outlineStyle={styles.inputOutline}
              disabled={loading}
            />

            {/* Password Input */}
            <TextInput
              mode="outlined"
              label="Password"
              value={password}
              onChangeText={setPassword}
              secureTextEntry={secureTextEntry}
              autoCapitalize="none"
              autoComplete="password"
              left={<TextInput.Icon icon="lock-outline" />}
              right={
                <TextInput.Icon
                  icon={secureTextEntry ? 'eye-off-outline' : 'eye-outline'}
                  onPress={() => setSecureTextEntry(!secureTextEntry)}
                />
              }
              style={styles.input}
              outlineStyle={styles.inputOutline}
              disabled={loading}
            />

            {/* Forgot Password */}
            <View style={styles.forgotPasswordRow}>
              <Button
                mode="text"
                compact
                onPress={() => { router.push('/coach-forgot-password') }}
                labelStyle={styles.forgotPasswordLabel}
              >
                Forgot password?
              </Button>
            </View>

            {/* Sign In Button */}
            <Button
              mode="contained"
              onPress={handleSignIn}
              style={styles.signInButton}
              contentStyle={styles.signInButtonContent}
              labelStyle={styles.signInButtonLabel}
              loading={loading}
              disabled={loading}
            >
              Sign in
            </Button>

            {/* New here? */}
            <View style={styles.linkRow}>
              <Text variant="bodyMedium" style={{ color: theme.colors.onSurfaceVariant }}>
                New here?
              </Text>
              <Button mode="text" compact onPress={() => router.push('/coach-register')} disabled={loading}>
                Create an account
              </Button>
            </View>
            <View style={styles.linkRow}>
              <Text variant="bodyMedium" style={{ color: theme.colors.onSurfaceVariant }}>
                Are you an athlete?
              </Text>
              <Button mode="text" compact onPress={() => router.replace('/athlete-sign-in')} disabled={loading}>
                Athlete sign in
              </Button>
            </View>
          </View>

          {/* ─── Footer ─── */}
          <View style={styles.footer}>
            <Text variant="bodySmall" style={[styles.footerText, { color: theme.colors.onSurfaceVariant }]}>
              © 2026 SmartLit. All Rights Reserved
            </Text>
          </View>
        </ScrollView>
      </KeyboardAvoidingView>

      {/* ─── Error Snackbar ─── */}
      <Snackbar
        visible={snackbarVisible}
        onDismiss={() => setSnackbarVisible(false)}
        duration={4000}
        action={{ label: 'OK', onPress: () => setSnackbarVisible(false) }}
        style={{ backgroundColor: theme.colors.errorContainer }}
      >
        <Text style={{ color: theme.colors.onErrorContainer }}>{error}</Text>
      </Snackbar>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  safeArea: {
    flex: 1,
  },
  keyboardAvoid: {
    flex: 1,
  },
  scrollContent: {
    flexGrow: 1,
    paddingHorizontal: 24,
    paddingTop: 32,
    paddingBottom: 24,
  },

  // ─── Branding ───
  brandingSection: {
    alignItems: 'flex-start',
    marginBottom: 24,
  },
  backButton: {
    marginLeft: -12,
    marginBottom: 8,
  },
  linkRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
  },
  appTitle: {
    fontWeight: '700',
    marginTop: 12,
    marginBottom: 4,
  },

  // ─── Form ───
  formSection: {
    flex: 1,
  },
  formTitle: {
    fontWeight: '400',
    marginBottom: 4,
  },
  formSubtitle: {
    marginBottom: 20,
  },
  input: {
    marginBottom: 12,
    backgroundColor: 'transparent',
  },
  inputOutline: {
    borderRadius: 4,
  },
  forgotPasswordRow: {
    alignItems: 'flex-end',
    marginBottom: 8,
    marginTop: -4,
  },
  forgotPasswordLabel: {
    fontSize: 13,
  },

  // ─── Sign In Button ───
  signInButton: {
    marginTop: 8,
    marginBottom: 16,
  },
  signInButtonContent: {
    paddingVertical: 6,
  },
  signInButtonLabel: {
    fontSize: 16,
    fontWeight: '600',
  },

  // ─── Divider ───
  dividerRow: {
    flexDirection: 'row',
    alignItems: 'center',
    marginBottom: 20,
  },
  dividerLine: {
    flex: 1,
    height: 1,
  },
  dividerText: {
    marginHorizontal: 16,
  },

  // ─── Athlete Button ───
  athleteButton: {
    borderRadius: 24,
    marginBottom: 24,
  },
  athleteButtonContent: {
    paddingVertical: 6,
  },

  // ─── Footer ───
  footer: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 6,
    paddingTop: 24,
  },
  footerText: {
    textAlign: 'center',
    lineHeight: 18,
  },
});
