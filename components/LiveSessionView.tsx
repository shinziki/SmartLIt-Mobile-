import { useIsFocused } from '@react-navigation/native';
import React, { useEffect, useRef, useState } from 'react';
import { Animated, AppState, Easing, Pressable, StyleSheet, View } from 'react-native';
import { useReducedMotion } from 'react-native-reanimated';
import { Button, Divider, Icon, IconButton, ProgressBar, Surface, Text, useTheme } from 'react-native-paper';

import { getCategoryConfig } from '@/components/DrillsEditor';
import {
  METRIC_DEFINITIONS,
  MetricType,
  REGIME_GUIDES,
  getDrillTargetMetrics,
  normalizeCategory,
} from '@/constants/regimes';
import {
  drillCountsCones,
  drillCountsJumps,
  drillSetPlan,
  drillSetsByHand,
  drillTargetPercent,
  formatCountVsTarget,
  formatDrillTarget,
} from '@/lib/drillTargets';
import { LiveDetail, liveDetailOf } from '@/lib/liveDetail';
import type { SessionDrill } from '@/lib/sessionService';
import type { LiveTrackingState } from '@/lib/trackingService';

/**
 * The live session view: the current drill, its two main numbers, heart rate and the
 * session totals. The athlete's live screen shows it from the watch; the coach's live
 * athlete screen shows the same thing from what the athlete's phone uploads
 * ([LiveDetail], every few seconds), so both see exactly the same screen.
 */

export type { LiveDetail };

/** Everything the view shows. */
export interface LiveViewData extends LiveDetail {
  drills: SessionDrill[];
  elapsedSeconds: number;
  heartRate: number;
  onWrist: boolean;
  paused: boolean;
  /** Session total (AU) */
  playerLoadAU: number;
  jumpsRejected: number;
}

/** The view's data for the athlete's own running session. */
export function liveViewDataOf(st: LiveTrackingState, drillSeconds: number): LiveViewData {
  return {
    ...liveDetailOf(st, drillSeconds),
    drills: st.drills,
    elapsedSeconds: st.elapsedSeconds,
    heartRate: st.heartRate,
    onWrist: st.isWatchOnWrist,
    paused: st.isPaused,
    playerLoadAU: st.playerLoadAU,
    jumpsRejected: st.watchJumpsRejected,
  };
}

/** Buttons only the athlete has (the coach's view only watches). */
export interface LiveViewControls {
  onPrevDrill: () => void;
  onNextDrill: () => void;
  onSetDone: () => void;
  setDoneDisabled: boolean;
}

