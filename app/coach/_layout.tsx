import { router, Tabs } from 'expo-router';
import React, { useEffect } from 'react';
import { createNavigationBar, tabScreenOptions } from '@/components/ui/NavigationBar';
import { useReducedMotion } from 'react-native-reanimated';

import { registerCoachPushNotifications, startCoachLiveAlerts } from '@/lib/coachLive';
import { consentUserId, hasConsented, whenConsented } from '@/lib/privacyConsent';
import { listenForNotificationTaps } from '@/lib/pushNotifications';
import { listMyTeams } from '@/lib/coachTeams';
import AthleteDetailModal from '@/components/coach/AthleteDetailModal';

const CoachNavBar = createNavigationBar([
  { name: 'home', label: 'Home', icon: 'home-outline', activeIcon: 'home' },
  { name: 'athletes', label: 'Athletes', icon: 'account-group-outline', activeIcon: 'account-group' },
  { name: 'sessions', label: 'Sessions', icon: 'calendar-blank-outline', activeIcon: 'calendar' },
  { name: 'analytics', label: 'Analytics', icon: 'chart-box-outline', activeIcon: 'chart-box' },
  { name: 'profile', label: 'Profile', icon: 'account-circle-outline', activeIcon: 'account-circle' },
]);

/**
 * Coach tab layout with Material 3 bottom navigation.
 *
 * Tab screens: Home, Athletes, Analytics, Sessions, Profile
 * Stack screens (add-session) are accessible via navigation
 * from within tab screens but hidden from the tab bar.
 */
export default function CoachLayout() {
  const reduceMotion = useReducedMotion();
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
        // A coach without a team yet starts by creating one (athletes need its code).
        // Offline: listMyTeams throws and the coach stays where they are.
        listMyTeams({ force: true })
          .then((teams) => {
            if (!cancelled && teams.length === 0) router.replace('/coach/teams' as any);
          })
          .catch(() => undefined);
      });
    });
    return () => {
      cancelled = true;
      stopWaiting?.();
      stopAlerts?.();
      stopTaps();
    };
  }, []);

  // Back follows the order screens were opened (e.g. Athletes -> athlete detail -> back
  // returns to Athletes), instead of always jumping to the first tab
  return (
    <>
    <Tabs
      backBehavior="history"
      tabBar={(props) => <CoachNavBar {...props} />}
      screenOptions={tabScreenOptions(reduceMotion)}
    >
      <Tabs.Screen
        name="home"
        options={{ title: 'Home' }}
      />
      <Tabs.Screen
        name="athletes"
        options={{ title: 'Athletes' }}
      />
      <Tabs.Screen
        name="analytics"
        options={{ title: 'Analytics' }}
      />
      <Tabs.Screen
        name="sessions"
        options={{ title: 'Sessions' }}
      />
      <Tabs.Screen
        name="profile"
        options={{ title: 'Profile' }}
      />
      {/* Hide utility screens from tab bar but keep them navigable */}
      <Tabs.Screen
        name="add-session"
        options={{
          href: null,
        }}
      />
    <Tabs.Screen name="team-roster" options={{ href: null }} />
    <Tabs.Screen name="athlete-detail" options={{ href: null }} />
    <Tabs.Screen name="live-athlete" options={{ href: null, tabBarStyle: { display: 'none' } }} />
    <Tabs.Screen name="teams" options={{ href: null }} />
    <Tabs.Screen name="reports" options={{ href: null }} />
    <Tabs.Screen name="backup" options={{ href: null }} />
    <Tabs.Screen name="watch-recordings" options={{ href: null }} />
    <Tabs.Screen name="privacy-consent" options={{ href: null, tabBarStyle: { display: 'none' } }} />
    </Tabs>
    {/* An athlete's full details, centred over a dark backdrop (openAthleteDetail) */}
    <AthleteDetailModal />
    </>
  );
}
