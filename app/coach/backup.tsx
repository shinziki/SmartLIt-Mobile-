import BackupRestoreScreen from '@/components/BackupRestoreScreen';

// Backup & restore of the coach's data (supabase_backup.sql)
export default function CoachBackupScreen() {
  return <BackupRestoreScreen scope="coach" />;
}
