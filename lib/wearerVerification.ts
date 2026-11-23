
import AsyncStorage from '@react-native-async-storage/async-storage';

import {
  connectToWatch,
  readWatchSignalStrength,
  sendAwaitingCoachToWatch,
  sendWearerCheckEndToWatch,
  sendWearerCheckToWatch,
  sendWearerVerifiedToWatch,
} from './ble-manager';
import { FaceCheckFailure, requestFaceCheck } from './faceCheck';
import { ABOVE_MAX_FOR_MS, hrCeiling, HrProfile, loadHrProfile } from './hrProfile';
import { getSupervisionDecision } from './sessionService';
import { supabase } from './supabase';
import { trackingService } from './trackingService';

/**
 * Is the athlete really the one wearing their watch?
 *
 * A watch can't tell who wears it, only whether it's on a wrist. So the athlete proves
 * who they are with a face check on their own phone (their face must match their profile
 * picture), with the phone right next to the watch, and the watch then trusts its wearer
 * only while it stays on the wrist:
 *
 *   check-in        face check (the phone must also be at the venue)
 *   session start   face check + the phone next to the watch
 *   taken off       the watch stops counting until the athlete verifies again on their
 *                   phone (same check as the start, done once); GRACE_MS to do it
 *   taken off again from the second time on, the athlete is under supervision: the watch
 *                   stays locked until the coach confirms in their app that it's the
 *                   athlete wearing it (supabase_supervision.sql)
 *   identity check  a few random ones, plus one at the next rest after the watch came off
 *                   only briefly: the watch buzzes, the athlete confirms within CHECK_MS,
 *                   and the watch keeps counting meanwhile
 *   no answer       the session is marked "unverified" for the coach to review (keep the
 *                   attendance, or mark absent)
 */

/** Signal from the watch at least this strong (dBm) means the phone is right beside it. */
export const NEAR_WATCH_RSSI = -75;
/** Time the athlete has to verify after the watch was taken off (it isn't counting meanwhile). */
export const GRACE_MS = 2 * 60_000;
/** Time the athlete has to confirm an identity check (the watch keeps counting). */
export const CHECK_MS = 60_000;
/** First random re-check between these many minutes into the session, then every… */
const FIRST_CHECK_MIN = [8, 20] as const;
const NEXT_CHECK_MIN = [15, 30] as const;
/**
 * Identity checks wait for a rest / pause (the athlete is at the sideline, near their phone)
 * instead of interrupting a drill. Only if none comes this long after one is due does the
 * check happen mid-drill, so a session with no breaks still gets checked.
 */
const MAX_WAIT_FOR_BREAK_MS = 10 * 60_000;
/** How often the athlete's phone asks whether the coach has answered (while supervised). */
const SUPERVISION_POLL_MS = 4_000;
/**
 * Mid-session identity checks that ask the athlete to verify again while the watch stays
 * on (random ones, after a brief removal, after a heart-rate jump). Off: one verification
 * per session; set true to bring them back.
 */
const IDENTITY_CHECKS_ENABLED = false;
/** The watch is taken off this many times before the coach has to confirm. */
export const SUPERVISE_FROM_REMOVAL = 2;
/** Heart-rate checks are more urgent: at the next rest, or mid-drill after this long. */
const HR_MAX_WAIT_FOR_BREAK_MS = 3 * 60_000;
/** At most one "above the athlete's usual max" check this often. */
const HR_PROFILE_CHECK_EVERY_MS = 10 * 60_000;

export type VerifyStatus = 'verified' | 'checking' | 'unverified';
export type VerifyReason =
  | 'off_wrist'
  | 'random_check'
  | 'wrist_blip'
  | 'hr_jump'
  | 'hr_profile'
  | 'phone_far'
  | 'watch_not_connected'
  | FaceCheckFailure
  | 'supervised'
  | 'coach_rejected'
  | 'timeout';

export type VerifyResult = { ok: true } | { ok: false; reason: VerifyReason; message: string };

const randomMinutes = ([lo, hi]: readonly [number, number]) => (lo + Math.random() * (hi - lo)) * 60_000;

