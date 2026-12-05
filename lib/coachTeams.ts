import AsyncStorage from '@react-native-async-storage/async-storage';
import { useCallback, useEffect, useRef, useState } from 'react';
import { supabase } from './supabase';
import { formatJoinCode } from './teams';

/**
 * The coach's teams (supabase_teams.sql) and which one the coach is looking at.
 *
 * A coach can run several teams; every coach screen shows ONE team at a time, so
 * athletes of different teams are never listed, compared or analysed together.
 * The database already limits a coach to their own teams; the active team narrows
 * that to one.
 */

export type CoachTeam = {
  id: number;
  name: string;
  joinCode: string; // formatted, e.g. "K7P-4QX"
  athleteCount: number;
  codeUpdatedAt: string | null;
};

const ACTIVE_KEY = '@smartathlete_active_team_v1';

let activeTeamId: number | null | undefined; // undefined: not read from storage yet
let teamsCache: CoachTeam[] | null = null;
const listeners = new Set<() => void>();

function notify() {
  listeners.forEach((l) => {
    try {
      l();
    } catch {}
  });
}

/** Called whenever the active team or the team list changes. */
export function subscribeActiveTeam(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/** The team the coach is looking at (null: none chosen / the coach has no team yet). */
export async function getActiveTeamId(): Promise<number | null> {
  if (activeTeamId === undefined) {
    try {
      const v = await AsyncStorage.getItem(ACTIVE_KEY);
      activeTeamId = v ? Number(v) || null : null;
    } catch {
      activeTeamId = null;
    }
  }
  return activeTeamId;
}

export async function setActiveTeamId(id: number | null): Promise<void> {
  if (id === activeTeamId) return;
  activeTeamId = id;
  try {
    if (id == null) await AsyncStorage.removeItem(ACTIVE_KEY);
    else await AsyncStorage.setItem(ACTIVE_KEY, String(id));
  } catch {}
  notify();
}

/** Forget the coach's teams on this phone (sign-out). */
export async function clearCoachTeams(): Promise<void> {
  teamsCache = null;
  activeTeamId = null;
  try {
    await AsyncStorage.removeItem(ACTIVE_KEY);
  } catch {}
  notify();
}

/** The coach's teams, with how many athletes are on each. Throws when offline. */
export async function listMyTeams(options: { force?: boolean } = {}): Promise<CoachTeam[]> {
  if (teamsCache && !options.force) return teamsCache;
  const { data: myTeamIds, error: idsError } = await supabase.rpc('sa_coach_team_ids');
  if (idsError) throw idsError;
  const ids: number[] = (Array.isArray(myTeamIds) ? myTeamIds : []).map(Number);
  if (!ids.length) {
    teamsCache = [];
    await keepActiveTeamValid([]);
    return [];
  }
  const [teamsRes, athletesRes] = await Promise.all([
    supabase.from('tbl_teams').select('id, name, join_code, code_updated_at').in('id', ids).order('name'),
    supabase.from('tbl_athletes').select('team_id').in('team_id', ids),
  ]);
  if (teamsRes.error) throw teamsRes.error;
  const counts = new Map<number, number>();
  (athletesRes.data ?? []).forEach((r: any) => {
    const t = Number(r.team_id);
    counts.set(t, (counts.get(t) ?? 0) + 1);
  });
  const teams: CoachTeam[] = (teamsRes.data ?? []).map((t: any) => ({
    id: Number(t.id),
    name: String(t.name),
    joinCode: formatJoinCode(t.join_code ?? ''),
    athleteCount: counts.get(Number(t.id)) ?? 0,
    codeUpdatedAt: t.code_updated_at ?? null,
  }));
  teamsCache = teams;
  await keepActiveTeamValid(teams);
  return teams;
}

/** The active team must be one of the coach's teams; otherwise the first one. */
async function keepActiveTeamValid(teams: CoachTeam[]): Promise<void> {
  const current = await getActiveTeamId();
  if (current != null && teams.some((t) => t.id === current)) return;
  await setActiveTeamId(teams[0]?.id ?? null);
}

function readableError(error: { message?: string; hint?: string | null } | null, fallback: string): Error {
  switch (error?.hint) {
    case 'team_name_taken':
      return new Error('You already have a team with that name.');
    case 'bad_team_name':
      return new Error('Team names are 1 to 60 characters.');
    case 'not_a_coach':
      return new Error('Only a signed-in coach can do this. Please sign in again.');
    case 'not_your_team':
    case 'not_your_athlete':
      return new Error("That isn't one of your teams.");
  }
  if (/fetch|network/i.test(error?.message ?? '')) {
    return new Error("Couldn't reach the server. Check your internet connection.");
  }
  return new Error(error?.message || fallback);
}

export async function createTeam(name: string): Promise<CoachTeam> {
  const { data, error } = await supabase.rpc('create_team', { p_name: name.trim() });
  if (error || !data) throw readableError(error, 'Could not create the team.');
  const row = Array.isArray(data) ? data[0] : data;
  await listMyTeams({ force: true });
  await setActiveTeamId(Number(row.id));
  return {
    id: Number(row.id),
    name: String(row.name),
    joinCode: formatJoinCode(row.join_code),
    athleteCount: 0,
    codeUpdatedAt: row.code_updated_at ?? null,
  };
}

export async function renameTeam(teamId: number, name: string): Promise<void> {
  const { error } = await supabase.rpc('rename_team', { p_team_id: teamId, p_name: name.trim() });
  if (error) throw readableError(error, 'Could not rename the team.');
  await listMyTeams({ force: true });
  notify();
}

/** Replaces the team's code; the old one stops working. Returns the new formatted code. */
export async function newTeamCode(teamId: number): Promise<string> {
  const { data, error } = await supabase.rpc('new_team_code', { p_team_id: teamId });
  if (error || !data) throw readableError(error, 'Could not make a new code.');
  await listMyTeams({ force: true });
  notify();
  return formatJoinCode(String(data));
}

export async function moveAthleteToTeam(athleteId: number, teamId: number): Promise<void> {
  const { error } = await supabase.rpc('move_athlete_to_team', {
    p_athlete_id: athleteId,
    p_team_id: teamId,
  });
  if (error) throw readableError(error, 'Could not move the athlete.');
  await listMyTeams({ force: true });
  notify();
}

/** Takes the athlete off the team; they can then join another team with its code. */
export async function removeAthleteFromTeam(athleteId: number): Promise<void> {
  const { error } = await supabase.rpc('remove_athlete_from_team', { p_athlete_id: athleteId });
  if (error) throw readableError(error, 'Could not remove the athlete.');
  await listMyTeams({ force: true });
  notify();
}

/**
 * Runs `onChange` the moment the coach picks another team (from any screen), so every
 * coach screen, including tabs not on screen, swaps to the new team's data right away.
 * Not called on mount, nor when only the team list changes (rename, new code).
 */
export function useActiveTeamChange(onChange: (teamId: number | null) => void): void {
  const ref = useRef(onChange);
  ref.current = onChange;
  useEffect(() => {
    let last: number | null | undefined = activeTeamId;
    if (last === undefined) {
      getActiveTeamId().then((id) => {
        if (last === undefined) last = id;
      });
    }
    return subscribeActiveTeam(() => {
      const now = activeTeamId ?? null;
      if (now === (last ?? null)) return;
      last = now;
      ref.current(now);
    });
  }, []);
}

/**
 * Drops answers that arrive late: `const isLatest = begin()` before a load, and only use
 * the result while `isLatest()` is true. After a quick team switch, a slow answer for the
 * previous team can't overwrite the new team's data.
 */
export function useLatestRequest(): () => () => boolean {
  const seq = useRef(0);
  return useCallback(() => {
    const id = ++seq.current;
    return () => id === seq.current;
  }, []);
}

/**
 * The coach's teams and the active one, kept current across screens.
 * `error` is set when the list couldn't be loaded (offline).
 */
export function useCoachTeams() {
  const [teams, setTeams] = useState<CoachTeam[]>(teamsCache ?? []);
  const [activeId, setActiveId] = useState<number | null>(activeTeamId ?? null);
  const [loading, setLoading] = useState(teamsCache == null);
  const [error, setError] = useState<string | null>(null);

  const reload = useCallback(async (force = false) => {
    try {
      const list = await listMyTeams({ force });
      setTeams(list);
      setActiveId(await getActiveTeamId());
      setError(null);
    } catch (e: any) {
      setError(e?.message ?? 'Could not load your teams.');
      setActiveId(await getActiveTeamId());
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    reload();
    return subscribeActiveTeam(() => {
      setTeams(teamsCache ?? []);
      setActiveId(activeTeamId ?? null);
    });
  }, [reload]);

  const activeTeam = teams.find((t) => t.id === activeId) ?? null;
  return { teams, activeTeam, activeTeamId: activeId, loading, error, reload, setActiveTeamId };
}
