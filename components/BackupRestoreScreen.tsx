import { useRouter } from 'expo-router';
import React, { useState } from 'react';
import { Alert, ScrollView, StyleSheet, View } from 'react-native';
import { Button, Icon, Text, useTheme } from 'react-native-paper';
import { SafeAreaView } from 'react-native-safe-area-context';

import { Banner, M3Card, SCREEN_PADDING, ScreenHeader } from '@/components/ui/m3';
import {
  backupLabel,
  createAndShareBackup,
  pickBackupFile,
  restoreBackup,
  type BackupFile,
  type BackupScope,
  type RestoreResult,
} from '@/lib/backup';

const when = (iso?: string) =>
  iso ? new Date(iso).toLocaleString('en-US', { dateStyle: 'medium', timeStyle: 'short' }) : '—';

const COPY: Record<BackupScope, { backupBody: string; restoreBody: string; back: string }> = {
  coach: {
    backupBody:
      'Saves all your teams to a file: athletes, sessions, attendance, session results and the injuries athletes share with you. Passwords are never included.',
    restoreBody:
      'Puts back records that were deleted since the backup was made. Nothing that is there now is changed or removed. Only your own backups can be restored.',
    back: '/coach/profile',
  },
  athlete: {
    backupBody:
      'Saves your account details, session results, attendance and injury history to a file. Your password is never included.',
    restoreBody:
      'Puts back your records that were deleted since the backup was made. Nothing that is there now is changed or removed. Only your own backups can be restored.',
    back: '/athlete/profile',
  },
};

/**
 * Backup & restore for a coach (their teams) or an athlete (their own data). Same files
 * and rules as the web portal's "Backup & restore" page (supabase_backup.sql).
 */
