import type { BottomTabBarProps, BottomTabNavigationOptions } from '@react-navigation/bottom-tabs';
import * as Haptics from 'expo-haptics';
import React, { useEffect } from 'react';
import { Easing as RNEasing, Platform, Pressable, StyleSheet, View } from 'react-native';
import { Icon, Text, useTheme } from 'react-native-paper';
import Animated, {
  Easing,
  useAnimatedStyle,
  useReducedMotion,
  useSharedValue,
  withTiming,
} from 'react-native-reanimated';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

export interface NavItem {
  /** Route name (file name) */
  name: string;
  label: string;
  icon: string;
  /** Filled icon shown when the tab is selected (M3 pattern) */
  activeIcon: string;
}

/**
 * Material 3 navigation bar: a pill-shaped active indicator behind the selected icon,
 * filled icon when selected, label always visible so first-time users know every tab.
 * Routes not listed in `items` (utility screens) never appear. Screens that set
 * `tabBarStyle: { display: 'none' }` hide the bar.
 */
export function createNavigationBar(items: NavItem[]) {
  return function NavigationBar({ state, navigation, descriptors }: BottomTabBarProps) {
    const theme = useTheme();
    const insets = useSafeAreaInsets();
    const focused = state.routes[state.index];
    const focusedStyle = descriptors[focused.key]?.options.tabBarStyle as any;
    if (focusedStyle && StyleSheet.flatten(focusedStyle)?.display === 'none') return null;

    return (
      <View
        style={[
          styles.bar,
          { backgroundColor: theme.colors.elevation.level2, paddingBottom: Math.max(insets.bottom, 12) },
        ]}
      >
        {items.map((item) => {
          const route = state.routes.find((r) => r.name === item.name);
          if (!route) return null;
          const selected = focused.name === item.name;
          const onPress = () => {
            const event = navigation.emit({ type: 'tabPress', target: route.key, canPreventDefault: true });
            if (!selected && !event.defaultPrevented) {
              if (Platform.OS !== 'web') Haptics.selectionAsync().catch(() => undefined);
              navigation.navigate(route.name, route.params);
            }
          };
          return (
            <Pressable
              key={item.name}
              onPress={onPress}
              onLongPress={() => navigation.emit({ type: 'tabLongPress', target: route.key })}
              accessibilityRole="tab"
              accessibilityState={{ selected }}
              accessibilityLabel={item.label}
              style={styles.item}
            >
              <View style={styles.indicator}>
                <ActiveIndicator selected={selected} color={theme.colors.secondaryContainer} />
                <Icon
                  source={selected ? item.activeIcon : item.icon}
                  size={24}
                  color={selected ? theme.colors.onSecondaryContainer : theme.colors.onSurfaceVariant}
                />
              </View>
              <Text
                variant="labelMedium"
                numberOfLines={1}
                style={{
                  color: selected ? theme.colors.onSurface : theme.colors.onSurfaceVariant,
                  fontWeight: selected ? '700' : '500',
                }}
              >
                {item.label}
              </Text>
            </Pressable>
          );
        })}
      </View>
    );
  };
}

/**
 * Screen options for both tab layouts. Switching tabs fades the new screen in over
 * 150ms (Material's own transition between bottom-nav destinations): no slide, since
 * tabs are equals, and short because tabs are tapped dozens of times a day. The fade
 * runs on the native driver, so a busy screen doesn't stutter it. With reduced motion
 * the switch is instant.
 */
export function tabScreenOptions(reduceMotion: boolean): BottomTabNavigationOptions {
  return {
    headerShown: false,
    animation: reduceMotion ? 'none' : 'fade',
    transitionSpec: {
      animation: 'timing',
      config: { duration: 150, easing: RNEasing.bezier(0.23, 1, 0.32, 1) },
    },
  };
}

/** Strong ease-out: the indicator is entering, so it starts fast and settles. */
const EASE_OUT = Easing.bezier(0.23, 1, 0.32, 1);

/**
 * M3 active indicator: the pill grows out from the icon when its tab is chosen and
 * fades when another is. 200ms, because tabs are tapped dozens of times a day: it has
 * to read as instant feedback, not a transition to wait for. Runs on the UI thread.
 * Absolute and childless, so animating its width re-lays out nothing else and keeps
 * the rounded ends (scaleX would squash them into ovals).
 */
function ActiveIndicator({ selected, color }: { selected: boolean; color: string }) {
  // Reduced motion: keep the fade that shows which tab is on, drop the growing width
  const reduced = useReducedMotion();
  const progress = useSharedValue(selected ? 1 : 0);

  useEffect(() => {
    progress.set(withTiming(selected ? 1 : 0, { duration: 200, easing: EASE_OUT }));
  }, [selected, progress]);

  const style = useAnimatedStyle(() => ({
    opacity: progress.get(),
    width: reduced ? 64 : 32 + 32 * progress.get(),
  }));

  return <Animated.View pointerEvents="none" style={[styles.pill, { backgroundColor: color }, style]} />;
}

const styles = StyleSheet.create({
  bar: { flexDirection: 'row', paddingTop: 12 },
  item: { flex: 1, alignItems: 'center', gap: 4 },
  indicator: { width: 64, height: 32, alignItems: 'center', justifyContent: 'center' },
  pill: { position: 'absolute', height: 32, borderRadius: 16 },
});
