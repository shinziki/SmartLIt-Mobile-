import AcwrLegend from '@/components/AcwrLegend';
import PerformanceTrends from '@/components/PerformanceTrends';
import OrientationBar from '@/components/OrientationBar';
import {
  fetchAthleteSessionHistory,
  getCurrentAthleteRecord,
  getPendingSessionResults,
  SessionMetricRecord,
  subscribeLocalResults,
} from '@/lib/sessionService';
import { computeWorkload, getAcwrZone, getSessionIntensity } from '@/lib/workload';
import { useFocusEffect } from '@react-navigation/native';
import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { RefreshControl, ScrollView, StyleSheet, View } from 'react-native';
import {
  ActivityIndicator,
  Card,
  Icon,
  IconButton,
  Modal,
  Portal,
  SegmentedButtons,
  Text,
  TouchableRipple,
  useTheme,
} from 'react-native-paper';
import GrowBar from '@/components/ui/GrowBar';
import { Banner, EmptyState, M3Card, ScreenHeader } from '@/components/ui/m3';
import { SafeAreaView } from 'react-native-safe-area-context';
import { RevealScrollView } from '@/components/ui/Reveal';

// ─── Helpers ─────────────────────────────────────────────────

function formatDuration(totalSeconds: number): string {
  const h = Math.floor(totalSeconds / 3600);
  const m = Math.floor((totalSeconds % 3600) / 60);
  const s = totalSeconds % 60;
  if (h > 0) return `${h}h ${String(m).padStart(2, '0')}m`;
  if (m > 0) return `${m}m ${String(s).padStart(2, '0')}s`;
  return `${s}s`;
}

function formatDate(iso: string): { day: string; month: string; time: string } {
  const d = new Date(iso);
  if (isNaN(d.getTime())) return { day: '--', month: '', time: '' };
  return {
    day: String(d.getDate()),
    month: d.toLocaleDateString(undefined, { month: 'short' }).toUpperCase(),
    time: d.toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' }),
  };
}

function formatDistance(meters: number): { value: string; unit: string } {
  return meters >= 1000
    ? { value: (meters / 1000).toFixed(2), unit: 'km' }
    : { value: String(Math.round(meters)), unit: 'm' };
}

const WEEK_MS = 7 * 24 * 60 * 60 * 1000;

function startOfWeek(d: Date): Date {
  const x = new Date(d);
  x.setHours(0, 0, 0, 0);
  x.setDate(x.getDate() - ((x.getDay() + 6) % 7));
  return x;
}

interface WeekBucket {
  label: string;
  total: number;
  sessions: number;
  isCurrent: boolean;
  acwr: number | null;
}

function buildWeeklyLoad(records: SessionMetricRecord[], weeks = 4): WeekBucket[] {
  const buckets: WeekBucket[] = Array.from({ length: weeks }, (_, i) => ({
    label: `W${i + 1}`,
    total: 0,
    sessions: 0,
    isCurrent: i === weeks - 1,
    acwr: null,
  }));
  const now = Date.now();
  const currentStart = startOfWeek(new Date()).getTime();
  const entries = records.map((r) => ({ completedAt: r.completedAt, load: r.playerLoadAU }));

  for (const r of records) {
    const d = new Date(r.completedAt);
    if (isNaN(d.getTime())) continue;
    const weeksAgo = Math.round((currentStart - startOfWeek(d).getTime()) / WEEK_MS);
    const idx = weeks - 1 - weeksAgo;
    if (idx >= 0 && idx < weeks) {
      buckets[idx].total += r.playerLoadAU;
      buckets[idx].sessions += 1;
    }
  }

  // ACWR as it stood at the end of each week (right now, for the current week)
  buckets.forEach((b, i) => {
    const weekEnd = Math.min(now, currentStart + (i - (weeks - 1)) * WEEK_MS + WEEK_MS - 1);
    b.acwr = computeWorkload(entries, weekEnd).acwr;
  });

  return buckets;
}

// ─── Weekly Load Trend (no data yet) ─────────────────────────

