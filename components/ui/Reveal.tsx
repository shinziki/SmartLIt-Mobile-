import { useFocusEffect } from '@react-navigation/native';
import React, { createContext, useCallback, useContext } from 'react';
import { ScrollViewProps, StyleProp, useWindowDimensions, ViewStyle } from 'react-native';
import Animated, {
  Easing,
  measure,
  SharedValue,
  useAnimatedReaction,
  useAnimatedRef,
  useAnimatedStyle,
  useReducedMotion,
  useScrollOffset,
  useSharedValue,
  withDelay,
  withTiming,
} from 'react-native-reanimated';

/**
 * Content entrance for tab screens.
 *
 *  - Every time a tab is opened, the cards already on screen slide into place: cards on
 *    the left come in from the left, cards on the right from the right, one after another.
 *  - Cards further down wait, slightly smaller and transparent, and scale up into place
 *    the moment they scroll into view.
 *  - Charts inside a card (GrowBar) grow from 0 when their card appears.
 *
 * Everything runs on the UI thread (Reanimated worklets), and only transform and opacity
 * animate, so scrolling and data loading don't stutter it. With reduced motion, cards
 * only fade in place.
 */

/** Strong ease-out: content arrives fast and settles softly. */
export const REVEAL_EASE = Easing.bezier(0.23, 1, 0.32, 1);
const SLIDE_MS = 300;
const SCALE_MS = 300;
const STAGGER_MS = 45;
const MAX_STAGGER = 6;
const SLIDE_DISTANCE = 32;
const START_SCALE = 0.92;
/** A card counts as visible once its top is this far above the bottom of the screen
 *  (the tab bar covers roughly the bottom 90dp) */
const VISIBLE_MARGIN = 150;

interface RevealScopeState {
  scrollY: SharedValue<number>;
  /** Goes up by one every time the screen is focused: replay the entrance */
  replay: SharedValue<number>;
}

const RevealScopeContext = createContext<RevealScopeState | null>(null);

/** Inside a revealed card: tells charts when their card appears (and when it's hidden again). */
export interface RevealItemState {
  /** Goes up by one each time the card starts to appear */
  shown: SharedValue<number>;
  /** 1 while the card is visible or appearing, 0 while it's waiting off-screen */
  armed: SharedValue<number>;
}

const RevealItemContext = createContext<RevealItemState | null>(null);

export function useRevealItem(): RevealItemState | null {
  return useContext(RevealItemContext);
}

export function useRevealScope(): RevealScopeState | null {
  return useContext(RevealScopeContext);
}

type Direction = 'left' | 'right';

/**
 * One card that slides in when its tab opens, or scales in when scrolled to. Outside a
 * RevealScrollView it renders its children as they are.
 */
