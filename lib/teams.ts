import { supabase } from './supabase';

/**
 * Teams and team codes (supabase_teams.sql). A coach creates a team and shares its
 * 6-character code; an athlete joins exactly one team with it. Membership is only
 * changed through these database functions, never by writing tbl_athletes.team_id.
 */

export type Team = { id: number; name: string };

/** Codes are 6 characters without look-alikes (no 0 O 1 I L). */
export const JOIN_CODE_LENGTH = 6;

/** "k7p-4qx" / "K7P 4QX" -> "K7P4QX" (same rule as sa_normalize_join_code). */
export function normalizeJoinCode(code: string): string {
  return (code ?? '').replace(/[^A-Za-z0-9]/g, '').toUpperCase();
}

/** "K7P4QX" -> "K7P-4QX", for showing and typing. */
export function formatJoinCode(code: string): string {
  const c = normalizeJoinCode(code).slice(0, JOIN_CODE_LENGTH);
  return c.length > 3 ? `${c.slice(0, 3)}-${c.slice(3)}` : c;
}

export function isCompleteJoinCode(code: string): boolean {
  return normalizeJoinCode(code).length === JOIN_CODE_LENGTH;
}

export type TeamProblem =
  | 'invalid_code'
  | 'already_on_team'
  | 'not_an_athlete'
  | 'offline'
  | 'sql_missing'
  | 'unknown';

function problemOf(error: { code?: string; message?: string; hint?: string | null } | null): TeamProblem {
  if (!error) return 'unknown';
  const hint = error.hint ?? '';
  if (hint === 'invalid_code' || hint === 'already_on_team' || hint === 'not_an_athlete') return hint;
  const text = `${error.code ?? ''} ${error.message ?? ''}`;
  if (/PGRST202|42883|Could not find the function/i.test(text)) return 'sql_missing';
  if (/fetch|network|timeout|timed out/i.test(text)) return 'offline';
  return 'unknown';
}

export function teamProblemMessage(problem: TeamProblem): string {
  switch (problem) {
    case 'invalid_code':
      return "That team code doesn't match any team. Check it with your coach.";
    case 'already_on_team':
      return "You're already on a team. Ask your coach to remove you before joining another one.";
    case 'not_an_athlete':
      return 'Only athlete accounts can join a team.';
    case 'offline':
      return "Couldn't reach the server. Check your internet connection and try again.";
    case 'sql_missing':
      return 'Teams are not set up on the server yet (supabase_teams.sql). Please contact your coach.';
    default:
      return 'Something went wrong. Please try again.';
  }
}

/** Looks a code up without joining (works signed out, for the sign-up screen). */
export async function teamForCode(
  code: string
): Promise<{ team: Team | null; problem: TeamProblem | null }> {
  const { data, error } = await supabase.rpc('team_for_code', { p_code: normalizeJoinCode(code) });
  if (error) return { team: null, problem: problemOf(error) };
  const row = Array.isArray(data) ? data[0] : data;
  if (!row) return { team: null, problem: 'invalid_code' };
  return { team: { id: Number(row.team_id), name: String(row.team_name) }, problem: null };
}

/** The signed-in athlete joins the team with this code. */
export async function joinTeam(
  code: string
): Promise<{ team: Team | null; problem: TeamProblem | null }> {
  const { data, error } = await supabase.rpc('join_team', { p_code: normalizeJoinCode(code) });
  if (error) return { team: null, problem: problemOf(error) };
  const row = Array.isArray(data) ? data[0] : data;
  if (!row) return { team: null, problem: 'unknown' };
  return { team: { id: Number(row.team_id), name: String(row.team_name) }, problem: null };
}

/**
 * The signed-in athlete's team. `checked` is false when the server couldn't be asked
 * (offline), so callers don't send someone to "join a team" just because they're offline.
 */
export async function getMyAthleteTeam(): Promise<{ checked: boolean; team: Team | null }> {
  const { data: id, error } = await supabase.rpc('sa_my_athlete_id');
  if (error) return { checked: false, team: null };
  if (id == null) return { checked: true, team: null };
  const res = await supabase.from('tbl_athletes').select('team_id').eq('id', id).maybeSingle();
  if (res.error) return { checked: false, team: null };
  const teamId = res.data?.team_id;
  if (teamId == null) return { checked: true, team: null };
  const t = await supabase.from('tbl_teams').select('id, name').eq('id', teamId).maybeSingle();
  // On a team either way; only the name is missing if this lookup failed
  if (t.error || !t.data) return { checked: true, team: { id: Number(teamId), name: '' } };
  return { checked: true, team: { id: Number(t.data.id), name: String(t.data.name) } };
}