// function WeeklyLoadEmpty() {
//   const theme = useTheme();
//   return (
//     <View style={emptyStyles.container}>
//       <View style={[emptyStyles.iconWrap, { backgroundColor: theme.colors.primaryContainer }]}>
//         <Icon source="chart-line-variant" size={26} color={theme.colors.primary} />
//       </View>
//       <Text variant="bodyMedium" style={{ color: theme.colors.onSurface, fontWeight: '600' }}>
//         No data yet
//       </Text>
//       <Text
//         variant="bodySmall"
//         style={{ color: theme.colors.onSurfaceVariant, textAlign: 'center' }}
//       >
//         Your weekly load trend will appear here.
//       </Text>
//     </View>
//   );
// }

// const emptyStyles = StyleSheet.create({
//   container: { alignItems: 'center', paddingVertical: 20, gap: 6 },
//   iconWrap: {
//     width: 52,
//     height: 52,
//     borderRadius: 26,
//     alignItems: 'center',
//     justifyContent: 'center',
//     marginBottom: 4,
//   },
// });

const PLOT_HEIGHT = 120;
const VALUE_LABEL_SPACE = 22;

function WeeklyLoadChart({ buckets }: { buckets: WeekBucket[] }) {
  const theme = useTheme();
  const max = Math.max(...buckets.map((b) => b.total));
  const hasData = max > 0;
  const current = buckets[buckets.length - 1];
  const previous = buckets[buckets.length - 2];
  const delta =
    previous && previous.total > 0
      ? Math.round(((current.total - previous.total) / previous.total) * 100)
      : null;
  const trendIcon =
    delta === null || delta === 0 ? 'minus' : delta > 0 ? 'trending-up' : 'trending-down';

  return (
    <View>
      <View style={chartStyles.headerRow}>
        <Text variant="bodySmall" style={{ flex: 1, color: theme.colors.onSurfaceVariant }}>
          {hasData ? `${Math.round(current.total).toLocaleString()} AU this week` : ''}
        </Text>
        {delta !== null ? (
          <View style={[chartStyles.chip, { backgroundColor: theme.colors.secondaryContainer }]}>
            <Icon source={trendIcon} size={14} color={theme.colors.onSecondaryContainer} />
            <Text
              style={{ color: theme.colors.onSecondaryContainer, fontSize: 12, fontWeight: '600' }}
            >
              {delta > 0 ? '+' : ''}
              {delta}% vs last week
            </Text>
          </View>
        ) : null}
      </View>

      <View style={chartStyles.plot}>
        {buckets.map((b, i) => {
          const barHeight =
            b.total > 0 ? Math.max(8, (b.total / max) * (PLOT_HEIGHT - VALUE_LABEL_SPACE)) : 4;
          return (
            <View
              key={b.label}
              style={chartStyles.column}
              accessible
              accessibilityLabel={`${b.label}: ${Math.round(b.total)} load AU across ${b.sessions} session${b.sessions === 1 ? '' : 's'}`}
            >
              {b.total > 0 ? (
                <Text
                  style={{
                    color: b.isCurrent ? theme.colors.onSurface : theme.colors.onSurfaceVariant,
                    fontSize: 11,
                    fontWeight: b.isCurrent ? '700' : '500',
                    marginBottom: 4,
                  }}
                >
                  {Math.round(b.total).toLocaleString()}
                </Text>
              ) : null}
              <GrowBar
                length={barHeight}
                delay={i * 30}
                style={[
                  chartStyles.bar,
                  {
                    backgroundColor:
                      b.total === 0 || b.acwr === null
                        ? theme.colors.surfaceVariant
                        : getAcwrZone(b.acwr).color,
                    opacity: b.isCurrent ? 1 : 0.6,
                  },
                ]}
              />
            </View>
          );
        })}
      </View>

      <View style={[chartStyles.baseline, { backgroundColor: theme.colors.outlineVariant }]} />

      <View style={chartStyles.labelsRow}>
        {buckets.map((b) => (
          <View key={b.label} style={chartStyles.column}>
            <Text
              style={{
                color: b.isCurrent ? theme.colors.onSurface : theme.colors.onSurfaceVariant,
                fontSize: 11,
                fontWeight: b.isCurrent ? '700' : '500',
              }}
            >
              {b.label}
            </Text>
            <Text
              style={{
                color:
                  b.total > 0 && b.acwr !== null
                    ? getAcwrZone(b.acwr).color
                    : theme.colors.onSurfaceVariant,
                fontSize: 10,
                fontWeight: '700',
                marginTop: 2,
              }}
            >
              {b.total > 0 && b.acwr !== null ? b.acwr.toFixed(2) : '–'}
            </Text>
          </View>
        ))}
      </View>

      <AcwrLegend />
      <Text
        variant="bodySmall"
        style={{ color: theme.colors.onSurfaceVariant, textAlign: 'center', marginTop: 6 }}
      >
        Bar color and number = your ACWR at the end of that week
      </Text>
      {!hasData ? (
        <Text
          variant="bodySmall"
          style={{ color: theme.colors.onSurfaceVariant, textAlign: 'center', marginTop: 12 }}
        >
          Finish a tracked session to see your weekly load.
        </Text>
      ) : null}
    </View>
  );
}