export function Reveal({
  children,
  from = 'left',
  index = 0,
  style,
}: {
  children: React.ReactNode;
  from?: Direction;
  /** Position among its siblings, for the stagger */
  index?: number;
  style?: StyleProp<ViewStyle>;
}) {
  const scope = useRevealScope();
  const reduced = useReducedMotion();
  const { height: windowHeight } = useWindowDimensions();
  const ref = useAnimatedRef<Animated.View>();

  const laidOut = useSharedValue(0);
  const done = useSharedValue(0);
  const progress = useSharedValue(scope ? 0 : 1);
  /** 0 = slide in (on screen when the tab opened), 1 = scale in (scrolled into view) */
  const mode = useSharedValue(0);
  const shown = useSharedValue(0);
  const armed = useSharedValue(scope ? 0 : 1);

  const dx = reduced ? 0 : from === 'left' ? -SLIDE_DISTANCE : SLIDE_DISTANCE;
  const startScale = reduced ? 1 : START_SCALE;
  const delay = Math.min(index, MAX_STAGGER) * STAGGER_MS;
  const threshold = windowHeight - VISIBLE_MARGIN;

  useAnimatedReaction(
    () =>
      scope
        ? { replay: scope.replay.get(), y: scope.scrollY.get(), laid: laidOut.get() }
        : null,
    (now, before) => {
      if (!now || now.laid === 0) return;
      const restart = !before || now.replay !== before.replay || before.laid === 0;
      if (restart) done.set(0);
      if (done.get() === 1) return;

      const box = measure(ref);
      if (!box) return;
      const visible = box.pageY < threshold;

      if (restart && visible) {
        // On screen as the tab opens: slide in, one after another
        mode.set(0);
        progress.set(0);
        progress.set(withDelay(delay, withTiming(1, { duration: SLIDE_MS, easing: REVEAL_EASE })));
        armed.set(1);
        shown.set(shown.get() + 1);
        done.set(1);
      } else if (restart) {
        // Further down: wait small and transparent until scrolled to
        mode.set(1);
        progress.set(0);
        armed.set(0);
      } else if (visible) {
        // Just scrolled into view: scale up into place
        mode.set(1);
        progress.set(withTiming(1, { duration: SCALE_MS, easing: REVEAL_EASE }));
        armed.set(1);
        shown.set(shown.get() + 1);
        done.set(1);
      }
    }
  );

  const animated = useAnimatedStyle(() => {
    const p = progress.get();
    return mode.get() === 0
      ? { opacity: p, transform: [{ translateX: dx * (1 - p) }, { scale: 1 }] }
      : { opacity: p, transform: [{ translateX: 0 }, { scale: startScale + (1 - startScale) * p }] };
  });

  if (!scope) return <Animated.View style={style}>{children}</Animated.View>;

  return (
    <RevealItemContext.Provider value={{ shown, armed }}>
      <Animated.View ref={ref} style={[style, animated]} onLayout={() => laidOut.set(1)}>
        {children}
      </Animated.View>
    </RevealItemContext.Provider>
  );
}

/** Children of a RevealScrollView that reveal their own children (e.g. a tile grid). */
const SELF_REVEALING = new Set<unknown>();
export function revealsOwnChildren<T>(component: T): T {
  SELF_REVEALING.add(component);
  return component;
}

/** Flattens fragments so each real card gets its own reveal. */
function flatten(children: React.ReactNode): React.ReactNode[] {
  const out: React.ReactNode[] = [];
  React.Children.forEach(children, (child) => {
    if (React.isValidElement(child) && child.type === React.Fragment) {
      out.push(...flatten((child.props as { children?: React.ReactNode }).children));
    } else if (child !== null && child !== undefined && child !== false && child !== '') {
      out.push(child);
    }
  });
  return out;
}

/**
 * A ScrollView whose cards reveal themselves (see Reveal). Replays the entrance every
 * time its screen gains focus, e.g. each time its tab is tapped.
 */
export function RevealScrollView({ children, ...props }: ScrollViewProps) {
  const ref = useAnimatedRef<Animated.ScrollView>();
  const scrollY = useScrollOffset(ref);
  const replay = useSharedValue(0);

  useFocusEffect(
    useCallback(() => {
      replay.set((n) => n + 1);
    }, [replay])
  );

  const items = flatten(children).map((child, i) => {
    if (React.isValidElement(child) && SELF_REVEALING.has(child.type)) {
      return React.cloneElement(child as React.ReactElement<{ revealIndex?: number }>, {
        revealIndex: i,
        key: child.key != null ? `key-${child.key}` : `pos-${i}`,
      });
    }
    return (
      <Reveal key={React.isValidElement(child) && child.key != null ? `key-${child.key}` : `pos-${i}`} index={i}>
        {child}
      </Reveal>
    );
  });

  return (
    <RevealScopeContext.Provider value={{ scrollY, replay }}>
      <Animated.ScrollView ref={ref} scrollEventThrottle={16} {...props}>
        {items}
      </Animated.ScrollView>
    </RevealScopeContext.Provider>
  );
}

/**
 * For list screens (FlatList): gives each row the same reveal. Use with
 * `useRevealList()` and wrap rows in <Reveal index={index}>.
 */
export function RevealScope({
  scrollY,
  children,
}: {
  scrollY: SharedValue<number>;
  children: React.ReactNode;
}) {
  const replay = useSharedValue(0);
  useFocusEffect(
    useCallback(() => {
      replay.set((n) => n + 1);
    }, [replay])
  );
  return <RevealScopeContext.Provider value={{ scrollY, replay }}>{children}</RevealScopeContext.Provider>;
}