/**
 * Face check: the live face must match the athlete's profile picture (on the phone,
 * works offline). Fingerprint isn't used: it can't prove whose finger it is.
 */
export async function authenticateOwner(promptMessage: string): Promise<VerifyResult> {
  const res = await requestFaceCheck(promptMessage);
  if (res.ok) {
    lastFacePassAt = Date.now();
    return { ok: true };
  }
  return { ok: false, reason: res.reason, message: res.message };
}

/** Whether the phone is right next to the watch (best of up to six signal readings). */
export async function checkPhoneNearWatch(watchNodeId?: string): Promise<VerifyResult> {
  let rssi = await readWatchSignalStrength();
  if (rssi === null && watchNodeId) {
    await connectToWatch(watchNodeId).catch(() => undefined);
    rssi = await readWatchSignalStrength();
  }
  if (rssi === null) {
    return {
      ok: false,
      reason: 'watch_not_connected',
      message: "Your watch isn't connected. Open SmartLit on the watch and keep it near your phone.",
    };
  }
  // Signal readings jump around (more so on budget phones' Bluetooth chips): a few more
  // tries before saying the phone is too far, instead of failing the athlete's check
  let best = rssi;
  for (let i = 0; i < 5 && best < NEAR_WATCH_RSSI; i++) {
    await new Promise((r) => setTimeout(r, 350));
    const next = await readWatchSignalStrength();
    if (next !== null) best = Math.max(best, next);
  }
  if (best < NEAR_WATCH_RSSI) {
    return {
      ok: false,
      reason: 'phone_far',
      message: 'Hold your phone right next to the watch on your wrist, then try again.',
    };
  }
  return { ok: true };
}

/**
 * The full wearer check: the phone is beside the watch, then fingerprint / face.
 * Proximity first, so a friend wearing the watch elsewhere can't be "verified" remotely.
 */
export async function verifyWearer(opts: {
  watchNodeId?: string;
  promptMessage?: string;
  /**
   * At Start: a face check passed a few minutes ago (e.g. before a Bluetooth error made
   * the athlete press Start again) still counts, so only the watch part is retried.
   * Never used after the watch was taken off: that always needs a fresh face check.
   */
  reuseRecentFace?: boolean;
}): Promise<VerifyResult> {
  const near = await checkPhoneNearWatch(opts.watchNodeId);
  if (!near.ok) return near;
  if (opts.reuseRecentFace && lastFacePassAt && Date.now() - lastFacePassAt < RECENT_FACE_MS) return { ok: true };
  return authenticateOwner(opts.promptMessage ?? 'Verify it’s you wearing your watch');
}

/** When the last face check on this phone passed (this app run). */
let lastFacePassAt = 0;
const RECENT_FACE_MS = 10 * 60_000;

/** Face check for Start: one that passed in the last few minutes counts (no second face check). */
export async function authenticateOwnerOnce(promptMessage: string): Promise<VerifyResult> {
  if (lastFacePassAt && Date.now() - lastFacePassAt < RECENT_FACE_MS) return { ok: true };
  return authenticateOwner(promptMessage);
}

// ─── Verify once per session ─────────────────────────────────

/**
 * One face check per session is enough: the one at check-in also covers pressing Start
 * (and pressing Start again after an error). Kept on the phone for this long.
 */
const SESSION_VERIFIED_KEY = '@smartathlete_session_verified_v1';
const SESSION_VERIFIED_MAX_MS = 4 * 60 * 60_000;

interface SessionVerified {
  key: string;
  /** Other ways the same session can be identified (date + start time) */
  altKeys?: string[];
  /** '' when the login couldn't be read at that moment */
  userId: string;
  at: number;
}

async function currentUserId(): Promise<string | null> {
  try {
    const { data } = await supabase.auth.getSession();
    return data.session?.user?.id ?? null;
  } catch {
    return null;
  }
}

type SessionLike = { id?: string | number | null; date?: string; startTime?: string } | null | undefined;

/** Identifies a session for "already verified" (its id, or its date and start time). */
export function sessionVerifyKey(s: SessionLike): string | null {
  if (!s) return null;
  if (s.id != null && String(s.id) !== '') return `id:${s.id}`;
  return s.date ? `at:${s.date}|${s.startTime ?? ''}` : null;
}

