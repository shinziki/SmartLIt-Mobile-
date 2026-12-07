import { getAthleteRealNames, realNameOr } from './athleteNames';
import { listMyTeams } from './coachTeams';
import Constants from 'expo-constants';
import * as Notifications from 'expo-notifications';
import { AppState, Platform } from 'react-native';

import { coachEventKey, firstSighting, notifySessionEvent, prepareSessionNotifications } from './sessionNotifications';
import {
  AcceptedAthlete,
  athleteSyncState,
  getCheckInPhase,
  getCurrentCoachRecord,
  getSessionProgress,
  getUpcomingSessions,
  isSessionEnded,
  SessionProgress,
} from './sessionService';
import { supabase } from './supabase';

/**
 * Coach live monitoring: who is actually present and training right now.
 *
 *   * Realtime: coach screens refresh the moment an athlete's phone uploads progress or
 *     an athlete checks in (no waiting for the next poll).
 *   * Presence: one status per athlete, from their check-in and live progress.
 *   * Alerts: start / finish / left venue / unverified. Pushed by the database when the
 *     app is closed (supabase_coach_live_monitoring.sql); shown from realtime while the
 *     coach has the app open (those pushes are then hidden so nothing shows twice).
 *
 * Teams: the database only sends a coach the rows of athletes on their own teams (RLS
 * applies to realtime too), so alerts never include another coach's athletes. They cover
 * all of the coach's teams, like the pushes, not only the team on screen.
 */

// ─── Realtime ────────────────────────────────────────────────

type LiveChange = { table: 'progress' | 'attendees'; row: any };
const changeListeners = new Set<(c: LiveChange) => void>();
let channel: ReturnType<typeof supabase.channel> | null = null;

function ensureChannel() {
  if (channel) return;
  channel = supabase
    .channel('coach-live-monitor')
    .on('postgres_changes', { event: '*', schema: 'public', table: 'tbl_session_progress' }, (payload) =>
      changeListeners.forEach((l) => l({ table: 'progress', row: payload.new }))
    )
    .on('postgres_changes', { event: '*', schema: 'public', table: 'tbl_session_attendees' }, (payload) =>
      changeListeners.forEach((l) => l({ table: 'attendees', row: payload.new }))
    )
    .subscribe();
}

/** Calls `onChange` whenever live progress or a check-in changes. Returns unsubscribe. */
export function subscribeCoachLive(onChange: (c: LiveChange) => void): () => void {
  changeListeners.add(onChange);
  ensureChannel();
  return () => {
    changeListeners.delete(onChange);
    if (changeListeners.size === 0 && channel) {
      supabase.removeChannel(channel);
      channel = null;
    }
  };
}

// ─── Presence ────────────────────────────────────────────────

export type PresenceKey =
  | 'training'
  | 'paused'
  | 'checked_in'
  | 'watch_off'
  | 'watch_fit'
  | 'watch_away'
  | 'outside'
  | 'left_venue'
  | 'unverified'
  | 'supervise'
  | 'no_signal'
  | 'finished'
  | 'absent';

export interface Presence {
  key: PresenceKey;
  label: string;
  detail: string | null;
  icon: string;
  fg: string;
  bg: string;
  /** Physically there and training right now, as far as the system can tell */
  presentNow: boolean;
  /** Something the coach should look at */
  issue: boolean;
}

const STYLE: Record<PresenceKey, Omit<Presence, 'detail' | 'presentNow' | 'key'>> = {
  training: { label: 'Training now', icon: 'run-fast', fg: '#166534', bg: '#DCFCE7', issue: false },
  paused: { label: 'Resting / paused', icon: 'pause-circle-outline', fg: '#1D4ED8', bg: '#DBEAFE', issue: false },
  checked_in: { label: 'Checked in · not started', icon: 'account-check-outline', fg: '#334155', bg: '#E2E8F0', issue: false },
  watch_off: { label: 'Watch off wrist', icon: 'watch-variant', fg: '#B91C1C', bg: '#FEE2E2', issue: true },
  watch_fit: { label: 'Check watch fit', icon: 'watch-variant', fg: '#92400E', bg: '#FEF3C7', issue: true },
  watch_away: { label: 'Watch out of range', icon: 'bluetooth-off', fg: '#92400E', bg: '#FEF3C7', issue: true },
  outside: { label: 'Outside venue', icon: 'map-marker-off-outline', fg: '#B91C1C', bg: '#FEE2E2', issue: true },
  left_venue: { label: 'Left venue · stopped', icon: 'stop-circle-outline', fg: '#7F1D1D', bg: '#FECACA', issue: true },
  supervise: { label: 'Confirm wearer', icon: 'account-eye', fg: '#92400E', bg: '#FDE68A', issue: true },
  unverified: { label: 'Wearer not verified', icon: 'shield-off-outline', fg: '#B91C1C', bg: '#FEE2E2', issue: true },
  no_signal: { label: 'No signal', icon: 'cloud-off-outline', fg: '#92400E', bg: '#FEF3C7', issue: true },
  finished: { label: 'Finished', icon: 'flag-checkered', fg: '#2E7D32', bg: '#DCFCE7', issue: false },
  absent: { label: 'Marked absent', icon: 'account-cancel-outline', fg: '#7F1D1D', bg: '#FECACA', issue: false },
};