const chartStyles = StyleSheet.create({
  headerRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    marginTop: 4,
    marginBottom: 16,
    minHeight: 24,
  },
  chip: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    paddingHorizontal: 10,
    paddingVertical: 5,
    borderRadius: 999,
  },
  plot: { height: PLOT_HEIGHT, flexDirection: 'row', alignItems: 'flex-end' },
  column: { flex: 1, alignItems: 'center', justifyContent: 'flex-end' },
  bar: {
    width: '56%',
    maxWidth: 52,
    borderTopLeftRadius: 12,
    borderTopRightRadius: 12,
    borderBottomLeftRadius: 4,
    borderBottomRightRadius: 4,
  },
  baseline: { height: StyleSheet.hairlineWidth },
  labelsRow: { flexDirection: 'row', marginTop: 8 },
});

// ─── Stat ────────────────────────────────────────────────────

function Stat({
  icon,
  label,
  value,
  unit,
}: {
  icon: string;
  label: string;
  value: string;
  unit?: string;
}) {
  const theme = useTheme();
  return (
    <View style={sessionStyles.stat}>
      <View style={sessionStyles.statLabelRow}>
        <Icon source={icon} size={12} color={theme.colors.onSurfaceVariant} />
        <Text variant="labelSmall" style={{ color: theme.colors.onSurfaceVariant }}>
          {label}
        </Text>
      </View>
      <View style={sessionStyles.statValueRow}>
        <Text variant="titleMedium" style={{ color: theme.colors.onSurface, fontWeight: '700' }}>
          {value}
        </Text>
        {unit ? (
          <Text
            variant="bodySmall"
            style={{ color: theme.colors.onSurfaceVariant, marginLeft: 3 }}
          >
            {unit}
          </Text>
        ) : null}
      </View>
    </View>
  );
}

// ─── Session Card ────────────────────────────────────────────

