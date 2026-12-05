import { File, Paths } from 'expo-file-system';
import * as Sharing from 'expo-sharing';
import { gunzipSync, zipSync } from 'fflate';
import { Alert } from 'react-native';

import { sha256HexOfBytes } from './privacy';
import { supabase } from './supabase';

/**
 * Developers only: the test recordings sent in from debug watch builds
 * (lib/watchDiagnostics.ts, supabase_watch_diagnostics.sql), downloaded on the phone the
 * same way as on the web portal's "Watch recordings" page (Web/src/coach/WatchRecordings.jsx):
 * the exact CSV the watch wrote (checked against the watch's SHA-256), or the stored .gz.
 */

export const WATCH_DIAG_BUCKET = 'watch-diagnostics';

export interface WatchRecordingRow {
  id: number;
  user_id: string;
  athlete_name: string | null;
  watch_id: string;
  file_name: string;
  session_sid: string | null;
  session_title: string | null;
  raw_bytes: number;
  gz_bytes: number;
  sha256: string;
  storage_path: string;
  uploaded_at: string;
}

/** Whether the signed-in user may see test recordings (tbl_debug_admins). */
export async function isDebugAdmin(): Promise<boolean> {
  const { data, error } = await supabase.rpc('sa_is_debug_admin');
  return !error && data === true;
}

export async function listWatchRecordings(): Promise<WatchRecordingRow[]> {
  const { data, error } = await supabase
    .from('tbl_watch_diagnostics')
    .select('id, user_id, athlete_name, watch_id, file_name, session_sid, session_title, raw_bytes, gz_bytes, sha256, storage_path, uploaded_at')
    .order('uploaded_at', { ascending: false })
    .limit(1000);
  if (error) throw error;
  return (data ?? []) as WatchRecordingRow[];
}

/** The stored .csv.gz, as bytes (through a short-lived signed link: the bucket is private). */
async function downloadGz(r: WatchRecordingRow): Promise<Uint8Array> {
  const { data, error } = await supabase.storage.from(WATCH_DIAG_BUCKET).createSignedUrl(r.storage_path, 300);
  if (error || !data?.signedUrl) throw error ?? new Error('Could not get a download link.');
  const tmp = new File(Paths.cache, `dl_${r.id}_${Date.now()}.gz`);
  try {
    const file = await File.downloadFileAsync(data.signedUrl, tmp);
    return await file.bytes();
  } finally {
    if (tmp.exists) tmp.delete();
  }
}

/** The CSV inside the .gz, checked against the size and SHA-256 the watch computed. */
function restoreRecording(gz: Uint8Array, r: WatchRecordingRow): Uint8Array {
  const csv = gunzipSync(gz);
  if (r.raw_bytes != null && csv.length !== Number(r.raw_bytes)) {
    throw new Error(`Size differs from the watch's: ${csv.length} bytes, expected ${r.raw_bytes}`);
  }
  const got = sha256HexOfBytes(csv);
  if (got !== r.sha256) {
    throw new Error(`Checksum differs from the watch's (${got.slice(0, 12)}… vs ${String(r.sha256).slice(0, 12)}…)`);
  }
  return csv;
}

function shareFile(name: string, bytes: Uint8Array, mimeType: string, UTI: string): void {
  const target = new File(Paths.cache, name.replace(/[^A-Za-z0-9._-]+/g, '_'));
  if (target.exists) target.delete();
  target.create();
  target.write(bytes);
  // Not awaited: on Android the promise may never settle (see lib/exportReport.ts)
  Sharing.shareAsync(target.uri, { mimeType, UTI, dialogTitle: name }).catch((err) => {
    Alert.alert('Could not share the file', err?.message || 'Please try again.');
  });
}

async function ensureSharing() {
  if (!(await Sharing.isAvailableAsync())) throw new Error('Sharing files is not available on this device.');
}

/** One recording: the checked CSV, or the .gz exactly as stored. */
export async function shareWatchRecording(r: WatchRecordingRow, asCsv: boolean): Promise<void> {
  await ensureSharing();
  const gz = await downloadGz(r);
  if (asCsv) shareFile(r.file_name, restoreRecording(gz, r), 'text/csv', 'public.comma-separated-values-text');
  else shareFile(`${r.file_name}.gz`, gz, 'application/gzip', 'org.gnu.gnu-zip-archive');
}

/**
 * Every recording of one run as checked CSVs in a single .zip (the share sheet takes one
 * file at a time). Throws on the first file that fails its check.
 */
export async function shareWatchRecordingsZip(files: WatchRecordingRow[], zipName: string): Promise<void> {
  await ensureSharing();
  const entries: Record<string, Uint8Array> = {};
  for (const r of files) entries[r.file_name] = restoreRecording(await downloadGz(r), r);
  // CSVs are already checked; level 6 keeps the zip small without taking long
  shareFile(zipName, zipSync(entries, { level: 6 }), 'application/zip', 'public.zip-archive');
}
