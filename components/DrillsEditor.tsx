import {
  DRILL_CATEGORIES,
  DrillCategory,
  METRIC_DEFINITIONS,
  REGIME_DEFAULT_METRICS,
  normalizeCategory,
} from '@/constants/regimes';
import { CATEGORY_SENSOR_PROFILE, SENSOR_PROFILES } from '@/constants/sensorProfiles';
import { WORKOUT_SUGGESTIONS } from '@/constants/workouts';
import { searchWorkouts } from '@/lib/drillSearch';
import { drillCountUnit, drillHasSetsReps, drillSetsByHand, drillTargetTotal, drillWorkoutNames, restAfterDrill } from '@/lib/drillTargets';
import React, { useState } from 'react';
import { Modal, ScrollView, Pressable, StyleSheet, View } from 'react-native';
import {
  Button,
  Chip,
  Icon,
  IconButton,
  Searchbar,
  Surface,
  Text,
  TextInput,
  useTheme,
} from 'react-native-paper';
import { SafeAreaView } from 'react-native-safe-area-context';
import DrillTypeCarousel from './DrillTypeCarousel';
import WorkoutCarousel from './WorkoutCarousel';

// ─── Types ────────────────────────────────────────────────────

export type { DrillCategory };

export interface DrillItem {
  id: string;
  name: string;
  durationMinutes: number;
  category: DrillCategory;
  workouts?: string[];
  /** Optional sets × reps target, any drill type (see lib/drillTargets.ts) */
  sets?: number;
  reps?: number;
  restSeconds?: number;
  /** Rest after this drill, before the next one (seconds) */
  restAfterSeconds?: number;
}

/** First sets × reps the coach gets when adding a target */
const DEFAULT_TARGET = { sets: 3, reps: 10, restSeconds: 60 };

interface DrillsEditorProps {
  drills: DrillItem[];
  onChangeDrills: (drills: DrillItem[]) => void;
}

// Drill type themes
export const CATEGORY_CONFIG: Record<
  DrillCategory,
  { label: string; icon: string; color: string; bgColor: string }
> = {
  'Warm-up': {
    label: 'Warm-up',
    icon: 'fire',
    color: '#E65100',
    bgColor: '#FFE0B2',
  },
  Running: {
    label: 'Running',
    icon: 'run-fast',
    color: '#2E7D32',
    bgColor: '#C8E6C9',
  },
  Strength: {
    label: 'Strength',
    icon: 'arm-flex',
    color: '#C2410C',
    bgColor: '#FFEDD5',
  },
  Plyometrics: {
    label: 'Plyometrics',
    icon: 'lightning-bolt',
    color: '#BE185D',
    bgColor: '#FCE7F3',
  },
  'Cool-down': {
    label: 'Cool-down',
    icon: 'weather-windy',
    color: '#00838F',
    bgColor: '#B2EBF2',
  },
};

/** Look of a drill type; sessions saved with an old drill type get the type it maps to. */
export function getCategoryConfig(category?: string | null) {
  return CATEGORY_CONFIG[normalizeCategory(category)];
}

const CATEGORIES = DRILL_CATEGORIES;

/** Most search results shown at once */
const MAX_SEARCH_RESULTS = 8;

/**
 * Search box for one drill: finds workouts of every drill type by a similar name
 * (lib/drillSearch.ts) and shows which type each is in.
 */
function DrillSearch({
  drill,
  index,
  query,
  onQuery,
  onPick,
  lockedReason,
}: {
  drill: DrillItem;
  index: number;
  query: string;
  onQuery: (text: string) => void;
  onPick: (category: DrillCategory, workoutName: string) => void;
  /** Why a workout can't be picked in this drill (null = it can) */
  lockedReason: (category: DrillCategory, workoutName: string) => string | null;
}) {
  const theme = useTheme();
  const matches = query.trim() ? searchWorkouts(query, drill.category) : [];
  const shown = matches.slice(0, MAX_SEARCH_RESULTS);

  return (
    <View style={styles.searchBox}>
      <Searchbar
        value={query}
        onChangeText={onQuery}
        placeholder="Search drills (e.g. tuck jumps)"
        accessibilityLabel={`Search all drills for drill ${index + 1}`}
        autoCapitalize="none"
        autoCorrect={false}
        style={[styles.searchBar, { backgroundColor: theme.colors.elevation.level2 }]}
        inputStyle={styles.searchInput}
      />

      {query.trim() !== '' && shown.length === 0 && (
        <Text variant="bodySmall" style={[styles.noMatch, { color: theme.colors.onSurfaceVariant }]}>
          No drill like “{query.trim()}” in any drill type.
        </Text>
      )}

      {shown.map(({ category, workout }) => {
        const cfg = getCategoryConfig(category);
        const sameType = category === drill.category;
        const picked = sameType && (drill.workouts ?? []).includes(workout.name);
        const locked = picked ? null : lockedReason(category, workout.name);
        return (
          <Pressable
            key={`${category}/${workout.name}`}
            onPress={() => onPick(category, workout.name)}
            disabled={!!locked}
            accessibilityRole="button"
            accessibilityLabel={`${workout.name}, ${cfg.label}${picked ? ', picked' : ''}${locked ? `, ${locked}` : ''}`}
            accessibilityState={{ disabled: !!locked }}
            style={({ pressed }) => [
              styles.searchRow,
              {
                borderColor: picked ? cfg.color : theme.colors.outlineVariant,
                backgroundColor: pressed || picked ? cfg.bgColor : theme.colors.surface,
                opacity: locked ? 0.45 : 1,
              },
            ]}
          >
            <Icon source={workout.icon} size={20} color={cfg.color} />
            <View style={{ flex: 1 }}>
              <Text variant="bodyMedium" numberOfLines={1} style={{ fontWeight: '700', color: theme.colors.onSurface }}>
                {workout.name}
              </Text>
              {locked || workout.group ? (
                <Text variant="labelSmall" numberOfLines={1} style={{ color: theme.colors.onSurfaceVariant }}>
                  {locked ?? workout.group}
                </Text>
              ) : null}
            </View>
            <View style={[styles.categoryPill, { backgroundColor: cfg.bgColor }]}>
              <Icon source={cfg.icon} size={12} color={cfg.color} />
              <Text variant="labelSmall" style={{ color: cfg.color, fontWeight: '700', fontSize: 11 }}>
                {cfg.label}
              </Text>
            </View>
            <Icon
              source={picked ? 'check-circle' : locked ? 'lock-outline' : sameType ? 'plus-circle-outline' : 'swap-horizontal'}
              size={18}
              color={picked || sameType ? cfg.color : theme.colors.onSurfaceVariant}
            />
          </Pressable>
        );
      })}

      {matches.length > shown.length && (
        <Text variant="labelSmall" style={{ color: theme.colors.onSurfaceVariant, textAlign: 'center' }}>
          {matches.length - shown.length} more: type more of the name to narrow it down
        </Text>
      )}
      {shown.some((m) => m.category !== drill.category) && (
        <Text variant="labelSmall" style={{ color: theme.colors.onSurfaceVariant }}>
          Picking a drill of another type switches this drill to that type.
        </Text>
      )}
    </View>
  );
}