export function formatDuration(totalSecs: number): string {
  const secs = Math.max(0, Math.floor(totalSecs));
  const m = Math.floor(secs / 60);
  const s = secs % 60;
  return `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
}

export function formatMeters(meters: number): string {
  if (meters >= 1000) return `${(meters / 1000).toFixed(2)} km`;
  if (meters < 10) return `${meters.toFixed(1)} m`;
  return `${Math.round(meters)} m`;
}

export function getHeartRateZone(bpm: number): { label: string; color: string; zoneNum: number } {
  if (bpm <= 0) return { label: 'Resting', color: '#9E9E9E', zoneNum: 0 };
  if (bpm < 100) return { label: 'Warm-up', color: '#4CAF50', zoneNum: 1 };
  if (bpm < 135) return { label: 'Fat Burn', color: '#00BCD4', zoneNum: 2 };
  if (bpm < 160) return { label: 'Aerobic', color: '#FF9800', zoneNum: 3 };
  if (bpm < 175) return { label: 'Anaerobic', color: '#E91E63', zoneNum: 4 };
  return { label: 'Maximum', color: '#F44336', zoneNum: 5 };
}

/** True while the app is in the foreground (native animation loops stop in the background). */
function useAppActive(): boolean {
  const [active, setActive] = useState(AppState.currentState === 'active');
  useEffect(() => {
    const sub = AppState.addEventListener('change', (st) => setActive(st === 'active'));
    return () => sub.remove();
  }, []);
  return active;
}

/**
 * The live animations: a heart that beats at the athlete's own heart rate and the drill's
 * icons breathing while the session runs. They were lost when the live screen became this
 * shared view (QA 2026-12-03): its loops started once, when the view first appeared, and a
 * screen that stays mounted (tab blurred, app in the background) never started them again.
 * Here they (re)start whenever the view is on screen, live and the app in the foreground.
 */
function useLiveAnimations(live: boolean, bpm: number) {
  const heartBeat = useRef(new Animated.Value(1)).current;
  const breathe = useRef(new Animated.Value(1)).current;
  const focused = useIsFocused();
  const appActive = useAppActive();
  const reduceMotion = useReducedMotion();
  const running = live && focused && appActive && !reduceMotion;
  // Beat at the measured rate (rounded, so each new reading doesn't restart it); an even
  // resting rhythm until there is one
  const beatMs = bpm > 0 ? Math.round(60_000 / Math.min(200, Math.max(40, Math.round(bpm / 5) * 5))) : 900;

  useEffect(() => {
    if (!running) {
      heartBeat.setValue(1);
      return;
    }
    const t = (toValue: number, duration: number) =>
      Animated.timing(heartBeat, { toValue, duration, easing: Easing.out(Easing.quad), useNativeDriver: true });
    // "Lub-dub", then rest until the next beat
    const loop = Animated.loop(
      Animated.sequence([t(1.22, 110), t(1, 110), t(1.12, 90), t(1, 120), Animated.delay(Math.max(0, beatMs - 430))])
    );
    loop.start();
    return () => loop.stop();
  }, [running, beatMs, heartBeat]);

  useEffect(() => {
    if (!running) {
      breathe.setValue(1);
      return;
    }
    const t = (toValue: number) =>
      Animated.timing(breathe, { toValue, duration: 900, easing: Easing.inOut(Easing.sin), useNativeDriver: true });
    const loop = Animated.loop(Animated.sequence([t(1.1), t(1)]));
    loop.start();
    return () => loop.stop();
  }, [running, breathe]);

  return { heartBeat, breathe };
}

function setPlanOf(drill: SessionDrill | null | undefined) {
  return drill ? drillSetPlan({ ...drill, category: normalizeCategory(drill.category) }) : null;
}

export default function LiveSessionView({
  data,
  controls,
  totalsOpen = false,
}: {
  data: LiveViewData;
  controls?: LiveViewControls;
  /** Session totals start open (the coach's view: the coach is there to see the details) */
  totalsOpen?: boolean;
}) {
  const theme = useTheme();
  const [showTotals, setShowTotals] = useState(totalsOpen);

  const currentDrill = data.drills[data.drillIndex] ?? null;
  const category = normalizeCategory(currentDrill?.category);
  const regimeConfig = getCategoryConfig(category);
  const regimeGuide = REGIME_GUIDES[category];
  const targetMetrics = getDrillTargetMetrics(currentDrill);
  const tracksJumps = targetMetrics.includes('jumps');
  const allocatedMinutes = currentDrill?.durationMinutes;
  const drillProgress = Math.min(1, data.drillSeconds / ((allocatedMinutes || 10) * 60));
  const hrZone = getHeartRateZone(data.heartRate);
  const hrKnown = data.onWrist && data.heartRate > 0;
  const drill = data.drill;
  const plan = setPlanOf(currentDrill);
  // Moving while on the wrist and not paused: the screen is "live"
  const live = !data.paused && data.onWrist;
  const { heartBeat, breathe } = useLiveAnimations(live, hrKnown ? data.heartRate : 0);
  const nextDrill = data.drills[data.drillIndex + 1] ?? null;
  const nextCategory = normalizeCategory(nextDrill?.category);
  const nextConfig = getCategoryConfig(nextCategory);

  const speedKmh =
    data.speedKmh != null
      ? data.speedKmh.toFixed(1)
      : data.elapsedSeconds > 0
        ? ((data.totals.meters / data.elapsedSeconds) * 3.6).toFixed(1)
        : '0.0';
  const spm =
    data.cadenceSpm != null
      ? Math.round(data.cadenceSpm)
      : data.elapsedSeconds > 5
        ? Math.round((data.totals.steps / data.elapsedSeconds) * 60)
        : 0;

  // The drill's two main numbers: its own reading, and its load
  const metric1: MetricType =
    targetMetrics.find((m) => !['heartRate', 'playerLoad', 'recovery'].includes(m)) ||
    (targetMetrics.includes('recovery') ? 'recovery' : 'steps');
  const metric2: MetricType = 'playerLoad';

  const heroCard = (metricKey: MetricType) => {
    const def = METRIC_DEFINITIONS[metricKey] || METRIC_DEFINITIONS.heartRate;
    let mainValue = '';
    let subText = '';
    let subIcon = 'information-outline';
    switch (metricKey) {
      case 'heartRate':
        if (data.hrSensorOff) {
          mainValue = '--';
          subText = 'Heart rate is off on the watch';
          subIcon = 'heart-off';
        } else if (!hrKnown) {
          mainValue = '--';
          subText = data.onWrist ? 'Acquiring pulse…' : 'Off wrist';
          subIcon = 'heart-broken';
        } else {
          mainValue = `${data.heartRate}`;
          subText = `${hrZone.label} · Peak ${drill.peakHeartRate > 0 ? drill.peakHeartRate : data.heartRate} bpm`;
          subIcon = 'heart-pulse';
        }
        break;
      case 'steps':
        mainValue = drill.steps.toLocaleString();
        subText = `${spm} spm · Total ${data.totals.steps.toLocaleString()}`;
        subIcon = 'speedometer';
        break;
      case 'distance':
        mainValue = formatMeters(drill.meters);
        subText = `${speedKmh} km/h · Total ${formatMeters(data.totals.meters)}`;
        subIcon = 'run-fast';
        break;
      case 'jumps':
      case 'reps': {
        const count = metricKey === 'jumps' ? drill.jumps : drill.reps;
        if (plan) {
          // This set's count against the reps per set
          const allDone = data.setsDone >= plan.sets;
          const inSet = allDone ? plan.reps : Math.max(0, count - (data.setBase < 0 ? count : data.setBase));
          mainValue = `${Math.min(inSet, plan.reps)} / ${plan.reps}`;
          subText = allDone
            ? `All ${plan.sets} sets done · ${count} in this drill`
            : `Set ${data.setsDone + 1} of ${plan.sets} · ${count} in this drill`;
        } else {
          mainValue = formatCountVsTarget(count, currentDrill);
          const target = formatDrillTarget(currentDrill, true);
          subText = target
            ? `Target ${target} · ${drillTargetPercent(count, currentDrill)}% done`
            : `Total ${metricKey === 'jumps' ? data.totals.jumps : data.totals.reps}`;
        }
        subIcon = metricKey === 'jumps' ? 'human-male-height' : 'counter';
        break;
      }
      case 'playerLoad':
        mainValue = `${drill.playerLoadAU}`;
        subText = `This drill · Total ${data.playerLoadAU} AU`;
        subIcon = 'lightning-bolt';
        break;
      case 'speed':
        mainValue = `${speedKmh} km/h`;
        subText = `${spm} spm`;
        subIcon = 'speedometer';
        break;
      case 'recovery':
        if (!hrKnown) {
          mainValue = '--';
          subText = 'Waiting for a pulse reading';
          subIcon = 'heart-broken';
        } else {
          mainValue = `-${drill.hrRecoveryDrop} bpm`;
          subText = `Peak ${drill.peakHeartRate > 0 ? drill.peakHeartRate : data.heartRate} → ${data.heartRate} bpm`;
          subIcon = 'arrow-down-bold-circle-outline';
        }
        break;
    }
    return (
      <Surface
        key={metricKey}
        style={[styles.heroCard, { backgroundColor: theme.colors.elevation.level2, borderColor: def.color + '40' }]}
        elevation={1}
      >
        <View style={styles.heroHeaderRow}>
          <Animated.View
            style={[
              styles.heroIconBadge,
              { backgroundColor: def.bgColor, transform: [{ scale: metricKey === 'heartRate' && hrKnown ? heartBeat : breathe }] },
            ]}
          >
            <Icon source={def.icon} size={20} color={def.color} />
          </Animated.View>
          <Text variant="labelSmall" style={[styles.heroMetricLabel, { color: def.color, flex: 1 }]}>
            {def.shortLabel}
          </Text>
        </View>
        <View style={{ marginVertical: 6 }}>
          <Text variant="displaySmall" style={[styles.heroMetricValue, { color: theme.colors.onSurface }]}>
            {mainValue}
          </Text>
          <Text variant="labelSmall" style={{ color: theme.colors.onSurfaceVariant }}>
            {def.unit}
          </Text>
        </View>
        <View style={styles.heroSubRow}>
          <Icon source={subIcon} size={13} color={theme.colors.onSurfaceVariant} />
          <Text variant="labelSmall" style={{ color: theme.colors.onSurfaceVariant, fontSize: 11, flexShrink: 1 }} numberOfLines={1}>
            {subText}
          </Text>
        </View>
      </Surface>
    );
  };

  // Sets the watch can't count (runs, shuttles…) and cones: shown in the drill card
  const setRow = (() => {
    if (!plan || !currentDrill) return null;
    const byHand = drillSetsByHand(category, currentDrill.name);
    const cones = !byHand && drillCountsCones(currentDrill.name);
    if (!byHand && !cones) return null;
    const allDone = data.setsDone >= plan.sets;
    const count = byHand ? data.setTaps * plan.reps : drillCountsJumps(category) ? drill.jumps : drill.reps;
    const inSet = allDone ? plan.reps : Math.max(0, count - (data.setBase < 0 ? count : data.setBase));
    return (
      <View style={styles.setByHandRow}>
        <View style={{ flex: 1 }}>
          <Text variant="labelLarge" style={{ fontWeight: '800', color: '#0F172A' }}>
            {allDone
              ? `All ${plan.sets} sets done`
              : cones
                ? `Set ${data.setsDone + 1} of ${plan.sets} · ${Math.min(inSet, plan.reps)} / ${plan.reps} cones`
                : `Set ${data.setsDone + 1} of ${plan.sets} · ${plan.reps} reps`}
          </Text>
          {byHand && !allDone && controls && (
            <Text variant="labelSmall" style={{ color: '#475569' }}>
              Tap Set done here or on the watch after each set
            </Text>
          )}
        </View>
        {byHand && !allDone && controls && (
          <Button
            mode="contained"
            icon="check"
            compact
            disabled={controls.setDoneDisabled}
            onPress={controls.onSetDone}
            labelStyle={{ fontWeight: '800' }}
          >
            Set done
          </Button>
        )}
      </View>
    );
  })();

  return (
    <>
      {/* ─── Current drill: what to do, its time (and, for the athlete, moving between drills) ─── */}
      <Surface
        style={[styles.drillCard, { backgroundColor: regimeConfig.bgColor, borderColor: regimeConfig.color + '55' }]}
        elevation={0}
      >
        <View style={styles.drillTop}>
          <Animated.View style={[styles.drillIconBadge, { backgroundColor: '#FFFFFF', transform: [{ scale: breathe }] }]}>
            <Icon source={regimeGuide.icon} size={22} color={regimeConfig.color} />
          </Animated.View>
          <View style={{ flex: 1 }}>
            <Text variant="labelSmall" style={{ color: regimeConfig.color, fontWeight: '800', letterSpacing: 0.5 }}>
              {category.toUpperCase()} · DRILL {data.drillIndex + 1} OF {Math.max(1, data.drills.length)}
            </Text>
            <Text variant="titleLarge" numberOfLines={2} style={{ color: '#0F172A', fontWeight: '800' }}>
              {currentDrill?.name || regimeGuide.title}
            </Text>
          </View>
        </View>

        {!!regimeGuide.targetGuidance && (
          <Text variant="bodySmall" numberOfLines={2} style={{ color: '#334155', lineHeight: 18 }}>
            {regimeGuide.targetGuidance}
          </Text>
        )}

        <View style={{ flexDirection: 'row', alignItems: 'baseline', justifyContent: 'space-between', marginTop: 4 }}>
          <Text variant="titleMedium" style={{ color: '#0F172A', fontWeight: '800' }}>
            {formatDuration(data.drillSeconds)}
            <Text style={{ fontSize: 13, color: '#475569', fontWeight: '600' }}>
              {allocatedMinutes ? ` / ${allocatedMinutes} min` : ''}
            </Text>
          </Text>
          {tracksJumps && data.jumpsRejected > 0 && (
            <Text variant="labelSmall" style={{ color: '#B45309', fontWeight: '700' }}>
              {data.jumpsRejected} not counted
            </Text>
          )}
        </View>
        {!!allocatedMinutes && (
          <ProgressBar progress={drillProgress} color={regimeConfig.color} style={styles.drillProgressBar} />
        )}

        {/* What comes after this drill, so the athlete (and coach) can get ready for it */}
        <View style={styles.upNextRow} accessibilityLabel={nextDrill ? `Up next: ${nextDrill.name}` : 'Last drill of the session'}>
          <Text variant="labelSmall" style={styles.upNextLabel}>
            {nextDrill ? 'UP NEXT' : 'LAST DRILL'}
          </Text>
          {nextDrill ? (
            <>
              <Icon source={REGIME_GUIDES[nextCategory].icon} size={16} color={nextConfig.color} />
              <Text variant="labelLarge" numberOfLines={1} style={styles.upNextName}>
                {nextDrill.name || REGIME_GUIDES[nextCategory].title}
              </Text>
              {!!nextDrill.durationMinutes && (
                <Text variant="labelSmall" style={styles.upNextMeta}>
                  {nextDrill.durationMinutes} min
                </Text>
              )}
            </>
          ) : (
            <Text variant="labelLarge" numberOfLines={1} style={styles.upNextName}>
              The session ends after this one
            </Text>
          )}
        </View>

        {controls && (
          <View style={styles.drillControls}>
            <Button
              mode="text"
              compact
              icon="chevron-left"
              disabled={data.drillIndex === 0}
              onPress={controls.onPrevDrill}
              textColor="#334155"
            >
              Previous
            </Button>
            <Button
              mode="contained"
              compact
              icon="skip-next"
              buttonColor={regimeConfig.color}
              disabled={data.drillIndex >= data.drills.length - 1}
              onPress={controls.onNextDrill}
              labelStyle={{ fontWeight: '700' }}
            >
              Next drill
            </Button>
          </View>
        )}

        {setRow}
      </Surface>

      {/* ─── The drill's two main numbers ─── */}
      <View style={styles.heroRow}>
        {heroCard(metric1)}
        {heroCard(metric2)}
      </View>

      {/* ─── Heart rate ─── */}
      <Surface
        style={[
          styles.hrStrip,
          { backgroundColor: theme.colors.elevation.level1, borderColor: theme.colors.outlineVariant },
        ]}
        elevation={0}
      >
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
          <Animated.View style={{ transform: [{ scale: heartBeat }] }}>
            <Icon source="heart-pulse" size={22} color="#D32F2F" />
          </Animated.View>
          <Text variant="titleLarge" style={{ fontWeight: '800', color: theme.colors.onSurface }}>
            {hrKnown ? data.heartRate : '--'}
            <Text style={{ fontSize: 12, color: theme.colors.onSurfaceVariant }}> bpm</Text>
          </Text>
        </View>
        <View style={{ alignItems: 'flex-end' }}>
          <Text variant="labelSmall" style={{ fontWeight: '800', color: hrKnown ? hrZone.color : '#DC2626' }}>
            {data.hrSensorOff
              ? 'HR off on watch'
              : !data.onWrist
                ? 'Off wrist'
                : data.heartRate <= 0
                  ? 'Acquiring…'
                  : `Zone ${hrZone.zoneNum} · ${hrZone.label}`}
          </Text>
          <Text variant="labelSmall" style={{ color: theme.colors.onSurfaceVariant, fontSize: 10 }}>
            Avg {data.onWrist && drill.avgHeartRate > 0 ? drill.avgHeartRate : '--'} · Peak{' '}
            {data.onWrist && drill.peakHeartRate > 0 ? drill.peakHeartRate : '--'}
          </Text>
        </View>
      </Surface>

      {/* ─── Session totals (collapsed) ─── */}
      <Surface
        style={[
          styles.totalsCard,
          { backgroundColor: theme.colors.elevation.level1, borderColor: theme.colors.outlineVariant },
        ]}
        elevation={0}
      >
        <Pressable onPress={() => setShowTotals(!showTotals)} style={styles.totalsHeader}>
          <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
            <Icon source="tune" size={18} color={theme.colors.primary} />
            <Text variant="labelLarge" style={{ fontWeight: '700', color: theme.colors.onSurface }}>
              Session totals
            </Text>
          </View>
          <IconButton
            icon={showTotals ? 'chevron-up' : 'chevron-down'}
            size={20}
            onPress={() => setShowTotals(!showTotals)}
            style={{ margin: 0 }}
          />
        </Pressable>
        {showTotals && (
          <View style={{ paddingTop: 4 }}>
            <Divider style={{ marginVertical: 8 }} />
            <View style={styles.totalsRow}>
              {[
                ['Steps', data.totals.steps.toLocaleString(), undefined],
                ['Distance', formatMeters(data.totals.meters), undefined],
                ['Jumps', String(data.totals.jumps), undefined],
                ['Load', `${data.playerLoadAU} AU`, '#F59E0B'],
              ].map(([label, value, color]) => (
                <View key={label} style={styles.totalsCol}>
                  <Text variant="labelSmall" style={styles.totalsLabel}>{label}</Text>
                  <Text variant="titleMedium" style={[styles.totalsVal, color ? { color } : null]}>{value}</Text>
                </View>
              ))}
            </View>
          </View>
        )}
      </Surface>
    </>
  );
}

const styles = StyleSheet.create({
  drillCard: { borderRadius: 18, padding: 16, borderWidth: 1.5, gap: 8 },
  drillTop: { flexDirection: 'row', alignItems: 'center', gap: 12 },
  drillIconBadge: {
    width: 42,
    height: 42,
    borderRadius: 21,
    alignItems: 'center',
    justifyContent: 'center',
    shadowColor: '#000',
    shadowOpacity: 0.08,
    shadowRadius: 4,
    elevation: 2,
  },
  drillProgressBar: { height: 8, borderRadius: 4 },
  drillControls: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' },
  upNextRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    paddingVertical: 7,
    paddingHorizontal: 10,
    borderRadius: 10,
    backgroundColor: 'rgba(255,255,255,0.7)',
  },
  upNextLabel: { color: '#475569', fontWeight: '800', letterSpacing: 0.5, fontSize: 10 },
  upNextName: { color: '#0F172A', fontWeight: '700', flexShrink: 1 },
  upNextMeta: { color: '#475569', fontWeight: '600', marginLeft: 'auto' },
  setByHandRow: { flexDirection: 'row', alignItems: 'center', gap: 10, marginTop: 10 },
  heroRow: { flexDirection: 'row', gap: 12 },
  heroCard: { flex: 1, borderRadius: 20, padding: 16, borderWidth: 1.5, justifyContent: 'space-between', minHeight: 148 },
  heroHeaderRow: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  heroIconBadge: { width: 32, height: 32, borderRadius: 16, alignItems: 'center', justifyContent: 'center' },
  heroMetricLabel: { fontWeight: '600', fontSize: 11 },
  heroMetricValue: { fontWeight: '900', letterSpacing: -1 },
  heroSubRow: { flexDirection: 'row', alignItems: 'center', gap: 5 },
  hrStrip: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingVertical: 10,
    paddingHorizontal: 14,
    borderRadius: 14,
    borderWidth: 1,
    gap: 12,
  },
  totalsCard: { borderRadius: 16, padding: 14, borderWidth: 1 },
  totalsHeader: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' },
  totalsRow: { flexDirection: 'row', justifyContent: 'space-between' },
  totalsCol: { flex: 1, alignItems: 'center' },
  totalsLabel: { fontWeight: '600', fontSize: 11, color: '#64748B' },
  totalsVal: { fontWeight: '800', marginTop: 2 },
});
