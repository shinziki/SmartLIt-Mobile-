import { useRouter } from 'expo-router';
import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { RefreshControl, ScrollView, StyleSheet, View } from 'react-native';
import { Button, Menu, Text, useTheme } from 'react-native-paper';
import { SafeAreaView } from 'react-native-safe-area-context';

import { Banner, EmptyState, M3Card, SCREEN_PADDING, ScreenHeader } from '@/components/ui/m3';
import {
  isDebugAdmin,
  listWatchRecordings,
  shareWatchRecording,
  shareWatchRecordingsZip,
  type WatchRecordingRow,
} from '@/lib/watchRecordingsExport';

const kb = (n: number) => (n >= 1024 * 1024 ? `${(n / 1024 / 1024).toFixed(1)} MB` : `${Math.max(1, Math.round(n / 1024))} KB`);
const when = (t: string) =>
  new Date(t).toLocaleString('en-US', { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });

/**
 * Developers only (tbl_debug_admins): raw sensor recordings testers sent in from debug
 * watch builds, by athlete and run, as on the web portal's "Watch recordings" page.
 * CSV is the exact file the watch wrote, checked against its SHA-256.
 */
export default function WatchRecordingsScreen() {
  const theme = useTheme();
  const router = useRouter();
  const [allowed, setAllowed] = useState<boolean | null>(null);
  const [rows, setRows] = useState<WatchRecordingRow[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [refreshing, setRefreshing] = useState(false);
  const [busy, setBusy] = useState<Record<string, boolean>>({});
  const [fileError, setFileError] = useState<Record<string, string | null>>({});
  const [athlete, setAthlete] = useState<string>('all');
  const [athleteMenu, setAthleteMenu] = useState(false);

  const load = useCallback(async () => {
    setError(null);
    try {
      const ok = await isDebugAdmin();
      setAllowed(ok);
      if (ok) setRows(await listWatchRecordings());
    } catch (e: any) {
      setError(e?.message || 'Could not load recordings.');
    }
  }, []);
  useEffect(() => {
    load();
  }, [load]);

  const athletes = useMemo(() => {
    const m = new Map<string, string>();
    for (const r of rows ?? []) if (!m.has(r.user_id)) m.set(r.user_id, r.athlete_name || r.user_id.slice(0, 8));
    return [...m];
  }, [rows]);

  // Athlete -> run -> files (in file-name order within a run)
  const groups = useMemo(() => {
    const g = new Map<string, { key: string; row: WatchRecordingRow; files: WatchRecordingRow[] }>();
    for (const r of rows ?? []) {
      if (athlete !== 'all' && r.user_id !== athlete) continue;
      const key = `${r.user_id}|${r.session_sid || 'none'}`;
      if (!g.has(key)) g.set(key, { key, row: r, files: [] });
      g.get(key)!.files.push(r);
    }
    for (const x of g.values()) x.files.sort((a, b) => a.file_name.localeCompare(b.file_name));
    return [...g.values()];
  }, [rows, athlete]);

  const runTask = async (key: string, task: () => Promise<void>) => {
    setBusy((b) => ({ ...b, [key]: true }));
    setFileError((f) => ({ ...f, [key]: null }));
    try {
      await task();
    } catch (e: any) {
      setFileError((f) => ({ ...f, [key]: e?.message || String(e) }));
    } finally {
      setBusy((b) => ({ ...b, [key]: false }));
    }
  };

  const athleteLabel = athlete === 'all' ? 'All athletes' : athletes.find(([id]) => id === athlete)?.[1] ?? 'Athlete';

  return (
    <SafeAreaView edges={['top']} style={[styles.safeArea, { backgroundColor: theme.colors.background }]}>
      <ScreenHeader
        title="Watch recordings"
        subtitle="Developer · test recordings from debug watches"
        onBack={router.canGoBack() ? () => router.back() : () => router.replace('/coach/profile' as any)}
      />
      <ScrollView
        contentContainerStyle={styles.content}
        refreshControl={
          <RefreshControl
            refreshing={refreshing}
            onRefresh={async () => {
              setRefreshing(true);
              await load();
              setRefreshing(false);
            }}
          />
        }
      >
        {error ? <Banner icon="cloud-alert-outline" tone="warn" text={`Could not load recordings: ${error}`} action={{ label: 'Retry', onPress: load }} /> : null}

        {allowed === false ? (
          <EmptyState icon="lock-outline" title="Developers only" body="This account isn't on the developer list (tbl_debug_admins)." />
        ) : (
          <>
            <Text variant="bodySmall" style={{ color: theme.colors.onSurfaceVariant }}>
              CSV is the exact file the watch wrote, checked against its SHA-256. Put it in Watch/diagnostics/ to replay it.
            </Text>

            {athletes.length > 1 ? (
              <Menu
                visible={athleteMenu}
                onDismiss={() => setAthleteMenu(false)}
                anchor={
                  <Button mode="outlined" icon="account-filter-outline" onPress={() => setAthleteMenu(true)} style={styles.filter}>
                    {athleteLabel}
                  </Button>
                }
              >
                <Menu.Item title="All athletes" leadingIcon={athlete === 'all' ? 'check' : undefined} onPress={() => { setAthlete('all'); setAthleteMenu(false); }} />
                {athletes.map(([id, name]) => (
                  <Menu.Item key={id} title={name} leadingIcon={athlete === id ? 'check' : undefined} onPress={() => { setAthlete(id); setAthleteMenu(false); }} />
                ))}
              </Menu>
            ) : null}

            {allowed && rows && groups.length === 0 ? (
              <EmptyState icon="watch-variant" title="No recordings sent in yet" />
            ) : null}
            {allowed === null || (allowed && !rows && !error) ? (
              <Text style={{ textAlign: 'center', color: theme.colors.onSurfaceVariant }}>Loading…</Text>
            ) : null}

            {groups.map((g) => (
              <M3Card key={g.key} variant="outlined" contentStyle={{ gap: 10 }}>
                <View>
                  <Text variant="titleSmall" style={{ color: theme.colors.onSurface, fontWeight: '700' }}>
                    {g.row.athlete_name || 'Athlete'} · {g.row.session_title || (g.row.session_sid ? 'Session' : 'Recorded before session tagging')}
                  </Text>
                  <Text variant="bodySmall" style={{ color: theme.colors.onSurfaceVariant }}>
                    Run {g.row.session_sid || '—'} · watch {g.row.watch_id} · sent {when(g.row.uploaded_at)}
                  </Text>
                </View>
                <Button
                  mode="contained-tonal"
                  icon="folder-zip-outline"
                  loading={busy[g.key]}
                  disabled={busy[g.key]}
                  onPress={() =>
                    runTask(g.key, () =>
                      shareWatchRecordingsZip(g.files, `${g.row.athlete_name || 'athlete'}_${g.row.session_sid || 'run'}.zip`)
                    )
                  }
                >
                  All CSVs (.zip)
                </Button>
                {fileError[g.key] ? <Text style={{ color: theme.colors.error }} variant="bodySmall">{fileError[g.key]}</Text> : null}

                {g.files.map((r) => {
                  const k = String(r.id);
                  return (
                    <View key={r.id} style={[styles.fileRow, { borderTopColor: theme.colors.outlineVariant }]}>
                      <View style={{ flex: 1, minWidth: 0 }}>
                        <Text variant="bodyMedium" style={{ color: theme.colors.onSurface, fontFamily: 'monospace' }} numberOfLines={1}>
                          {r.file_name}
                        </Text>
                        <Text variant="bodySmall" style={{ color: theme.colors.onSurfaceVariant }} numberOfLines={1}>
                          {kb(r.raw_bytes)} ({kb(r.gz_bytes)} gz) · {when(r.uploaded_at)} · {r.sha256.slice(0, 12)}…
                        </Text>
                        {fileError[k] ? <Text style={{ color: theme.colors.error }} variant="bodySmall">{fileError[k]}</Text> : null}
                      </View>
                      <Button compact mode="contained" loading={busy[k]} disabled={busy[k]} onPress={() => runTask(k, () => shareWatchRecording(r, true))}>
                        CSV
                      </Button>
                      <Button compact mode="text" disabled={busy[k]} onPress={() => runTask(k, () => shareWatchRecording(r, false))} accessibilityLabel="Compressed file as stored">
                        .gz
                      </Button>
                    </View>
                  );
                })}
              </M3Card>
            ))}
          </>
        )}
      </ScrollView>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  safeArea: { flex: 1 },
  content: { padding: SCREEN_PADDING, paddingBottom: 48, gap: 12 },
  filter: { alignSelf: 'flex-start', borderRadius: 20 },
  fileRow: { flexDirection: 'row', alignItems: 'center', gap: 4, paddingTop: 10, borderTopWidth: StyleSheet.hairlineWidth },
});