export default function BackupRestoreScreen({ scope }: { scope: BackupScope }) {
  const theme = useTheme();
  const router = useRouter();
  const copy = COPY[scope];
  const [busy, setBusy] = useState<'backup' | 'pick' | 'restore' | null>(null);
  const [lastBackup, setLastBackup] = useState<BackupFile | null>(null);
  const [pending, setPending] = useState<{ name: string; backup: BackupFile } | null>(null);
  const [result, setResult] = useState<RestoreResult | null>(null);
  const [error, setError] = useState<string | null>(null);

  const makeBackup = async () => {
    setBusy('backup');
    setError(null);
    setResult(null);
    try {
      setLastBackup(await createAndShareBackup(scope));
    } catch (e: any) {
      setError(`Could not make the backup: ${e?.message || e}`);
    } finally {
      setBusy(null);
    }
  };

  const pick = async () => {
    setBusy('pick');
    setError(null);
    setResult(null);
    try {
      const file = await pickBackupFile(scope);
      if (file) setPending(file);
    } catch (e: any) {
      setError(e?.message || 'Could not open the file.');
    } finally {
      setBusy(null);
    }
  };

  const restore = async () => {
    if (!pending) return;
    setBusy('restore');
    setError(null);
    try {
      const r = await restoreBackup(pending.backup);
      setResult(r);
      setPending(null);
      const total = Object.values(r.added ?? {}).reduce((s, n) => s + n, 0);
      Alert.alert(
        total ? 'Backup restored' : 'Nothing was missing',
        total
          ? `${total} missing record${total === 1 ? ' was' : 's were'} put back.`
          : 'Everything in this backup is already there.'
      );
    } catch (e: any) {
      setError(`Could not restore: ${e?.message || e}`);
    } finally {
      setBusy(null);
    }
  };

  const countLines = (counts: Record<string, number>) =>
    Object.entries(counts).map(([k, n]) => `${backupLabel(k, scope)}: ${n}`);

  return (
    <SafeAreaView edges={['top']} style={[styles.safeArea, { backgroundColor: theme.colors.background }]}>
      <ScreenHeader
        title="Backup & restore"
        subtitle={scope === 'coach' ? 'Your teams’ data' : 'Your own data'}
        onBack={router.canGoBack() ? () => router.back() : () => router.replace(copy.back as any)}
      />
      <ScrollView contentContainerStyle={styles.content}>
        {error ? <Banner icon="alert-circle-outline" tone="bad" text={error} /> : null}

        {/* ─── Back up ─── */}
        <M3Card variant="outlined" contentStyle={styles.cardBody}>
          <View style={styles.cardTitle}>
            <Icon source="cloud-download-outline" size={24} color={theme.colors.primary} />
            <Text variant="titleMedium" style={{ fontWeight: '700', color: theme.colors.onSurface }}>
              Back up
            </Text>
          </View>
          <Text variant="bodyMedium" style={{ color: theme.colors.onSurfaceVariant }}>
            {copy.backupBody}
          </Text>
          <Button
            mode="contained"
            icon="download-outline"
            onPress={makeBackup}
            loading={busy === 'backup'}
            disabled={busy !== null}
            style={styles.button}
          >
            Make backup
          </Button>
          <Text variant="bodySmall" style={{ color: theme.colors.onSurfaceVariant }}>
            Save the file to Files or Drive, or send it to yourself. Keep it private: it holds personal data.
          </Text>
          {lastBackup ? (
            <Text variant="bodySmall" style={{ color: theme.colors.onSurface }}>
              Backup made {when(lastBackup.created_at)}: {countLines(lastBackup.counts).join(' · ')}
            </Text>
          ) : null}
        </M3Card>

        {/* ─── Restore ─── */}
        <M3Card variant="outlined" contentStyle={styles.cardBody}>
          <View style={styles.cardTitle}>
            <Icon source="backup-restore" size={24} color={theme.colors.primary} />
            <Text variant="titleMedium" style={{ fontWeight: '700', color: theme.colors.onSurface }}>
              Restore
            </Text>
          </View>
          <Text variant="bodyMedium" style={{ color: theme.colors.onSurfaceVariant }}>
            {copy.restoreBody}
          </Text>
          <Button
            mode="outlined"
            icon="folder-open-outline"
            onPress={pick}
            loading={busy === 'pick'}
            disabled={busy !== null}
            style={styles.button}
          >
            Choose backup file
          </Button>

          {pending ? (
            <View style={[styles.pending, { borderColor: theme.colors.outlineVariant }]}>
              <Text variant="titleSmall" style={{ color: theme.colors.onSurface, fontWeight: '700' }} numberOfLines={1}>
                {pending.name}
              </Text>
              <Text variant="bodySmall" style={{ color: theme.colors.onSurfaceVariant }}>
                Made {when(pending.backup.created_at)}
              </Text>
              {countLines(pending.backup.counts ?? {}).map((l) => (
                <Text key={l} variant="bodySmall" style={{ color: theme.colors.onSurface }}>
                  • {l}
                </Text>
              ))}
              <Button
                mode="contained"
                onPress={restore}
                loading={busy === 'restore'}
                disabled={busy !== null}
                style={styles.button}
              >
                Restore missing records
              </Button>
              <Button mode="text" onPress={() => setPending(null)} disabled={busy !== null}>
                Cancel
              </Button>
            </View>
          ) : null}

          {result ? (
            <View style={[styles.pending, { borderColor: theme.colors.outlineVariant }]}>
              <View style={styles.resultRow}>
                <Text variant="labelMedium" style={[styles.resultName, { color: theme.colors.onSurfaceVariant }]}>
                  Records
                </Text>
                <Text variant="labelMedium" style={[styles.resultNum, { color: theme.colors.onSurfaceVariant }]}>
                  In backup
                </Text>
                <Text variant="labelMedium" style={[styles.resultNum, { color: theme.colors.onSurfaceVariant }]}>
                  Restored
                </Text>
              </View>
              {Object.keys(result.in_backup ?? {}).map((k) => (
                <View key={k} style={styles.resultRow}>
                  <Text variant="bodyMedium" style={[styles.resultName, { color: theme.colors.onSurface }]}>
                    {backupLabel(k, scope)}
                  </Text>
                  <Text variant="bodyMedium" style={[styles.resultNum, { color: theme.colors.onSurface }]}>
                    {result.in_backup[k]}
                  </Text>
                  <Text variant="bodyMedium" style={[styles.resultNum, { color: theme.colors.onSurface, fontWeight: '700' }]}>
                    {result.added?.[k] ?? 0}
                  </Text>
                </View>
              ))}
            </View>
          ) : null}
        </M3Card>
      </ScrollView>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  safeArea: { flex: 1 },
  content: { padding: SCREEN_PADDING, paddingBottom: 48, gap: 12 },
  cardBody: { gap: 10 },
  cardTitle: { flexDirection: 'row', alignItems: 'center', gap: 10 },
  button: { borderRadius: 24, alignSelf: 'stretch' },
  pending: { borderWidth: 1, borderRadius: 12, padding: 12, gap: 4 },
  resultRow: { flexDirection: 'row', alignItems: 'center', paddingVertical: 2 },
  resultName: { flex: 1 },
  resultNum: { width: 76, textAlign: 'right' },
});
