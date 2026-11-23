import { GoalProgress, WeeklyGoals, getWeeklyGoals, saveWeeklyGoals, weeklyGoalProgress } from '@/lib/trainingGoals';
import React, { useEffect, useState } from 'react';
import { Alert, StyleSheet, View } from 'react-native';
import { Button, Card, IconButton, ProgressBar, Text, useTheme } from 'react-native-paper';

const STEPS: Record<keyof WeeklyGoals, { label: string; unit: string; step: number; max: number }> = {
  sessions: { label: 'Sessions per week', unit: '', step: 1, max: 14 },
  distanceKm: { label: 'Distance per week', unit: 'km', step: 1, max: 200 },
  jumps: { label: 'Jumps per week', unit: '', step: 25, max: 5000 },
};

interface Props {
  history: { completedAt: string; meters: number; jumps: number }[];
}

/** Weekly goals: set targets, see this week's progress. A notification fires when one is reached. */
export default function TrainingGoalsCard({ history }: Props) {
  const theme = useTheme();
  const [goals, setGoals] = useState<WeeklyGoals | null>(null);
  const [draft, setDraft] = useState<WeeklyGoals | null>(null);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    getWeeklyGoals().then((g) => {
      setGoals(g);
      setDraft(g);
    });
  }, []);

  if (!goals || !draft) return null;
  const progress: GoalProgress[] = weeklyGoalProgress(history, goals);
  const changed = JSON.stringify(goals) !== JSON.stringify(draft);

  const bump = (key: keyof WeeklyGoals, dir: 1 | -1) =>
    setDraft((d) => {
      if (!d) return d;
      const { step, max } = STEPS[key];
      return { ...d, [key]: Math.max(0, Math.min(max, d[key] + dir * step)) };
    });

  const save = async () => {
    setSaving(true);
    try {
      const g = await saveWeeklyGoals(draft);
      setGoals(g);
      setDraft(g);
    } catch (err: any) {
      Alert.alert('Could not save goals', err.message || 'Please try again.');
    } finally {
      setSaving(false);
    }
  };

  return (
    <Card mode="elevated" style={[styles.card, { backgroundColor: theme.colors.elevation.level1 }]}>
      <Card.Content style={{ gap: 12 }}>
        <Text variant="titleSmall" style={{ color: theme.colors.onSurface, fontWeight: '700' }}>
          This week
        </Text>
        {progress.length === 0 ? (
          <Text variant="bodySmall" style={{ color: theme.colors.onSurfaceVariant }}>
            No goals set. Add one below.
          </Text>
        ) : (
          progress.map((g) => (
            <View key={g.key} style={{ gap: 4 }}>
              <View style={styles.row}>
                <Text variant="bodyMedium" style={{ color: theme.colors.onSurface, flex: 1 }}>
                  {g.reached ? '🎯 ' : ''}
                  {g.label}
                </Text>
                <Text variant="bodyMedium" style={{ color: g.reached ? '#10B981' : theme.colors.onSurfaceVariant, fontWeight: '700' }}>
                  {g.current} / {g.target}
                  {g.unit ? ` ${g.unit}` : ''}
                </Text>
              </View>
              <ProgressBar progress={Math.min(1, g.current / g.target)} color={g.reached ? '#10B981' : theme.colors.primary} style={styles.bar} />
            </View>
          ))
        )}

        <Text variant="titleSmall" style={{ color: theme.colors.onSurface, fontWeight: '700', marginTop: 8 }}>
          Weekly goals
        </Text>
        {(Object.keys(STEPS) as (keyof WeeklyGoals)[]).map((key) => (
          <View key={key} style={styles.row}>
            <Text variant="bodyMedium" style={{ flex: 1, color: theme.colors.onSurface }}>
              {STEPS[key].label}
            </Text>
            <IconButton icon="minus" size={18} mode="outlined" onPress={() => bump(key, -1)} disabled={saving} />
            <Text style={{ minWidth: 56, textAlign: 'center', fontWeight: '700', color: theme.colors.onSurface }}>
              {draft[key] === 0 ? 'Off' : `${draft[key]}${STEPS[key].unit ? ` ${STEPS[key].unit}` : ''}`}
            </Text>
            <IconButton icon="plus" size={18} mode="outlined" onPress={() => bump(key, 1)} disabled={saving} />
          </View>
        ))}
        <Text variant="bodySmall" style={{ color: theme.colors.onSurfaceVariant }}>
          You get a notification when you reach a goal. Weeks run Monday to Sunday.
        </Text>
        {changed && (
          <Button mode="contained" onPress={save} loading={saving} disabled={saving} style={{ borderRadius: 20 }}>
            Save goals
          </Button>
        )}
      </Card.Content>
    </Card>
  );
}

const styles = StyleSheet.create({
  card: { borderRadius: 20 },
  row: { flexDirection: 'row', alignItems: 'center', gap: 4 },
  bar: { height: 8, borderRadius: 4 },
});
