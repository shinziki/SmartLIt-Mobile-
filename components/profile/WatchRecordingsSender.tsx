import { useEffect, useState } from 'react';
import { StyleSheet, View } from 'react-native';
import { Button, ProgressBar, Text, useTheme } from 'react-native-paper';

import { SendProgress, sendWatchRecordings, watchKeepsRecordings } from '@/lib/watchDiagnostics';

/**
 * "Send test recordings": shown only for a test (debug) build of the watch app, which keeps
 * raw motion recordings for the developers. Sends the finished ones in (lib/watchDiagnostics).
 */
export function WatchRecordingsSender({
  watchNodeId,
  athleteName,
}: {
  watchNodeId: string;
  athleteName?: string | null;
}) {
  const theme = useTheme();
  const [visible, setVisible] = useState(__DEV__);
  const [busy, setBusy] = useState(false);
  const [progress, setProgress] = useState<SendProgress | null>(null);
  const [result, setResult] = useState<{ ok: boolean; text: string } | null>(null);

  useEffect(() => {
    let cancelled = false;
    watchKeepsRecordings(watchNodeId).then((has) => {
      if (!cancelled && has) setVisible(true);
    });
    return () => {
      cancelled = true;
    };
  }, [watchNodeId]);

  if (!visible) return null;

  const send = async () => {
    setBusy(true);
    setResult(null);
    setProgress({ message: 'Starting…' });
    try {
      const r = await sendWatchRecordings({ watchNodeId, athleteName, onProgress: setProgress });
      setResult({
        ok: true,
        text:
          r.sent > 0
            ? `Sent ${r.sent} recording${r.sent === 1 ? '' : 's'}. Thank you!`
            : r.total > 0
              ? 'All recordings on the watch were already sent.'
              : 'The watch has no finished recordings yet.',
      });
    } catch (e: any) {
      setResult({ ok: false, text: e?.message || 'Could not send the recordings. Try again.' });
    } finally {
      setBusy(false);
      setProgress(null);
    }
  };

  return (
    <View style={styles.box}>
      <Text variant="titleSmall" style={{ color: theme.colors.onSurface, fontWeight: '700' }}>
        Test recordings
      </Text>
      <Text variant="bodySmall" style={{ color: theme.colors.onSurfaceVariant, marginTop: 2 }}>
        This watch has a test build that records your drills for the developers. After a session, keep
        the watch near the phone and send them in.
      </Text>
      {progress && (
        <View style={{ marginTop: 10 }}>
          <Text variant="bodySmall" style={{ color: theme.colors.onSurfaceVariant }}>
            {progress.message}
          </Text>
          <ProgressBar
            progress={progress.fraction ?? 0}
            indeterminate={progress.fraction == null}
            style={{ marginTop: 6 }}
          />
        </View>
      )}
      {result && (
        <Text
          variant="bodySmall"
          style={{ marginTop: 10, color: result.ok ? theme.colors.primary : theme.colors.error }}
        >
          {result.text}
        </Text>
      )}
      <Button mode="outlined" icon="upload" onPress={send} disabled={busy} loading={busy} style={styles.button}>
        Send test recordings
      </Button>
    </View>
  );
}

const styles = StyleSheet.create({
  box: { marginTop: 16 },
  button: { marginTop: 10, alignSelf: 'flex-start' },
});
