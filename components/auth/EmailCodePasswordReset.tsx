import PasswordRequirements from '@/components/PasswordRequirements';
import { accountExists, findAccountByEmail, loginEmailForUsername } from '@/lib/accountLookup';
import { getPasswordError } from '@/lib/passwordValidation';
import { hashPassword, maskEmail } from '@/lib/privacy';
import { supabase } from '@/lib/supabase';
import { useRouter } from 'expo-router';
import { useEffect, useRef, useState } from 'react';
import { Alert, KeyboardAvoidingView, Platform, ScrollView, StyleSheet, View } from 'react-native';
import {
  Avatar,
  Button,
  Card,
  Divider,
  IconButton,
  Snackbar,
  Text,
  TextInput,
  useTheme,
} from 'react-native-paper';
import { SafeAreaView } from 'react-native-safe-area-context';

type Role = 'athlete' | 'coach';

/** Supabase only sends another recovery email to the same address after 60 s. */
const RESEND_COOLDOWN_S = 60;

/**
 * Forgot password with an emailed code (Supabase Auth recovery OTP):
 *   1. username or email → Supabase emails a code to the account's address
 *   2. the code is checked (verifyOtp type "recovery"), which signs the user in
 *   3. new password → saved in Auth and in the account table's password copy, then signed out
 * The Supabase "Reset Password" email template must show {{ .Token }} for the code to appear.
 */
