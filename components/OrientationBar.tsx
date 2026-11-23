import { ORIENTATION_INFO, ORIENTATION_ORDER, orientationShares } from '@/lib/orientation';
import type { OrientationSecs } from '@/lib/trackingService';
import React from 'react';
import { StyleSheet, View } from 'react-native';
import { Text, useTheme } from 'react-native-paper';

/** Stacked bar: share of the session in each wrist orientation, with a legend. */
export default function OrientationBar({ value }: { value: OrientationSecs | null | undefined }) {
  const theme = useTheme();
  const shares = orientationShares(value);
  if (!shares) return null;
  return (
    <View style={{ gap: 6 }}>
      <Text variant="labelLarge" style={{ color: theme.colors.onSurfaceVariant }}>
        Wrist orientation
      </Text>
      <View style={[styles.bar, { backgroundColor: theme.colors.surfaceVariant }]}>
        {ORIENTATION_ORDER.filter((k) => shares[k] > 0).map((k) => (
          <View key={k} style={{ width: `${shares[k]}%`, backgroundColor: ORIENTATION_INFO[k].color }} />
        ))}
      </View>
      <View style={styles.legend}>
        {ORIENTATION_ORDER.map((k) => (
          <View key={k} style={styles.item}>
            <View style={[styles.dot, { backgroundColor: ORIENTATION_INFO[k].color }]} />
            <Text style={{ fontSize: 11, color: theme.colors.onSurfaceVariant }}>
              {ORIENTATION_INFO[k].label} {shares[k]}%
            </Text>
          </View>
        ))}
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  bar: { height: 8, borderRadius: 4, overflow: 'hidden', flexDirection: 'row' },
  legend: { flexDirection: 'row', flexWrap: 'wrap', columnGap: 12, rowGap: 2 },
  item: { flexDirection: 'row', alignItems: 'center', gap: 4 },
  dot: { width: 8, height: 8, borderRadius: 4 },
});