function newDrill(previous?: DrillItem): DrillItem {
  return {
    id: Date.now() + '-' + Math.random().toString(36).slice(2, 6),
    category: 'Warm-up', name: '', durationMinutes: 15,
    restAfterSeconds: previous?.restAfterSeconds,
  };
}

export default function DrillPlanModule({ drills, onChangeDrills }: DrillsEditorProps) {
  const [draft, setDraft] = useState<DrillItem[] | null>(null);
  const theme = useTheme();
  return <View>
    {drills.map((d, i) => <Text key={d.id}>{i + 1}. {d.workouts?.join(', ') || d.category} · {d.durationMinutes} min</Text>)}
    <Button mode="outlined" onPress={() => setDraft(drills.length ? [...drills] : [newDrill()])}>{drills.length ? 'Edit drills' : 'Choose drills'}</Button>
    {draft && <Modal animationType="slide" onRequestClose={() => setDraft(null)}>
      <SafeAreaView style={{flex: 1, backgroundColor: theme.colors.background}}>
        <Text variant="titleLarge" style={{padding: 16}}>Choose drills</Text>
        <ScrollView contentContainerStyle={{padding: 16}} keyboardShouldPersistTaps="handled">
          <DrillsEditor drills={draft} onChangeDrills={setDraft} />
        </ScrollView>
        <View style={{flexDirection: 'row', justifyContent: 'space-between', padding: 12}}>
          <Button onPress={() => setDraft(null)}>Cancel</Button>
          <Button mode="contained" onPress={() => { onChangeDrills(draft); setDraft(null); }}>Apply</Button>
        </View>
      </SafeAreaView>
    </Modal>}
  </View>
}

