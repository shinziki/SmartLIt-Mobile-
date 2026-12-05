import BackupRestoreScreen from '@/components/BackupRestoreScreen';

// Backup & restore of the athlete's data (supabase_backup.sql)
export default function AthleteBackupScreen() {
  return <BackupRestoreScreen scope="athlete" />;
}
