import { computeFatigue } from '@/lib/fatigue';
import type { SessionMetricRecord } from '@/lib/sessionService';
import React, { useMemo, useState } from 'react';
import { StyleSheet, View } from 'react-native';
import { Chip, SegmentedButtons, Text, useTheme } from 'react-native-paper';
import GrowBar from '@/components/ui/GrowBar';

type Period = 'week' | 'month';
type MetricKey = 'load' | 'distance' | 'sprints' | 'jumps' | 'intensity' | 'heartRate' | 'fatigue';

const METRICS: { key: MetricKey; label: string; unit: string; avg?: boolean }[] = [
  { key: 'load', label: 'Load', unit: 'AU' },
  { key: 'distance', label: 'Distance', unit: 'km' },
  { key: 'sprints', label: 'Sprints', unit: '' },
  { key: 'jumps', label: 'Jumps', unit: '' },
  { key: 'intensity', label: 'Intensity', unit: 'm/min', avg: true },
  { key: 'heartRate', label: 'Avg HR', unit: 'bpm', avg: true },
  { key: 'fatigue', label: 'Fatigue', unit: '/100', avg: true },
];

interface Bucket {
  label: string;
  from: number;
  to: number;
  value: number | null;
  sessions: number;
}

function periodStarts(period: Period, count: number, now = new Date()): { from: number; to: number; label: string }[] {
  const out: { from: number; to: number; label: string }[] = [];
  if (period === 'week') {
    const monday = new Date(now);
    monday.setHours(0, 0, 0, 0);
    monday.setDate(monday.getDate() - ((monday.getDay() + 6) % 7));
    for (let i = count - 1; i >= 0; i--) {
      const from = new Date(monday);
      from.setDate(monday.getDate() - i * 7);
      const to = new Date(from);
      to.setDate(from.getDate() + 7);
      out.push({ from: from.getTime(), to: to.getTime(), label: `${from.getDate()}/${from.getMonth() + 1}` });
    }
  } else {
    for (let i = count - 1; i >= 0; i--) {
      const from = new Date(now.getFullYear(), now.getMonth() - i, 1);
      const to = new Date(now.getFullYear(), now.getMonth() - i + 1, 1);
      out.push({ from: from.getTime(), to: to.getTime(), label: from.toLocaleDateString(undefined, { month: 'short' }) });
    }
  }
  return out;
}

function valueFor(metric: MetricKey, rows: SessionMetricRecord[], all: SessionMetricRecord[], periodEnd: number): number | null {
  const sum = (f: (r: SessionMetricRecord) => number) => rows.reduce((s, r) => s + f(r), 0);
  switch (metric) {
    case 'load':
      return rows.length ? Math.round(sum((r) => r.playerLoadAU)) : 0;
    case 'distance':
      return rows.length ? Math.round(sum((r) => r.meters) / 100) / 10 : 0;
    case 'jumps':
      return rows.length ? sum((r) => r.jumps) : 0;
    case 'sprints': {
      const known = rows.filter((r) => r.sprints != null);
      return known.length ? known.reduce((s, r) => s + (r.sprints ?? 0), 0) : rows.length ? null : 0;
    }
    case 'intensity': {
      const secs = sum((r) => r.totalSeconds);
      return secs >= 60 ? Math.round(sum((r) => r.meters) / (secs / 60)) : null;
    }
    case 'heartRate': {
      const hr = rows.filter((r) => r.avgHeartRate > 30);
      return hr.length ? Math.round(hr.reduce((s, r) => s + r.avgHeartRate, 0) / hr.length) : null;
    }
    case 'fatigue': {
      // Fatigue estimate as it stood at the end of the period
      const end = Math.min(periodEnd - 1, Date.now());
      return computeFatigue(all.map((r) => ({ ...r, load: r.playerLoadAU })), end).score;
    }
  }
}