const fmtClock = (iso?: string | null) =>
  iso ? new Date(iso).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' }) : '';

function make(key: PresenceKey, detail: string | null, presentNow = false): Presence {
  return { key, detail, presentNow, ...STYLE[key] };
}

/** One status for an athlete in a session: check-in + live progress. */
export function athletePresence(
  att: Pick<AcceptedAthlete, 'status'> | null,
  p: SessionProgress | undefined,
  now: number = Date.now()
): Presence {
  if (att?.status === 'absent' || p?.verifyStatus === 'absent') return make('absent', null);
  if (!p) return make('checked_in', null);

  const drill = p.totalDrills > 0 ? `Drill ${Math.min(p.drillsCompleted + 1, p.totalDrills)}/${p.totalDrills}` : null;
  if (p.status === 'completed') {
    return make('finished', `${Math.round(p.elapsedSeconds / 60)} min · ${p.drillsCompleted}/${p.totalDrills} drills`);
  }
  if (p.boundaryStatus === 'stopped') return make('left_venue', null);
  if (athleteSyncState(p, now) !== 'live') {
    return make('no_signal', p.syncedAt ? `last seen ${fmtClock(p.syncedAt)}` : null);
  }
  if (p.supervision?.status === 'pending') return make('supervise', 'watch taken off again · not counting');
  if (p.verifyStatus === 'unverified') return make('unverified', drill);
  if (p.boundaryStatus === 'outside') {
    return make('outside', p.boundaryMeters != null ? `${p.boundaryMeters} m from center` : null);
  }
  if (p.live?.onWrist === false) {
    // Locked (taken off: the phone asks for a face check) vs. a loose strap losing skin
    // contact for a moment during jumps, which only holds the count until it reads "on" again
    return p.verifyStatus === 'checking' ? make('watch_off', 'not counting') : make('watch_fit', 'loose contact');
  }
  if (p.live?.watchConnected === false) return make('watch_away', 'watch recording on its own');

  const hr = p.live?.heartRate ? `♥ ${p.live.heartRate}` : null;
  const detail = [drill, hr].filter(Boolean).join(' · ') || null;
  if (p.live?.paused) return make('paused', detail, true);
  return make('training', detail, true);
}

/** Issues first, then training, then the rest. */
export function presenceOrder(p: Presence): number {
  if (p.issue) return 0;
  if (p.presentNow) return 1;
  if (p.key === 'checked_in') return 2;
  if (p.key === 'finished') return 3;
  return 4;
}

/** Sessions worth monitoring now: check-in has opened and the session hasn't ended. */
export function isMonitorWindow(s: Parameters<typeof getCheckInPhase>[0]): boolean {
  const { phase } = getCheckInPhase(s);
  return phase === 'open' || phase === 'late';
}

// ─── Coach push registration ─────────────────────────────────

/** Registers this phone for the signed-in coach's live alerts. Safe on every app start. */
export async function registerCoachPushNotifications(): Promise<void> {
  if (!(await prepareSessionNotifications())) return;
  let token: string;
  try {
    const projectId = Constants.expoConfig?.extra?.eas?.projectId ?? Constants.easConfig?.projectId;
    token = (await Notifications.getExpoPushTokenAsync({ projectId })).data;
  } catch (err: any) {
    console.warn('[coachLive] No push token (Firebase not set up for this build?):', err?.message);
    return;
  }
  const coach = await getCurrentCoachRecord();
  if (!coach) return;
  const { error } = await supabase.rpc('register_coach_push_token', {
    p_token: token,
    p_coach_id: coach.id,
    p_platform: Platform.OS,
  });
  if (error) console.warn('[coachLive] Could not save the push token:', error.message);
}

// ─── In-app alerts while the coach has the app open ──────────

/**
 * Shows start / finish / left venue / unverified alerts from realtime while the app is
 * open (pushes for the same events are hidden then). Returns a stop function.
 */