function SessionCard({ record }: { record: SessionMetricRecord }) {
  const theme = useTheme();
  const date = formatDate(record.completedAt);
  const distance = formatDistance(record.meters);
  // How hard this session was (RPE, or average heart rate when no RPE was given)
  const intensity = getSessionIntensity(record);

  return (
    <Card
      mode="contained"
      style={[sessionStyles.card, { backgroundColor: theme.colors.elevation.level2 }]}
    >
      <Card.Content style={sessionStyles.content}>
        <View style={sessionStyles.headerRow}>
          <View style={[sessionStyles.dateBadge, { backgroundColor: theme.colors.primaryContainer }]}>
            <Text style={{ color: theme.colors.onPrimaryContainer, fontSize: 18, fontWeight: '700' }}>
              {date.day}
            </Text>
            <Text variant="labelSmall" style={{ color: theme.colors.onPrimaryContainer }}>
              {date.month}
            </Text>
          </View>

          <View style={sessionStyles.titleGroup}>
            <Text
              variant="titleSmall"
              numberOfLines={2}
              style={{ color: theme.colors.onSurface, fontWeight: '700' }}
            >
              {record.sessionTitle}
            </Text>
            <Text variant="bodySmall" style={{ color: theme.colors.onSurfaceVariant, marginTop: 2 }}>
              {date.time} · {formatDuration(record.totalSeconds)}
              {record.watchName ? ` · ${record.watchName}` : ''}
            </Text>
            {record.pending && (
              <View style={sessionStyles.pendingRow}>
                <Icon source="cloud-upload-outline" size={13} color={theme.colors.tertiary} />
                <Text variant="labelMedium" style={{ color: theme.colors.tertiary }}>
                  Waiting to upload
                </Text>
              </View>
            )}
            {intensity && (
              <View
                style={[
                  sessionStyles.intensityPill,
                  { backgroundColor: intensity.color + '22', borderColor: intensity.color },
                ]}
              >
                <View style={[sessionStyles.intensityDot, { backgroundColor: intensity.color }]} />
                <Text style={[sessionStyles.intensityText, { color: theme.colors.onSurface }]}>
                  {intensity.label} intensity
                </Text>
                <Text style={[sessionStyles.intensityDetail, { color: theme.colors.onSurfaceVariant }]}>
                  · {intensity.detail}
                </Text>
              </View>
            )}
          </View>

          <View style={sessionStyles.loadBlock}>
            <Text
              style={{ color: theme.colors.primary, fontSize: 24, fontWeight: '800', lineHeight: 28 }}
            >
              {Math.round(record.playerLoadAU)}
            </Text>
            <Text variant="labelSmall" style={{ color: theme.colors.onSurfaceVariant }}>
              AU
            </Text>
          </View>
        </View>

        <View style={[sessionStyles.divider, { backgroundColor: theme.colors.outlineVariant }]} />

        <View style={sessionStyles.statsRow}>
          <Stat icon="shoe-print" label="Steps" value={record.steps.toLocaleString()} />
          <Stat icon="map-marker-distance" label="Distance" value={distance.value} unit={distance.unit} />
          <Stat icon="arrow-up-bold" label="Jumps" value={String(record.jumps)} />
          <Stat
            icon="heart-pulse"
            label="Avg HR"
            value={record.avgHeartRate > 0 ? String(record.avgHeartRate) : '--'}
            unit={record.avgHeartRate > 0 ? 'bpm' : undefined}
          />
        </View>
        {(record.sprints != null || record.accelerations != null) && (
          <View style={sessionStyles.statsRow}>
            <Stat icon="run-fast" label="Sprints" value={String(record.sprints ?? 0)} />
            <Stat icon="speedometer" label="Accels" value={String(record.accelerations ?? 0)} />
            <Stat
              icon="speedometer-medium"
              label="Top speed"
              value={record.maxSpeedKmh ? record.maxSpeedKmh.toFixed(1) : '--'}
              unit={record.maxSpeedKmh ? 'km/h' : undefined}
            />
            <Stat
              icon="gauge"
              label="Intensity"
              value={record.totalSeconds >= 60 ? String(Math.round(record.meters / (record.totalSeconds / 60))) : '--'}
              unit={record.totalSeconds >= 60 ? 'm/min' : undefined}
            />
          </View>
        )}
        <OrientationBar value={record.orientationSecs} />
      </Card.Content>
    </Card>
  );
}

const sessionStyles = StyleSheet.create({
  intensityPill: {
    flexDirection: 'row',
    alignItems: 'center',
    alignSelf: 'flex-start',
    gap: 5,
    marginTop: 6,
    paddingHorizontal: 8,
    paddingVertical: 2,
    borderRadius: 10,
    borderWidth: 1,
  },
  intensityDot: { width: 7, height: 7, borderRadius: 4 },
  intensityText: { fontSize: 11, fontWeight: '700' },
  intensityDetail: { fontSize: 11 },
  card: { borderRadius: 20 },
  content: { gap: 12 },
  headerRow: { flexDirection: 'row', alignItems: 'center', gap: 12 },
  dateBadge: {
    width: 48,
    height: 52,
    borderRadius: 14,
    alignItems: 'center',
    justifyContent: 'center',
  },
  titleGroup: { flex: 1 },
  loadBlock: { alignItems: 'flex-end' },
  pendingRow: { flexDirection: 'row', alignItems: 'center', gap: 4, marginTop: 4 },
  divider: { height: StyleSheet.hairlineWidth },
  statsRow: { flexDirection: 'row', justifyContent: 'space-between' },
  stat: { gap: 2, flex: 1 },
  statLabelRow: { flexDirection: 'row', alignItems: 'center', gap: 4 },
  statValueRow: { flexDirection: 'row', alignItems: 'baseline' },
});

// ─── Month Grouping ──────────────────────────────────────────

interface MonthGroupData {
  key: string;
  label: string;
  records: SessionMetricRecord[];
  totalLoad: number;
  totalSeconds: number;
}

