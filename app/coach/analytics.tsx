import { useFocusEffect } from '@react-navigation/native';
import TeamSwitcher from '@/components/coach/TeamSwitcher';
import { openAthleteDetail } from '@/lib/athleteDetailModal';
import { useActiveTeamChange, useLatestRequest } from '@/lib/coachTeams';
import React, { useCallback, useMemo, useState } from 'react';
import { Pressable, RefreshControl, ScrollView, StyleSheet, View } from 'react-native';
import { ActivityIndicator, Checkbox, SegmentedButtons, Text, useTheme } from 'react-native-paper';
import { SafeAreaView } from 'react-native-safe-area-context';
import { RevealScrollView } from '@/components/ui/Reveal';

import { FatiguePill } from '@/components/coach/readiness';
import GrowBar from '@/components/ui/GrowBar';
import { EmptyState, FilterChip, Initials, M3Card, ScreenHeader, StatTile, TileGrid, useTones } from '@/components/ui/m3';
import {
  AnalyticsRaw,
  CompareRow,
  Period,
  TREND_METRICS,
  TrendMetric,
  computeAnalytics,
  loadAnalyticsData,
} from '@/lib/coachAnalytics';

type SortKey = 'load' | 'distanceKm' | 'sprints' | 'jumps' | 'intensity' | 'fatigue';
const SORTS: { key: SortKey; label: string }[] = [
  { key: 'load', label: 'Load' },
  { key: 'distanceKm', label: 'Distance' },
  { key: 'sprints', label: 'Sprints' },
  { key: 'jumps', label: 'Jumps' },
  { key: 'intensity', label: 'Intensity' },
  { key: 'fatigue', label: 'Fatigue' },
];
const sortValue = (r: CompareRow, k: SortKey) => (k === 'fatigue' ? r.fatigue.score : r[k]);

const COMPARE_FIELDS: { key: Exclude<SortKey, 'fatigue'>; label: string; digits: number }[] = [
  { key: 'distanceKm', label: 'Distance (km)', digits: 2 },
  { key: 'sprints', label: 'Sprints', digits: 0 },
  { key: 'jumps', label: 'Jumps', digits: 0 },
  { key: 'intensity', label: 'Intensity (m/min)', digits: 0 },
  { key: 'load', label: 'Load (AU)', digits: 0 },
];

const fmt = (n: number | null | undefined, digits = 0) => (n == null || isNaN(n) ? '—' : n.toFixed(digits));

/** Horizontal bar with a label and value. */
function ShareBar({ label, value, pct, color }: { label: string; value: string; pct: number; color: string }) {
  const theme = useTheme();
  return (
    <View style={{ gap: 3 }}>
      <View style={styles.rowBetween}>
        <Text variant="labelMedium" numberOfLines={1} style={{ color: theme.colors.onSurface, flex: 1 }}>{label}</Text>
        <Text variant="labelMedium" style={{ color: theme.colors.onSurfaceVariant }}>{value}</Text>
      </View>
      <View style={[styles.track, { backgroundColor: theme.colors.surfaceVariant }]}>
        <GrowBar axis="x" length={Math.max(2, Math.min(100, pct))} style={{ height: '100%', borderRadius: 4, backgroundColor: color }} />
      </View>
    </View>
  );
}

function Section({ title, sub, children }: { title: string; sub?: string; children: React.ReactNode }) {
  const theme = useTheme();
  return (
    <M3Card contentStyle={{ gap: 12 }}>
      <View>
        <Text variant="titleMedium" style={{ fontWeight: '600', color: theme.colors.onSurface }}>{title}</Text>
        {sub ? <Text variant="bodyMedium" style={{ color: theme.colors.onSurfaceVariant }}>{sub}</Text> : null}
      </View>
      {children}
    </M3Card>
  );
}

