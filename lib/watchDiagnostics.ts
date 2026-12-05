/**
 * Test recordings from a DEBUG build of the watch app, sent in from the field.
 *
 * A debug watch build records raw motion data of jump / plyo / strength drills
 * (Watch: DiagnosticRecorder) and offers it on an extra Bluetooth characteristic
 * (Watch: DiagnosticExport). Release watch builds don't have that characteristic, so none
 * of this shows or does anything with them.
 *
 * Once the session is over (the watch refuses while one runs) the athlete / tester taps
 * "Send test recordings" (Profile -> Smartwatch). The phone lists the watch's finished
 * recordings, fetches each one not sent before (gzip-compressed by the watch, never
 * changed), and uploads it as the signed-in user to the private `watch-diagnostics`
 * bucket, with a row in tbl_watch_diagnostics (supabase_watch_diagnostics.sql).
 * Developers download them from the web portal ("Watch recordings").
 */
import AsyncStorage from '@react-native-async-storage/async-storage';
import { Platform } from 'react-native';
import { ConnectionPriority, Device } from 'react-native-ble-plx';

import { BLE_SERVICE_UUID, DIAG_CHAR_UUID } from '@/constants/ble';
import { connectToWatch, getBleManager, reconnectWatchFresh, utf8ToBase64 } from '@/lib/ble-manager';
import { supabase } from '@/lib/supabase';
import { base64ToBytes, DiagLink, fetchRecording, listRecordings } from '@/lib/watchDiagnosticsProtocol';

export { WatchBusyError } from '@/lib/watchDiagnosticsProtocol';
export type { WatchRecording } from '@/lib/watchDiagnosticsProtocol';

const BUCKET = 'watch-diagnostics';
const CAPABLE_KEY = '@smartathlete_watch_diag_v1:';

// ─── Over Bluetooth ───────────────────────────────────────────

function bleLink(device: Device): DiagLink {
  return {
    write: async (command) => {
      await device.writeCharacteristicWithResponseForService(BLE_SERVICE_UUID, DIAG_CHAR_UUID, utf8ToBase64(command));
    },
    read: async () => {
      const c = await device.readCharacteristicForService(BLE_SERVICE_UUID, DIAG_CHAR_UUID);
      return base64ToBytes(c.value ?? '');
    },
  };
}

async function hasDiagCharacteristic(device: Device): Promise<boolean> {
  try {
    const chars = await device.characteristicsForService(BLE_SERVICE_UUID);
    return chars.some((c) => c.uuid.toLowerCase() === DIAG_CHAR_UUID.toLowerCase());
  } catch {
    return false;
  }
}

/** Folder-safe form of the watch's id (its address can contain ':'). */
export function watchKey(watchNodeId: string): string {
  return watchNodeId.replace(/[^A-Za-z0-9-]/g, '-').slice(0, 64) || 'watch';
}

/**
 * Whether this watch has a debug build that keeps test recordings, as last seen. Checks
 * the open connection, if there is one, without any Bluetooth traffic.
 */
export async function watchKeepsRecordings(watchNodeId: string): Promise<boolean> {
  try {
    const manager = getBleManager();
    if (await manager.isDeviceConnected(watchNodeId).catch(() => false)) {
      const [device] = await manager.devices([watchNodeId]).catch(() => [] as Device[]);
      if (device) {
        const has = await hasDiagCharacteristic(device);
        await AsyncStorage.setItem(CAPABLE_KEY + watchNodeId, has ? '1' : '0').catch(() => undefined);
        return has;
      }
    }
  } catch {}
  return (await AsyncStorage.getItem(CAPABLE_KEY + watchNodeId).catch(() => null)) === '1';
}

export type SendProgress = { message: string; fraction?: number };

export type SendResult = { sent: number; alreadySent: number; total: number };

/**
 * Fetches the watch's finished recordings not sent before and uploads them. Runs only when
 * the athlete asks; the watch itself refuses while a session runs.
 */