/** Newest first; a record whose time can't be read goes last (it used to scramble the order). */
const completedTime = (r: { completedAt?: string | null }) => {
  const t = r.completedAt ? Date.parse(r.completedAt) : NaN;
  return Number.isNaN(t) ? -Infinity : t;
};
const newestFirst = (a: { completedAt?: string | null }, b: { completedAt?: string | null }) =>
  completedTime(b) - completedTime(a) || 0;

function groupByMonth(records: SessionMetricRecord[]): MonthGroupData[] {
  const sorted = [...records].sort(newestFirst);
  const now = new Date();
  const map = new Map<string, MonthGroupData>();
  for (const r of sorted) {
    const d = new Date(r.completedAt);
    const valid = !isNaN(d.getTime());
    const key = valid ? `${d.getFullYear()}-${d.getMonth() + 1}` : 'unknown';
    let g = map.get(key);
    if (!g) {
      const label = !valid
        ? 'Unknown date'
        : d.getFullYear() === now.getFullYear() && d.getMonth() === now.getMonth()
          ? 'This month'
          : d.toLocaleDateString(undefined, { month: 'long', year: 'numeric' });
      g = { key, label, records: [], totalLoad: 0, totalSeconds: 0 };
      map.set(key, g);
    }
    g.records.push(r);
    g.totalLoad += r.playerLoadAU;
    g.totalSeconds += r.totalSeconds;
  }
  return Array.from(map.values());
}

// ─── Session summary row (tap for details) ───────────────────

function SessionSummaryRow({
  record,
  onPress,
}: {
  record: SessionMetricRecord;
  onPress: () => void;
}) {
  const theme = useTheme();
  const date = formatDate(record.completedAt);
  const intensity = getSessionIntensity(record);
  const weekday = (() => {
    const d = new Date(record.completedAt);
    return isNaN(d.getTime()) ? '' : d.toLocaleDateString(undefined, { weekday: 'short' });
  })();

  return (
    <TouchableRipple
      onPress={onPress}
      accessibilityRole="button"
      accessibilityLabel={`${record.sessionTitle}, ${weekday} ${date.month} ${date.day}, ${Math.round(record.playerLoadAU)} AU. Show details`}
    >
      <View style={summaryStyles.row}>
        <View style={[summaryStyles.dateBadge, { backgroundColor: theme.colors.primaryContainer }]}>
          <Text style={{ color: theme.colors.onPrimaryContainer, fontSize: 16, fontWeight: '700', lineHeight: 18 }}>
            {date.day}
          </Text>
          <Text style={{ color: theme.colors.onPrimaryContainer, fontSize: 10, fontWeight: '600' }}>
            {weekday.toUpperCase()}
          </Text>
        </View>

        <View style={{ flex: 1, minWidth: 0 }}>
          <Text
            variant="titleSmall"
            numberOfLines={1}
            style={{ color: theme.colors.onSurface, fontWeight: '700' }}
          >
            {record.sessionTitle}
          </Text>
          <View style={summaryStyles.metaRow}>
            {intensity ? (
              <View style={[summaryStyles.intensityDot, { backgroundColor: intensity.color }]} />
            ) : null}
            <Text
              variant="bodySmall"
              numberOfLines={1}
              style={{ color: theme.colors.onSurfaceVariant, flexShrink: 1 }}
            >
              {date.time} · {formatDuration(record.totalSeconds)}
              {intensity ? ` · ${intensity.label}` : ''}
            </Text>
            {record.pending ? (
              <Icon source="cloud-upload-outline" size={14} color={theme.colors.tertiary} />
            ) : null}
          </View>
        </View>

        <View style={summaryStyles.loadBlock}>
          <Text style={{ color: theme.colors.primary, fontSize: 18, fontWeight: '800', lineHeight: 22 }}>
            {Math.round(record.playerLoadAU)}
          </Text>
          <Text variant="labelSmall" style={{ color: theme.colors.onSurfaceVariant }}>
            AU
          </Text>
        </View>
        <Icon source="chevron-right" size={20} color={theme.colors.onSurfaceVariant} />
      </View>
    </TouchableRipple>
  );
}

