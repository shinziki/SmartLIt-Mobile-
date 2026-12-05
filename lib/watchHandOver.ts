import { queueArmSessionForWatch, sendDisarmToWatch } from './ble-manager';
import { DbSession, getSessionEndsAt, getSessionStartGate } from './sessionService';
import { trackingService } from './trackingService';

/**
 * Hands a session to the athlete's watch: the athlete starts it from the wrist when it's
 * time, and the phone can stay on the bench (it follows the run when the watch reports it).
 *
 * Only after the athlete's face check for this session (check-in, or the Start sheet):
 * no session starts without one. The watch keeps it until it starts, the session's time is
 * over, or the watch is taken off the wrist. Delivered through the watch outbox, so it also
 * reaches a watch that is out of range right now as soon as it connects.
 */
export async function handSessionToWatch(opts: {
  session: Pick<DbSession, 'date' | 'startTime' | 'endTime'> &
    Partial<Pick<DbSession, 'id' | 'title' | 'venueName' | 'locationType' | 'drills' | 'totalDurationMinutes'>>;
  athleteId?: number;
  athleteName?: string;
  jerseyNumber?: string | null;
  watchName?: string | null;
}): Promise<string> {
  const { session } = opts;
  const sid = `${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
  const drills = session.drills || [];
  const title = session.title || 'Training Session';
  const totalDurationMinutes =
    session.totalDurationMinutes || drills.reduce((t, d) => t + (d.durationMinutes || 0), 0) || 30;
  const startsAt = getSessionStartGate(session).startsAt?.getTime() ?? 0;
  const endsAt = getSessionEndsAt(session)?.getTime() ?? Date.now() + 4 * 3600_000;

  // Remembered first: a watch that starts it before the phone hears back is still followed
  await trackingService.armForWatch({
    sid,
    // The real session (not a placeholder): the run is saved to the session checked in to
    session: session.id != null ? ({ ...session, title, drills, totalDurationMinutes } as any) : null,
    title,
    drills,
    totalDurationMinutes,
    athleteId: opts.athleteId,
    athleteName: opts.athleteName,
    watchName: opts.watchName || 'Wear OS Watch',
    endsAt,
  });
  await queueArmSessionForWatch({
    sid,
    title,
    drillCount: drills.length || 1,
    totalDurationMinutes,
    drills,
    venueName: session.venueName,
    locationType: session.locationType,
    date: session.date,
    startTime: session.startTime,
    wearer: { name: opts.athleteName || 'Athlete', jersey: opts.jerseyNumber ?? null },
    startsAt,
    endsAt,
  });
  return sid;
}

/** Takes the session back from the watch (it isn't started there any more). */
export async function takeSessionBackFromWatch(): Promise<void> {
  await trackingService.clearArmedRun();
  await sendDisarmToWatch().catch(() => undefined);
}
