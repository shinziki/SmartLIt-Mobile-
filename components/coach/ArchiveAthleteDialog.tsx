import React, { useEffect, useState } from 'react';
import { Alert } from 'react-native';
import { Button, Dialog, Portal, RadioButton, Text } from 'react-native-paper';

import { ARCHIVE_REASONS, ArchiveReason, archiveAthlete, restoreAthlete } from '@/lib/athleteArchive';

/**
 * "Archive account" pop-up (lib/athleteArchive.ts): the coach picks why the athlete is
 * done and the account is closed. Used from the Athletes list menu and athlete details.
 */
export default function ArchiveAthleteDialog({
  athlete,
  onDismiss,
  onArchived,
}: {
  /** The athlete to archive; null keeps the pop-up closed */
  athlete: { id: number; name: string } | null;
  onDismiss: () => void;
  onArchived?: () => void;
}) {
  const [reason, setReason] = useState<ArchiveReason>('graduated');
  const [saving, setSaving] = useState(false);

  // Each time it opens, start from the first reason
  useEffect(() => {
    if (athlete) setReason('graduated');
  }, [athlete]);

  const save = async () => {
    if (!athlete) return;
    setSaving(true);
    try {
      await archiveAthlete(athlete.id, reason);
      onDismiss();
      onArchived?.();
    } catch (err: any) {
      Alert.alert('Could not archive the account', err?.message ?? 'Please try again.');
    } finally {
      setSaving(false);
    }
  };

  return (
    <Portal>
      <Dialog visible={!!athlete} onDismiss={() => !saving && onDismiss()}>
        <Dialog.Title>Archive account</Dialog.Title>
        <Dialog.Content>
          <Text variant="bodyMedium" style={{ marginBottom: 8 }}>
            Like a school account after graduation, {athlete?.name || 'the athlete'}’s account is closed: they’re
            signed out on every phone and can’t sign in or use the app. Their sessions and records stay here with
            you, off your active roster, and you can restore the account anytime.
          </Text>
          <RadioButton.Group onValueChange={(v) => setReason(v as ArchiveReason)} value={reason}>
            {ARCHIVE_REASONS.map((r) => (
              <RadioButton.Item key={r.value} label={r.label} value={r.value} disabled={saving} />
            ))}
          </RadioButton.Group>
        </Dialog.Content>
        <Dialog.Actions>
          <Button onPress={onDismiss} disabled={saving}>Cancel</Button>
          <Button onPress={save} loading={saving} disabled={saving}>Archive</Button>
        </Dialog.Actions>
      </Dialog>
    </Portal>
  );
}

/** "Restore this account?" confirmation; runs `onRestored` once it is back. */
export function confirmRestoreAthlete(athlete: { id: number; name: string }, onRestored?: () => void): void {
  Alert.alert(
    'Restore this account?',
    `${athlete.name || 'The athlete'} can sign in again with their old password and will be back on your active roster.`,
    [
      { text: 'Cancel', style: 'cancel' },
      {
        text: 'Restore',
        onPress: async () => {
          try {
            await restoreAthlete(athlete.id);
            onRestored?.();
          } catch (err: any) {
            Alert.alert('Could not restore the account', err?.message ?? 'Please try again.');
          }
        },
      },
    ]
  );
}