function DrillsEditor({ drills, onChangeDrills }: DrillsEditorProps) {
  const theme = useTheme();
  const [collapseIds, setCollapsedIds] = useState<string[]>([]);
  /** Search text in each drill's workout list, by drill id */
  const [queries, setQueries] = useState<Record<string, string>>({});
  /**
   * Drills shown in full (being edited). The others fold into a one-card summary with Edit,
   * so the list stays short: adding a drill folds the ones before it.
   */
  const [openIds, setOpenIds] = useState<string[]>(() => (drills.length === 1 ? [drills[0].id] : []));
  const openDrill = (id: string) => setOpenIds((prev) => (prev.includes(id) ? prev : [...prev, id]));
  const foldDrill = (id: string) => setOpenIds((prev) => prev.filter((x) => x !== id));
  /**
   * Drills whose workout list is shown although a workout is picked ("Change"). Once a drill
   * has its workout, the search, types and list hide behind one line, to keep the card short.
   */
  const [choosingIds, setChoosingIds] = useState<string[]>([]);
  const showChooser = (id: string) => setChoosingIds((prev) => (prev.includes(id) ? prev : [...prev, id]));
  const hideChooser = (id: string) => setChoosingIds((prev) => prev.filter((x) => x !== id));
  /** Drills whose sets × reps steppers are open (otherwise one line with Edit) */
  const [targetOpenIds, setTargetOpenIds] = useState<string[]>([]);

  const totalMinutes = drills.reduce((sum, d) => sum + (Number(d.durationMinutes) || 0), 0);

  const handleAddDrill = () => {
    const drill = newDrill(drills[drills.length - 1]);
    onChangeDrills([...drills, drill]);
    setOpenIds([drill.id]);
  };

  const handleUpdateDrill = (id: string, updates: Partial<DrillItem>) => {
    onChangeDrills(
      drills.map((d) => (d.id === id ? { ...d, ...updates } : d))
    );
  };

  const handleRemoveDrill = (id: string) => {
    onChangeDrills(drills.filter((d) => d.id !== id));
  };

  /**
   * One workout per drill, and each workout in one drill only: once a drill has its workout,
   * the others are locked until it's unticked, and a workout another drill already has is
   * locked here. Returns why `name` can't be picked in `drill` (null = it can).
   */
  const lockedReason = (drill: DrillItem, category: DrillCategory, name: string): string | null => {
    const current = drill.workouts ?? [];
    if (category === drill.category && current.includes(name)) return null;
    if (current.length > 0) return `Untick ${current[0]} first`;
    const other = drills.findIndex(
      (d) => d.id !== drill.id && d.category === category && (d.workouts ?? []).includes(name)
    );
    return other >= 0 ? `Already in drill #${other + 1}` : null;
  };

  const toggleWorkout = (drill: DrillItem, workoutName: string) => {
    const current = drill.workouts ?? [];
    if (current.includes(workoutName)) {
      handleUpdateDrill(drill.id, { workouts: current.filter((w) => w !== workoutName) });
      return;
    }
    if (lockedReason(drill, drill.category, workoutName)) return;
    handleUpdateDrill(drill.id, { workouts: [workoutName] });
    hideChooser(drill.id);
  };

  /**
   * A workout picked from the search: one of this drill's type is toggled like a card; one of
   * another type switches the drill to that type with that workout. Locked ones (the drill
   * already has its workout, or another drill has this one) can't be picked.
   */
  const pickFromSearch = (drill: DrillItem, category: DrillCategory, name: string) => {
    const already = category === drill.category && (drill.workouts ?? []).includes(name);
    if (!already && lockedReason(drill, category, name)) return;
    if (category === drill.category) {
      toggleWorkout(drill, name);
    } else {
      handleUpdateDrill(drill.id, {
        category,
        workouts: [name],
        ...(drillHasSetsReps(category) ? {} : { sets: undefined, reps: undefined, restSeconds: undefined }),
      });
      hideChooser(drill.id);
    }
    // Back to the drill's list, open, with the pick showing
    setQueries((prev) => ({ ...prev, [drill.id]: '' }));
    setCollapsedIds((prev) => prev.filter((x) => x !== drill.id));
  };

  const toggleSuggestions = (id: string) => {
    setCollapsedIds((prev) =>
      prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]
    );
  };

  /** The rest every drill has (not counting the last), or null when they differ */
  const sharedRest = (() => {
    const rests = drills.slice(0, -1).map((d) => restAfterDrill(d));
    return rests.length > 0 && rests.every((r) => r === rests[0]) ? rests[0] : null;
  })();

  const setRestForAll = (seconds: number) => {
    onChangeDrills(drills.map((d) => ({ ...d, restAfterSeconds: seconds })));
  };

  const adjustDuration = (id: string, delta: number) => {
    const drill = drills.find((d) => d.id === id);
    if (!drill) return;
    const current = Number(drill.durationMinutes) || 0;
    const next = Math.max(1, Math.min(120, current + delta));
    handleUpdateDrill(id, { durationMinutes: next });
  };

  return (
    <View style={styles.container}>
      {/* ─── Summary Header Banner ─── */}
      <Surface
        style={[
          styles.summaryHeader,
          { backgroundColor: theme.colors.elevation.level2 },
        ]}
        elevation={0}
      >
        <View style={styles.summaryLeft}>
          <Icon source="clipboard-list-outline" size={20} color={theme.colors.primary} />
          <Text
            variant="labelLarge"
            style={{ color: theme.colors.onSurface, fontWeight: '700' }}
          >
            {drills.length} {drills.length === 1 ? 'Drill' : 'Drills'} planned
          </Text>
        </View>
        <Chip
          compact
          icon="clock-outline"
          style={{ backgroundColor: theme.colors.primaryContainer }}
          textStyle={{
            color: theme.colors.primary,
            fontWeight: '700',
            fontSize: 12,
          }}
        >
          {totalMinutes} min total
        </Chip>
      </Surface>

      {/* ─── Rest between drills, for all drills at once ─── */}
      {drills.length > 1 && (
        <Surface
          style={[
            styles.restAllBox,
            { backgroundColor: theme.colors.elevation.level1, borderColor: theme.colors.outlineVariant },
          ]}
          elevation={0}
        >
          <RestPicker
            label="Rest between drills"
            icon="timer-sand"
            value={sharedRest}
            onChange={setRestForAll}
          />
          <Text variant="labelSmall" style={{ color: theme.colors.onSurfaceVariant }}>
            {sharedRest == null
              ? 'Each drill has its own rest. Pick one here to use it for every drill.'
              : 'Used after every drill. You can still change one drill below.'}
          </Text>
        </Surface>
      )}

      {/* ─── Drills List ─── */}
      {drills.map((drill, index) => {
        const catConfig = getCategoryConfig(drill.category);
        const sensorInfo = SENSOR_PROFILES[CATEGORY_SENSOR_PROFILE[drill.category]] ?? SENSOR_PROFILES.run;
        const readings = (REGIME_DEFAULT_METRICS[drill.category] ?? [])
          .map((m) => METRIC_DEFINITIONS[m].label)
          .join(' · ');
        const collapsed = collapseIds.includes(drill.id);
        const pickedWorkout = (drill.workouts ?? []).join(', ');
        const choosing = !pickedWorkout || choosingIds.includes(drill.id);

        if (!openIds.includes(drill.id)) {
          return (
            <DrillSummary
              key={drill.id}
              drill={drill}
              index={index}
              isLast={index === drills.length - 1}
              onEdit={() => openDrill(drill.id)}
              onRemove={() => handleRemoveDrill(drill.id)}
            />
          );
        }

        return (
          <Surface
            key={drill.id}
            style={[
              styles.drillCard,
              {
                backgroundColor: theme.colors.elevation.level1,
                borderColor: theme.colors.outlineVariant,
              },
            ]}
            elevation={0}
          >
            {/* Top row: Number, Category chip, Delete button */}
            <View style={styles.drillCardHeader}>
              <View style={styles.drillIndexBadge}>
                <Text
                  variant="labelSmall"
                  style={{ fontWeight: '700', color: theme.colors.onSurfaceVariant }}
                >
                  #{index + 1}
                </Text>
              </View>

              <View
                style={[
                  styles.categoryPill,
                  { backgroundColor: catConfig.bgColor },
                ]}
              >
                <Icon source={catConfig.icon} size={13} color={catConfig.color} />
                <Text
                  variant="labelSmall"
                  style={{
                    color: catConfig.color,
                    fontWeight: '700',
                    fontSize: 11,
                  }}
                >
                  {catConfig.label}
                </Text>
              </View>

              <View style={{ flex: 1 }} />

              <Button
                compact
                mode="text"
                icon="check"
                onPress={() => foldDrill(drill.id)}
                labelStyle={{ fontWeight: '700', marginVertical: 4 }}
                accessibilityLabel={`Done editing drill ${index + 1}`}
              >
                Done
              </Button>
              <IconButton
                icon="trash-can-outline"
                size={18}
                iconColor={theme.colors.error}
                onPress={() => handleRemoveDrill(drill.id)}
                style={styles.deleteButton}
                accessibilityLabel={`Remove drill ${index + 1}`}
              />
            </View>
            <RestPicker
                label="Rest before the next drill"
                value={restAfterDrill(drill)}
                onChange={(v) => handleUpdateDrill(drill.id, { restAfterSeconds: v })}
              />

            {/* Workout picked: one line with Change instead of the search, types and list */}
            {!choosing && (
              <View style={[styles.pickedRow, { borderColor: catConfig.color + '55', backgroundColor: catConfig.bgColor + '55' }]}>
                <Icon source="check-circle" size={18} color={catConfig.color} />
                <View style={{ flex: 1 }}>
                  <Text variant="titleSmall" numberOfLines={2} style={{ fontWeight: '700', color: theme.colors.onSurface }}>
                    {pickedWorkout}
                  </Text>
                  <Text variant="labelSmall" numberOfLines={1} style={{ color: theme.colors.onSurfaceVariant }}>
                    Tracks: {readings}
                  </Text>
                </View>
                <Button
                  compact
                  mode="text"
                  icon="swap-horizontal"
                  onPress={() => showChooser(drill.id)}
                  labelStyle={{ fontWeight: '700', marginVertical: 4 }}
                  textColor={catConfig.color}
                  accessibilityLabel={`Change the workout of drill ${index + 1}`}
                >
                  Change
                </Button>
              </View>
            )}
            {choosing && pickedWorkout ? (
              <View style={styles.choosingHead}>
                <Text variant="labelMedium" style={{ flex: 1, color: theme.colors.onSurfaceVariant, fontWeight: '600' }}>
                  Untick {pickedWorkout} to pick another
                </Text>
                <Button compact mode="text" onPress={() => hideChooser(drill.id)} labelStyle={{ fontWeight: '700', marginVertical: 4 }}>
                  Keep it
                </Button>
              </View>
            ) : null}
            {choosing && (
            <>
            {/* Search every drill type by name: shows which type a drill is in */}
            <DrillSearch
              drill={drill}
              index={index}
              query={queries[drill.id] ?? ''}
              onQuery={(text) => setQueries((prev) => ({ ...prev, [drill.id]: text }))}
              onPick={(category, name) => pickFromSearch(drill, category, name)}
              lockedReason={(category, name) => lockedReason(drill, category, name)}
            />

            {/* Category Selector Carousel */}
            <DrillTypeCarousel
              categories={CATEGORIES}
              config={CATEGORY_CONFIG}
              selected={drill.category}
              onSelect={(cat) => {
                // A new category means a new workout list, so clear the old picks; sets × reps
                // only fit drill types the watch counts
                setQueries((prev) => ({ ...prev, [drill.id]: '' }));
                handleUpdateDrill(drill.id, {
                  category: cat,
                  workouts: [],
                  ...(drillHasSetsReps(cat) ? {} : { sets: undefined, reps: undefined, restSeconds: undefined }),
                });
              }}
            />

            {/* What the watch measures for this drill type */}
            <View style={[styles.sensorBox, { borderColor: theme.colors.outlineVariant }]}>
              <Icon source="watch-variant" size={16} color={catConfig.color} />
              <View style={{ flex: 1 }}>
                <Text variant="labelSmall" style={{ color: theme.colors.onSurface, fontWeight: '700' }}>
                  Tracks: {readings}
                </Text>
                <Text variant="labelSmall" style={{ color: theme.colors.onSurfaceVariant }}>
                  Watch sensors: {sensorInfo.sensors}
                </Text>
              </View>
            </View>

            {/* Drills the watch can track for the selected type */}
            <View style={styles.suggestionsBox}>
              <Pressable
                onPress={() => toggleSuggestions(drill.id)}
                style={styles.suggestionsHeader}
              >
                <Icon source="lightbulb-on-outline" size={16} color={catConfig.color} />
                <Text
                  variant="labelLarge"
                  style={{ flex: 1, color: theme.colors.onSurface, fontWeight: '700' }}
                >
                  {catConfig.label} drills
                </Text>
                {(drill.workouts?.length ?? 0) > 0 && (
                  <Text
                    variant="labelSmall"
                    style={{ color: catConfig.color, fontWeight: '700' }}
                  >
                    {drill.workouts?.length} selected
                  </Text>
                )}
                <Icon
                  source={collapsed ? 'chevron-down' : 'chevron-up'}
                  size={18}
                  color={theme.colors.onSurfaceVariant}
                />
              </Pressable>

              {!collapsed && (
                <WorkoutCarousel
                  category={drill.category}
                  workouts={WORKOUT_SUGGESTIONS[drill.category] || []}
                  picked={drill.workouts ?? []}
                  color={catConfig.color}
                  bgColor={catConfig.bgColor}
                  onToggle={(name) => toggleWorkout(drill, name)}
                  lockedReason={(name) => lockedReason(drill, drill.category, name)}
                />
              )}
            </View>
            </>
            )}

            {/* Duration Row with Steppers */}
            <View style={styles.durationRow}>
              <Text
                variant="labelMedium"
                style={{ color: theme.colors.onSurfaceVariant, fontWeight: '600' }}
              >
                Duration:
              </Text>

              <View style={styles.durationControls}>
                <IconButton
                  icon="minus"
                  size={16}
                  mode="contained-tonal"
                  onPress={() => adjustDuration(drill.id, -5)}
                  style={styles.stepperButton}
                />

                <TextInput
                  mode="outlined"
                  value={String(drill.durationMinutes || '')}
                  onChangeText={(val) => {
                    const num = parseInt(val.replace(/[^0-9]/g, ''), 10);
                    handleUpdateDrill(drill.id, {
                      durationMinutes: isNaN(num) ? 0 : num,
                    });
                  }}
                  keyboardType="numeric"
                  right={<TextInput.Affix text="min" />}
                  style={styles.durationInput}
                  outlineStyle={styles.durationOutline}
                  dense
                />

                <IconButton
                  icon="plus"
                  size={16}
                  mode="contained-tonal"
                  onPress={() => adjustDuration(drill.id, 5)}
                  style={styles.stepperButton}
                />
              </View>

              {/* Quick duration presets */}
              <View style={styles.presetsRow}>
                {[5, 10, 15, 20, 30, 45].map((preset) => {
                  const isSelected = drill.durationMinutes === preset;
                  return (
                    <Pressable
                      key={preset}
                      onPress={() =>
                        handleUpdateDrill(drill.id, { durationMinutes: preset })
                      }
                      style={[
                        styles.presetButton,
                        {
                          backgroundColor: isSelected
                            ? theme.colors.primaryContainer
                            : theme.colors.elevation.level2,
                          borderColor: isSelected
                            ? theme.colors.primary
                            : theme.colors.outlineVariant,
                        },
                      ]}
                    >
                      <Text
                        style={[
                          styles.presetButtonText,
                          {
                            color: isSelected
                              ? theme.colors.primary
                              : theme.colors.onSurfaceVariant,
                            fontWeight: isSelected ? '700' : '600',
                          },
                        ]}
                      >
                        {preset}m
                      </Text>
                    </Pressable>
                  );
                })}
              </View>
            </View>

            {/* Optional sets × reps target (drills the watch counts) */}
            {drillHasSetsReps(drill.category) && (
              <SetsRepsEditor
                drill={drill}
                color={catConfig.color}
                onChange={(updates) => handleUpdateDrill(drill.id, updates)}
                expanded={targetOpenIds.includes(drill.id)}
                onExpand={(open) =>
                  setTargetOpenIds((prev) =>
                    open ? (prev.includes(drill.id) ? prev : [...prev, drill.id]) : prev.filter((x) => x !== drill.id)
                  )
                }
              />
            )}

          </Surface>
        );
      })}

      {/* ─── Empty State ─── */}
      {drills.length === 0 && (
        <Surface
          style={[
            styles.emptyState,
            {
              backgroundColor: theme.colors.elevation.level1,
              borderColor: theme.colors.outlineVariant,
            },
          ]}
          elevation={0}
        >
          <Icon source="clipboard-text-outline" size={32} color={theme.colors.primary} />
          <Text
            variant="bodyMedium"
            style={{ color: theme.colors.onSurface, fontWeight: '700' }}
          >
            No drills added yet
          </Text>
          <Text
            variant="bodySmall"
            style={{ color: theme.colors.onSurfaceVariant, textAlign: 'center' }}
          >
            Add a block for each part of the session. Pick a drill type, the drills to do, and how long it lasts.
          </Text>
        </Surface>
      )}

      {/* ─── Add Custom Drill Button ─── */}
      <Button
        mode="contained-tonal"
        icon="plus"
        onPress={handleAddDrill}
        style={styles.addCustomButton}
        contentStyle={{ paddingVertical: 6 }}
        labelStyle={{ fontWeight: '700' }}
      >
        Add drill
      </Button>    </View>
  );
}

