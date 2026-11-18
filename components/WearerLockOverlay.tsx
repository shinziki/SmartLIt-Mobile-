import React, { useEffect, useRef, useState } from 'react';
import { StyleSheet, Vibration, View } from 'react-native';
import { Button, Icon, Surface, Text, useTheme } from 'react-native-paper';

import { formatCountdown } from '@/lib/sessionService';
import { useNow } from '@/lib/useNow';
import { GuardState, VERIFY_REASON_LABEL, wearerGuard } from '@/lib/wearerVerification';

/**
 * Covers the live-tracking screen while the athlete has to prove it's them:
 *   lock   the watch was taken off: it isn't counting until they verify (2 min)
 *   check  identity check: confirm within 60 s, the watch keeps counting
 *   supervised  taken off again: only the coach can confirm (in the coach's app)
 * Verifying = hold this phone next to the watch + face check against the profile picture. A check that isn't
 * answered in time is flagged for the coach to review.
 */
export default function WearerLockOverlay({ hidden }: { hidden?: boolean }) {
  const theme = useTheme();
  const [guard, setGuard] = useState<GuardState>({ mode: null, deadline: null, why: null, missed: false });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const active = guard.mode !== null;
  const now = useNow(1000, active && !guard.missed);
  const buzzedFor = useRef<string | null>(null);
  const buzzKey = `${guard.mode}|${guard.deadline}|${guard.supervision ?? ''}`;

  useEffect(() => wearerGuard.subscribe(setGuard), []);

  // Buzz the phone once per lock / check so the athlete notices
  useEffect(() => {
    if (active && !guard.missed && buzzKey !== buzzedFor.current) {
      buzzedFor.current = buzzKey;
      setError(null);
      Vibration.vibrate([0, 400, 200, 400]);
    }
  }, [active, guard.missed, buzzKey]);

  if (!active || hidden) return null;

  if (guard.mode === 'supervised') {
    const rejected = guard.supervision === 'rejected';
    return (
      <View style={styles.overlay}>
        <Surface style={[styles.card, { backgroundColor: theme.colors.surface }]} elevation={5}>
          <View style={styles.iconWrap}>
            <Icon source={rejected ? 'account-cancel' : 'account-eye'} size={34} color={rejected ? '#DC2626' : '#B45309'} />
          </View>
          <Text variant="titleLarge" style={styles.title}>
            {rejected ? 'Coach did not confirm' : 'Coach must confirm'}
          </Text>
          <Text variant="bodyMedium" style={[styles.body, { color: theme.colors.onSurfaceVariant }]}>
            {rejected
              ? 'Your coach said someone else was wearing your watch. Nothing more is counted; this session is marked for review. Talk to your coach.'
              : 'Your watch was taken off again, so you are now under supervision. Wear your watch and go to your coach: they confirm it’s you in their app. Your watch isn’t counting until then.'}
          </Text>
          {!rejected && (
            <View style={[styles.notice, { backgroundColor: '#FEF3C7', flexDirection: 'row', gap: 8, justifyContent: 'center' }]}>
              <Icon source="timer-sand" size={18} color="#92400E" />
              <Text style={{ color: '#92400E', fontWeight: '700' }}>Waiting for your coach…</Text>
            </View>
          )}
          <Text variant="bodySmall" style={[styles.body, { color: theme.colors.onSurfaceVariant, marginTop: 10 }]}>
            Your coach needs internet to see this, and so does this phone to get the answer.
          </Text>
        </Surface>
      </View>
    );
  }

  const isLock = guard.mode === 'lock';
  const expired = guard.missed || (guard.deadline !== null && now.getTime() >= guard.deadline);
  const onVerify = async () => {
    setBusy(true);
    setError(null);
    const res = await wearerGuard.verifyNow();
    setBusy(false);
    if (!res.ok) setError(res.message);
  };

  return (
    <View style={styles.overlay}>
      <Surface style={[styles.card, { backgroundColor: theme.colors.surface }]} elevation={5}>
        <View style={styles.iconWrap}>
          <Icon source={isLock ? 'lock-alert' : 'shield-account'} size={34} color={isLock ? '#DC2626' : '#1D4ED8'} />
        </View>
        <Text variant="titleLarge" style={styles.title}>
          {isLock ? 'Watch was taken off' : 'Identity check'}
        </Text>
        <Text variant="bodyMedium" style={[styles.body, { color: theme.colors.onSurfaceVariant }]}>
          {isLock
            ? 'Your watch stopped counting. Wear it on your wrist, hold this phone right next to it, and do a face check.'
            : 'Hold this phone right next to your watch and do a face check. Your watch keeps counting.'}
        </Text>

        {expired ? (
          <View style={[styles.notice, { backgroundColor: '#FEE2E2' }]}>
            <Text style={{ color: '#991B1B', fontWeight: '700', textAlign: 'center' }}>
              Not confirmed in time — your coach will review this session (
              {VERIFY_REASON_LABEL[guard.why ?? 'timeout']}).
              {isLock ? ' Verify now to start counting again.' : ''}
            </Text>
          </View>
        ) : (
          guard.deadline !== null && (
            <Text variant="displaySmall" style={[styles.countdown, { color: isLock ? '#DC2626' : '#1D4ED8' }]}>
              {formatCountdown(new Date(guard.deadline), now)}
            </Text>
          )
        )}

        {error && <Text style={styles.error}>{error}</Text>}

        <Button
          mode="contained"
          icon="face-recognition"
          onPress={onVerify}
          loading={busy}
          disabled={busy}
          style={{ marginTop: 12 }}
          contentStyle={{ height: 50 }}
        >
          {isLock || !expired ? 'Verify it’s me' : 'Verify anyway'}
        </Button>
        {!isLock && expired && (
          <Button mode="text" onPress={() => wearerGuard.dismissMissed()} style={{ marginTop: 4 }}>
            Close
          </Button>
        )}
      </Surface>
    </View>
  );
}

const styles = StyleSheet.create({
  overlay: {
    ...StyleSheet.absoluteFillObject,
    backgroundColor: 'rgba(0,0,0,0.6)',
    justifyContent: 'center',
    padding: 16,
    zIndex: 50,
  },
  card: { borderRadius: 20, padding: 20 },
  iconWrap: { alignItems: 'center', marginBottom: 8 },
  title: { fontWeight: '800', textAlign: 'center' },
  body: { textAlign: 'center', marginTop: 6 },
  countdown: { fontWeight: '800', textAlign: 'center', marginVertical: 14 },
  notice: { borderRadius: 12, padding: 10, marginTop: 14 },
  error: { color: '#DC2626', textAlign: 'center', marginTop: 10, fontWeight: '600' },
});
