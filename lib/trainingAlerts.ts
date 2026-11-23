import AsyncStorage from '@react-native-async-storage/async-storage';
import * as Notifications from 'expo-notifications';
import { Platform } from 'react-native';

import type { AthleteSummary } from './coachService';
import { computeFatigue, FatigueSession } from './fatigue';
import { notifySessionEvent, prepareSessionNotifications } from './sessionNotifications';
import { getWeeklyGoals, weekStart, weeklyGoalProgress } from './trainingGoals';
import { computeWorkload } from './workload';

/**
 * Training alerts (Notification Module):
 *
 *   Training goal reached           athlete, once per goal per week
 *   Training load unusually high    athlete + coach, ACWR above 1.5, once a day
 *   Recovery may be needed          athlete + coach, fatigue estimate High, once a day
 *   Wearable sync pending           athlete, data from the watch still waiting to upload
 *
 * The phone checks when the athlete/coach opens the app and after each session upload.
 * The database also pushes the high-load alert to coaches (supabase_training_alerts.sql),
 * so coaches hear about it with the app closed. Each alert is shown once (remembered here).
 */

const SENT_KEY = '@smartathlete_alerts_sent_v1';
const SYNC_REMINDER_ID = 'sa-sync-pending';
const KEEP_MS = 21 * 24 * 60 * 60 * 1000;
/** Results waiting this long without reaching the server get a reminder */
const SYNC_REMINDER_AFTER_MS = 20 * 60 * 1000;

const dayKey = (d: Date = new Date()) =>
  `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;

async function readSent(): Promise<Record<string, number>> {
  try {
    const raw = await AsyncStorage.getItem(SENT_KEY);
    return raw ? JSON.parse(raw) : {};
  } catch {
    return {};
  }
}

/** Shows the alert unless one with this key was already shown. */
async function notifyOnce(key: string, title: string, body: string): Promise<boolean> {
  const sent = await readSent();
  if (sent[key]) return false;
  const now = Date.now();
  sent[key] = now;
  for (const k of Object.keys(sent)) if (now - sent[k] > KEEP_MS) delete sent[k];
  try {
    await AsyncStorage.setItem(SENT_KEY, JSON.stringify(sent));
  } catch {}
  await notifySessionEvent(title, body);
  return true;
}

export interface AthleteAlertInput {
  athleteId: number;
  history: (FatigueSession & { completedAt: string; meters: number; jumps: number })[];
}

/** Checks the athlete's own data. Call after loading history or after a session upload. */
export async function checkAthleteAlerts({ athleteId, history }: AthleteAlertInput): Promise<void> {
  if (!history.length) return;
  const today = dayKey();
  const lastAt = Math.max(...history.map((h) => new Date(h.completedAt).getTime()).filter((t) => !isNaN(t)));
  // Load/recovery alerts are about current training: skip when the last session is old
  const recent = Date.now() - lastAt < 3 * 24 * 60 * 60 * 1000;

  if (recent) {
    const wl = computeWorkload(history.map((h) => ({ completedAt: h.completedAt, load: h.load })));
    if (wl.acwr != null && wl.acwr > 1.5) {
      await notifyOnce(
        `load:${athleteId}:${today}`,
        '⚠ Training load unusually high',
        `Your last 7 days are ${wl.acwr.toFixed(2)}× your usual week. Consider a lighter session and talk to your coach.`
      );
    }
    const fatigue = computeFatigue(history);
    if (fatigue.level === 'high') {
      await notifyOnce(
        `recovery:${athleteId}:${today}`,
        '🛌 Recovery may be needed',
        `Fatigue estimate ${fatigue.score}/100. ${fatigue.recommendation}`
      );
    }
  }

  const goals = await getWeeklyGoals();
  const wk = dayKey(weekStart());
  for (const g of weeklyGoalProgress(history, goals)) {
    if (!g.reached) continue;
    const amount = g.unit ? `${g.target} ${g.unit}` : `${g.target}`;
    await notifyOnce(
      `goal:${g.key}:${athleteId}:${wk}`,
      '🎯 Weekly goal reached',
      `${g.label}: ${amount} done this week (${g.current}${g.unit ? ` ${g.unit}` : ''}). Nice work!`
    );
  }
}

/** Coach side: one alert per flagged athlete per day (a summary when many). */
export async function checkCoachAlerts(athletes: AthleteSummary[]): Promise<void> {
  const today = dayKey();
  const highLoad = athletes.filter((a) => a.readiness === 'watch');
  const recovery = athletes.filter((a) => a.fatigue.level === 'high' && a.readiness !== 'watch');
  const send = async (list: AthleteSummary[], kind: 'load' | 'recovery') => {
    const sent = await readSent();
    const fresh = list.filter((a) => !sent[`coach-${kind}:${a.id}:${today}`]);
    if (!fresh.length) return;
    const title = kind === 'load' ? '⚠ Training load unusually high' : '🛌 Recovery may be needed';
    const label = (a: AthleteSummary) => (a.jerseyNumber ? `#${a.jerseyNumber} ${a.fullName}` : a.fullName);
    if (fresh.length <= 2) {
      for (const a of fresh) {
        await notifyOnce(
          `coach-${kind}:${a.id}:${today}`,
          title,
          kind === 'load'
            ? `${label(a)}: ACWR ${a.acwr?.toFixed(2) ?? '—'}. Consider reducing load.`
            : `${label(a)}: fatigue ${a.fatigue.score}/100. ${a.fatigue.recommendation}`
        );
      }
    } else {
      // Remember each athlete, then send one summary
      const now = Date.now();
      fresh.forEach((a) => (sent[`coach-${kind}:${a.id}:${today}`] = now));
      try {
        await AsyncStorage.setItem(SENT_KEY, JSON.stringify(sent));
      } catch {}
      await notifySessionEvent(title, `${fresh.length} athletes: ${fresh.slice(0, 4).map(label).join(', ')}${fresh.length > 4 ? '…' : ''}`);
    }
  };
  await send(highLoad, 'load');
  await send(recovery, 'recovery');
}

/**
 * Wearable sync pending: while results from the watch are stored on the phone, keep a
 * reminder scheduled (it shows even if the app is closed); cancel it once they upload.
 */
export async function updateSyncPendingReminder(pending: number): Promise<void> {
  try {
    if (pending <= 0) {
      await Notifications.cancelScheduledNotificationAsync(SYNC_REMINDER_ID);
      return;
    }
    const scheduled = await Notifications.getAllScheduledNotificationsAsync();
    if (scheduled.some((n) => n.identifier === SYNC_REMINDER_ID)) return;
    if (!(await prepareSessionNotifications())) return;
    await Notifications.scheduleNotificationAsync({
      identifier: SYNC_REMINDER_ID,
      content: {
        title: '⏳ Wearable sync pending',
        body: `${pending} recorded item${pending === 1 ? ' is' : 's are'} still on your phone. Open SmartLit with internet on so your coach gets your data.`,
        sound: true,
        data: { type: 'sync_pending' },
      },
      trigger: {
        type: Notifications.SchedulableTriggerInputTypes.TIME_INTERVAL,
        seconds: Math.round(SYNC_REMINDER_AFTER_MS / 1000),
        ...(Platform.OS === 'android' ? { channelId: 'session-alerts' } : {}),
      },
    });
  } catch (err) {
    console.warn('[trainingAlerts] Sync reminder failed:', err);
  }
}