export async function sendWatchRecordings(opts: {
  watchNodeId: string;
  athleteName?: string | null;
  onProgress?: (p: SendProgress) => void;
}): Promise<SendResult> {
  const { watchNodeId, athleteName, onProgress } = opts;
  const { data: auth } = await supabase.auth.getSession();
  const uid = auth.session?.user?.id;
  if (!uid) throw new Error('Sign in again to send recordings.');

  onProgress?.({ message: 'Connecting to the watch…' });
  let device = await connectToWatch(watchNodeId, (m) => onProgress?.({ message: m }));
  if (!(await hasDiagCharacteristic(device))) {
    // Android may still have the watch's older list of characteristics: read it afresh
    device = await reconnectWatchFresh(watchNodeId, (m) => onProgress?.({ message: m }));
  }
  const has = await hasDiagCharacteristic(device);
  await AsyncStorage.setItem(CAPABLE_KEY + watchNodeId, has ? '1' : '0').catch(() => undefined);
  if (!has) throw new Error('This watch app doesn’t keep test recordings (only test builds do).');

  if (Platform.OS === 'android') {
    await getBleManager()
      .requestConnectionPriorityForDevice(device.id, ConnectionPriority.High)
      .catch(() => undefined);
  }
  const link = bleLink(device);

  try {
    onProgress?.({ message: 'Asking the watch for its recordings…' });
    const files = await listRecordings(link);
    const key = watchKey(watchNodeId);

    const { data: rows, error: rowsErr } = await supabase
      .from('tbl_watch_diagnostics')
      .select('file_name')
      .eq('user_id', uid)
      .eq('watch_id', key);
    if (rowsErr) throw new Error(`Could not check what was sent before: ${rowsErr.message}`);
    const done = new Set((rows ?? []).map((r: { file_name: string }) => r.file_name));
    const todo = files.filter((f) => !done.has(f.name));
    const totalBytes = todo.reduce((n, f) => n + f.size, 0) || 1;
    let bytesBefore = 0;
    let sent = 0;

    for (const [i, f] of todo.entries()) {
      const label = `Recording ${i + 1} of ${todo.length}`;
      const file = await fetchRecording(link, f.name, (c, n) =>
        onProgress?.({
          message: `${label}: from the watch…`,
          fraction: (bytesBefore + (f.size * c) / Math.max(1, n)) / totalBytes,
        })
      );
      onProgress?.({ message: `${label}: uploading…`, fraction: (bytesBefore + f.size) / totalBytes });
      const path = `${uid}/${key}/${f.name}.gz`;
      const { error: upErr } = await supabase.storage
        .from(BUCKET)
        .upload(path, file.gz.buffer.slice(file.gz.byteOffset, file.gz.byteOffset + file.gz.byteLength) as ArrayBuffer, { contentType: 'application/gzip', upsert: false });
      // Already there from an earlier try whose row didn't get written: just add the row
      const exists = upErr && /exist|duplicate|409/i.test(`${upErr.message} ${(upErr as any).statusCode ?? ''}`);
      if (upErr && !exists) throw new Error(`Upload failed: ${upErr.message}`);
      const { error: rowErr } = await supabase.from('tbl_watch_diagnostics').insert({
        user_id: uid,
        athlete_name: athleteName || null,
        watch_id: key,
        file_name: f.name,
        session_sid: f.sid,
        session_title: f.title,
        raw_bytes: file.size,
        gz_bytes: file.gz.length,
        sha256: file.sha256,
        storage_path: path,
      });
      if (rowErr && rowErr.code !== '23505') throw new Error(`Upload failed: ${rowErr.message}`);
      bytesBefore += f.size;
      sent++;
    }
    return { sent, alreadySent: files.length - todo.length, total: files.length };
  } finally {
    if (Platform.OS === 'android') {
      await getBleManager()
        .requestConnectionPriorityForDevice(device.id, ConnectionPriority.Balanced)
        .catch(() => undefined);
    }
  }
}