/** The date + start time form of a key's session (same session, whatever its id). */
function altKeysOf(s: SessionLike): string[] {
  return s?.date ? [`at:${s.date}|${(s.startTime ?? '').slice(0, 5)}`] : [];
}

/**
 * The athlete passed the face check for this session (check-in or start). Pass the
 * session itself (or just its key) so it's also recognised by its date and start time.
 */
export async function rememberVerifiedForSession(keyOrSession: string | null | SessionLike): Promise<void> {
  const session = typeof keyOrSession === 'string' || keyOrSession == null ? null : keyOrSession;
  const key = typeof keyOrSession === 'string' ? keyOrSession : sessionVerifyKey(session);
  if (!key) return;
  const v: SessionVerified = { key, altKeys: altKeysOf(session), userId: (await currentUserId()) ?? '', at: Date.now() };
  try {
    await AsyncStorage.setItem(SESSION_VERIFIED_KEY, JSON.stringify(v));
  } catch {}
}

/**
 * Whether this athlete already passed the face check for this session on this phone:
 * same session (by id, or by date + start time). Pass the session itself for the
 * date + start time match.
 */
export async function wasVerifiedForSession(keyOrSession: string | null | SessionLike): Promise<boolean> {
  const session = typeof keyOrSession === 'string' || keyOrSession == null ? null : keyOrSession;
  const key = typeof keyOrSession === 'string' ? keyOrSession : sessionVerifyKey(session);
  try {
    const raw = await AsyncStorage.getItem(SESSION_VERIFIED_KEY);
    if (!raw) return false;
    const v = JSON.parse(raw) as SessionVerified;
    const age = Date.now() - v.at;
    if (age > SESSION_VERIFIED_MAX_MS) return false;
    // Another athlete signed in on this phone since then doesn't inherit it
    const userId = await currentUserId();
    if (v.userId && userId && v.userId !== userId) return false;
    const mine = [v.key, ...(v.altKeys ?? [])];
    const theirs = [key, ...altKeysOf(session)].filter((k): k is string => !!k);
    // Only a face check for this same session counts: a check for an earlier session
    // (even minutes ago) must not let the athlete skip verifying for this one
    return theirs.some((k) => mine.includes(k));
  } catch {
    return false;
  }
}

// ─── During a session ────────────────────────────────────────

/**
 * What the athlete is being asked right now:
 *   lock   the watch was taken off: nothing counts until they verify (GRACE_MS to do it)
 *   check  identity check: the watch keeps counting, confirm within CHECK_MS
 */
export interface GuardState {
  /** supervised: taken off again, only the coach can unlock (see SUPERVISE_FROM_REMOVAL) */
  mode: 'lock' | 'check' | 'supervised' | null;
  /** While supervised: waiting for the coach, or the coach's answer */
  supervision?: 'pending' | 'approved' | 'rejected' | null;
  deadline: number | null;
  why: VerifyReason | null;
  /** The check's time ran out: flagged for the coach (shown until dismissed or verified) */
  missed: boolean;
}

type GuardListener = (s: GuardState) => void;

/**
 * Runs while a session is tracked: notices when the watch is taken off (lock), asks for
 * identity checks (a few random ones, plus one at the next rest after the watch came off
 * briefly), and marks the session unverified for the coach when one isn't answered.
 */
class WearerGuard {
  private nextCheckAt = 0;
  private lockDeadline: number | null = null;
  private check: { deadline: number; why: VerifyReason; missed: boolean } | null = null;
  /** A brief removal was seen: check at the next rest (time it was seen) */
  private blipCheckSince: number | null = null;
  private lastBlips = 0;
  /** The heart rate says it may not be the athlete: check soon (when seen, and why) */
  private hrCheck: { since: number; why: 'hr_jump' | 'hr_profile' } | null = null;
  private lastHrAnomalies = 0;
  private hrProfile: HrProfile | null = null;
  private aboveMaxSince: number | null = null;
  private lastHrProfileCheckAt = 0;
  private timer: ReturnType<typeof setInterval> | null = null;
  private unsubscribe: (() => void) | null = null;
  private listeners = new Set<GuardListener>();
  private watchNodeId?: string;
  private runKey = '';
  private lastEmitted = '';
  private lastSupervisionPoll = 0;
  /** The watch has been worn (on the wrist, unlocked) this run: only then is a lock a "removal" */
  private wornThisRun = false;
  private polling = false;

