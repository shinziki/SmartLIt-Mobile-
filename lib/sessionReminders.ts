import * as Notifications from 'expo-notifications';
import { Platform } from 'react-native';

import { prepareSessionNotifications } from './sessionNotifications';
import { DbSession, getCheckInPhase } from './sessionService';

/**
 * "Your session is starting" reminders, scheduled on the phone itself so they go off at
 * the session's start time even when the app is closed (or the phone is offline):
 *
 *   10 minutes before     "Starts in 10 minutes: get your watch ready"
 *   at the start time     "Your clock is ticking: start your session now"
 *   5 minutes later       "You haven't started yet" (only if it still hasn't started)
 *
 * Only for sessions the athlete accepted / checked in to (everyone hears about a new
 * session from the "new session" push). Both are cancelled once the athlete starts the
 * session. Re-synced whenever the athlete's sessions load, so new, changed, withdrawn or
 * finished sessions stay right.
 */

const CHANNEL_ID = 'session-alerts';
const PRE_PREFIX = 'sa-pre-';
const START_PREFIX = 'sa-start-';
const NUDGE_PREFIX = 'sa-nudge-';
const NUDGE_AFTER_MS = 5 * 60_000;
/** Heads-up this long before the start, so the athlete is ready when the session begins. */
const HEADS_UP_BEFORE_MS = 10 * 60_000;
/** Only sessions starting within this long are scheduled (re-synced on every app open). */
const LOOKAHEAD_MS = 14 * 24 * 60 * 60_000;

const startTrigger = (date: Date): Notifications.NotificationTriggerInput => ({
  type: Notifications.SchedulableTriggerInputTypes.DATE,
  date,
  ...(Platform.OS === 'android' ? { channelId: CHANNEL_ID } : {}),
});

/**
 * [lateHeadsUp]: the heads-up time has passed but the athlete hasn't had one yet (learned of
 * the session, or checked in, less than 10 minutes before it): send it right away. Off when
 * this session's reminders were already scheduled: the re-sync on every Home load used to
 * send the heads-up again each time in the last 10 minutes (pilot 2026-11-29).
 */
async function scheduleFor(session: DbSession, startsAt: Date, lateHeadsUp = true): Promise<void> {
  const id = String(session.id);
  const where = session.locationType === 'at_home' ? 'At home' : session.venueName || 'the venue';
  // `kind` matches the database's push of the same reminder, so the open app shows one of them
  const data = (kind: 'soon' | 'start' | 'nudge') => ({ type: 'session_start', sessionId: id, kind });
  const headsUpAt = startsAt.getTime() - HEADS_UP_BEFORE_MS;
  const late = headsUpAt <= Date.now();
  const headsUpWhen = Math.max(headsUpAt, Date.now() + 5_000);
  if ((!late || lateHeadsUp) && headsUpWhen < startsAt.getTime() - 60_000) {
    const minsLeft = Math.max(1, Math.round((startsAt.getTime() - headsUpWhen) / 60_000));
    await Notifications.scheduleNotificationAsync({
      identifier: PRE_PREFIX + id,
      content: {
        title: `🔔 Session starts in ${minsLeft} minute${minsLeft === 1 ? '' : 's'}`,
        body: `${session.title} · ${where}. Put on your watch and get ready to start.`,
        sound: true,
        data: data('soon'),
      },
      trigger: startTrigger(new Date(headsUpWhen)),
    });
  } else if (!late) {
    await Notifications.cancelScheduledNotificationAsync(PRE_PREFIX + id).catch(() => undefined);
  }
  await Notifications.scheduleNotificationAsync({
    identifier: START_PREFIX + id,
    content: {
      title: '⏰ Your session is starting',
      body: `${session.title} · ${where}. Your clock is ticking — start your session now.`,
      sound: true,
      data: data('start'),
    },
    trigger: startTrigger(startsAt),
  });
  await Notifications.scheduleNotificationAsync({
    identifier: NUDGE_PREFIX + id,
    content: {
      title: 'You haven’t started yet',
      body: `${session.title} began 5 minutes ago. Start it from your watch or in SmartLit.`,
      sound: true,
      data: data('nudge'),
    },
    trigger: startTrigger(new Date(startsAt.getTime() + NUDGE_AFTER_MS)),
  });
}

