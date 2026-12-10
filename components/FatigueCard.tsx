import { FatigueResult } from '@/lib/fatigue';
import React from 'react';
import { StyleSheet, View } from 'react-native';
import { Icon, Text, useTheme } from 'react-native-paper';
import GrowBar from '@/components/ui/GrowBar';

import { M3Card, useTones } from '@/components/ui/m3';

/**
 * Fatigue estimate. Compact by default (score, level and one suggestion); `detailed`
 * also shows each indicator as a bar — used on the coach's athlete view.
 */
export default function FatigueCard({
  fatigue,
  onPress,
  detailed = false,
}: {
  fatigue: FatigueResult;
  onPress?: () => void;
  detailed?: boolean;
}) {
  const theme = useTheme();
  const tones = useTones();
  const toneOf = (ratio: number) => (ratio >= 0.6 ? tones.bad.fg : ratio >= 0.3 ? tones.warn.fg : tones.good.fg);

  return (
    <M3Card onPress={onPress} accessibilityLabel={`Fatigue ${fatigue.score ?? 'no data'}, ${fatigue.label}`}>
      <View style={styles.head}>
        <View style={[styles.badge, { borderColor: fatigue.color }]}>
          <Text style={{ color: fatigue.color, fontWeight: '700', fontSize: 20 }}>{fatigue.score ?? '—'}</Text>
        </View>
        <View style={{ flex: 1, gap: 2 }}>
          <Text variant="titleMedium" style={{ color: theme.colors.onSurface, fontWeight: '600' }}>
            Fatigue · <Text style={{ color: fatigue.color, fontWeight: '700' }}>{fatigue.label}</Text>
          </Text>
          <Text variant="bodyMedium" style={{ color: theme.colors.onSurfaceVariant }} numberOfLines={detailed ? undefined : 2}>
            {fatigue.recommendation}
          </Text>
        </View>
        {onPress ? <Icon source="chevron-right" size={20} color={theme.colors.onSurfaceVariant} /> : null}
      </View>

      {detailed && fatigue.components.length > 0 && (
        <View style={{ gap: 10, marginTop: 16 }}>
          {/* All five indicators; ones without data say so instead of being hidden */}
          {fatigue.components.map((f) => (
            <View key={f.key} style={{ gap: 4 }}>
              <View style={styles.factorHead}>
                <Text
                  variant="labelLarge"
                  style={{ color: f.points == null ? theme.colors.onSurfaceVariant : theme.colors.onSurface }}
                >
                  {f.label}
                  {f.points == null ? ' · No data' : ''}
                </Text>
                <Text variant="labelMedium" style={{ color: theme.colors.onSurfaceVariant, flexShrink: 1, textAlign: 'right' }}>
                  {f.detail}
                </Text>
              </View>
              {f.points != null ? (
                <View style={[styles.track, { backgroundColor: theme.colors.surfaceVariant }]}>
                  <GrowBar
                    axis="x"
                    length={Math.max(3, (f.points / f.max) * 100)}
                    style={{ height: '100%', borderRadius: 4, backgroundColor: toneOf(f.points / f.max) }}
                  />
                </View>
              ) : null}
            </View>
          ))}
          <Text variant="bodySmall" style={{ color: theme.colors.outline }}>
            Estimate for coaching decisions, not a medical diagnosis.
          </Text>
        </View>
      )}
    </M3Card>
  );
}

const styles = StyleSheet.create({
  head: { flexDirection: 'row', alignItems: 'center', gap: 16 },
  badge: { width: 56, height: 56, borderRadius: 28, borderWidth: 4, alignItems: 'center', justifyContent: 'center' },
  factorHead: { flexDirection: 'row', justifyContent: 'space-between', gap: 8 },
  track: { height: 8, borderRadius: 4, overflow: 'hidden' },
});