/** Coach analytics: same content as the web portal's Analytics page. */
export default function CoachAnalyticsScreen() {
  const theme = useTheme();
  const tones = useTones();
  const PRIMARY = theme.colors.primary;
  const [raw, setRaw] = useState<AnalyticsRaw | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [refreshing, setRefreshing] = useState(false);
  const [period, setPeriod] = useState<Period>('week');
  const [metric, setMetric] = useState<TrendMetric>('load');
  const [team, setTeam] = useState<string | null>(null);
  const [sortKey, setSortKey] = useState<SortKey>('load');
  const [picked, setPicked] = useState<number[]>([]);

  const beginRequest = useLatestRequest();
  const load = useCallback(async () => {
    const isLatest = beginRequest();
    try {
      const data = await loadAnalyticsData();
      if (!isLatest()) return;
      setRaw(data);
      setError(null);
    } catch (err: any) {
      if (isLatest()) setError(err?.message ?? 'Could not load analytics.');
    } finally {
      if (isLatest()) setRefreshing(false);
    }
  }, [beginRequest]);

  // Another team picked (on any coach screen): recompute for it at once; filters and
  // compared athletes belonged to the old team
  useActiveTeamChange(() => {
    setRaw(null);
    setError(null);
    setTeam(null);
    setPicked([]);
    load();
  });

  useFocusEffect(
    useCallback(() => {
      load();
    }, [load])
  );

  const view = useMemo(() => (raw ? computeAnalytics(raw, { period, metric, team }) : null), [raw, period, metric, team]);
  const periodName = period === 'week' ? 'this week' : 'this month';

  if (!view) {
    return (
      <SafeAreaView style={[styles.safe, styles.center, { backgroundColor: theme.colors.background }]}>
        {error ? (
          <EmptyState icon="cloud-alert-outline" title="Couldn’t load analytics" body={error} action={{ label: 'Try again', icon: 'refresh', onPress: load }} />
        ) : (
          <ActivityIndicator />
        )}
      </SafeAreaView>
    );
  }

  const maxTrend = Math.max(1, ...view.trend.map((t) => t.value ?? 0));
  const compare = [...view.compare].sort((a, b) => (sortValue(b, sortKey) ?? -1) - (sortValue(a, sortKey) ?? -1));
  const maxSort = Math.max(1, ...compare.map((r) => sortValue(r, sortKey) ?? 0));
  const pickedRows = compare.filter((r) => picked.includes(r.athlete.id));
  const toggle = (id: number) => setPicked((p) => (p.includes(id) ? p.filter((x) => x !== id) : [...p, id].slice(-4)));
  const openAthlete = (r: CompareRow) => openAthleteDetail({ id: r.athlete.id, name: r.athlete.name });

  return (
    <SafeAreaView edges={['top']} style={[styles.safe, { backgroundColor: theme.colors.background }]}>
      <ScreenHeader title="Analytics" right={<TeamSwitcher />} />
      <RevealScrollView
        contentContainerStyle={styles.content}
        refreshControl={<RefreshControl refreshing={refreshing} colors={[PRIMARY]} onRefresh={() => { setRefreshing(true); load(); }} />}
      >

        <SegmentedButtons
          value={period}
          onValueChange={(v) => setPeriod(v as Period)}
          buttons={[{ value: 'week', label: 'This week' }, { value: 'month', label: 'This month' }]}
        />
        {view.teams.length > 0 && (
          <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.chips}>
            <FilterChip label="All teams" selected={team === null} onPress={() => setTeam(null)} />
            {view.teams.map((t) => (
              <FilterChip key={t} label={t} selected={team === t} onPress={() => setTeam(t)} />
            ))}
          </ScrollView>
        )}

        {/* ─── Totals ─── */}
        <TileGrid>
          <StatTile icon="map-marker-distance" label="Distance" value={view.totals.distanceKm} unit="km" />
          <StatTile icon="run-fast" label="Sprints" value={view.totals.sprints != null ? view.totals.sprints : '—'} />
          <StatTile icon="arrow-up-bold-outline" label="Jumps" value={view.totals.jumps} />
          <StatTile
            icon="calendar-check"
            label="Consistency"
            value={view.totals.consistencyPct}
            unit="%"
          />
        </TileGrid>

        {/* ─── Performance & fatigue trends ─── */}
        <Section
          title={`${TREND_METRICS[metric].label} trend`}
          sub={`${team ?? 'Whole team'}${TREND_METRICS[metric].unit ? ` · ${TREND_METRICS[metric].unit}` : ''}`}
        >
          <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.chips}>
            {(Object.keys(TREND_METRICS) as TrendMetric[]).map((k) => (
              <FilterChip key={k} compact label={TREND_METRICS[k].label} selected={metric === k} onPress={() => setMetric(k)} />
            ))}
          </ScrollView>
          <View style={styles.plot}>
            {view.trend.map((b, i) => {
              const v = b.value;
              const color =
                metric === 'fatigue' && v != null ? (v >= 60 ? tones.bad.fg : v >= 35 ? tones.warn.fg : PRIMARY) : PRIMARY;
              const last = i === view.trend.length - 1;
              return (
                <View key={b.label} style={styles.col}>
                  <Text variant="labelSmall" style={{ color: theme.colors.onSurfaceVariant, marginBottom: 2 }}>{v ?? '—'}</Text>
                  {/* Bars rise one after another, oldest first, so the trend reads left to right */}
                  <GrowBar
                    length={v ? Math.max(4, (v / maxTrend) * 110) : 3}
                    delay={i * 30}
                    style={{
                      width: '62%',
                      borderRadius: 6,
                      backgroundColor: v ? color : theme.colors.surfaceVariant,
                      opacity: last ? 1 : 0.55,
                    }}
                  />
                  <Text variant="labelSmall" style={{ marginTop: 4, color: last ? theme.colors.onSurface : theme.colors.onSurfaceVariant }}>{b.label}</Text>
                </View>
              );
            })}
          </View>
          {metric === 'sprints' && (
            <Text variant="bodySmall" style={{ color: theme.colors.onSurfaceVariant }}>
              Sprints (≥14 km/h for 1.5 s, wrist-estimated) are counted on sessions recorded with the latest app.
            </Text>
          )}
          {metric === 'fatigue' && (
            <Text variant="bodySmall" style={{ color: theme.colors.onSurfaceVariant }}>
              Average fatigue estimate at the end of each period. Decision-support estimate, not a medical assessment.
            </Text>
          )}
        </Section>

        {/* ─── Workload distribution ─── */}
        <Section title="Workload distribution" sub={`Share of team load ${periodName}`}>
          {view.loadShare.length === 0 ? (
            <Text variant="bodySmall" style={{ color: theme.colors.onSurfaceVariant }}>No load recorded {periodName}.</Text>
          ) : (
            view.loadShare.map((x) => (
              <ShareBar key={x.athlete.id} label={x.athlete.short} value={`${x.pct}% · ${Math.round(x.load)} AU`} pct={x.pct} color={PRIMARY} />
            ))
          )}
          {view.drillTime.length > 0 && (
            <>
              <Text variant="labelLarge" style={{ color: theme.colors.onSurfaceVariant, marginTop: 6 }}>Training time by drill type</Text>
              {view.drillTime.map((d) => (
                <ShareBar key={d.category} label={d.category} value={`${Math.round(d.minutes)} min`} pct={d.pct} color={tones.info.fg} />
              ))}
            </>
          )}
        </Section>

        {/* ─── Comparative athlete metrics ─── */}
        <Section title="Compare athletes" sub="Sort by a metric. Tick 2–4 athletes to compare them side by side.">
          <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.chips}>
            {SORTS.map((s) => (
              <FilterChip key={s.key} compact label={s.label} selected={sortKey === s.key} onPress={() => setSortKey(s.key)} />
            ))}
          </ScrollView>

          {pickedRows.length >= 2 && (
            <View style={[styles.compareBox, { borderColor: theme.colors.outlineVariant }]}>
              {COMPARE_FIELDS.map((f) => {
                const max = Math.max(1, ...pickedRows.map((r) => r[f.key] ?? 0));
                return (
                  <View key={f.key} style={{ gap: 4 }}>
                    <Text variant="labelMedium" style={{ fontWeight: '700', color: theme.colors.onSurface }}>{f.label}</Text>
                    {pickedRows.map((r) => (
                      <ShareBar key={r.athlete.id} label={r.athlete.short} value={fmt(r[f.key], f.digits)} pct={((r[f.key] ?? 0) / max) * 100} color={PRIMARY} />
                    ))}
                  </View>
                );
              })}
            </View>
          )}

          {compare.length === 0 && <Text variant="bodyMedium" style={{ color: theme.colors.onSurfaceVariant }}>No athletes yet.</Text>}
          {compare.map((r) => {
            const v = sortValue(r, sortKey);
            return (
              <View key={r.athlete.id} style={[styles.compareRow, { borderColor: theme.colors.outlineVariant }]}>
                <View style={styles.rowBetween}>
                  <Checkbox status={picked.includes(r.athlete.id) ? 'checked' : 'unchecked'} onPress={() => toggle(r.athlete.id)} />
                  <Pressable style={{ flexDirection: 'row', alignItems: 'center', gap: 8, flex: 1 }} onPress={() => openAthlete(r)}>
                    <Initials name={r.athlete.name} size={32} />
                    <Text variant="titleSmall" numberOfLines={1} style={{ fontWeight: '600', color: theme.colors.onSurface, flex: 1 }}>
                      {r.athlete.name}
                    </Text>
                  </Pressable>
                  <FatiguePill fatigue={r.fatigue} />
                </View>
                <View style={[styles.track, { backgroundColor: theme.colors.surfaceVariant }]}>
                  <GrowBar axis="x" length={Math.max(2, ((v ?? 0) / maxSort) * 100)} style={{ height: '100%', borderRadius: 4, backgroundColor: PRIMARY }} />
                </View>
                <View style={styles.metricsRow}>
                  {[
                    ['Sessions', String(r.sessions)],
                    ['km', fmt(r.distanceKm, 2)],
                    ['Sprints', fmt(r.sprints)],
                    ['Jumps', fmt(r.jumps)],
                    ['m/min', fmt(r.intensity)],
                    ['Top km/h', fmt(r.topSpeed, 1)],
                    ['Avg HR', fmt(r.avgHr)],
                    ['Load AU', String(r.load)],
                  ].map(([label, value]) => (
                    <View key={label} style={styles.metricCell}>
                      <Text variant="titleSmall" style={{ fontWeight: '600', color: theme.colors.onSurface }}>{value}</Text>
                      <Text variant="labelSmall" style={{ color: theme.colors.onSurfaceVariant }}>{label}</Text>
                    </View>
                  ))}
                </View>
              </View>
            );
          })}
        </Section>

        {/* ─── Training consistency ─── */}
        <Section
          title="Training consistency"
          sub={`${period === 'week' ? 'Weeks' : 'Months'} with at least one session (last ${view.consistency[0]?.of ?? (period === 'week' ? 8 : 6)})`}
        >
          {view.consistency.length === 0 && <Text variant="bodySmall" style={{ color: theme.colors.onSurfaceVariant }}>No athletes.</Text>}
          {view.consistency.map((c) => (
            <ShareBar
              key={c.athlete.id}
              label={c.athlete.short}
              value={`${c.active}/${c.of} · ${c.sessions} sessions`}
              pct={c.pct}
              color={c.pct >= 75 ? PRIMARY : c.pct >= 40 ? tones.warn.fg : tones.bad.fg}
            />
          ))}
        </Section>

        {/* ─── Session summaries ─── */}
        <Section title="Recent sessions">
          {view.summaries.length === 0 && (
            <Text variant="bodySmall" style={{ color: theme.colors.onSurfaceVariant }}>No recorded sessions yet.</Text>
          )}
          {view.summaries.map((x) => (
            <View key={x.session.id} style={[styles.summary, { borderColor: theme.colors.outlineVariant }]}>
              <View style={styles.rowBetween}>
                <Text variant="titleSmall" numberOfLines={1} style={{ fontWeight: '700', color: theme.colors.onSurface, flex: 1 }}>
                  {x.session.title}
                </Text>
                <Text variant="labelSmall" style={{ color: theme.colors.onSurfaceVariant }}>
                  {new Date(`${x.session.date}T00:00:00`).toLocaleDateString(undefined, { month: 'short', day: 'numeric' })}
                </Text>
              </View>
              <View style={styles.metricsRow}>
                {[
                  ['Athletes', String(x.athletes)],
                  ['Avg dist.', `${Math.round(x.avgDistance)} m`],
                  ['Sprints', x.sprints != null ? String(x.sprints) : '—'],
                  ['Jumps', String(x.jumps)],
                  ['Avg load', `${fmt(x.avgLoad)} AU`],
                ].map(([label, value]) => (
                  <View key={label} style={styles.metricCell}>
                    <Text variant="titleSmall" style={{ fontWeight: '600', color: theme.colors.onSurface }}>{value}</Text>
                    <Text variant="labelSmall" style={{ color: theme.colors.onSurfaceVariant }}>{label}</Text>
                  </View>
                ))}
              </View>
              {x.notes.length > 0 && (
                <Text variant="bodySmall" style={{ color: theme.colors.onSurfaceVariant }}>{x.notes.join(' · ')}</Text>
              )}
            </View>
          ))}
        </Section>
      </RevealScrollView>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  safe: { flex: 1 },
  center: { alignItems: 'center', justifyContent: 'center' },
  content: { padding: 16, paddingTop: 4, paddingBottom: 32, gap: 12 },
  chips: { gap: 8, paddingRight: 8 },
  plot: { height: 140, flexDirection: 'row', alignItems: 'flex-end' },
  col: { flex: 1, alignItems: 'center', justifyContent: 'flex-end' },
  rowBetween: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 8 },
  track: { height: 8, borderRadius: 4, overflow: 'hidden' },
  compareBox: { borderWidth: 1, borderRadius: 12, padding: 12, gap: 12 },
  compareRow: { borderTopWidth: StyleSheet.hairlineWidth, paddingTop: 8, gap: 6 },
  metricsRow: { flexDirection: 'row', flexWrap: 'wrap', rowGap: 6 },
  metricCell: { width: '25%' },
  summary: { borderTopWidth: StyleSheet.hairlineWidth, paddingTop: 8, gap: 6 },
});
