import AsyncStorage from '@react-native-async-storage/async-storage';
import Constants from 'expo-constants';
import * as Notifications from 'expo-notifications';
import { AppState, Platform } from 'react-native';

import { getCurrentAthleteRecord } from './sessionService';
import { prepareSessionNotifications } from './sessionNotifications';
import { supabase } from './supabase';

/**
 * Push notifications (e.g. "new training session") reach the athlete even when the app
 * is closed. This phone's Expo push token is stored in tbl_push_tokens; the database sends
 * the notification when a coach creates a session (supabase_push_notifications.sql).
 */

const SAVED_TOKEN_KEY = '@smartathlete_push_token_v1';

export type PushRegistration = 'registered' | 'no-permission' | 'unavailable' | 'failed';

export interface PushStatus {
  status: PushRegistration | 'unknown';
  /** Why it isn't registered (for the athlete's banner / developer logs) */
  detail: string | null;
}

let pushStatus: PushStatus = { status: 'unknown', detail: null };
const statusListeners = new Set<(s: PushStatus) => void>();

function setPushStatus(status: PushRegistration, detail: string | null = null): PushRegistration {
  pushStatus = { status, detail };
  statusListeners.forEach((l) => l(pushStatus));
  return status;
}

/** Whether this phone can receive "new session" pushes while the app is closed. */
export function subscribePushStatus(l: (s: PushStatus) => void): () => void {
  statusListeners.add(l);
  l(pushStatus);
  return () => {
    statusListeners.delete(l);
  };
}

let registering: Promise<PushRegistration> | null = null;

/** Registers this phone for the signed-in athlete. Safe to call on every app start. */
export function registerForPushNotifications(): Promise<PushRegistration> {
  if (!registering) {
    registering = doRegister().finally(() => {
      registering = null;
    });
  }
  return registering;
}

async function doRegister(): Promise<PushRegistration> {
  if (!(await prepareSessionNotifications())) {
    return setPushStatus('no-permission', 'Notifications are turned off for SmartLit on this phone.');
  }

  let token: string;
  try {
    const projectId =
      Constants.expoConfig?.extra?.eas?.projectId ?? Constants.easConfig?.projectId;
    token = (await Notifications.getExpoPushTokenAsync({ projectId })).data;
  } catch (err: any) {
    // Android: Firebase isn't set up for this build (google-services.json missing, see
    // app.config.js). Expo Go on Android can't receive pushes at all (use a dev build).
    const msg = String(err?.message ?? err);
    console.error(
      '[push] No push token, so this phone gets no notifications while the app is closed:',
      msg,
      /firebase|FCM|google/i.test(msg) ? '→ Add google-services.json and rebuild (see app.config.js).' : ''
    );
    return setPushStatus('unavailable', msg);
  }

  const athlete = await getCurrentAthleteRecord();
  if (!athlete) return setPushStatus('failed', 'Athlete account not found (offline?).');

  const { error } = await supabase.rpc('register_push_token', {
    p_token: token,
    p_athlete_id: athlete.id,
    p_platform: Platform.OS,
  });
  if (error) {
    console.warn('[push] Could not save the push token:', error.message);
    return setPushStatus('failed', error.message);
  }
  try {
    await AsyncStorage.setItem(SAVED_TOKEN_KEY, token);
  } catch {}
  return setPushStatus('registered');
}

/**
 * Keeps this phone registered: when the push service gives it a new token, and whenever
 * the app comes back to the foreground while it isn't registered yet (offline at start,
 * or notifications were just turned on in settings). Returns a stop function.
 */
export function keepPushRegistered(): () => void {
  registerForPushNotifications().catch(() => undefined);
  const tokenSub = Notifications.addPushTokenListener(() => {
    registerForPushNotifications().catch(() => undefined);
  });
  const appSub = AppState.addEventListener('change', (state) => {
    if (state === 'active' && pushStatus.status !== 'registered') {
      registerForPushNotifications().catch(() => undefined);
    }
  });
  return () => {
    tokenSub.remove();
    appSub.remove();
  };
}

/** Stops pushes to this phone (call before signing out). Best effort. */
export async function unregisterPushNotifications(): Promise<void> {
  try {
    const token = await AsyncStorage.getItem(SAVED_TOKEN_KEY);
    if (!token) return;
    await supabase.from('tbl_push_tokens').delete().eq('token', token);
    await AsyncStorage.removeItem(SAVED_TOKEN_KEY);
  } catch {}
}

// ─── Opening the app from a notification ───────────────────────

// A tap the listener handled while start-up routing may still be running (short-lived,
// so a later normal app start isn't redirected)
let pendingRoute: { route: string; at: number } | null = null;
const PENDING_ROUTE_MS = 10_000;

function routeFor(response: Notifications.NotificationResponse | null): string | null {
  const data = response?.notification.request.content.data as { type?: string } | undefined;
  if (data?.type === 'new_session') return '/athlete/check-in';
  // "Your session is starting" reminder (scheduled on the phone, see sessionReminders.ts)
  if (data?.type === 'session_start') return '/athlete/check-in';
  // Coach live alerts (started / finished / left venue / unverified): the live monitor
  if (data?.type === 'coach_live') return '/coach/home';
  // Training alerts (high load / recovery) and the "wearable sync pending" reminder
  if (data?.type === 'coach_alert') return '/coach/home';
  if (data?.type === 'sync_pending' || data?.type === 'athlete_alert') return '/athlete/home';
  return null;
}

/**
 * Where a tapped notification should take the athlete when it launched the app (start-up
 * routing consumes it once, instead of the usual home screen).
 */
export function consumeNotificationRoute(): string | null {
  const fromLaunch = routeFor(Notifications.getLastNotificationResponse());
  if (fromLaunch) Notifications.clearLastNotificationResponse();
  const recent = pendingRoute && Date.now() - pendingRoute.at < PENDING_ROUTE_MS ? pendingRoute.route : null;
  pendingRoute = null;
  return recent ?? fromLaunch;
}

/**
 * Taps while the app is running: open the right screen right away. Returns an
 * unsubscribe function.
 */
export function listenForNotificationTaps(navigate: (route: string) => void): () => void {
  const sub = Notifications.addNotificationResponseReceivedListener((response) => {
    const route = routeFor(response);
    if (!route) return;
    Notifications.clearLastNotificationResponse();
    pendingRoute = { route, at: Date.now() };
    navigate(route);
  });
  return () => sub.remove();
}