// ─── Folded drill ─────────────────────────────────────────────

/** A drill the coach finished: its workout and plan on one card, with Edit to open it again */
function DrillSummary({
  drill,
  index,
  isLast,
  onEdit,
  onRemove,
}: {
  drill: DrillItem;
  index: number;
  isLast: boolean;
  onEdit: () => void;
  onRemove: () => void;
}) {
  const theme = useTheme();
  const cfg = getCategoryConfig(drill.category);
  const workout = (drill.workouts ?? []).join(', ');
  const total = drillHasSetsReps(drill.category) ? drillTargetTotal(drill) : null;
  const details = [
    `${Number(drill.durationMinutes) || 0} min`,
    total != null ? `${drill.sets} sets × ${drill.reps} ${drillCountUnit(drill.category, drillWorkoutNames(drill))}` : null,
    isLast ? null : restAfterDrill(drill) > 0 ? `${formatRest(restAfterDrill(drill))} rest after` : 'no rest after',
  ]
    .filter(Boolean)
    .join(' · ');

  return (
    <Surface
      style={[
        styles.drillCard,
        styles.drillSummary,
        { backgroundColor: theme.colors.elevation.level1, borderColor: theme.colors.outlineVariant },
      ]}
      elevation={0}
    >
      <Pressable
        onPress={onEdit}
        style={styles.drillSummaryMain}
        accessibilityRole="button"
        accessibilityLabel={`Drill ${index + 1}: ${workout || 'no workout picked'}, ${details}. Edit`}
      >
        <View style={styles.drillCardHeader}>
          <View style={styles.drillIndexBadge}>
            <Text variant="labelSmall" style={{ fontWeight: '700', color: theme.colors.onSurfaceVariant }}>
              #{index + 1}
            </Text>
          </View>
          <View style={[styles.categoryPill, { backgroundColor: cfg.bgColor }]}>
            <Icon source={cfg.icon} size={13} color={cfg.color} />
            <Text variant="labelSmall" style={{ color: cfg.color, fontWeight: '700', fontSize: 11 }}>
              {cfg.label}
            </Text>
          </View>
        </View>
        <Text
          variant="titleSmall"
          numberOfLines={2}
          style={{ fontWeight: '700', color: workout ? theme.colors.onSurface : theme.colors.error }}
        >
          {workout || 'No workout picked yet'}
        </Text>
        <Text variant="labelSmall" style={{ color: theme.colors.onSurfaceVariant }}>
          {details}
        </Text>
      </Pressable>
      <View style={styles.drillSummaryActions}>
        <Button
          compact
          mode="contained-tonal"
          icon="pencil"
          onPress={onEdit}
          labelStyle={{ fontWeight: '700', marginVertical: 4 }}
          accessibilityLabel={`Edit drill ${index + 1}`}
        >
          Edit
        </Button>
        <IconButton
          icon="trash-can-outline"
          size={18}
          iconColor={theme.colors.error}
          onPress={onRemove}
          style={styles.deleteButton}
          accessibilityLabel={`Remove drill ${index + 1}`}
        />
      </View>
    </Surface>
  );
}