export default function EmailCodePasswordReset({ role }: { role: Role }) {
  const theme = useTheme();
  const router = useRouter();
  const otherRole: Role = role === 'athlete' ? 'coach' : 'athlete';
  const table = role === 'athlete' ? 'tbl_athletes' : 'tbl_coaches';
  const signInRoute = role === 'athlete' ? '/athlete-sign-in' : '/coach-sign-in';

  const [step, setStep] = useState<1 | 2 | 3>(1);
  const [identifier, setIdentifier] = useState('');
  const [email, setEmail] = useState<string | null>(null);
  const [code, setCode] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [secureNew, setSecureNew] = useState(true);
  const [secureConfirm, setSecureConfirm] = useState(true);
  const [cooldown, setCooldown] = useState(0);

  const [loading, setLoading] = useState(false);
  const [message, setMessage] = useState<{ text: string; kind: 'error' | 'info' } | null>(null);

  // Signed in by the code but left before saving a password: don't stay signed in
  const signedInByCode = useRef(false);
  useEffect(() => {
    return () => {
      if (signedInByCode.current) supabase.auth.signOut({ scope: 'local' }).catch(() => undefined);
    };
  }, []);

  useEffect(() => {
    if (cooldown <= 0) return;
    const t = setTimeout(() => setCooldown((s) => s - 1), 1000);
    return () => clearTimeout(t);
  }, [cooldown]);

  const showError = (text: string) => setMessage({ text, kind: 'error' });
  const showInfo = (text: string) => setMessage({ text, kind: 'info' });

  const friendlyAuthError = (msg: string) => {
    if (/after \d+ seconds|rate limit|too many/i.test(msg)) {
      return 'Too many code requests. Please wait a minute and try again.';
    }
    if (/fetch|network/i.test(msg)) {
      return "Couldn't reach the server. Check your internet connection and try again.";
    }
    return msg;
  };

  const sendCode = async (to: string) => {
    const { error } = await supabase.auth.resetPasswordForEmail(to);
    if (error) throw new Error(friendlyAuthError(error.message));
    setCooldown(RESEND_COOLDOWN_S);
  };

  // ─── Step 1: find the account and email the code ──────────────
  const handleSendCode = async () => {
    const input = identifier.trim();
    if (!input) {
      showError(`Please enter your ${role} username or email.`);
      return;
    }
    setLoading(true);
    setMessage(null);
    try {
      const { exists, error: existsError } = await accountExists(role, input);
      if (existsError) {
        showError("Couldn't check your account. Check your internet connection and try again.");
        return;
      }
      if (!exists) {
        showError(`No ${role} account found with that username or email.`);
        return;
      }
      const to = input.includes('@') ? input : await loginEmailForUsername(input, role);
      if (!to) {
        showError('No email address is saved for this username. Please enter your email address instead.');
        return;
      }
      await sendCode(to);
      setEmail(to);
      setCode('');
      setStep(2);
    } catch (err: any) {
      showError(err.message || 'Could not send the code. Please try again.');
    } finally {
      setLoading(false);
    }
  };

  const handleResend = async () => {
    if (!email || cooldown > 0) return;
    setLoading(true);
    setMessage(null);
    try {
      await sendCode(email);
      showInfo(`A new code was sent to ${maskEmail(email)}.`);
    } catch (err: any) {
      showError(err.message || 'Could not send the code. Please try again.');
    } finally {
      setLoading(false);
    }
  };

  // ─── Step 2: check the code ────────────────────────────────────
  const handleVerifyCode = async () => {
    const token = code.replace(/\s/g, '');
    if (!/^\d{6,10}$/.test(token)) {
      showError('Enter the code from the email (numbers only).');
      return;
    }
    if (!email) return;
    setLoading(true);
    setMessage(null);
    try {
      const { data, error } = await supabase.auth.verifyOtp({ email, token, type: 'recovery' });
      if (error || !data.session) {
        showError(
          error && /expired|invalid/i.test(error.message)
            ? 'That code is wrong or has expired. Check the email or send a new code.'
            : friendlyAuthError(error?.message ?? 'Could not check the code. Please try again.')
        );
        return;
      }
      signedInByCode.current = true;
      setStep(3);
    } catch (err: any) {
      showError(err.message || 'Could not check the code. Please try again.');
    } finally {
      setLoading(false);
    }
  };

  // ─── Step 3: save the new password ─────────────────────────────
  const handleSavePassword = async () => {
    const passwordError = getPasswordError(newPassword);
    if (passwordError) {
      showError(passwordError);
      return;
    }
    if (newPassword !== confirmPassword) {
      showError('Passwords do not match.');
      return;
    }
    if (!email) return;
    setLoading(true);
    setMessage(null);
    try {
      const { error: updateError } = await supabase.auth.updateUser({ password: newPassword });
      if (updateError) {
        showError(
          /different from the old/i.test(updateError.message)
            ? 'The new password must be different from your old one.'
            : friendlyAuthError(updateError.message)
        );
        return;
      }

      // The account table keeps its own copy, used to repair the Auth login at sign-in;
      // an old copy there would let the old password back in
      const { data: row } = await findAccountByEmail(table, email, 'id');
      if (row) {
        const passwordHash = hashPassword(newPassword);
        const { error: tableError } = await supabase
          .from(table)
          .update({ password: passwordHash, confirmPassword: passwordHash })
          .eq('id', row.id);
        if (tableError) console.warn('[reset] Could not update the stored password:', tableError.message);
      }

      await supabase.auth.signOut({ scope: 'local' }).catch(() => undefined);
      signedInByCode.current = false;

      Alert.alert('Password changed', 'You can now sign in with your new password.', [
        { text: 'Sign in', onPress: () => router.replace(signInRoute) },
      ]);
    } catch (err: any) {
      showError(err.message || 'Could not save the password. Please try again.');
    } finally {
      setLoading(false);
    }
  };

  const startOver = async () => {
    if (signedInByCode.current) {
      await supabase.auth.signOut({ scope: 'local' }).catch(() => undefined);
      signedInByCode.current = false;
    }
    setStep(1);
    setCode('');
    setNewPassword('');
    setConfirmPassword('');
    setMessage(null);
  };

  const titles = {
    1: 'Reset your password',
    2: 'Check your email',
    3: 'Create a new password',
  } as const;

  return (
    <SafeAreaView style={[styles.safeArea, { backgroundColor: theme.colors.background }]}>
      <KeyboardAvoidingView
        behavior={Platform.OS === 'ios' ? 'padding' : 'height'}
        style={styles.flex}
      >
        <ScrollView
          contentContainerStyle={styles.scrollContent}
          keyboardShouldPersistTaps="handled"
          showsVerticalScrollIndicator={false}
        >
          {router.canGoBack() && (
            <IconButton
              icon="arrow-left"
              onPress={() => router.back()}
              accessibilityLabel="Back"
              style={{ marginLeft: -12, marginBottom: 8 }}
            />
          )}
          <Avatar.Icon
            size={64}
            icon={step === 2 ? 'email-outline' : 'lock-reset'}
            style={{ backgroundColor: theme.colors.primaryContainer, marginBottom: 24 }}
            color={theme.colors.onPrimaryContainer}
          />

          <View style={styles.flex}>
            <Text variant="headlineSmall" style={[styles.title, { color: theme.colors.onBackground }]}>
              {titles[step]}
            </Text>

            {step === 1 && (
              <>
                <Text variant="bodyMedium" style={[styles.subtitle, { color: theme.colors.onSurfaceVariant }]}>
                  Enter your {role} username or email. We'll email you a code to confirm it's you.
                </Text>
                <TextInput
                  mode="outlined"
                  label="Username or Email"
                  placeholder={role === 'athlete' ? 'e.g. username or juan@evsu.edu.ph' : 'e.g. username or coach@example.com'}
                  value={identifier}
                  onChangeText={setIdentifier}
                  keyboardType="email-address"
                  autoCapitalize="none"
                  autoComplete="username"
                  left={<TextInput.Icon icon="account-outline" />}
                  style={styles.input}
                  outlineStyle={styles.inputOutline}
                  disabled={loading}
                  onSubmitEditing={handleSendCode}
                  returnKeyType="send"
                />
                <Button
                  mode="contained"
                  onPress={handleSendCode}
                  style={styles.actionButton}
                  contentStyle={styles.buttonContent}
                  labelStyle={styles.buttonLabel}
                  loading={loading}
                  disabled={loading}
                >
                  Send code
                </Button>
                <Button
                  mode="outlined"
                  onPress={() => router.replace(signInRoute)}
                  style={styles.backButton}
                  contentStyle={styles.buttonContent}
                  disabled={loading}
                >
                  Back to Sign In
                </Button>
              </>
            )}

            {step === 2 && (
              <>
                <Text variant="bodyMedium" style={[styles.subtitle, { color: theme.colors.onSurfaceVariant }]}>
                  We sent a code to{' '}
                  <Text style={{ fontWeight: '700', color: theme.colors.onBackground }}>
                    {maskEmail(email)}
                  </Text>
                  . Enter it below. Check your spam folder if it isn't in your inbox.
                </Text>
                <TextInput
                  mode="outlined"
                  label="Code"
                  placeholder="123456"
                  value={code}
                  onChangeText={(t) => setCode(t.replace(/[^0-9]/g, '').slice(0, 10))}
                  keyboardType="number-pad"
                  autoComplete="one-time-code"
                  textContentType="oneTimeCode"
                  maxLength={10}
                  left={<TextInput.Icon icon="shield-key-outline" />}
                  style={styles.input}
                  outlineStyle={styles.inputOutline}
                  contentStyle={styles.codeText}
                  disabled={loading}
                  onSubmitEditing={handleVerifyCode}
                  returnKeyType="done"
                />
                <Button
                  mode="contained"
                  onPress={handleVerifyCode}
                  style={styles.actionButton}
                  contentStyle={styles.buttonContent}
                  labelStyle={styles.buttonLabel}
                  loading={loading}
                  disabled={loading}
                >
                  Verify code
                </Button>
                <Button mode="text" onPress={handleResend} disabled={loading || cooldown > 0}>
                  {cooldown > 0 ? `Send a new code in ${cooldown}s` : 'Send a new code'}
                </Button>
                <Button mode="text" onPress={startOver} disabled={loading}>
                  Use a different account
                </Button>
              </>
            )}

            {step === 3 && (
              <>
                <Card style={[styles.infoCard, { backgroundColor: theme.colors.primaryContainer }]}>
                  <Card.Content>
                    <Text variant="bodySmall" style={{ color: theme.colors.onPrimaryContainer, fontWeight: '600' }}>
                      Email confirmed
                    </Text>
                    <Text
                      variant="titleMedium"
                      style={{ color: theme.colors.onPrimaryContainer, fontWeight: '700', marginTop: 2 }}
                    >
                      {maskEmail(email)}
                    </Text>
                  </Card.Content>
                </Card>
                <TextInput
                  mode="outlined"
                  label="New Password"
                  value={newPassword}
                  onChangeText={setNewPassword}
                  secureTextEntry={secureNew}
                  autoCapitalize="none"
                  autoComplete="new-password"
                  left={<TextInput.Icon icon="lock-outline" />}
                  right={
                    <TextInput.Icon
                      icon={secureNew ? 'eye-off-outline' : 'eye-outline'}
                      onPress={() => setSecureNew(!secureNew)}
                    />
                  }
                  style={styles.input}
                  outlineStyle={styles.inputOutline}
                  disabled={loading}
                />
                <PasswordRequirements password={newPassword} />
                <TextInput
                  mode="outlined"
                  label="Confirm New Password"
                  value={confirmPassword}
                  onChangeText={setConfirmPassword}
                  secureTextEntry={secureConfirm}
                  autoCapitalize="none"
                  autoComplete="new-password"
                  left={<TextInput.Icon icon="lock-check-outline" />}
                  right={
                    <TextInput.Icon
                      icon={secureConfirm ? 'eye-off-outline' : 'eye-outline'}
                      onPress={() => setSecureConfirm(!secureConfirm)}
                    />
                  }
                  style={styles.input}
                  outlineStyle={styles.inputOutline}
                  disabled={loading}
                />
                <Button
                  mode="contained"
                  onPress={handleSavePassword}
                  style={styles.actionButton}
                  contentStyle={styles.buttonContent}
                  labelStyle={styles.buttonLabel}
                  loading={loading}
                  disabled={loading}
                >
                  Save new password
                </Button>
                <Button mode="text" onPress={startOver} disabled={loading}>
                  Cancel
                </Button>
              </>
            )}

            {step === 1 && (
              <>
                <View style={styles.dividerRow}>
                  <Divider style={styles.dividerLine} />
                  <Text variant="bodySmall" style={[styles.dividerText, { color: theme.colors.onSurfaceVariant }]}>
                    or
                  </Text>
                  <Divider style={styles.dividerLine} />
                </View>
                <Button
                  mode="text"
                  onPress={() => router.replace(`/${otherRole}-forgot-password`)}
                  disabled={loading}
                >
                  {otherRole === 'coach' ? 'Coach? Reset a coach password' : 'Athlete? Reset an athlete password'}
                </Button>
              </>
            )}
          </View>

          <Text variant="bodySmall" style={[styles.footerText, { color: theme.colors.onSurfaceVariant }]}>
            © 2026 SmartLit. All Rights Reserved
          </Text>
        </ScrollView>
      </KeyboardAvoidingView>

      <Snackbar
        visible={!!message}
        onDismiss={() => setMessage(null)}
        duration={5000}
        action={{ label: 'OK', onPress: () => setMessage(null) }}
        style={{
          backgroundColor:
            message?.kind === 'info' ? theme.colors.inverseSurface : theme.colors.errorContainer,
        }}
      >
        <Text
          style={{
            color: message?.kind === 'info' ? theme.colors.inverseOnSurface : theme.colors.onErrorContainer,
          }}
        >
          {message?.text}
        </Text>
      </Snackbar>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  safeArea: { flex: 1 },
  flex: { flex: 1 },
  scrollContent: {
    flexGrow: 1,
    paddingHorizontal: 24,
    paddingTop: 32,
    paddingBottom: 24,
  },
  title: { fontWeight: '400', marginBottom: 4 },
  subtitle: { marginBottom: 20, lineHeight: 20 },
  input: { marginBottom: 16, backgroundColor: 'transparent' },
  inputOutline: { borderRadius: 12 },
  codeText: { fontSize: 20, letterSpacing: 6 },
  actionButton: { borderRadius: 24, marginTop: 4, marginBottom: 12 },
  backButton: { borderRadius: 24, marginBottom: 16 },
  buttonContent: { paddingVertical: 6 },
  buttonLabel: { fontSize: 16, fontWeight: '600', letterSpacing: 0.5 },
  infoCard: { borderRadius: 14, marginBottom: 20 },
  dividerRow: { flexDirection: 'row', alignItems: 'center', marginVertical: 16 },
  dividerLine: { flex: 1, height: 1 },
  dividerText: { marginHorizontal: 16 },
  footerText: { textAlign: 'center', lineHeight: 18, paddingTop: 16 },
});
