import * as Notifications from 'expo-notifications';
import { Platform } from 'react-native';

/**
 * System notifications for session events, so the athlete hears about the end of a
 * session even with the app in the background or the screen off.
 */

const CHANNEL_ID = 'session-alerts';
let prepared: Promise<boolean> | null = null;

// A coach live event (athlete started / finished / left the venue ...) can reach the open
// coach app twice: from realtime (coachLive.ts) and as the database's push. Whichever comes
// first is shown and the other is dropped. Before, every push was hidden while the app was
// open, so an alert was lost whenever realtime had dropped (pilot 2026-11-29).
const DEDUPE_MS = 3 * 60_000;
const recentEvents = new Map<string, number>();

export const coachEventKey = (sessionId: unknown, athleteId: unknown, event: string) =>
  `coach:${sessionId}:${athleteId}:${event}`;

/** True the first time an event is seen within a few minutes; false for copies of it. */
export function firstSighting(key: string): boolean {
  const now = Date.now();
  for (const [k, at] of recentEvents) if (now - at > DEDUPE_MS) recentEvents.delete(k);
  if (recentEvents.has(key)) return false;
  recentEvents.set(key, now);
  return true;
}

// Show the notification even while the app is open on screen (minus duplicates)
Notifications.setNotificationHandler({
  handleNotification: async (notification) => {
    const data = notification.request.content.data as
      | { type?: string; event?: string; kind?: string; sessionId?: unknown; athleteId?: unknown }
      | undefined;
    const duplicate =
      (data?.type === 'coach_live' &&
        !!data.event &&
        !firstSighting(coachEventKey(data.sessionId, data.athleteId, data.event))) ||
      // "Your session is starting": the phone's own alarm and the database's push (both for
      // at-home sessions) say the same thing
      (data?.type === 'session_start' &&
        !!data.kind &&
        !firstSighting(`start:${data.sessionId}:${data.kind}`));
    return {
      shouldShowBanner: !duplicate,
      shouldShowList: !duplicate,
      shouldPlaySound: !duplicate,
      shouldSetBadge: false,
    };
  },
});

/**
 * Creates the Android channel and asks for permission once. Call when a session starts,
 * so the permission prompt doesn't appear at the moment the session ends.
 */
export function prepareSessionNotifications(): Promise<boolean> {
  if (!prepared) {
    prepared = (async () => {
      try {
        if (Platform.OS === 'android') {
          // Android 13+ only shows the permission prompt once a channel exists
          await Notifications.setNotificationChannelAsync(CHANNEL_ID, {
            name: 'Training sessions',
            description: 'Session complete and other session alerts',
            importance: Notifications.AndroidImportance.HIGH,
            vibrationPattern: [0, 500, 250, 500, 250, 500],
            enableVibrate: true,
          });
        }
        const current = await Notifications.getPermissionsAsync();
        if (current.granted) return true;
        if (!current.canAskAgain) return false;
        return (await Notifications.requestPermissionsAsync()).granted;
      } catch (err) {
        console.warn('[sessionNotifications] Setup failed:', err);
        return false;
      }
    })().then((ok) => {
      // Not allowed (yet): ask the system again next time instead of staying silent for the
      // rest of the app's run. Notifications turned on in the phone's settings meanwhile
      // used to be ignored until the app was restarted.
      if (!ok) prepared = null;
      return ok;
    });
  }
  return prepared;
}

/**
 * "Session complete" notification. [onceKey] (the run): shown once per run, as several paths
 * can notice the end (the live screen, or the watch's last drill record arriving later).
 */
export function notifySessionEnded(title: string, body: string, onceKey?: string): Promise<void> {
  if (onceKey && !firstSighting(`end:${onceKey}`)) return Promise.resolve();
  return notifySessionEvent(title, body);
}

/** Any session alert (e.g. "your session is starting"). */
export async function notifySessionEvent(title: string, body: string): Promise<void> {
  try {
    if (!(await prepareSessionNotifications())) return;
    await Notifications.scheduleNotificationAsync({
      content: { title, body, sound: true },
      trigger: Platform.OS === 'android' ? { channelId: CHANNEL_ID } : null,
    });
  } catch (err) {
    console.warn('[sessionNotifications] Could not show notification:', err);
  }
}