const summaryStyles = StyleSheet.create({
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
    paddingHorizontal: 14,
    paddingVertical: 10,
  },
  dateBadge: {
    width: 42,
    height: 44,
    borderRadius: 12,
    alignItems: 'center',
    justifyContent: 'center',
  },
  metaRow: { flexDirection: 'row', alignItems: 'center', gap: 5, marginTop: 2 },
  intensityDot: { width: 7, height: 7, borderRadius: 4 },
  loadBlock: { alignItems: 'flex-end', minWidth: 36 },
});

// ─── Month group ─────────────────────────────────────────────

function MonthGroup({
  group,
  expanded,
  onToggle,
  onOpenSession,
}: {
  group: MonthGroupData;
  expanded: boolean;
  onToggle: () => void;
  onOpenSession: (r: SessionMetricRecord) => void;
}) {
  const theme = useTheme();
  const count = group.records.length;
  return (
    <View style={[groupStyles.container, { backgroundColor: theme.colors.elevation.level2 }]}>
      <TouchableRipple
        onPress={onToggle}
        accessibilityRole="button"
        accessibilityState={{ expanded }}
        accessibilityLabel={`${group.label}, ${count} session${count === 1 ? '' : 's'}, ${expanded ? 'collapse' : 'expand'}`}
      >
        <View style={groupStyles.headerInner}>
          <View style={[groupStyles.monthIcon, { backgroundColor: theme.colors.secondaryContainer }]}>
            <Icon source="calendar-month" size={20} color={theme.colors.onSecondaryContainer} />
          </View>
          <View style={{ flex: 1 }}>
            <Text variant="titleMedium" style={{ color: theme.colors.onSurface, fontWeight: '700' }}>
              {group.label}
            </Text>
            <Text variant="bodySmall" style={{ color: theme.colors.onSurfaceVariant }}>
              {count} session{count === 1 ? '' : 's'} · {formatDuration(group.totalSeconds)} ·{' '}
              {Math.round(group.totalLoad).toLocaleString()} AU
            </Text>
          </View>
          <Icon
            source={expanded ? 'chevron-up' : 'chevron-down'}
            size={24}
            color={theme.colors.onSurfaceVariant}
          />
        </View>
      </TouchableRipple>
      {expanded &&
        group.records.map((r) => (
          <View key={r.id}>
            <View style={[groupStyles.divider, { backgroundColor: theme.colors.outlineVariant }]} />
            <SessionSummaryRow record={r} onPress={() => onOpenSession(r)} />
          </View>
        ))}
    </View>
  );
}

const groupStyles = StyleSheet.create({
  container: { borderRadius: 20, overflow: 'hidden' },
  headerInner: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: 14,
    paddingVertical: 14,
    gap: 12,
  },
  monthIcon: {
    width: 40,
    height: 40,
    borderRadius: 20,
    alignItems: 'center',
    justifyContent: 'center',
  },
  divider: { height: StyleSheet.hairlineWidth, marginLeft: 68 },
});

// ─── Session detail sheet ────────────────────────────────────

function SessionDetailModal({
  record,
  onDismiss,
}: {
  record: SessionMetricRecord | null;
  onDismiss: () => void;
}) {
  const theme = useTheme();
  return (
    <Portal>
      <Modal
        visible={record !== null}
        onDismiss={onDismiss}
        contentContainerStyle={[detailStyles.container, { backgroundColor: theme.colors.background }]}
      >
        <View style={detailStyles.header}>
          <Text variant="titleMedium" style={{ flex: 1, color: theme.colors.onSurface, fontWeight: '700' }}>
            Session details
          </Text>
          <IconButton icon="close" size={22} onPress={onDismiss} accessibilityLabel="Close details" />
        </View>
        <ScrollView showsVerticalScrollIndicator={false} contentContainerStyle={{ paddingBottom: 4 }}>
          {record ? <SessionCard record={record} /> : null}
        </ScrollView>
      </Modal>
    </Portal>
  );
}

const detailStyles = StyleSheet.create({
  container: {
    marginHorizontal: 16,
    borderRadius: 24,
    padding: 12,
    paddingTop: 4,
    maxHeight: '85%',
  },
  header: { flexDirection: 'row', alignItems: 'center', paddingLeft: 8 },
});

// ─── Main Screen ─────────────────────────────────────────────

