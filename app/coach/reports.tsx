import DateTimePicker, { DateTimePickerEvent } from '@react-native-community/datetimepicker';
import { useRouter } from 'expo-router';
import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { Alert, Platform, RefreshControl, ScrollView, StyleSheet, View } from 'react-native';
import { Button, Icon, Menu, Modal, Portal, Text, TouchableRipple, useTheme } from 'react-native-paper';
import { SafeAreaView } from 'react-native-safe-area-context';

import { Banner, EmptyState, FilterChip, M3Card, SCREEN_PADDING, ScreenHeader } from '@/components/ui/m3';
import { subscribeActiveTeam } from '@/lib/coachTeams';
import {
  buildReport,
  dayKey,
  loadReportData,
  REPORT_TYPES,
  type ReportData,
  type ReportType,
} from '@/lib/coachReports';
import { exportReport, printReport, type ExportFormat } from '@/lib/exportReport';
import { supabase } from '@/lib/supabase';

const DAY = 86_400_000;
/** Rows shown on screen; the exported file always has all of them */
const PREVIEW_ROWS = 50;

const toDate = (key: string) => {
  const [y, m, d] = key.split('-').map(Number);
  return new Date(y, m - 1, d);
};
const pretty = (key: string) =>
  toDate(key).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' });

/**
 * Coach Reports: the web portal's Reports page on the phone. Team workload summary,
 * individual athlete report or session attendance log for a date range, previewed here
 * and exported as PDF or CSV (share sheet: save to Files/Drive or send), or printed.
 */