// ─── Sets × reps ──────────────────────────────────────────────

function SetsRepsEditor({
  drill,
  color,
  onChange,
  expanded,
  onExpand,
}: {
  drill: DrillItem;
  color: string;
  onChange: (updates: Partial<DrillItem>) => void;
  /** Steppers shown; otherwise one line with Edit */
  expanded: boolean;
  onExpand: (open: boolean) => void;
}) {
  const theme = useTheme();
  const unit = drillCountUnit(drill.category, drillWorkoutNames(drill));
  const total = drillTargetTotal(drill);

  if (total == null) {
    return (
      <Button
        mode="outlined"
        icon="counter"
        compact
        onPress={() => {
          onChange(DEFAULT_TARGET);
          onExpand(true);
        }}
        style={styles.addTargetButton}
        textColor={color}
      >
        Add sets & {unit} (optional)
      </Button>
    );
  }

  const restText = drill.restSeconds ? `${formatRest(drill.restSeconds)} rest between sets` : 'no rest between sets';

  if (!expanded) {
    return (
      <View style={[styles.targetBox, styles.targetHeader, { borderColor: color + '55' }]}>
        <Icon source="counter" size={16} color={color} />
        <View style={{ flex: 1 }}>
          <Text variant="labelLarge" style={{ fontWeight: '700', color: theme.colors.onSurface }}>
            {drill.sets} sets × {drill.reps} {unit}
          </Text>
          <Text variant="labelSmall" style={{ color: theme.colors.onSurfaceVariant }}>
            {restText}
          </Text>
        </View>
        <Button
          compact
          mode="text"
          icon="pencil"
          onPress={() => onExpand(true)}
          labelStyle={{ fontWeight: '700', marginVertical: 4 }}
          textColor={color}
          accessibilityLabel={`Edit sets and ${unit}`}
        >
          Edit
        </Button>
      </View>
    );
  }

  return (
    <View style={[styles.targetBox, { borderColor: color + '55' }]}>
      <View style={styles.targetHeader}>
        <Icon source="counter" size={16} color={color} />
        <Text variant="labelLarge" style={{ flex: 1, fontWeight: '700', color: theme.colors.onSurface }}>
          {drill.sets} sets × {drill.reps} {unit}
        </Text>
        <Pressable onPress={() => onExpand(false)} hitSlop={8} accessibilityRole="button" accessibilityLabel={`Done editing sets and ${unit}`}>
          <Text variant="labelSmall" style={{ color, fontWeight: '700' }}>
            Done
          </Text>
        </Pressable>
        <Pressable
          onPress={() => onChange({ sets: undefined, reps: undefined, restSeconds: undefined })}
          hitSlop={8}
        >
          <Text variant="labelSmall" style={{ color: theme.colors.error, fontWeight: '700' }}>
            Remove
          </Text>
        </Pressable>
      </View>
      <Stepper
        label="Sets"
        value={drill.sets ?? 0}
        min={1}
        max={10}
        step={1}
        onChange={(v) => onChange({ sets: v })}
      />
      <Stepper
        label={unit === 'jumps' ? 'Jumps per set' : unit === 'cones' ? 'Cones per set' : 'Reps per set'}
        value={drill.reps ?? 0}
        min={1}
        max={100}
        step={1}
        onChange={(v) => onChange({ reps: v })}
      />
      <Stepper
        label="Rest between sets"
        value={drill.restSeconds ?? 0}
        min={0}
        max={300}
        step={15}
        suffix="s"
        onChange={(v) => onChange({ restSeconds: v })}
      />
      <Text variant="labelSmall" style={{ color: theme.colors.onSurfaceVariant }}>
        Done one set at a time:{' '}
        {drillSetsByHand(drill.category, drillWorkoutNames(drill))
          ? 'the athlete taps Set done on the watch after each set'
          : `the watch counts each set's ${unit}`}
        , then rests before the next set. Workload (ACWR) still uses the drill time.
      </Text>
    </View>
  );
}

