import React, { useEffect, useRef } from 'react';
import { DimensionValue, StyleProp, StyleSheet, ViewStyle } from 'react-native';
import Animated, {
  useAnimatedReaction,
  useAnimatedStyle,
  useReducedMotion,
  useSharedValue,
  withDelay,
  withSequence,
  withTiming,
} from 'react-native-reanimated';

import { REVEAL_EASE, useRevealItem } from './Reveal';

/** Long enough to read as the bar "filling up", short enough not to delay the data. */
const DURATION = 450;

/**
 * A chart bar that grows from 0 to its value.
 *
 *  - Inside a revealed card (RevealScrollView): it grows from 0 every time its card
 *    appears, i.e. each time the tab is opened, or when the card is scrolled into view.
 *  - When its value changes (another metric, week or team), it moves from the old length
 *    to the new one, so you see what changed.
 *
 * Only a scale transform animates, anchored at the bar's base, so nothing re-lays out
 * per frame; labels around the bar sit at their final place from the start.
 * `length` is pixels of height for axis "y", percent of width for "x". With reduced
 * motion the bar fades in at full size.
 */
export default function GrowBar({
  length,
  axis = 'y',
  delay = 0,
  style,
  children,
}: {
  length: number;
  axis?: 'x' | 'y';
  /** Stagger, in ms, so a row of bars fills one after another */
  delay?: number;
  style?: StyleProp<ViewStyle>;
  /** Optional content that grows with the bar (e.g. the segments of a stacked bar) */
  children?: React.ReactNode;
}) {
  const reduced = useReducedMotion();
  const item = useRevealItem();
  const scale = useSharedValue(reduced ? 1 : 0);
  const opacity = useSharedValue(reduced ? 0 : 1);
  const previous = useRef<number | null>(null);

  // Grows from 0 each time the card around it appears (tab opened, or scrolled to)
  useAnimatedReaction(
    () => (item ? { shown: item.shown.get(), armed: item.armed.get() } : null),
    (now, before) => {
      if (!now) return;
      if (reduced) {
        if (now.armed === 1) opacity.set(withTiming(1, { duration: 150, easing: REVEAL_EASE }));
        else opacity.set(0);
        return;
      }
      if (now.armed === 0) {
        scale.set(0);
        return;
      }
      if (!before || now.shown !== before.shown) {
        scale.set(0);
        scale.set(withDelay(delay, withTiming(1, { duration: DURATION, easing: REVEAL_EASE })));
      }
    }
  );

  // Outside a revealed card: grow once on first appearance. Everywhere: when the value
  // changes, start at the old length (as a share of the new one) and settle.
  useEffect(() => {
    const from = previous.current;
    previous.current = length;
    if (reduced) {
      if (!item) opacity.set(withTiming(1, { duration: 150, easing: REVEAL_EASE }));
      return;
    }
    if (from === null) {
      if (!item) scale.set(withDelay(delay, withTiming(1, { duration: DURATION, easing: REVEAL_EASE })));
      return;
    }
    if (from === length || length <= 0 || from <= 0) return;
    scale.set(
      withSequence(
        withTiming(from / length, { duration: 0 }),
        withTiming(1, { duration: 280, easing: REVEAL_EASE })
      )
    );
  }, [length, delay, reduced, item, scale, opacity]);

  // Keep any opacity the caller set (e.g. dimmed older bars); the fade multiplies it
  const baseOpacity = (StyleSheet.flatten(style)?.opacity as number | undefined) ?? 1;
  const animated = useAnimatedStyle(() => ({
    opacity: baseOpacity * opacity.get(),
    transform: axis === 'y' ? [{ scaleY: scale.get() }] : [{ scaleX: scale.get() }],
  }));

  const size: ViewStyle =
    axis === 'y'
      ? { height: length, transformOrigin: 'bottom' }
      : { width: `${length}%` as DimensionValue, transformOrigin: 'left' };

  return <Animated.View style={[style, size, animated]}>{children}</Animated.View>;
}