export default function HistoryScreen() {
  const theme = useTheme();
  const [records, setRecords] = useState<SessionMetricRecord[]>([]);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    const athlete = await getCurrentAthleteRecord().catch(() => null);
    const [{ data, error: err }, pending] = await Promise.all([
      fetchAthleteSessionHistory(athlete?.id),
      getPendingSessionResults(athlete?.id),
    ]);
    setRecords((prev) => {
      // No connection: keep what was shown before rather than an empty list
      const server = err ? prev.filter((r) => !r.pending) : data;
      // A result waiting to upload, unless the server already has it
      const onServer = new Set(server.map((r) => new Date(r.completedAt).getTime()));
      const waiting = pending.filter((r) => !onServer.has(new Date(r.completedAt).getTime()));
      return [...waiting, ...server].sort(newestFirst);
    });
    setError(err ?? null);
    setLoading(false);
    setRefreshing(false);
  }, []);

  useFocusEffect(
    useCallback(() => {
      load();
    }, [load])
  );

  // A session just finished, or its result reached the server: show it without a refresh
  useEffect(() => subscribeLocalResults(() => load()), [load]);

  const weeklyBuckets = useMemo(() => buildWeeklyLoad(records), [records]);
  const groups = useMemo(() => groupByMonth(records), [records]);
  const [expandedMap, setExpandedMap] = useState<Record<string, boolean>>({});
  const [selected, setSelected] = useState<SessionMetricRecord | null>(null);
  const [trendView, setTrendView] = useState<'load' | 'performance'>('load');

  return (
    <SafeAreaView edges={['top']} style={[styles.safeArea, { backgroundColor: theme.colors.background }]}>
      <ScreenHeader
        title="History"
        subtitle={records.length ? `${records.length} session${records.length === 1 ? '' : 's'}` : undefined}
      />
      <RevealScrollView
        contentContainerStyle={styles.scrollContent}
        showsVerticalScrollIndicator={false}
        refreshControl={
          <RefreshControl
            refreshing={refreshing}
            onRefresh={() => {
              setRefreshing(true);
              load();
            }}
            colors={[theme.colors.primary]}
          />
        }
      >
        {records.length > 0 && (
          <M3Card contentStyle={{ gap: 12 }}>
            <SegmentedButtons
              value={trendView}
              onValueChange={(v) => setTrendView(v as 'load' | 'performance')}
              density="small"
              buttons={[
                { value: 'load', label: 'Weekly load' },
                { value: 'performance', label: 'Performance' },
              ]}
            />
            {trendView === 'load' ? <WeeklyLoadChart buckets={weeklyBuckets} /> : <PerformanceTrends records={records} />}
          </M3Card>
        )}

        {!loading && error && records.length > 0 && (
          <Banner icon="wifi-off" tone="neutral" text="Offline. Showing what’s saved on this phone." />
        )}
        {loading ? (
          <ActivityIndicator style={{ marginTop: 24 }} />
        ) : error && records.length === 0 ? (
          <EmptyState icon="cloud-alert-outline" title="Couldn’t load history" body={error} action={{ label: 'Try again', icon: 'refresh', onPress: load }} />
        ) : records.length === 0 ? (
          <EmptyState icon="history" title="No sessions yet" body="Sessions you finish with your watch show up here." style={{ paddingTop: 48 }} />
        ) : (
          groups.map((g, i) => {
            // Most recent month is expanded by default; older months collapsed.
            const expanded = expandedMap[g.key] ?? i === 0;
            return (
              <MonthGroup
                key={g.key}
                group={g}
                expanded={expanded}
                onToggle={() => setExpandedMap((prev) => ({ ...prev, [g.key]: !expanded }))}
                onOpenSession={setSelected}
              />
            );
          })
        )}
      </RevealScrollView>
      <SessionDetailModal record={selected} onDismiss={() => setSelected(null)} />
    </SafeAreaView>
  );
}

// ─── Styles ──────────────────────────────────────────────────

const styles = StyleSheet.create({
  safeArea: { flex: 1 },
  scrollContent: { padding: 16, paddingTop: 4, paddingBottom: 32, gap: 12 },
  pageTitle: { fontWeight: '700' },
  trendCard: { borderRadius: 20 },
  emptyList: { alignItems: 'center', gap: 6, paddingVertical: 32 },
});
