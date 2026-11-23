import {
  AthleticProfile,
  POSITIONS,
  bmiOf,
  saveAthleticProfile,
} from '@/lib/athleteProfile';
import React, { useState } from 'react';
import { Alert, StyleSheet, View } from 'react-native';
import { Card, Divider, IconButton, List, Menu, Text, TextInput, useTheme } from 'react-native-paper';

type EditKey = 'position' | 'heightCm' | 'weightKg' | null;

interface Props {
  athleteId: number | null;
  profile: AthleticProfile;
  onChange: (p: AthleticProfile) => void;
}

/** Team (read-only, set by the coach), position, height and weight. */
export default function AthleticProfileCard({ athleteId, profile, onChange }: Props) {
  const theme = useTheme();
  const [editing, setEditing] = useState<EditKey>(null);
  const [draft, setDraft] = useState('');
  const [saving, setSaving] = useState(false);

  const save = async (updates: Partial<AthleticProfile>) => {
    if (athleteId == null) return;
    setSaving(true);
    try {
      await saveAthleticProfile(athleteId, updates);
      onChange({ ...profile, ...updates });
      setEditing(null);
    } catch (err: any) {
      Alert.alert('Could not save', err.message || 'Please try again.');
    } finally {
      setSaving(false);
    }
  };

  const saveNumber = (key: 'heightCm' | 'weightKg') => {
    const t = draft.trim().replace(',', '.');
    if (!t) return save({ [key]: null });
    const n = Number(t);
    if (!Number.isFinite(n)) {
      Alert.alert('Invalid number', 'Enter a number, e.g. 175.');
      return;
    }
    save({ [key]: Math.round(n * 10) / 10 });
  };

  const bmi = bmiOf(profile);

  const numberRow = (key: 'heightCm' | 'weightKg', label: string, unit: string, icon: string) => {
    const value = profile[key];
    if (editing === key) {
      return (
        <View style={styles.editRow}>
          <TextInput
            mode="outlined"
            label={`${label} (${unit})`}
            value={draft}
            onChangeText={(v) => setDraft(v.replace(/[^0-9.,]/g, '').slice(0, 5))}
            keyboardType="decimal-pad"
            autoFocus
            disabled={saving}
            style={{ flex: 1 }}
          />
          <IconButton icon="check" mode="contained" disabled={saving} onPress={() => saveNumber(key)} />
          <IconButton icon="close" disabled={saving} onPress={() => setEditing(null)} />
        </View>
      );
    }
    return (
      <View style={styles.row}>
        <List.Icon icon={icon} />
        <View style={styles.rowText}>
          <Text variant="labelMedium" style={{ color: theme.colors.onSurfaceVariant }}>{label}</Text>
          <Text variant="bodyLarge" style={{ color: theme.colors.onSurface }}>
            {value != null ? `${value} ${unit}` : 'Not set'}
          </Text>
        </View>
        <IconButton
          icon="pencil-outline"
          accessibilityLabel={`Edit ${label}`}
          onPress={() => {
            setDraft(value != null ? String(value) : '');
            setEditing(key);
          }}
        />
      </View>
    );
  };

  return (
    <Card mode="elevated" style={[styles.card, { backgroundColor: theme.colors.elevation.level1 }]}>
      <Card.Content style={styles.content}>
        <Text variant="titleSmall" style={[styles.title, { color: theme.colors.onSurface }]}>
          Athletic profile
        </Text>

        <View style={styles.row}>
          <List.Icon icon="account-group-outline" />
          <View style={styles.rowText}>
            <Text variant="labelMedium" style={{ color: theme.colors.onSurfaceVariant }}>Team</Text>
            <Text variant="bodyLarge" style={{ color: theme.colors.onSurface }}>
              {profile.team || 'Not assigned yet'}
            </Text>
            <Text variant="bodySmall" style={{ color: theme.colors.onSurfaceVariant }}>
              Assigned by your coach
            </Text>
          </View>
        </View>
        <Divider />

        <View style={styles.row}>
          <List.Icon icon="basketball" />
          <View style={styles.rowText}>
            <Text variant="labelMedium" style={{ color: theme.colors.onSurfaceVariant }}>Position</Text>
            <Text variant="bodyLarge" style={{ color: theme.colors.onSurface }}>
              {profile.position || 'Not set'}
            </Text>
          </View>
          <Menu
            visible={editing === 'position'}
            onDismiss={() => setEditing(null)}
            anchor={
              <IconButton
                icon="pencil-outline"
                accessibilityLabel="Edit position"
                disabled={saving}
                onPress={() => setEditing('position')}
              />
            }
          >
            {POSITIONS.map((p) => (
              <Menu.Item
                key={p}
                title={p}
                trailingIcon={profile.position === p ? 'check' : undefined}
                onPress={() => save({ position: p })}
              />
            ))}
            {profile.position ? <Menu.Item title="Clear" onPress={() => save({ position: null })} /> : null}
          </Menu>
        </View>
        <Divider />

        {numberRow('heightCm', 'Height', 'cm', 'human-male-height')}
        <Divider />
        {numberRow('weightKg', 'Weight', 'kg', 'scale-bathroom')}

        {bmi != null && (
          <Text variant="bodySmall" style={{ color: theme.colors.onSurfaceVariant, marginTop: 4 }}>
            BMI {bmi} kg/m² (for reference only)
          </Text>
        )}
      </Card.Content>
    </Card>
  );
}

const styles = StyleSheet.create({
  card: { borderRadius: 20 },
  content: { gap: 4 },
  title: { fontWeight: '700', marginBottom: 4 },
  row: { flexDirection: 'row', alignItems: 'center', gap: 4, paddingVertical: 4 },
  rowText: { flex: 1, gap: 2 },
  editRow: { flexDirection: 'row', alignItems: 'center', gap: 4, paddingVertical: 8 },
});
