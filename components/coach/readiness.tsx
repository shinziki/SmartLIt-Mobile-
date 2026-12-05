import React from 'react';
import { Pressable, StyleSheet, View } from 'react-native';
import { Icon, Text } from 'react-native-paper';

import { Readiness } from '@/lib/coachService';
import { athletePresence } from '@/lib/coachLive';
import { SessionProgress } from '@/lib/sessionService';
import { FatigueResult } from '@/lib/fatigue';
import { StatusChip, Tone } from '@/components/ui/m3';

/** Fatigue estimate pill: "Fatigue 24 · Low", or "Fatigue: no data". */
export function FatiguePill({ fatigue }: { fatigue: FatigueResult }) {
  return (
    <View style={[styles.pill, styles.livePill, { backgroundColor: fatigue.color + '26' }]}>
      <Icon source="battery-heart-variant" size={11} color={fatigue.color} />
      <Text style={[styles.pillText, { color: fatigue.color }]}>
        {fatigue.score != null ? `Fatigue ${fatigue.score} · ${fatigue.label}` : 'Fatigue: no data'}
      </Text>
    </View>
  );
}

/** Athlete's status in a running session (same as the coach's Home live monitor). */
export function LiveStatusPill({ progress, onPress }: { progress: SessionProgress; onPress?: () => void }) {
  const c = athletePresence(null, progress);
  const pill = (
    <View style={[styles.pill, styles.livePill, { backgroundColor: c.bg }]}>
      <Icon source={c.icon} size={11} color={c.fg} />
      <Text style={[styles.pillText, { color: c.fg }]}>{c.label}</Text>
      {onPress && <Icon source="chevron-right" size={12} color={c.fg} />}
    </View>
  );
  if (!onPress) return pill;
  return (
    <Pressable
      onPress={onPress}
      hitSlop={6}
      style={({ pressed }) => ({ opacity: pressed ? 0.7 : 1 })}
      accessibilityRole="button"
      accessibilityLabel={`${c.label}: open live view`}
    >
      {pill}
    </Pressable>
  );
}

/** Opens the coach's live view of an athlete's running session (app/coach/live-athlete.tsx). Used only by the session's list of attended athletes (Sessions tab). */
export function openLiveAthlete(
  router: { push: (href: any) => void },
  p: Pick<SessionProgress, 'sessionId' | 'athleteId'>,
  name?: string
) {
  router.push({
    pathname: '/coach/live-athlete',
    params: { sessionId: String(p.sessionId), athleteId: String(p.athleteId), name: name ?? '' },
  });
}

/** Mid-tone colors readable on both light and dark surfaces (bars, dots, values). */
export const READINESS_COLORS: Record<Readiness, { fg: string; bg: string; label: string }> = {
  ready: { fg: '#1E9E5A', bg: 'rgba(30, 158, 90, 0.16)', label: 'Ready' },
  moderate: { fg: '#D08700', bg: 'rgba(208, 135, 0, 0.16)', label: 'Moderate' },
  watch: { fg: '#D93B3B', bg: 'rgba(217, 59, 59, 0.16)', label: 'Watch' },
  baseline: { fg: '#0E8C82', bg: 'rgba(14, 140, 130, 0.16)', label: 'New' },
  nodata: { fg: '#7A817A', bg: 'rgba(122, 129, 122, 0.16)', label: 'No data' },
};

export const READINESS_TONE: Record<Readiness, Tone> = {
  ready: 'good',
  moderate: 'warn',
  watch: 'bad',
  baseline: 'info',
  nodata: 'neutral',
};

/** M3 status chip for an athlete's readiness. */
export function ReadinessPill({ status }: { status: Readiness }) {
  return <StatusChip label={READINESS_COLORS[status].label} tone={READINESS_TONE[status]} />;
}

export function InitialsAvatar({
  initials,
  size = 44,
  color,
}: {
  initials: string;
  size?: number;
  color: string;
}) {
  return (
    <View
      style={{
        width: size,
        height: size,
        borderRadius: size / 2,
        backgroundColor: color,
        alignItems: 'center',
        justifyContent: 'center',
      }}
    >
      <Text style={{ color: '#FFFFFF', fontWeight: '700', fontSize: size * 0.34 }}>{initials}</Text>
    </View>
  );
}

/** Basketball-style jersey number; shows "—" when none is assigned. */
export function JerseyBadge({
  number,
  size = 'small',
  color,
}: {
  number: string | null;
  size?: 'small' | 'large';
  color: string;
}) {
  const large = size === 'large';
  return (
    <View
      style={[
        styles.jersey,
        large && styles.jerseyLarge,
        { borderColor: color, opacity: number ? 1 : 0.5 },
      ]}
    >
      <Text style={[styles.jerseyText, large && styles.jerseyTextLarge, { color }]}>
        {number ? `#${number}` : '#—'}
      </Text>
    </View>
  );
}

const styles = StyleSheet.create({
  jersey: {
    minWidth: 40,
    paddingHorizontal: 6,
    paddingVertical: 2,
    borderRadius: 8,
    borderWidth: 1.5,
    alignItems: 'center',
  },
  jerseyLarge: {
    minWidth: 64,
    paddingHorizontal: 10,
    paddingVertical: 6,
    borderRadius: 12,
    borderWidth: 2,
  },
  jerseyText: {
    fontSize: 12,
    fontWeight: '800',
  },
  jerseyTextLarge: {
    fontSize: 22,
  },
  pill: {
    paddingHorizontal: 10,
    paddingVertical: 3,
    borderRadius: 10,
  },
  livePill: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
  },
  pillText: {
    fontSize: 11,
    fontWeight: '700',
  },
});