/** Weekly / monthly performance trends for one athlete's sessions. */
export default function PerformanceTrends({ records }: { records: SessionMetricRecord[] }) {
  const theme = useTheme();
  const [period, setPeriod] = useState<Period>('week');
  const [metric, setMetric] = useState<MetricKey>('load');
  const def = METRICS.find((m) => m.key === metric)!;

  const buckets: Bucket[] = useMemo(() => {
    const ranges = periodStarts(period, period === 'week' ? 8 : 6);
    return ranges.map((r) => {
      const rows = records.filter((x) => {
        const t = new Date(x.completedAt).getTime();
        return t >= r.from && t < r.to;
      });
      return { ...r, sessions: rows.length, value: valueFor(metric, rows, records, r.to) };
    });
  }, [records, period, metric]);

  const max = Math.max(1, ...buckets.map((b) => b.value ?? 0));
  const known = buckets.filter((b) => b.value != null && b.sessions > 0);
  const last = buckets[buckets.length - 1];
  const prev = buckets[buckets.length - 2];
  const delta =
    last?.value != null && prev?.value ? Math.round(((last.value - prev.value) / prev.value) * 100) : null;
  // Consistency: share of periods with at least one session
  const consistency = Math.round((buckets.filter((b) => b.sessions > 0).length / buckets.length) * 100);

  return (
    <View style={{ gap: 12 }}>
      <SegmentedButtons
        value={period}
        onValueChange={(v) => setPeriod(v as Period)}
        density="small"
        buttons={[
          { value: 'week', label: 'Weekly' },
          { value: 'month', label: 'Monthly' },
        ]}
      />
      <View style={styles.chips}>
        {METRICS.map((m) => (
          <Chip key={m.key} compact selected={metric === m.key} onPress={() => setMetric(m.key)} showSelectedCheck={false}>
            {m.label}
          </Chip>
        ))}
      </View>

      <View style={styles.summary}>
        <Text variant="bodySmall" style={{ color: theme.colors.onSurfaceVariant, flex: 1 }}>
          {last?.value != null ? `This ${period}: ${last.value}${def.unit ? ` ${def.unit}` : ''}` : `No data this ${period}`}
          {delta != null ? ` · ${delta > 0 ? '+' : ''}${delta}% vs last ${period}` : ''}
        </Text>
        <Text variant="bodySmall" style={{ color: theme.colors.onSurfaceVariant }}>
          Consistency {consistency}%
        </Text>
      </View>

      <View style={styles.plot}>
        {buckets.map((b, i) => {
          const isLast = i === buckets.length - 1;
          const color =
            metric === 'fatigue' && b.value != null
              ? b.value >= 60
                ? '#EF4444'
                : b.value >= 35
                  ? '#F59E0B'
                  : '#10B981'
              : theme.colors.primary;
          return (
            <View key={b.label} style={styles.col}>
              {b.value != null && b.value > 0 ? (
                <Text style={{ fontSize: 9, color: theme.colors.onSurfaceVariant, marginBottom: 2 }}>{b.value}</Text>
              ) : null}
              <GrowBar
                length={b.value ? Math.max(4, (b.value / max) * 96) : 3}
                delay={i * 30}
                style={{
                  width: '60%',
                  borderRadius: 6,
                  backgroundColor: b.value ? color : theme.colors.surfaceVariant,
                  opacity: isLast ? 1 : 0.65,
                }}
              />
              <Text style={{ fontSize: 9, marginTop: 4, color: isLast ? theme.colors.onSurface : theme.colors.onSurfaceVariant }}>
                {b.label}
              </Text>
            </View>
          );
        })}
      </View>
      {known.length === 0 && (
        <Text variant="bodySmall" style={{ color: theme.colors.onSurfaceVariant, textAlign: 'center' }}>
          {metric === 'sprints'
            ? 'Sprints are counted on sessions recorded with the latest app version.'
            : 'Finish tracked sessions to see this trend.'}
        </Text>
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  chips: { flexDirection: 'row', flexWrap: 'wrap', gap: 6 },
  summary: { flexDirection: 'row', gap: 8 },
  plot: { height: 128, flexDirection: 'row', alignItems: 'flex-end' },
  col: { flex: 1, alignItems: 'center', justifyContent: 'flex-end' },
});
