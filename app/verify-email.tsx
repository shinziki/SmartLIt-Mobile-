import { saveSignedInRole } from '@/lib/authRole';
import { saveCoachLogin } from '@/lib/coachSession';
import { maskEmail } from '@/lib/privacy';
import { coachEntryRoute } from '@/lib/privacyConsent';
import {
  clearPendingSignup,
  CODE_LENGTH,
  finishRegistration,
  friendlyAuthError,
  getPendingSignup,
  isBadCode,
  RESEND_COOLDOWN_S,
  roleOfUser,
  type SignupRole,
} from '@/lib/signupVerification';
import { supabase } from '@/lib/supabase';
import { useRouter } from 'expo-router';
import { useEffect, useRef, useState } from 'react';
import { Alert, KeyboardAvoidingView, Platform, ScrollView, StyleSheet, View } from 'react-native';
import { Avatar, Button, HelperText, IconButton, Snackbar, Text, TextInput, useTheme } from 'react-native-paper';
import { SafeAreaView } from 'react-native-safe-area-context';

/**
 * "Verify your email": the 6-digit code Supabase emails at sign-up (Confirm signup
 * template with {{ .Token }}). Reached from Create Account, and from Sign in when the
 * account's email isn't confirmed yet. The account is only saved and usable once the
 * code is right (verifyOtp type "signup"); see lib/signupVerification.ts.
 */