  start(watchNodeId?: string) {
    this.watchNodeId = watchNodeId;
    if (this.timer) return;
    this.unsubscribe = trackingService.subscribe(() => this.evaluate());
    this.timer = setInterval(() => this.evaluate(), 1000);
    this.evaluate();
  }

  stop() {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
    this.unsubscribe?.();
    this.unsubscribe = null;
    this.lockDeadline = null;
    this.check = null;
    this.emit();
  }

  subscribe(l: GuardListener): () => void {
    this.listeners.add(l);
    l(this.snapshot());
    return () => this.listeners.delete(l);
  }

  /** Close the "missed check" notice (the flag for the coach stays). */
  dismissMissed() {
    if (this.check?.missed) {
      this.check = null;
      this.emit();
    }
  }

  private snapshot(): GuardState {
    const s = trackingService.getState();
    if (s.isActive && s.watchLocked && s.supervision && s.supervision !== 'approved') {
      return { mode: 'supervised', deadline: null, why: 'supervised', missed: false, supervision: s.supervision };
    }
    if (this.lockDeadline !== null) {
      return { mode: 'lock', deadline: this.lockDeadline, why: 'off_wrist', missed: false };
    }
    if (this.check) {
      return { mode: 'check', deadline: this.check.deadline, why: this.check.why, missed: this.check.missed };
    }
    return { mode: null, deadline: null, why: null, missed: false };
  }

  private emit() {
    const s = this.snapshot();
    const key = JSON.stringify(s);
    if (key === this.lastEmitted) return;
    this.lastEmitted = key;
    this.listeners.forEach((l) => l(s));
  }

  private flag(reason: VerifyReason) {
    if (trackingService.getState().verifyStatus !== 'unverified') {
      trackingService.setVerifyStatus('unverified', reason, { failed: true });
    }
  }

  private startCheck(why: VerifyReason, now: number) {
    this.check = { deadline: now + CHECK_MS, why, missed: false };
    if (trackingService.getState().verifyStatus !== 'unverified') trackingService.setVerifyStatus('checking', why);
    sendWearerCheckToWatch(this.watchNodeId).catch(() => undefined);
  }