/**
 * Makes the scheduled reminders match the athlete's upcoming sessions. Sessions the
 * athlete declined, was marked absent from, already finished, or is training in right now
 * (pass those in [finishedIds]) get none.
 */
export async function syncSessionReminders(
  sessions: DbSession[],
  athleteId: number | null | undefined,
  finishedIds: Set<string> = new Set()
): Promise<void> {
  try {
    if (!(await prepareSessionNotifications())) return;
    const now = Date.now();
    const wanted = new Map<string, { session: DbSession; startsAt: Date }>();
    for (const s of sessions) {
      const id = String(s.id);
      if (!/^\d+$/.test(id) || finishedIds.has(id)) continue;
      const mine = athleteId != null ? s.acceptedAthletes?.find((a) => Number(a.athleteId) === Number(athleteId)) : null;
      if (!mine || mine.status === 'absent') continue;
      const { phase, startsAt } = getCheckInPhase(s);
      if (phase === 'ended' || !startsAt) continue;
      // Already past the start: only the "not started yet" nudge can still be useful
      if (startsAt.getTime() + NUDGE_AFTER_MS <= now || startsAt.getTime() - now > LOOKAHEAD_MS) continue;
      wanted.set(id, { session: s, startsAt });
    }

    const scheduled = await Notifications.getAllScheduledNotificationsAsync();
    const have = new Set<string>();
    for (const n of scheduled) {
      const ident = n.identifier;
      const prefix = [PRE_PREFIX, START_PREFIX, NUDGE_PREFIX].find((p) => ident.startsWith(p)) ?? null;
      if (!prefix) continue;
      const id = ident.slice(prefix.length);
      if (!wanted.has(id)) await Notifications.cancelScheduledNotificationAsync(ident);
      else have.add(id);
    }

    for (const [id, { session, startsAt }] of wanted) {
      // (Re)schedule: same identifiers replace the old ones, so a changed time is picked up
      if (startsAt.getTime() > now) await scheduleFor(session, startsAt, !have.has(id));
      else if (!have.has(id)) {
        // Started a moment ago and the app only now learned of it: just the nudge
        await Notifications.scheduleNotificationAsync({
          identifier: NUDGE_PREFIX + id,
          content: {
            title: '⏰ Your session has started',
            body: `${session.title}: your clock is ticking — start it from your watch or in SmartLit.`,
            sound: true,
            data: { type: 'session_start', sessionId: id, kind: 'nudge' },
          },
          trigger: startTrigger(new Date(Math.max(now + 5_000, startsAt.getTime() + NUDGE_AFTER_MS))),
        });
      }
    }
  } catch (err) {
    console.warn('[sessionReminders] Could not schedule reminders:', err);
  }
}

/** Just accepted / checked in: schedule this session's reminders right away. */
export async function scheduleSessionReminders(session: DbSession | null | undefined): Promise<void> {
  try {
    if (!session || !/^\d+$/.test(String(session.id))) return;
    const { phase, startsAt } = getCheckInPhase(session);
    if (phase === 'ended' || !startsAt || startsAt.getTime() <= Date.now()) return;
    if (!(await prepareSessionNotifications())) return;
    await scheduleFor(session, startsAt);
  } catch (err) {
    console.warn('[sessionReminders] Could not schedule reminders:', err);
  }
}

/** The athlete started (or withdrew from) the session: no more reminders for it. */
export async function cancelSessionReminders(sessionId: string | number | null | undefined): Promise<void> {
  if (sessionId == null) return;
  const id = String(sessionId);
  await Notifications.cancelScheduledNotificationAsync(PRE_PREFIX + id).catch(() => undefined);
  await Notifications.cancelScheduledNotificationAsync(START_PREFIX + id).catch(() => undefined);
  await Notifications.cancelScheduledNotificationAsync(NUDGE_PREFIX + id).catch(() => undefined);
  // Already showing? Take it away too
  try {
    const shown = await Notifications.getPresentedNotificationsAsync();
    for (const n of shown) {
      const d = n.request.content.data as { type?: string; sessionId?: string } | undefined;
      if (d?.type === 'session_start' && d.sessionId === id) {
        await Notifications.dismissNotificationAsync(n.request.identifier);
      }
    }
  } catch {}
}
