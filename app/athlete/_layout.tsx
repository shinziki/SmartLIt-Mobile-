import { Tabs, router } from 'expo-router';
import React, { useEffect } from 'react';
import { Alert, AppState } from 'react-native';
import {
  ackWatchUnlinkNotice,
  replyToWatchUnlink,
  startWatchLink,
  stopWatchLink,
  subscribeWatchUnlinkEvents,
} from '@/lib/ble-manager';
import { lookupActiveDeviceLink, unlinkWatchDeviceOfflineSafe } from '@/lib/deviceLink';
import { whenConsented } from '@/lib/privacyConsent';
import { keepPushRegistered, listenForNotificationTaps } from '@/lib/pushNotifications';
import { supabase } from '@/lib/supabase';
import { checkMyAccountArchived } from '@/lib/athleteArchive';
import { signOutArchivedAthlete } from '@/lib/archivedSignOut';
import { trackingService } from '@/lib/trackingService';
import { getPendingSyncCount, subscribeSyncStatus } from '@/lib/sessionService';
import { updateSyncPendingReminder } from '@/lib/trainingAlerts';
import { createNavigationBar, tabScreenOptions } from '@/components/ui/NavigationBar';
import { useReducedMotion } from 'react-native-reanimated';

const AthleteNavBar = createNavigationBar([
  { name: 'home', label: 'Home', icon: 'home-outline', activeIcon: 'home' },
  { name: 'check-in', label: 'Check in', icon: 'clipboard-check-outline', activeIcon: 'clipboard-check' },
  { name: 'history', label: 'History', icon: 'history', activeIcon: 'history' },
  { name: 'profile', label: 'Profile', icon: 'account-circle-outline', activeIcon: 'account-circle' },
]);

/**
 * Athlete tab layout with Material 3 bottom navigation.
 *
 * Tab screens: Home, History, Check In, Profile
 * Stack screens (device-check, smartwatch-setup) are accessible
 * via navigation from within tab screens.
 */
export default function AthleteLayout() {
  const reduceMotion = useReducedMotion();
  // Keep the athlete's watch connected while the app is open (works offline: the
  // linked watch is remembered on the phone). Paused in the background.
  useEffect(() => {
    let cancelled = false;
    const connect = async () => {
      const {
        data: { session },
      } = await supabase.auth.getSession();
      if (!session?.user || cancelled) return;
      const { link } = await lookupActiveDeviceLink(session.user.id);
      if (link?.watch_node_id && !cancelled) startWatchLink(link.watch_node_id);
    };
    connect().catch(() => undefined);
    const sub = AppState.addEventListener('change', (state) => {
      if (state === 'active') {
        connect().catch(() => undefined);
        return;
      }
      // Phone on the bench: stay linked while the watch holds or runs a session, so a session
      // started from the wrist reaches the phone even with its screen off
      if (trackingService.getState().isActive || trackingService.peekArmedRun()) return;
      stopWatchLink();
    });
    return () => {
      cancelled = true;
      sub.remove();
      stopWatchLink();
    };
  }, []);

  // The coach archived this account (graduated / done): sign out and say why. Checked on
  // open and whenever the app comes back to the screen; offline, nothing happens.
  useEffect(() => {
    let cancelled = false;
    const check = () =>
      checkMyAccountArchived()
        .then((archived) => {
          if (archived && !cancelled) signOutArchivedAthlete();
        })
        .catch(() => undefined);
    check();
    const sub = AppState.addEventListener('change', (state) => state === 'active' && check());
    return () => {
      cancelled = true;
      sub.remove();
    };
  }, []);

  // "Wearable sync pending" reminder while watch results wait on the phone for internet
  useEffect(
    () =>
      subscribeSyncStatus(() => {
        getPendingSyncCount().then(updateSyncPendingReminder).catch(() => undefined);
      }),
    []
  );

  // Push notifications (new sessions) even when the app is closed; tap opens Check-in.
  // Re-registers on a new token or when the app returns while not yet registered.
  // Starts only once the athlete has agreed to the privacy notice, so the notification
  // permission prompt never comes before the consent screen.
  useEffect(() => {
    let stopKeeping: (() => void) | null = null;
    let stopWaiting: (() => void) | null = null;
    let cancelled = false;
    supabase.auth.getSession().then(({ data }) => {
      const userId = data.session?.user?.id;
      if (!userId || cancelled) return;
      stopWaiting = whenConsented(userId, () => {
        if (!cancelled) stopKeeping = keepPushRegistered();
      });
    });
    const stopTaps = listenForNotificationTaps((route) => router.push(route as any));
    return () => {
      cancelled = true;
      stopWaiting?.();
      stopKeeping?.();
      stopTaps();
    };
  }, []);

  // Unlink started on the watch: confirm here (like a phone-started unlink is confirmed
  // on the watch), or accept that it already happened while the phone was away
  useEffect(() => {
    const userId = async () =>
      (await supabase.auth.getSession()).data.session?.user?.id ?? null;

    return subscribeWatchUnlinkEvents(async (event) => {
      if (event.type === 'unlinked') {
        const uid = await userId();
        if (uid) await unlinkWatchDeviceOfflineSafe(uid);
        await ackWatchUnlinkNotice();
        stopWatchLink();
        Alert.alert(
          'Watch unlinked',
          'Your smartwatch was unlinked from the watch itself. Link it again from Smartwatch setup if you want to keep using it.'
        );
        return;
      }
      Alert.alert(
        'Unlink smartwatch?',
        `Your watch${event.name ? ` (linked to ${event.name})` : ''} wants to unlink from your account. It will stop tracking for you until it is linked again.`,
        [
          { text: 'Keep linked', style: 'cancel', onPress: () => replyToWatchUnlink(false) },
          {
            text: 'Unlink',
            style: 'destructive',
            onPress: async () => {
              // Tell the watch first, while still connected
              await replyToWatchUnlink(true);
              const uid = await userId();
              if (uid) await unlinkWatchDeviceOfflineSafe(uid);
              stopWatchLink();
              Alert.alert('Watch unlinked', 'Your smartwatch is no longer linked to your account.');
            },
          },
        ]
      );
    });
  }, []);

  // Back follows the order screens were opened (e.g. Athletes -> athlete detail -> back
  // returns to Athletes), instead of always jumping to the first tab
  return (
    <Tabs
      backBehavior="history"
      tabBar={(props) => <AthleteNavBar {...props} />}
      screenOptions={tabScreenOptions(reduceMotion)}
    >
      <Tabs.Screen
        name="home"
        options={{ title: 'Home' }}
      />
      <Tabs.Screen
        name="history"
        options={{ title: 'History' }}
      />
      <Tabs.Screen
        name="check-in"
        options={{ title: 'Check in' }}
      />
      <Tabs.Screen
        name="profile"
        options={{ title: 'Profile' }}
      />
      {/* Hide utility screens from tab bar but keep them navigable */}
      <Tabs.Screen
        name="device-check"
        options={{
          href: null,
        }}
      />
      <Tabs.Screen
        name="smartwatch-setup"
        options={{
          href: null,
        }}
      />
      <Tabs.Screen
        name="join-team"
        options={{
          href: null,
          tabBarStyle: { display: 'none' },
        }}
      />
      <Tabs.Screen
        name="privacy-consent"
        options={{
          href: null,
          tabBarStyle: { display: 'none' },
        }}
      />
      <Tabs.Screen
        name="backup"
        options={{
          href: null,
        }}
      />
      <Tabs.Screen
        name="live-tracking"
        options={{
          href: null,
          tabBarStyle: { display: 'none' },
        }}
      />
    </Tabs>
  );
}