  private evaluate() {
    const s = trackingService.getState();
    // Ended (completed, End pressed, left the venue) but not saved yet (rating prompt): the
    // athlete takes the watch off now. That's not a removal mid-session, so nothing is
    // asked, counted or flagged anymore.
    if (!s.isActive || s.endReason) {
      this.lockDeadline = null;
      this.check = null;
      this.emit();
      return;
    }
    const now = Date.now();

    // New run: schedule its first random check
    const key = `${s.sessionId}|${s.startedAt}`;
    if (key !== this.runKey) {
      this.runKey = key;
      this.nextCheckAt = now + randomMinutes(FIRST_CHECK_MIN);
      this.lockDeadline = null;
      this.check = null;
      this.blipCheckSince = null;
      this.lastBlips = s.watchBlips;
      this.hrCheck = null;
      this.lastHrAnomalies = s.watchHrAnomalies;
      this.aboveMaxSince = null;
      this.lastHrProfileCheckAt = 0;
      // Resumed after an app restart mid-session: it was being worn
      this.wornThisRun = s.elapsedSeconds > 30 || s.watchRemovals > 0;
      // The athlete's heart-rate history (cached on the phone for offline sessions)
      this.hrProfile = null;
      loadHrProfile(s.athleteId)
        .then((p) => {
          if (this.runKey === key) this.hrProfile = p;
        })
        .catch(() => undefined);
    }

    // ── Taken off the wrist: the watch stopped counting until the athlete verifies ──
    if (!s.watchLocked && s.isWatchOnWrist) this.wornThisRun = true;
    if (s.watchLocked) {
      // Count this removal once (a restart mid-lock doesn't count it again). A watch that
      // wasn't on the wrist yet when the session started isn't a removal.
      const firstSeen = !s.watchLockCounted && this.wornThisRun;
      const removals = firstSeen ? trackingService.noteWatchRemoval() : s.watchRemovals;
      if (removals >= SUPERVISE_FROM_REMOVAL) {
        // Taken off again: only the coach can confirm the wearer now. One request per removal.
        this.lockDeadline = null;
        this.check = null;
        if (firstSeen) {
          trackingService.setSupervision('pending', new Date().toISOString());
          if (s.verifyStatus !== 'unverified') trackingService.setVerifyStatus('checking', 'supervised');
          sendAwaitingCoachToWatch(this.watchNodeId).catch(() => undefined);
        }
        const sup = trackingService.getState().supervision;
        if (sup === 'pending') this.pollSupervision(now);
        else if (sup === 'approved' && now - this.lastSupervisionPoll >= SUPERVISION_POLL_MS) {
          // Approved but the watch is still locked (message lost, or it was off the wrist): resend
          this.lastSupervisionPoll = now;
          sendWearerVerifiedToWatch(this.watchNodeId).catch(() => undefined);
        }
        this.emit();
        return;
      }
      if (this.lockDeadline === null) {
        this.lockDeadline = now + GRACE_MS;
        this.check = null; // the lock asks for the same verification
        if (s.verifyStatus !== 'unverified') trackingService.setVerifyStatus('checking', 'off_wrist');
      } else if (now >= this.lockDeadline) {
        this.flag('timeout');
      }
      this.emit();
      return;
    }
    if (this.lockDeadline !== null) this.lockDeadline = null; // verified: unlocked

    // ── Brief removal (too short to lock): check at the next rest ──
    if (s.watchBlips > this.lastBlips) {
      this.lastBlips = s.watchBlips;
      if (this.blipCheckSince === null) this.blipCheckSince = now;
    }

    // ── Heart rate: a jump one person's heart can't make (watch slid to another wrist
    // without losing contact), or well above anything the athlete has reached before ──
    if (s.watchHrAnomalies > this.lastHrAnomalies) {
      this.lastHrAnomalies = s.watchHrAnomalies;
      if (!this.hrCheck) this.hrCheck = { since: now, why: 'hr_jump' };
    }
    if (this.hrProfile && s.isWatchOnWrist && s.heartRate >= hrCeiling(this.hrProfile)) {
      if (this.aboveMaxSince === null) this.aboveMaxSince = now;
      if (
        now - this.aboveMaxSince >= ABOVE_MAX_FOR_MS &&
        !this.hrCheck &&
        now - this.lastHrProfileCheckAt >= HR_PROFILE_CHECK_EVERY_MS
      ) {
        this.lastHrProfileCheckAt = now;
        this.hrCheck = { since: now, why: 'hr_profile' };
      }
    } else {
      this.aboveMaxSince = null;
    }

    // ── Open identity check: 60 s to confirm, the watch keeps counting ──
    if (this.check && !this.check.missed && now >= this.check.deadline) {
      this.check.missed = true;
      this.flag(this.check.why);
      sendWearerCheckEndToWatch(this.watchNodeId).catch(() => undefined);
    }

    // Extra identity checks (random, after a brief removal, after a heart-rate jump) are
    // off: the athlete verifies once, and removing the watch is what locks it (first time:
    // one more face check; from the second time: the coach confirms)
    if (IDENTITY_CHECKS_ENABLED && !this.check && s.isWatchConnected) {
      const atBreak = s.isPaused;
      if (this.hrCheck && (atBreak || now >= this.hrCheck.since + HR_MAX_WAIT_FOR_BREAK_MS)) {
        const why = this.hrCheck.why;
        this.hrCheck = null;
        this.blipCheckSince = null; // one check answers both
        this.startCheck(why, now);
      } else if (this.blipCheckSince !== null && (atBreak || now >= this.blipCheckSince + MAX_WAIT_FOR_BREAK_MS)) {
        this.blipCheckSince = null;
        this.startCheck('wrist_blip', now);
      } else if (now >= this.nextCheckAt && (atBreak || now >= this.nextCheckAt + MAX_WAIT_FOR_BREAK_MS)) {
        // A few random checks, at a rest / pause when possible
        this.nextCheckAt = now + randomMinutes(NEXT_CHECK_MIN);
        this.startCheck('random_check', now);
      }
    }
    this.emit();
  }