// ─── Rest between drills (minutes) ────────────────────────────

const REST_MINUTE_PRESETS = [0, 1, 2, 3, 4, 5];
const REST_MAX_S = 600;
const REST_STEP_S = 30;

/** 0 → "No rest", 90 → "1 min 30 s", 120 → "2 min", 45 → "45 s" */
export function formatRest(seconds: number): string {
  if (seconds <= 0) return 'No rest';
  const m = Math.floor(seconds / 60);
  const s = seconds % 60;
  if (m === 0) return `${s} s`;
  return s === 0 ? `${m} min` : `${m} min ${s} s`;
}

/**
 * Rest picked in minutes (0–5 min chips), with − / + for half minutes up to 10 min.
 * `value` null = the drills differ (nothing selected yet).
 */
function RestPicker({
  label,
  value,
  onChange,
  icon,
}: {
  label: string;
  value: number | null;
  onChange: (seconds: number) => void;
  icon?: string;
}) {
  const theme = useTheme();
  const clamp = (v: number) => Math.max(0, Math.min(REST_MAX_S, v));
  const current = value ?? 0;
  return (
    <View style={{ gap: 6 }}>
      <View style={styles.stepperRow}>
        {icon ? <Icon source={icon} size={16} color={theme.colors.primary} /> : null}
        <Text variant="labelMedium" style={{ flex: 1, color: theme.colors.onSurfaceVariant, fontWeight: '600' }}>
          {label}
        </Text>
        <IconButton
          icon="minus"
          size={16}
          mode="contained-tonal"
          onPress={() => onChange(clamp(current - REST_STEP_S))}
          disabled={value != null && current <= 0}
          style={styles.stepperButton}
          accessibilityLabel={`Less ${label.toLowerCase()}`}
        />
        <Text
          variant="labelLarge"
          style={{ minWidth: 86, textAlign: 'center', fontWeight: '700', color: theme.colors.onSurface }}
          accessibilityLabel={`${label}: ${value == null ? 'differs by drill' : formatRest(current)}`}
        >
          {value == null ? 'Varies' : formatRest(current)}
        </Text>
        <IconButton
          icon="plus"
          size={16}
          mode="contained-tonal"
          onPress={() => onChange(clamp(current + REST_STEP_S))}
          disabled={current >= REST_MAX_S}
          style={styles.stepperButton}
          accessibilityLabel={`More ${label.toLowerCase()}`}
        />
      </View>
      <View style={styles.presetsRow}>
        {REST_MINUTE_PRESETS.map((min) => {
          const isSelected = value === min * 60;
          return (
            <Pressable
              key={min}
              onPress={() => onChange(min * 60)}
              accessibilityRole="button"
              accessibilityState={{ selected: isSelected }}
              accessibilityLabel={min === 0 ? 'No rest' : `${min} minute${min === 1 ? '' : 's'} rest`}
              style={[
                styles.presetButton,
                {
                  backgroundColor: isSelected ? theme.colors.primaryContainer : theme.colors.elevation.level2,
                  borderColor: isSelected ? theme.colors.primary : theme.colors.outlineVariant,
                },
              ]}
            >
              <Text
                style={[
                  styles.presetButtonText,
                  {
                    color: isSelected ? theme.colors.primary : theme.colors.onSurfaceVariant,
                    fontWeight: isSelected ? '700' : '600',
                  },
                ]}
              >
                {min === 0 ? 'None' : `${min}m`}
              </Text>
            </Pressable>
          );
        })}
      </View>
    </View>
  );
}