export function startCoachLiveAlerts(): () => void {
  // Last known state per "session:athlete", so only real changes alert
  const known = new Map<
    string,
    { status: string; boundary: string | null; verify: string | null; supervise: string | null }
  >();
  const names = new Map<string, string>();
  const titles = new Map<string, string>();
  const teamOf = new Map<string, number | null>();
  let ready = false;

  const remember = (p: {
    session_id: any;
    athlete_id: any;
    status: string;
    boundary_status?: string | null;
    verify_status?: string | null;
    supervision_status?: string | null;
    supervision_requested_at?: string | null;
  }) =>
    known.set(`${p.session_id}:${p.athlete_id}`, {
      status: p.status,
      boundary: p.boundary_status ?? null,
      verify: p.verify_status ?? null,
      // A pending request, identified by when it was asked
      supervise:
        p.supervision_status === 'pending' && p.supervision_requested_at
          ? String(Date.parse(p.supervision_requested_at))
          : null,
    });

  const loadContext = async () => {
    // Sessions of the team on screen (names of who checked in come with them)
    const sessions = await getUpcomingSessions();
    const running = sessions.filter((s) => !isSessionEnded(s));
    for (const s of running) {
      titles.set(String(s.id), s.title);
      teamOf.set(String(s.id), s.teamId ?? null);
      for (const a of s.acceptedAthletes || []) names.set(`${s.id}:${a.athleteId}`, a.athleteName);
    }
    const progress = await getSessionProgress(running.map((s) => s.id));
    for (const p of progress.values()) {
      remember({
        session_id: p.sessionId,
        athlete_id: p.athleteId,
        status: p.status,
        boundary_status: p.boundaryStatus ?? null,
        verify_status: p.verifyStatus ?? null,
        supervision_status: p.supervision?.status ?? null,
        supervision_requested_at: p.supervision?.requestedAt ?? null,
      });
    }
    // Athletes training on the coach's other teams right now, so their next upload isn't
    // taken for a new start (the database returns only the coach's own athletes)
    const since = new Date(Date.now() - 24 * 3600_000).toISOString();
    const { data: recent } = await supabase
      .from('tbl_session_progress')
      .select('session_id, athlete_id, status, boundary_status, verify_status, supervision_status, supervision_requested_at')
      .gte('synced_at', since);
    for (const r of recent ?? []) {
      if (!known.has(`${r.session_id}:${r.athlete_id}`)) remember(r);
    }
    ready = true;
  };

  // A session of another of the coach's teams: its title and team, read once
  const loadSession = async (sessionId: unknown) => {
    const { data } = await supabase.from('tbl_sessions').select('id, title, team_id').eq('id', Number(sessionId)).maybeSingle();
    if (!data) return;
    titles.set(String(data.id), data.title);
    teamOf.set(String(data.id), data.team_id != null ? Number(data.team_id) : null);
  };

  // " · Team name" when the coach runs more than one team (same as the pushes). The team list
  // is read once: fetching it on every alert held each in-app alert back by a request
  let teamsOnce: ReturnType<typeof listMyTeams> | null = null;
  const teamSuffix = async (sessionId: unknown): Promise<string> => {
    const teamId = teamOf.get(String(sessionId));
    if (teamId == null) return '';
    teamsOnce ??= listMyTeams().catch(() => []);
    const teams = await teamsOnce;
    if (teams.length < 2) return '';
    const team = teams.find((t) => t.id === teamId);
    return team ? ` · ${team.name}` : '';
  };
  loadContext().catch(() => {
    ready = true;
  });

  const unsubscribe = subscribeCoachLive(async ({ table, row }) => {
    if (!row || !ready) return;
    const key = `${row.session_id}:${row.athlete_id}`;
    if (table === 'attendees') {
      if (row.athlete_name) {
        const real = await getAthleteRealNames();
        names.set(key, realNameOr(real, row.athlete_id, row.athlete_name));
      }
      return;
    }
    const prev = known.get(key);
    remember(row);
    const supervise = known.get(key)?.supervise ?? null;
    if (AppState.currentState !== 'active') return; // the database push covers this

    if (!titles.has(String(row.session_id))) await loadSession(row.session_id).catch(() => undefined);
    const who =
      names.get(key) ??
      realNameOr(await getAthleteRealNames().catch(() => new Map()), row.athlete_id, `Athlete #${row.athlete_id}`);
    const title = (titles.get(String(row.session_id)) ?? 'Session') + (await teamSuffix(row.session_id));
    // Same event names as the database push, so the copy that arrives second is dropped
    const say = (event: string, heading: string, body: string) => {
      if (firstSighting(coachEventKey(row.session_id, row.athlete_id, event))) notifySessionEvent(heading, body);
    };

    if (supervise && supervise !== prev?.supervise) {
      say(`supervise:${supervise}`, `👀 Confirm ${who}`, `${title} · watch taken off again. Check it's them wearing it.`);
    } else if (!prev && row.status === 'in_progress') {
      say('started', `▶ ${who} started`, `${title} · training now`);
    } else if (row.status === 'completed' && prev?.status !== 'completed') {
      say('finished', `🏁 ${who} finished`, `${title} · ${Math.round((row.elapsed_seconds ?? 0) / 60)} min`);
    } else if (
      (row.boundary_status === 'outside' || row.boundary_status === 'stopped') &&
      prev?.boundary !== row.boundary_status
    ) {
      say('left_venue', `⛔ ${who} left the venue`, title);
    } else if (row.verify_status === 'unverified' && prev?.verify !== 'unverified') {
      say('unverified', `⚠ ${who}: wearer not verified`, `${title} · review on the session roster`);
    }
  });

  return unsubscribe;
}