export default function VerifyEmailScreen() {
  const theme = useTheme();
  const router = useRouter();
  // Read once: the sign-up waiting for its code (kept in memory, never in the route)
  const [pending] = useState(getPendingSignup);

  const [code, setCode] = useState('');
  const [codeError, setCodeError] = useState('');
  const [loading, setLoading] = useState(false);
  const [resending, setResending] = useState(false);
  // Sign-up has just sent a code: the next one can be asked for after the cooldown
  const [cooldown, setCooldown] = useState(pending?.from === 'register' ? RESEND_COOLDOWN_S : 0);
  const [message, setMessage] = useState<{ text: string; kind: 'error' | 'info' } | null>(null);
  // The code was right but saving the account failed (e.g. no connection): Verify then
  // only retries the save, since a code works once
  const verifiedRole = useRef<SignupRole | null>(null);

  useEffect(() => {
    if (cooldown <= 0) return;
    const t = setTimeout(() => setCooldown((s) => s - 1), 1000);
    return () => clearTimeout(t);
  }, [cooldown]);

  // Coming from Sign in, no code has been sent yet for this attempt: send one now
  useEffect(() => {
    if (pending?.from === 'sign-in') handleResend(true);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const role: SignupRole = pending?.role ?? 'athlete';
  const signInRoute = role === 'athlete' ? '/athlete-sign-in' : '/coach-sign-in';

  /** `auto`: sent on opening from Sign in; a code sent under a minute ago is still good then. */
  const handleResend = async (auto = false) => {
    if (!pending || cooldown > 0 || resending) return;
    setResending(true);
    setMessage(null);
    try {
      const { error } = await supabase.auth.resend({ type: 'signup', email: pending.email });
      if (error) {
        const tooSoon = /after \d+ seconds|rate limit/i.test(error.message);
        if (tooSoon) setCooldown(RESEND_COOLDOWN_S);
        setMessage(
          auto && tooSoon
            ? { text: `Enter the code we already sent to ${maskEmail(pending.email)}.`, kind: 'info' }
            : { text: friendlyAuthError(error.message), kind: 'error' }
        );
        return;
      }
      setCooldown(RESEND_COOLDOWN_S);
      setCode('');
      setCodeError('');
      setMessage({ text: `A new code was sent to ${maskEmail(pending.email)}.`, kind: 'info' });
    } catch (err: any) {
      setMessage({ text: friendlyAuthError(err?.message ?? 'Could not send the code.'), kind: 'error' });
    } finally {
      setResending(false);
    }
  };

  const handleVerify = async () => {
    if (!pending) return;
    if (!verifiedRole.current && code.length !== CODE_LENGTH) {
      setCodeError(`Enter the ${CODE_LENGTH}-digit code from the email.`);
      return;
    }
    setLoading(true);
    setCodeError('');
    setMessage(null);
    try {
      if (!verifiedRole.current) {
        const { data, error } = await supabase.auth.verifyOtp({
          email: pending.email,
          token: code,
          type: 'signup',
        });
        if (error || !data.session) {
          if (isBadCode(error)) {
            setCodeError('That code is wrong or has expired. Check the email, or tap Resend code for a new one.');
          } else {
            setMessage({
              text: friendlyAuthError(error?.message ?? 'Could not check the code. Please try again.'),
              kind: 'error',
            });
          }
          return;
        }
        // The role saved on the account at sign-up wins (e.g. a coach who used the athlete sign-in)
        verifiedRole.current = roleOfUser(data.session.user) ?? pending.role;
      }

      const accountRole = verifiedRole.current;
      const finished = await finishRegistration(accountRole, pending.email, pending.password, pending);
      if (!finished.ok) {
        setMessage({ text: `Your email is verified, but your account couldn't be saved: ${finished.message} Tap Verify to try again.`, kind: 'error' });
        return;
      }
      clearPendingSignup();

      if (pending.from === 'register') {
        // The same messages and next step as before email verification existed
        const accountSignIn = accountRole === 'athlete' ? '/athlete-sign-in' : '/coach-sign-in';
        Alert.alert(
          accountRole === 'athlete' ? 'Registration Successful' : 'Account created',
          accountRole === 'athlete'
            ? ['Your email is verified and you have been registered as an athlete!', finished.teamLine, 'You can now sign in.']
                .filter(Boolean)
                .join(' ')
            : 'Your email is verified and your coach account is ready. You can now sign in.',
          [{ text: 'OK', onPress: () => router.replace(accountSignIn) }]
        );
        return;
      }

      // From Sign in: carry on as a normal sign-in would
      if (accountRole === 'coach') {
        await saveCoachLogin(pending.email);
        await saveSignedInRole('coach');
        router.replace((await coachEntryRoute()) as any);
      } else {
        await saveSignedInRole('athlete');
        router.replace('/athlete/device-check');
      }
    } catch (err: any) {
      setMessage({ text: friendlyAuthError(err?.message ?? 'Could not check the code.'), kind: 'error' });
    } finally {
      setLoading(false);
    }
  };

  // Wrong email: back to the form (still filled in) to fix it, or to Sign in
  const changeEmail = () => {
    clearPendingSignup();
    if (pending?.from === 'register' && router.canGoBack()) router.back();
    else router.replace(pending?.from === 'register' ? (role === 'athlete' ? '/athlete-register' : '/coach-register') : signInRoute);
  };

  return (
    <SafeAreaView style={[styles.safeArea, { backgroundColor: theme.colors.background }]}>
      <KeyboardAvoidingView behavior={Platform.OS === 'ios' ? 'padding' : 'height'} style={styles.flex}>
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
            icon="email-check-outline"
            style={{ backgroundColor: theme.colors.primaryContainer, marginBottom: 24 }}
            color={theme.colors.onPrimaryContainer}
          />

          <View style={styles.flex}>
            <Text variant="headlineSmall" style={[styles.title, { color: theme.colors.onBackground }]}>
              Verify your email
            </Text>

            {!pending ? (
              <>
                <Text variant="bodyMedium" style={[styles.subtitle, { color: theme.colors.onSurfaceVariant }]}>
                  This page was closed before your code was entered. Sign in with your school email and
                  password, and we’ll send you a new code.
                </Text>
                <Button
                  mode="contained"
                  onPress={() => router.replace('/athlete-sign-in')}
                  style={styles.actionButton}
                  contentStyle={styles.buttonContent}
                  labelStyle={styles.buttonLabel}
                >
                  Athlete sign in
                </Button>
                <Button
                  mode="outlined"
                  onPress={() => router.replace('/coach-sign-in')}
                  style={styles.backButton}
                  contentStyle={styles.buttonContent}
                >
                  Coach sign in
                </Button>
              </>
            ) : (
              <>
                <Text variant="bodyMedium" style={[styles.subtitle, { color: theme.colors.onSurfaceVariant }]}>
                  {pending.from === 'sign-in' ? 'Your email address isn’t verified yet. ' : ''}
                  We sent a {CODE_LENGTH}-digit code to{' '}
                  <Text style={{ fontWeight: '700', color: theme.colors.onBackground }}>
                    {maskEmail(pending.email)}
                  </Text>
                  . Enter it below to finish creating your account. Check your spam folder if it isn’t in
                  your inbox.
                </Text>
                <TextInput
                  mode="outlined"
                  label="Verification code"
                  placeholder="123456"
                  value={code}
                  onChangeText={(t) => {
                    setCode(t.replace(/[^0-9]/g, '').slice(0, CODE_LENGTH));
                    setCodeError('');
                  }}
                  keyboardType="number-pad"
                  autoComplete="one-time-code"
                  textContentType="oneTimeCode"
                  maxLength={CODE_LENGTH}
                  left={<TextInput.Icon icon="shield-key-outline" />}
                  style={styles.input}
                  outlineStyle={styles.inputOutline}
                  contentStyle={styles.codeText}
                  error={!!codeError}
                  disabled={loading}
                  onSubmitEditing={handleVerify}
                  returnKeyType="done"
                  autoFocus
                />
                <HelperText type="error" visible={!!codeError} style={styles.helper}>
                  {codeError}
                </HelperText>
                <Button
                  mode="contained"
                  onPress={handleVerify}
                  style={styles.actionButton}
                  contentStyle={styles.buttonContent}
                  labelStyle={styles.buttonLabel}
                  loading={loading}
                  disabled={loading || (!verifiedRole.current && code.length !== CODE_LENGTH)}
                >
                  Verify
                </Button>
                <Button
                  mode="text"
                  onPress={() => handleResend()}
                  loading={resending}
                  disabled={loading || resending || cooldown > 0}
                >
                  {cooldown > 0 ? `Resend code in ${cooldown}s` : 'Resend code'}
                </Button>
                <Button mode="text" onPress={changeEmail} disabled={loading}>
                  {pending.from === 'register' ? 'Wrong email? Change it' : 'Use a different account'}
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
          backgroundColor: message?.kind === 'info' ? theme.colors.inverseSurface : theme.colors.errorContainer,
        }}
      >
        <Text
          style={{ color: message?.kind === 'info' ? theme.colors.inverseOnSurface : theme.colors.onErrorContainer }}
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
  input: { backgroundColor: 'transparent' },
  inputOutline: { borderRadius: 12 },
  codeText: { fontSize: 20, letterSpacing: 6 },
  helper: { marginBottom: 8 },
  actionButton: { borderRadius: 24, marginTop: 4, marginBottom: 12 },
  backButton: { borderRadius: 24, marginBottom: 16 },
  buttonContent: { paddingVertical: 6 },
  buttonLabel: { fontSize: 16, fontWeight: '600', letterSpacing: 0.5 },
  footerText: { textAlign: 'center', lineHeight: 18, paddingTop: 16 },
});