export default function CoachReportsScreen() {
  const theme = useTheme();
  const router = useRouter();
  const today = dayKey(Date.now());

  const [type, setType] = useState<ReportType>('team');
  const [from, setFrom] = useState(dayKey(Date.now() - 28 * DAY));
  const [to, setTo] = useState(today);
  const [athleteId, setAthleteId] = useState<number | null>(null);
  const [athleteMenu, setAthleteMenu] = useState(false);
  const [picking, setPicking] = useState<'from' | 'to' | null>(null);
  const [pickerValue, setPickerValue] = useState<Date>(new Date());

  const [data, setData] = useState<ReportData | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [refreshing, setRefreshing] = useState(false);
  const [busy, setBusy] = useState<ExportFormat | 'print' | null>(null);
  const [coachName, setCoachName] = useState<string | null>(null);

  const load = useCallback(async () => {
    setError(null);
    try {
      setData(await loadReportData());
    } catch (e: any) {
      setError(e?.message || 'Could not load the team data.');
    }
  }, []);

  useEffect(() => {
    load();
    // Reload when the coach switches team elsewhere in the app
    const stop = subscribeActiveTeam(() => {
      setAthleteId(null);
      load();
    });
    supabase.auth.getUser().then(({ data: u }) => {
      const meta = u?.user?.user_metadata ?? {};
      setCoachName([meta.firstName, meta.lastName].filter(Boolean).join(' ') || u?.user?.email || null);
    });
    return stop;
  }, [load]);

  const selectedAthlete = data?.athletes.find((a) => a.id === athleteId) ?? data?.athletes[0] ?? null;

  const built = useMemo(
    () =>
      data
        ? buildReport(type, data, { from, to, athleteId: selectedAthlete?.id ?? null, coachName })
        : null,
    [type, data, from, to, selectedAthlete?.id, coachName]
  );
  const rowCount = built?.report.rows.length ?? 0;

  const run = async (what: ExportFormat | 'print') => {
    if (!built) return;
    setBusy(what);
    try {
      const fresh = await loadReportData();
      setData(fresh);
      if (type === 'athlete' && !fresh.athletes.some((a) => a.id === selectedAthlete?.id)) {
        throw new Error('This athlete is no longer on the active roster.');
      }
      const { report } = buildReport(type, fresh, { from, to, athleteId: selectedAthlete?.id, coachName });
      if (!report.rows.length) throw new Error('No report data remains for this selection.');
      if (what === 'print') await printReport(report);
      else await exportReport(report, what);
    } catch (e: any) {
      // Closing the print dialog without printing isn't an error
      if (what !== 'print' || !/cancel/i.test(e?.message ?? '')) {
        Alert.alert(what === 'print' ? 'Could not print' : 'Export failed', e?.message || 'Please try again.');
      }
    } finally {
      setBusy(null);
    }
  };

  const setQuickRange = (days: number) => {
    setFrom(dayKey(Date.now() - days * DAY));
    setTo(today);
  };

  // ─── Date picking ──────────────────────────────────────────
  const openPicker = (which: 'from' | 'to') => {
    setPickerValue(toDate(which === 'from' ? from : to));
    setPicking(which);
  };
  const applyDate = (which: 'from' | 'to', date: Date) => {
    const key = dayKey(date);
    if (which === 'from') {
      setFrom(key);
      if (key > to) setTo(key);
    } else {
      setTo(key);
      if (key < from) setFrom(key);
    }
  };
  const onAndroidPick = (event: DateTimePickerEvent, date?: Date) => {
    const which = picking;
    setPicking(null);
    if (which && event.type === 'set' && date) applyDate(which, date);
  };

  const dateField = (which: 'from' | 'to') => (
    <TouchableRipple
      onPress={() => openPicker(which)}
      style={[styles.dateField, { borderColor: theme.colors.outline }]}
      accessibilityRole="button"
      accessibilityLabel={`${which === 'from' ? 'From' : 'To'} date: ${pretty(which === 'from' ? from : to)}`}
    >
      <View>
        <Text variant="labelSmall" style={{ color: theme.colors.onSurfaceVariant }}>
          {which === 'from' ? 'From' : 'To'}
        </Text>
        <View style={styles.dateValue}>
          <Icon source="calendar-outline" size={16} color={theme.colors.onSurfaceVariant} />
          <Text variant="bodyLarge" style={{ color: theme.colors.onSurface }}>
            {pretty(which === 'from' ? from : to)}
          </Text>
        </View>
      </View>
    </TouchableRipple>
  );

  return (
    <SafeAreaView edges={['top']} style={[styles.safeArea, { backgroundColor: theme.colors.background }]}>
      <ScreenHeader
        title="Reports"
        subtitle="Export team reports as PDF or CSV"
        onBack={router.canGoBack() ? () => router.back() : () => router.replace('/coach/profile' as any)}
      />
      <ScrollView
        contentContainerStyle={styles.content}
        refreshControl={
          <RefreshControl
            refreshing={refreshing}
            onRefresh={async () => {
              setRefreshing(true);
              await load();
              setRefreshing(false);
            }}
          />
        }
      >
        {error ? (
          <Banner icon="cloud-alert-outline" tone="warn" text={error} action={{ label: 'Retry', onPress: load }} />
        ) : null}

        {/* ─── Report type ─── */}
        <Text variant="titleSmall" style={[styles.sectionLabel, { color: theme.colors.onSurfaceVariant }]}>
          Report
        </Text>
        {(Object.keys(REPORT_TYPES) as ReportType[]).map((k) => {
          const r = REPORT_TYPES[k];
          const active = type === k;
          return (
            <M3Card
              // Remount when selected/deselected: Android left the recoloured contents
              // unpainted when the card was updated in place (solid card, no text)
              key={`${k}-${active ? 'on' : 'off'}`}
              variant={active ? 'tonal' : 'outlined'}
              onPress={() => setType(k)}
              accessibilityLabel={`${r.label}${active ? ', selected' : ''}`}
              style={styles.typeCard}
              contentStyle={styles.typeCardContent}
            >
              <Icon
                source={r.icon}
                size={24}
                color={active ? theme.colors.onPrimaryContainer : theme.colors.primary}
              />
              <View style={{ flex: 1 }}>
                <Text
                  variant="titleSmall"
                  style={{ color: active ? theme.colors.onPrimaryContainer : theme.colors.onSurface, fontWeight: '700' }}
                >
                  {r.label}
                </Text>
                <Text
                  variant="bodySmall"
                  style={{ color: active ? theme.colors.onPrimaryContainer : theme.colors.onSurfaceVariant }}
                >
                  {r.desc}
                </Text>
              </View>
              {active ? <Icon source="check-circle" size={20} color={theme.colors.onPrimaryContainer} /> : null}
            </M3Card>
          );
        })}

        {/* ─── Period & athlete ─── */}
        <Text variant="titleSmall" style={[styles.sectionLabel, { color: theme.colors.onSurfaceVariant }]}>
          Period
        </Text>
        <View style={styles.dateRow}>
          {dateField('from')}
          {dateField('to')}
        </View>
        <View style={styles.chipRow}>
          {[
            ['Last 7 days', 7],
            ['Last 28 days', 28],
            ['Last 90 days', 90],
          ].map(([label, n]) => (
            <FilterChip
              key={n}
              compact
              label={label as string}
              selected={to === today && from === dayKey(Date.now() - (n as number) * DAY)}
              onPress={() => setQuickRange(n as number)}
            />
          ))}
        </View>

        {type === 'athlete' && (
          <>
            <Text variant="titleSmall" style={[styles.sectionLabel, { color: theme.colors.onSurfaceVariant }]}>
              Athlete
            </Text>
            <Menu
              visible={athleteMenu}
              onDismiss={() => setAthleteMenu(false)}
              anchor={
                <TouchableRipple
                  onPress={() => setAthleteMenu(true)}
                  disabled={!data?.athletes.length}
                  style={[styles.dateField, { borderColor: theme.colors.outline }]}
                  accessibilityRole="button"
                  accessibilityLabel={`Athlete: ${selectedAthlete?.name ?? 'none'}. Change`}
                >
                  <View style={styles.dateValue}>
                    <Icon source="account-outline" size={18} color={theme.colors.onSurfaceVariant} />
                    <Text variant="bodyLarge" style={{ flex: 1, color: theme.colors.onSurface }} numberOfLines={1}>
                      {selectedAthlete
                        ? `${selectedAthlete.jersey ? `#${selectedAthlete.jersey} ` : ''}${selectedAthlete.name}`
                        : 'No athletes on this team'}
                    </Text>
                    <Icon source="menu-down" size={22} color={theme.colors.onSurfaceVariant} />
                  </View>
                </TouchableRipple>
              }
            >
              <ScrollView style={{ maxHeight: 360 }}>
                {data?.athletes.map((a) => (
                  <Menu.Item
                    key={a.id}
                    title={`${a.jersey ? `#${a.jersey} ` : ''}${a.name}`}
                    leadingIcon={a.id === selectedAthlete?.id ? 'check' : undefined}
                    onPress={() => {
                      setAthleteId(a.id);
                      setAthleteMenu(false);
                    }}
                  />
                ))}
              </ScrollView>
            </Menu>
          </>
        )}

        {/* ─── Summary ─── */}
        {built ? (
          <>
            <Text variant="titleSmall" style={[styles.sectionLabel, { color: theme.colors.onSurfaceVariant }]}>
              Summary
            </Text>
            <View style={styles.statGrid}>
              {built.stats.map((s) => (
                <M3Card key={s.label} style={styles.stat} contentStyle={styles.statContent}>
                  <Text variant="titleLarge" style={{ color: theme.colors.onSurface, fontWeight: '700' }} numberOfLines={1}>
                    {s.value}
                  </Text>
                  <Text variant="labelMedium" style={{ color: theme.colors.onSurfaceVariant }} numberOfLines={1}>
                    {s.label}
                  </Text>
                  <Text variant="labelSmall" style={{ color: theme.colors.onSurfaceVariant }} numberOfLines={2}>
                    {s.note}
                  </Text>
                </M3Card>
              ))}
            </View>
          </>
        ) : null}

        {/* ─── Export ─── */}
        <View style={styles.exportRow}>
          <Button
            mode="contained"
            icon="file-pdf-box"
            onPress={() => run('pdf')}
            loading={busy === 'pdf'}
            disabled={!rowCount || busy !== null}
            style={styles.exportButton}
          >
            PDF
          </Button>
          <Button
            mode="contained-tonal"
            icon="file-delimited-outline"
            onPress={() => run('csv')}
            loading={busy === 'csv'}
            disabled={!rowCount || busy !== null}
            style={styles.exportButton}
          >
            CSV
          </Button>
          <Button
            mode="outlined"
            icon="printer-outline"
            onPress={() => run('print')}
            loading={busy === 'print'}
            disabled={!rowCount || busy !== null}
            style={styles.exportButton}
          >
            Print
          </Button>
        </View>

        {/* ─── Preview ─── */}
        {!data && !error ? (
          <Text style={[styles.muted, { color: theme.colors.onSurfaceVariant }]}>Loading team data…</Text>
        ) : built && rowCount === 0 ? (
          <EmptyState
            icon="file-document-outline"
            title="Nothing in this period"
            body="Pick a longer period, or another report."
          />
        ) : built ? (
          <>
            <Text variant="titleSmall" style={[styles.sectionLabel, { color: theme.colors.onSurfaceVariant }]}>
              Preview · {rowCount} row{rowCount === 1 ? '' : 's'}
            </Text>
            <M3Card variant="outlined" contentStyle={{ padding: 0 }}>
              <ScrollView horizontal showsHorizontalScrollIndicator>
                <View>
                  <View style={[styles.tr, { backgroundColor: theme.colors.primary }]}>
                    {built.report.columns.map((c, i) => (
                      <Text
                        key={c.label}
                        style={[styles.th, { width: colWidth(built.keys[i]), color: theme.colors.onPrimary }, c.numeric && styles.num]}
                      >
                        {c.label}
                      </Text>
                    ))}
                  </View>
                  {built.report.rows.slice(0, PREVIEW_ROWS).map((r, ri) => (
                    <View
                      key={ri}
                      style={[
                        styles.tr,
                        { borderBottomColor: theme.colors.outlineVariant },
                        ri % 2 === 1 && { backgroundColor: theme.colors.elevation.level1 },
                      ]}
                    >
                      {built.report.columns.map((c, i) => (
                        <Text
                          key={c.label}
                          style={[styles.td, { width: colWidth(built.keys[i]), color: theme.colors.onSurface }, c.numeric && styles.num]}
                          numberOfLines={built.keys[i] === 'absent' ? 3 : 1}
                        >
                          {String(c.value(r) ?? '')}
                        </Text>
                      ))}
                    </View>
                  ))}
                </View>
              </ScrollView>
            </M3Card>
            {rowCount > PREVIEW_ROWS ? (
              <Text style={[styles.muted, { color: theme.colors.onSurfaceVariant }]}>
                Showing the first {PREVIEW_ROWS}. The exported file has all {rowCount}.
              </Text>
            ) : null}
          </>
        ) : null}
      </ScrollView>

      {/* Date pickers: Android shows its own dialog; iOS a spinner in a sheet */}
      {Platform.OS === 'android' && picking ? (
        <DateTimePicker
          value={pickerValue}
          mode="date"
          display="default"
          maximumDate={new Date()}
          onChange={onAndroidPick}
        />
      ) : null}
      {Platform.OS === 'ios' ? (
        <Portal>
          <Modal
            visible={picking !== null}
            onDismiss={() => setPicking(null)}
            contentContainerStyle={[styles.iosSheet, { backgroundColor: theme.colors.surface }]}
          >
            <DateTimePicker
              value={pickerValue}
              mode="date"
              display="spinner"
              maximumDate={new Date()}
              onChange={(_e, d) => d && setPickerValue(d)}
            />
            <Button
              mode="contained"
              onPress={() => {
                if (picking) applyDate(picking, pickerValue);
                setPicking(null);
              }}
            >
              Done
            </Button>
          </Modal>
        </Portal>
      ) : null}
    </SafeAreaView>
  );
}

function colWidth(key: string): number {
  switch (key) {
    case 'jersey':
      return 44;
    case 'athlete':
    case 'session':
      return 150;
    case 'absent':
      return 220;
    case 'readiness':
      return 130;
    case 'date':
      return 96;
    default:
      return 92;
  }
}

const styles = StyleSheet.create({
  safeArea: { flex: 1 },
  content: { padding: SCREEN_PADDING, paddingBottom: 48, gap: 10 },
  sectionLabel: { marginTop: 10, fontWeight: '600' },
  typeCard: { marginBottom: 0 },
  typeCardContent: { flexDirection: 'row', alignItems: 'center', gap: 14 },
  dateRow: { flexDirection: 'row', gap: 10 },
  dateField: { flex: 1, borderWidth: 1, borderRadius: 12, paddingHorizontal: 12, paddingVertical: 10 },
  dateValue: { flexDirection: 'row', alignItems: 'center', gap: 8, marginTop: 2 },
  chipRow: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  statGrid: { flexDirection: 'row', flexWrap: 'wrap', gap: 10 },
  stat: { flexBasis: '47%', flexGrow: 1 },
  statContent: { gap: 2 },
  exportRow: { flexDirection: 'row', gap: 8, marginTop: 12 },
  exportButton: { flex: 1, borderRadius: 24 },
  tr: { flexDirection: 'row', borderBottomWidth: StyleSheet.hairlineWidth },
  th: { paddingHorizontal: 8, paddingVertical: 8, fontSize: 12, fontWeight: '700' },
  td: { paddingHorizontal: 8, paddingVertical: 8, fontSize: 12 },
  num: { textAlign: 'right' },
  muted: { textAlign: 'center', marginTop: 8 },
  iosSheet: { margin: 20, padding: 20, borderRadius: 16, gap: 12 },
});
