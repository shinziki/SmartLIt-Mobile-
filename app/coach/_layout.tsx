import { router, Tabs } from 'expo-router';
import React, { useEffect } from 'react';
import { Platform } from 'react-native';
import { Icon, useTheme } from 'react-native-paper';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { registerCoachPushNotifications, startCoachLiveAlerts } from '@/lib/coachLive';
import { consentUserId, hasConsented, whenConsented } from '@/lib/privacyConsent';
import { listenForNotificationTaps } from '@/lib/pushNotifications';

/**
 * Coach tab layout with Material 3 bottom navigation.
 *
 * Tab screens: Home, Athletes, Sessions, Profile
 * Stack screens (add-session) are accessible via navigation
 * from within tab screens but hidden from the tab bar.
 */
export default function CoachLayout() {
  const theme = useTheme();
  const insets = useSafeAreaInsets();

  const TAB_BAR_HEIGHT = 68;

  // Live alerts: athlete started / finished / left the venue / not verified. Pushed by the
  // database when the app is closed; from realtime while it's open. Taps open the monitor.
  // Starts only once the coach has agreed to the privacy notice; until then the coach is
  // kept on the notice (also when arriving from a notification or a saved login).
  useEffect(() => {
    let cancelled = false;
    let stopWaiting: (() => void) | null = null;
    let stopAlerts: (() => void) | null = null;
    const stopTaps = listenForNotificationTaps((route) => router.push(route as any));
    consentUserId('coach').then(async (userId) => {
      if (cancelled || !userId) return;
      if (!(await hasConsented(userId))) {
        if (!cancelled) router.replace('/coach/privacy-consent' as any);
      }
      if (cancelled) return;
      stopWaiting = whenConsented(userId, () => {
        if (cancelled) return;
        registerCoachPushNotifications().catch(() => undefined);
        stopAlerts = startCoachLiveAlerts();
      });
    });
    return () => {
      cancelled = true;
      stopWaiting?.();
      stopAlerts?.();
      stopTaps();
    };
  }, []);

  return (
    <Tabs
      screenOptions={{
        headerShown: false,
        tabBarActiveTintColor: theme.colors.primary,
        tabBarInactiveTintColor: theme.colors.onSurfaceVariant,
        tabBarStyle: {
          backgroundColor: theme.colors.elevation.level2,
          borderTopWidth: 0,
          elevation: 0,
          height: Platform.OS === 'ios' ? 88 : TAB_BAR_HEIGHT + insets.bottom,
          paddingBottom: Platform.OS === 'ios' ? 28 : insets.bottom + 10,
          paddingTop: 8,
        },
        tabBarLabelStyle: {
          fontSize: 12,
          fontWeight: '600',
        },
        tabBarItemStyle: {
          gap: 4,
        },
      }}
    >
      <Tabs.Screen
        name="home"
        options={{
          title: 'Home',
          tabBarIcon: ({ color, size }) => (
            <Icon source="home" size={size ?? 24} color={color} />
          ),
        }}
      />
      <Tabs.Screen
        name="athletes"
        options={{
          title: 'Athletes',
          tabBarIcon: ({ color, size }) => (
            <Icon source="account-group-outline" size={size ?? 24} color={color} />
          ),
        }}
      />
      <Tabs.Screen
        name="sessions"
        options={{
          title: 'Sessions',
          tabBarIcon: ({ color, size }) => (
            <Icon source="calendar-blank-outline" size={size ?? 24} color={color} />
          ),
        }}
      />
      <Tabs.Screen
        name="profile"
        options={{
          title: 'Profile',
          tabBarIcon: ({ color, size }) => (
            <Icon source="account-circle-outline" size={size ?? 24} color={color} />
          ),
        }}
      />
      {/* Hide utility screens from tab bar but keep them navigable */}
      <Tabs.Screen
        name="add-session"
        options={{
          href: null,
        }}
      />
    <Tabs.Screen name="athlete-detail" options={{ href: null }} />
    <Tabs.Screen name="privacy-consent" options={{ href: null, tabBarStyle: { display: 'none' } }} />
    </Tabs>
  );
}