  /** While supervised: has the coach answered? (every few seconds, needs internet) */
  private pollSupervision(now: number) {
    if (this.polling || now - this.lastSupervisionPoll < SUPERVISION_POLL_MS) return;
    const s = trackingService.getState();
    if (!s.athleteId || !/^\d+$/.test(String(s.sessionId)) || !s.supervisionRequestedAt) return;
    this.lastSupervisionPoll = now;
    this.polling = true;
    const requestedAt = s.supervisionRequestedAt;
    getSupervisionDecision(Number(s.sessionId), s.athleteId)
      .then(async (d) => {
        const cur = trackingService.getState();
        if (!d || !cur.isActive || cur.supervisionRequestedAt !== requestedAt) return;
        // The answer must be for this request (the server writes times its own way)
        if (!d.requestedAt || Date.parse(d.requestedAt) !== Date.parse(requestedAt)) return;
        if (d.status === 'approved') {
          trackingService.setSupervision('approved');
          await sendWearerVerifiedToWatch(this.watchNodeId).catch(() => undefined);
          if (cur.verifyStatus !== 'unverified') trackingService.setVerifyStatus('verified', null);
          this.afterVerified();
        } else if (d.status === 'rejected') {
          trackingService.setSupervision('rejected');
          trackingService.setVerifyStatus('unverified', 'coach_rejected', { failed: true });
        }
        this.emit();
      })
      .catch(() => undefined)
      .finally(() => {
        this.polling = false;
      });
  }

  /** One verification answers everything pending; no new random check right away. */
  private afterVerified() {
    const now = Date.now();
    this.check = null;
    this.blipCheckSince = null;
    this.hrCheck = null;
    this.nextCheckAt = Math.max(this.nextCheckAt, now + randomMinutes(NEXT_CHECK_MIN));
  }

  /**
   * The athlete answers: phone beside the watch + face check. Unlocks the watch and
   * closes the check. A session already flagged stays flagged for the coach to review.
   */
  async verifyNow(): Promise<VerifyResult> {
    if (this.snapshot().mode === 'supervised') {
      return {
        ok: false,
        reason: 'supervised',
        message: 'Your watch was taken off again. Your coach has to confirm it’s you.',
      };
    }
    const res = await verifyWearer({ watchNodeId: this.watchNodeId });
    const s = trackingService.getState();
    if (res.ok) {
      await sendWearerVerifiedToWatch(this.watchNodeId);
      this.afterVerified();
      if (s.verifyStatus !== 'unverified') trackingService.setVerifyStatus('verified', null);
      this.emit();
    } else if (res.reason === 'face_mismatch' || res.reason === 'phone_far') {
      // Counted, but not final: the time left keeps running
      trackingService.setVerifyStatus(s.verifyStatus === 'unverified' ? 'unverified' : 'checking', res.reason, {
        failed: true,
      });
    }
    return res;
  }
}

export const wearerGuard = new WearerGuard();

export const VERIFY_REASON_LABEL: Record<VerifyReason, string> = {
  off_wrist: 'Watch taken off',
  random_check: 'Missed identity check',
  wrist_blip: 'Missed check after watch was briefly removed',
  hr_jump: 'Missed check after a sudden heart-rate change',
  hr_profile: "Missed check: heart rate above athlete's usual max",
  phone_far: 'Phone not near watch',
  watch_not_connected: 'Watch not connected',
  face_mismatch: "Face didn't match profile picture",
  no_face: 'Face not seen clearly',
  no_profile_photo: 'No profile picture',
  no_face_in_photo: 'Profile picture has no clear face',
  needs_internet: 'Profile picture not prepared (offline)',
  camera_denied: 'Camera not allowed',
  cancelled: 'Face check cancelled',
  supervised: 'Watch taken off again: waiting for coach to confirm',
  coach_rejected: 'Coach said someone else was wearing the watch',
  timeout: 'Not verified in time',
};