function Stepper({
  label,
  value,
  min,
  max,
  step,
  suffix,
  onChange,
}: {
  label: string;
  value: number;
  min: number;
  max: number;
  step: number;
  suffix?: string;
  onChange: (v: number) => void;
}) {
  const theme = useTheme();
  const clamp = (v: number) => Math.max(min, Math.min(max, v));
  return (
    <View style={styles.stepperRow}>
      <Text variant="labelMedium" style={{ flex: 1, color: theme.colors.onSurfaceVariant, fontWeight: '600' }}>
        {label}
      </Text>
      <IconButton
        icon="minus"
        size={16}
        mode="contained-tonal"
        onPress={() => onChange(clamp(value - step))}
        disabled={value <= min}
        style={styles.stepperButton}
        accessibilityLabel={`Less ${label.toLowerCase()}`}
      />
      <TextInput
        mode="outlined"
        value={String(value)}
        onChangeText={(val) => {
          const num = parseInt(val.replace(/[^0-9]/g, ''), 10);
          onChange(isNaN(num) ? min : clamp(num));
        }}
        keyboardType="numeric"
        right={suffix ? <TextInput.Affix text={suffix} /> : undefined}
        style={styles.stepperInput}
        outlineStyle={styles.durationOutline}
        dense
        accessibilityLabel={label}
      />
      <IconButton
        icon="plus"
        size={16}
        mode="contained-tonal"
        onPress={() => onChange(clamp(value + step))}
        disabled={value >= max}
        style={styles.stepperButton}
        accessibilityLabel={`More ${label.toLowerCase()}`}
      />
    </View>
  );
}

