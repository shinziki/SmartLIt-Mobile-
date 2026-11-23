import React, { useEffect } from 'react';
import { StyleSheet, View } from 'react-native';
import { Text, useTheme } from 'react-native-paper';
import Animated, {
  useAnimatedProps,
  useAnimatedReaction,
  useReducedMotion,
  useSharedValue,
  withDelay,
  withTiming,
} from 'react-native-reanimated';
import Svg, { Circle, Defs, LinearGradient, Stop } from 'react-native-svg';

import { REVEAL_EASE, useRevealItem } from '@/components/ui/Reveal';

const AnimatedCircle = Animated.createAnimatedComponent(Circle);
/** The ring fills like a gauge: a little slower than a bar, still under a second */
const FILL_MS = 700;

interface ReadinessRingProps {
  /** 0–100 readiness percentage */
  value: number;
  /** Size of the ring in dp */
  size?: number;
  /** Stroke width of the ring */
  strokeWidth?: number;
  /** Label shown inside the ring (e.g. "Moderate") */
  label: string;
  /** Sublabel shown below the label (e.g. "decision support") */
  sublabel?: string;
  /** Optional ring and label color (for example green, orange or red by status) */
  color?: string;
}

export default function ReadinessRing({
  value,
  size = 160,
  strokeWidth = 14,
  label,
  sublabel,
  color,
}: ReadinessRingProps) {
  const theme = useTheme();
  const radius = (size - strokeWidth) / 2;
  const circumference = 2 * Math.PI * radius;
  const clampedValue = Math.max(0, Math.min(100, value));
  const center = size / 2;

  // Fills from empty to the value: each time its card appears (tab opened or scrolled
  // to), and from the old value to the new one when it changes. Runs on the UI thread.
  const reduced = useReducedMotion();
  const item = useRevealItem();
  const fill = useSharedValue(reduced ? clampedValue : 0);

  useAnimatedReaction(
    () => (item ? { shown: item.shown.get(), armed: item.armed.get() } : null),
    (now, before) => {
      if (!now || reduced) return;
      if (now.armed === 0) {
        fill.set(0);
      } else if (!before || now.shown !== before.shown) {
        fill.set(0);
        fill.set(withDelay(120, withTiming(clampedValue, { duration: FILL_MS, easing: REVEAL_EASE })));
      }
    }
  );

  useEffect(() => {
    if (reduced) {
      fill.set(clampedValue);
      return;
    }
    // Outside a revealed card it fills on first show; everywhere it follows value changes
    fill.set(withTiming(clampedValue, { duration: FILL_MS, easing: REVEAL_EASE }));
  }, [clampedValue, reduced, fill]);

  const progressProps = useAnimatedProps(() => ({
    strokeDashoffset: circumference - (fill.get() / 100) * circumference,
  }));

  return (
    <View style={[styles.container, { width: size, height: size }]}>
      <Svg width={size} height={size} viewBox={`0 0 ${size} ${size}`}>
        <Defs>
          <LinearGradient id="ringGradient" x1="0%" y1="0%" x2="100%" y2="100%">
            <Stop offset="0%" stopColor={theme.colors.primary} />
            <Stop offset="70%" stopColor="#2E9B6B" />
            <Stop offset="100%" stopColor="#E8963E" />
          </LinearGradient>
        </Defs>

        {/* Background track */}
        <Circle
          cx={center}
          cy={center}
          r={radius}
          stroke={theme.colors.surfaceVariant}
          strokeWidth={strokeWidth}
          fill="none"
          opacity={0.4}
        />

        {/* Progress arc */}
        <AnimatedCircle
          animatedProps={progressProps}
          cx={center}
          cy={center}
          r={radius}
          stroke={color ?? 'url(#ringGradient)'}
          strokeWidth={strokeWidth}
          fill="none"
          strokeDasharray={`${circumference}`}
          strokeLinecap="round"
          rotation={-90}
          origin={`${center}, ${center}`}
        />
      </Svg>

      {/* Center labels */}
      <View style={styles.labelContainer}>
        <Text
          variant="titleLarge"
          style={[styles.label, { color: color ?? theme.colors.onSurface }]}
        >
          {label}
        </Text>
        {sublabel && (
          <Text
            variant="bodySmall"
            style={[styles.sublabel, { color: theme.colors.onSurfaceVariant }]}
          >
            {sublabel}
          </Text>
        )}
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  container: {
    alignItems: 'center',
    justifyContent: 'center',
  },
  labelContainer: {
    ...StyleSheet.absoluteFillObject,
    alignItems: 'center',
    justifyContent: 'center',
  },
  label: {
    fontWeight: '700',
    fontSize: 18,
  },
  sublabel: {
    fontSize: 11,
    marginTop: 2,
  },
});
