import {
  InjuryEntry,
  InjuryStatus,
  addInjury,
  deleteInjury,
  getInjuries,
  setInjuryConsent,
  updateInjuryStatus,
} from '@/lib/athleteProfile';
import DateTimePicker, { DateTimePickerEvent } from '@react-native-community/datetimepicker';
import React, { useEffect, useState } from 'react';
import { Alert, Platform, StyleSheet, View } from 'react-native';
import {
  Button,
  Card,
  Chip,
  Dialog,
  Divider,
  IconButton,
  Portal,
  SegmentedButtons,
  Switch,
  Text,
  TextInput,
  useTheme,
} from 'react-native-paper';

function toDateString(d: Date): string {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

function niceDate(raw: string | null): string {
  if (!raw) return 'Date not given';
  const d = new Date(`${raw}T00:00:00`);
  return isNaN(d.getTime()) ? raw : d.toLocaleDateString(undefined, { year: 'numeric', month: 'short', day: 'numeric' });
}

interface Props {
  athleteId: number | null;
  consent: boolean;
  onConsentChange: (consent: boolean) => void;
}

/**
 * Optional injury history. The athlete decides whether the coaching staff may see it
 * (RA 10173); entries stay private to the athlete until sharing is turned on.
 */
export default function InjuryHistoryCard({ athleteId, consent, onConsentChange }: Props) {
  const theme = useTheme();
  const [entries, setEntries] = useState<InjuryEntry[]>([]);
  const [busy, setBusy] = useState(false);
  const [adding, setAdding] = useState(false);
  const [injury, setInjury] = useState('');
  const [bodyPart, setBodyPart] = useState('');
  const [date, setDate] = useState<Date | null>(null);
  const [status, setStatus] = useState<InjuryStatus>('recovered');
  const [notes, setNotes] = useState('');
  const [showPicker, setShowPicker] = useState(false);

  useEffect(() => {
    if (athleteId == null) return;
    getInjuries(athleteId).then(setEntries).catch(() => undefined);
  }, [athleteId]);

  const toggleConsent = (next: boolean) => {
    if (athleteId == null) return;
    const apply = async () => {
      setBusy(true);
      try {
        await setInjuryConsent(athleteId, next);
        onConsentChange(next);
      } catch (err: any) {
        Alert.alert('Could not update', err.message || 'Please try again.');
      } finally {
        setBusy(false);
      }
    };
    if (next) {
      Alert.alert(
        'Share injury history?',
        'Your coaching staff will see the injuries you list here, to plan safer training. You can stop sharing at any time. This is not a medical record.',
        [
          { text: 'Cancel', style: 'cancel' },
          { text: 'Share', onPress: apply },
        ]
      );
    } else {
      apply();
    }
  };

  const resetForm = () => {
    setInjury('');
    setBodyPart('');
    setDate(null);
    setStatus('recovered');
    setNotes('');
  };

  const submit = async () => {
    if (athleteId == null) return;
    setBusy(true);
    try {
      const saved = await addInjury(athleteId, {
        injury,
        bodyPart,
        injuredOn: date ? toDateString(date) : null,
        status,
        notes,
      });
      setEntries((prev) => [saved, ...prev]);
      setAdding(false);
      resetForm();
    } catch (err: any) {
      Alert.alert('Could not save', err.message || 'Please try again.');
    } finally {
      setBusy(false);
    }
  };

  const toggleStatus = async (e: InjuryEntry) => {
    const next: InjuryStatus = e.status === 'recovering' ? 'recovered' : 'recovering';
    try {
      await updateInjuryStatus(e.id, next);
      setEntries((prev) => prev.map((x) => (x.id === e.id ? { ...x, status: next } : x)));
    } catch (err: any) {
      Alert.alert('Could not update', err.message || 'Please try again.');
    }
  };

  const remove = (e: InjuryEntry) =>
    Alert.alert('Remove entry', `Remove "${e.injury}" from your injury history?`, [
      { text: 'Cancel', style: 'cancel' },
      {
        text: 'Remove',
        style: 'destructive',
        onPress: async () => {
          try {
            await deleteInjury(e.id);
            setEntries((prev) => prev.filter((x) => x.id !== e.id));
          } catch (err: any) {
            Alert.alert('Could not remove', err.message || 'Please try again.');
          }
        },
      },
    ]);

  const onDate = (event: DateTimePickerEvent, selected?: Date) => {
    if (Platform.OS === 'android') setShowPicker(false);
    if (event.type === 'set' && selected) setDate(selected);
  };

  return (
    <Card mode="elevated" style={[styles.card, { backgroundColor: theme.colors.elevation.level1 }]}>
      <Card.Content style={styles.content}>
        <Text variant="titleSmall" style={{ color: theme.colors.onSurface, fontWeight: '700' }}>
          Injury history (optional)
        </Text>
        <Text variant="bodySmall" style={{ color: theme.colors.onSurfaceVariant }}>
          List past or current injuries if you want your coach to take them into account. Only you can add or
          change entries.
        </Text>

        <View style={styles.consentRow}>
          <View style={{ flex: 1 }}>
            <Text variant="bodyMedium" style={{ color: theme.colors.onSurface, fontWeight: '600' }}>
              Share with coaching staff
            </Text>
            <Text variant="bodySmall" style={{ color: theme.colors.onSurfaceVariant }}>
              {consent ? 'Your coach can see these entries' : 'Private: only you can see these entries'}
            </Text>
          </View>
          <Switch value={consent} onValueChange={toggleConsent} disabled={busy || athleteId == null} />
        </View>
        <Divider />

        {entries.length === 0 ? (
          <Text variant="bodySmall" style={{ color: theme.colors.onSurfaceVariant, paddingVertical: 8 }}>
            No injuries listed.
          </Text>
        ) : (
          entries.map((e) => (
            <View key={e.id} style={styles.entry}>
              <View style={{ flex: 1, gap: 2 }}>
                <Text variant="bodyLarge" style={{ color: theme.colors.onSurface, fontWeight: '600' }}>
                  {e.injury}
                  {e.bodyPart ? ` · ${e.bodyPart}` : ''}
                </Text>
                <Text variant="bodySmall" style={{ color: theme.colors.onSurfaceVariant }}>
                  {niceDate(e.injuredOn)}
                  {e.notes ? ` · ${e.notes}` : ''}
                </Text>
              </View>
              <Chip
                compact
                onPress={() => toggleStatus(e)}
                style={{
                  backgroundColor: e.status === 'recovering' ? theme.colors.errorContainer : theme.colors.primaryContainer,
                }}
              >
                {e.status === 'recovering' ? 'Recovering' : 'Recovered'}
              </Chip>
              <IconButton icon="delete-outline" size={20} onPress={() => remove(e)} accessibilityLabel="Remove" />
            </View>
          ))
        )}

        <Button mode="outlined" icon="plus" onPress={() => setAdding(true)} style={styles.addButton} disabled={athleteId == null}>
          Add injury
        </Button>
      </Card.Content>

      <Portal>
        <Dialog visible={adding} onDismiss={() => !busy && setAdding(false)}>
          <Dialog.Title>Add injury</Dialog.Title>
          <Dialog.Content style={{ gap: 10 }}>
            <TextInput mode="outlined" label="Injury (e.g. Ankle sprain)" value={injury} onChangeText={setInjury} />
            <TextInput mode="outlined" label="Body part (optional)" value={bodyPart} onChangeText={setBodyPart} />
            <Button mode="outlined" icon="calendar" onPress={() => setShowPicker(true)}>
              {date ? niceDate(toDateString(date)) : 'When did it happen? (optional)'}
            </Button>
            {showPicker && (
              <DateTimePicker
                value={date ?? new Date()}
                mode="date"
                display={Platform.OS === 'ios' ? 'spinner' : 'default'}
                maximumDate={new Date()}
                minimumDate={new Date(2000, 0, 1)}
                onChange={onDate}
              />
            )}
            <SegmentedButtons
              value={status}
              onValueChange={(v) => setStatus(v as InjuryStatus)}
              buttons={[
                { value: 'recovered', label: 'Recovered' },
                { value: 'recovering', label: 'Recovering' },
              ]}
            />
            <TextInput mode="outlined" label="Notes (optional)" value={notes} onChangeText={setNotes} multiline />
          </Dialog.Content>
          <Dialog.Actions>
            <Button onPress={() => setAdding(false)} disabled={busy}>Cancel</Button>
            <Button mode="contained" onPress={submit} loading={busy} disabled={busy || !injury.trim()}>
              Save
            </Button>
          </Dialog.Actions>
        </Dialog>
      </Portal>
    </Card>
  );
}

const styles = StyleSheet.create({
  card: { borderRadius: 20 },
  content: { gap: 8 },
  consentRow: { flexDirection: 'row', alignItems: 'center', gap: 12, paddingVertical: 4 },
  entry: { flexDirection: 'row', alignItems: 'center', gap: 6, paddingVertical: 4 },
  addButton: { alignSelf: 'flex-start', borderRadius: 20, marginTop: 4 },
});