// ─── Styles ───────────────────────────────────────────────────

const styles = StyleSheet.create({
  container: {
    gap: 12,
    marginBottom: 8,
  },
  summaryHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: 14,
    paddingVertical: 10,
    borderRadius: 12,
    marginBottom: 4,
  },
  summaryLeft: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
  },
  drillCard: {
    borderRadius: 16,
    borderWidth: 1,
    padding: 12,
    gap: 8,
  },
  drillCardHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
  },
  drillSummary: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
  },
  drillSummaryMain: {
    flex: 1,
    gap: 4,
  },
  drillSummaryActions: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 2,
  },
  drillIndexBadge: {
    paddingHorizontal: 6,
    paddingVertical: 2,
    borderRadius: 6,
    backgroundColor: 'rgba(0,0,0,0.06)',
  },
  categoryPill: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: 8,
    paddingVertical: 3,
    borderRadius: 12,
    gap: 4,
  },
  deleteButton: {
    margin: 0,
  },
  categoryRow: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 6,
    marginTop: 2,
  },
  categoryPillButton: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: 10,
    paddingVertical: 6,
    borderRadius: 20,
    borderWidth: 1,
    gap: 5,
  },
  categoryPillText: {
    fontSize: 12,
    lineHeight: 16,
    includeFontPadding: false,
  },
  pickedRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    borderWidth: 1,
    borderRadius: 12,
    paddingLeft: 10,
    paddingVertical: 6,
  },
  choosingHead: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
  },
  sensorBox: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    borderWidth: 1,
    borderRadius: 10,
    paddingHorizontal: 10,
    paddingVertical: 6,
  },
  suggestionsBox: {
    gap: 6,
    marginTop: 4,
  },
  searchBox: {
    gap: 6,
  },
  searchBar: {
    height: 42,
    borderRadius: 12,
  },
  searchRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    borderWidth: 1,
    borderRadius: 12,
    paddingHorizontal: 10,
    paddingVertical: 8,
  },
  searchInput: {
    minHeight: 0,
    fontSize: 14,
  },
  noMatch: {
    paddingVertical: 12,
    textAlign: 'center',
  },
  suggestionsHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    paddingVertical: 4,
  },
  workoutRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    borderWidth: 1,
    borderRadius: 12,
    padding: 10,
  },
  workoutRight: {
    alignItems: 'center',
    gap: 2,
  },
  durationRow: {
    marginTop: 6,
    gap: 8,
  },
  durationControls: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
  },
  stepperButton: {
    margin: 0,
    width: 34,
    height: 34,
  },
  durationInput: {
    width: 105,
    backgroundColor: 'transparent',
    height: 44,
  },
  durationOutline: {
    borderRadius: 8,
  },
  presetsRow: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 6,
    marginTop: 2,
  },
  presetButton: {
    paddingHorizontal: 12,
    paddingVertical: 6,
    borderRadius: 10,
    borderWidth: 1,
    alignItems: 'center',
    justifyContent: 'center',
  },
  presetButtonText: {
    fontSize: 12,
    lineHeight: 16,
    includeFontPadding: false,
  },
  addTargetButton: {
    borderRadius: 10,
    alignSelf: 'flex-start',
    marginTop: 4,
  },
  targetBox: {
    borderWidth: 1,
    borderRadius: 12,
    padding: 10,
    gap: 6,
    marginTop: 4,
  },
  targetHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
  },
  stepperRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
  },
  restAllBox: {
    borderRadius: 14,
    borderWidth: 1,
    padding: 12,
    gap: 6,
  },
  stepperInput: {
    width: 76,
    backgroundColor: 'transparent',
    height: 40,
    textAlign: 'center',
  },
  emptyState: {
    borderRadius: 16,
    borderWidth: 1,
    borderStyle: 'dashed',
    padding: 24,
    alignItems: 'center',
    justifyContent: 'center',
    gap: 8,
    marginVertical: 4,
  },
  addCustomButton: {
    borderRadius: 14,
    marginTop: 6,
  },
});
