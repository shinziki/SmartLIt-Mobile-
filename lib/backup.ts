import { File, Paths } from 'expo-file-system';
import * as Sharing from 'expo-sharing';
import { Alert } from 'react-native';

import { supabase } from './supabase';

/**
 * Backup & restore (supabase_backup.sql), the same files as the web portal's
 * "Backup & restore" page. A coach backs up their teams; an athlete their own data.
 * Restore only adds records that are missing; nothing that is there now is changed or
 * deleted. Files are signed by the database: an edited file, or another account's
 * backup, is refused there.
 */

export type BackupScope = 'coach' | 'athlete';

export interface BackupFile {
  kind: 'smartlit-backup';
  format: number;
  scope: BackupScope;
  created_at: string;
  owner: string;
  counts: Record<string, number>;
  /** The data as the database exported it (kept as text: the signature covers it) */
  data: string;
  signature: string;
}

export interface RestoreResult {
  scope: BackupScope;
  created_at: string;
  added: Record<string, number>;
  in_backup: Record<string, number>;
}

export const BACKUP_LABELS: Record<string, string> = {
  coaches: 'Your account',
  teams: 'Teams',
  athletes: 'Athletes',
  sessions: 'Sessions',
  attendees: 'Attendance records',
  metrics: 'Session results',
  injuries: 'Injury records',
};

/** The athlete's own account row reads better as "Your account" in their backup. */
export function backupLabel(key: string, scope: BackupScope): string {
  if (scope === 'athlete' && key === 'athletes') return 'Your account';
  return BACKUP_LABELS[key] ?? key;
}

function readable(err: any): Error {
  const msg = err?.message || String(err);
  if (/sa_backup_(export|restore)|PGRST202|function .* does not exist/i.test(msg)) {
    return new Error("Backup isn't set up on the server yet (supabase_backup.sql has not been run).");
  }
  if (/fetch|network/i.test(msg)) {
    return new Error("Couldn't reach the server. Check your internet connection and try again.");
  }
  return new Error(msg);
}

/** Makes a backup and opens the share sheet to save it (Files, Drive, email…). */
export async function createAndShareBackup(scope: BackupScope): Promise<BackupFile> {
  if (!(await Sharing.isAvailableAsync())) throw new Error('Sharing files is not available on this device.');
  const { data, error } = await supabase.rpc('sa_backup_export', { p_scope: scope });
  if (error) throw readable(error);
  const backup = data as BackupFile;

  const stamp = (backup.created_at || new Date().toISOString()).slice(0, 16).replace(/[:T]/g, '-');
  const target = new File(Paths.cache, `SmartLit_${scope === 'coach' ? 'team' : 'my'}_backup_${stamp}.json`);
  if (target.exists) target.delete();
  target.create();
  target.write(JSON.stringify(backup, null, 2));
  // Not awaited: on Android the promise may never settle (see lib/exportReport.ts)
  Sharing.shareAsync(target.uri, {
    mimeType: 'application/json',
    UTI: 'public.json',
    dialogTitle: 'Save your SmartLit backup',
  }).catch((err) => Alert.alert('Could not share the backup', err?.message || 'Please try again.'));
  return backup;
}

/**
 * Lets the user pick a backup file and checks it is one for this kind of account.
 * Returns null when the picker was closed without a file.
 */
export async function pickBackupFile(scope: BackupScope): Promise<{ name: string; backup: BackupFile } | null> {
  let picked;
  try {
    picked = await File.pickFileAsync(undefined, 'application/json');
  } catch (err: any) {
    if (/cancel/i.test(err?.message ?? '')) return null;
    throw err;
  }
  const file = Array.isArray(picked) ? picked[0] : picked;
  if (!file) return null;

  let backup: BackupFile;
  try {
    backup = JSON.parse(await file.text());
  } catch {
    throw new Error("This file can't be read as a backup.");
  }
  if (backup?.kind !== 'smartlit-backup' || typeof backup.data !== 'string') {
    throw new Error('This is not a SmartLit backup file.');
  }
  if (backup.scope !== scope) {
    throw new Error(
      scope === 'coach'
        ? "This is an athlete's backup. Athletes restore their own backups from their Profile."
        : "This is a coach's team backup. Coaches restore it from their Profile or the web portal."
    );
  }
  // The picker's File type doesn't declare `name`; the uri's last part is the same
  const name = (file as { name?: string }).name || decodeURIComponent(file.uri.split('/').pop() ?? 'backup.json');
  return { name, backup };
}

export async function restoreBackup(backup: BackupFile): Promise<RestoreResult> {
  const { data, error } = await supabase.rpc('sa_backup_restore', { p_backup: backup });
  if (error) throw readable(error);
  return data as RestoreResult;
}
