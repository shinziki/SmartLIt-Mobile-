// Builds TEST / DEMO training data for one test or demo account so ACWR can be shown on
// every day of a 28-day window and checked against a hand (Excel) calculation. This is
// not pilot data: never point it at a real athlete, and label it as test data wherever
// it is used.
//
//   node scripts/seed-tester-d1-acwr.mjs [--seed 20261126] [--athlete "Tester D1"]
//        [--end 2026-11-26] [--title "Demo Day"] [--out tester_d1]
//
//   --athlete  real name (as registered) or username of the account to fill
//   --end      last day of the 28-day window (day 28)
//   --title    session titles become "<title> 1" .. "<title> 28" by window day, and
//              "<title> Baseline 1" .. for the lead-in; without it, drill-plan titles
//   --out      file name part for the outputs
//
// Writes:
//   supabase_seed_<out>.sql          run in the Supabase SQL Editor
//   ../<out>_acwr_test_data.csv      daily loads and ACWR, for the Excel check
//
// Default window: 2026-10-30 .. 2026-11-26 (28 days, Asia/Manila).
// The app reports ACWR only once 28 days have passed since the first session
// (lib/workload.ts). So training starts 27 days before the window with a steady
// baseline block; from the window's first day on, every day has an ACWR.
// The window is four 7-day blocks (Fri–Thu). Each block is given a random ACWR zone
// (Undertraining / Optimal / Elevated / High, never the same zone twice in a row), and
// its training is sized so ACWR at the end of the block lands in that zone. The same seed
// always gives the same data.

import { writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const MOBILE = join(here, '..');
const ROOT = join(MOBILE, '..');

const arg = (name, fallback) => {
  const i = process.argv.indexOf(`--${name}`);
  return i > 0 && process.argv[i + 1] != null ? process.argv[i + 1] : fallback;
};
const SEED = Number(arg('seed', 20261126));
// --id fills that tbl_athletes id directly (a test/demo account) instead of looking up a name
const ATHLETE_ID = arg('id', null);
if (ATHLETE_ID != null && !/^\d+$/.test(ATHLETE_ID)) throw new Error('--id must be a whole number');
const ATHLETE = arg('athlete', ATHLETE_ID != null ? `athlete #${ATHLETE_ID}` : 'Tester D1');
const WINDOW_END = arg('end', '2026-11-26');
const TITLE = arg('title', null);
const OUT = arg('out', 'tester_d1');
if (!/^\d{4}-\d\d-\d\d$/.test(WINDOW_END)) throw new Error('--end must be YYYY-MM-DD');
if (!/^[a-z0-9_]+$/.test(OUT)) throw new Error('--out: lower-case letters, digits and _ only');

const WINDOW_START = addDays(WINDOW_END, -27);
const WINDOW_DAYS = 28;
const LEAD_DAYS = 27; // first session 27 days before the window, so day 28 = WINDOW_START
const TZ = '+08:00'; // Asia/Manila, same as supabase_session_start_push.sql
const WATCH_NAME = 'Galaxy Watch 5';
// Name used by earlier versions of this seed; their rows are removed too on a re-run
const OLD_WATCH_NAME = 'SmartLit Watch (test data)';

// ── Seeded random ──────────────────────────────────────────────
function mulberry32(a) {
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
function tools(rng) {
  const uni = (lo, hi) => lo + (hi - lo) * rng();
  return { rng, uni, int: (lo, hi) => Math.floor(uni(lo, hi + 1)), pick: (arr) => arr[Math.floor(rng() * arr.length)] };
}
const main = tools(mulberry32(SEED));
const round1 = (x) => Math.round(x * 10) / 10;

// ── Calendar (dates as plain YYYY-MM-DD, Manila) ───────────────
function addDays(iso, n) {
  const d = new Date(`${iso}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}
const weekday = (iso) => new Date(`${iso}T00:00:00Z`).getUTCDay(); // 0 Sun .. 6 Sat
const mondayOf = (iso) => addDays(iso, -((weekday(iso) + 6) % 7));
const DAY_NAMES = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];

const FIRST = addDays(WINDOW_START, -LEAD_DAYS);
const ALL_DAYS = LEAD_DAYS + WINDOW_DAYS;
const dates = Array.from({ length: ALL_DAYS }, (_, i) => addDays(FIRST, i));
const windowDates = dates.slice(LEAD_DAYS);
const END = dates[ALL_DAYS - 1];

// ── Drills (names and categories the apps use) ─────────────────
// hr: [avg lo, avg hi], spm: steps per minute, w: share of load per minute
const DRILLS = {
  warmup: { name: 'Dynamic Warm-up', category: 'Warm-up', hr: [104, 122], spm: [70, 100], w: 0.55 },
  jog: { name: 'Court Jogging', category: 'Running', hr: [132, 148], spm: [150, 162], w: 0.9 },
  sprints: { name: 'Sprints', category: 'Running', hr: [146, 162], spm: [120, 150], w: 1.35 },
  shuffle: { name: 'Zig Zag Shuffle', category: 'Running', hr: [140, 156], spm: [110, 135], w: 1.15 },
  pushups: { name: 'Push-ups', category: 'Strength', hr: [112, 130], spm: [0, 4], w: 0.85, sets: 3, reps: [10, 15] },
  situps: { name: 'Sit-ups', category: 'Strength', hr: [108, 124], spm: [0, 3], w: 0.75, sets: 3, reps: [15, 20] },
  jumpsq: { name: 'Jump Squats', category: 'Plyometrics', hr: [142, 160], spm: [5, 15], w: 1.3, sets: 3, reps: [8, 12] },
  tuck: { name: 'Tuck Jumps', category: 'Plyometrics', hr: [145, 163], spm: [5, 15], w: 1.4, sets: 3, reps: [6, 10] },
  lateral: { name: 'Lateral Bounds', category: 'Plyometrics', hr: [140, 158], spm: [10, 25], w: 1.25, sets: 3, reps: [8, 12] },
  cooldown: { name: 'Cool-down Walk & Stretch', category: 'Cool-down', hr: [98, 114], spm: [30, 60], w: 0.35 },
};

// Session templates: [drill key, minutes lo, minutes hi]; rpe: [lo, hi] in a normal week
const HARD = [
  {
    title: 'Team Conditioning',
    rpe: [5, 7],
    drills: [['warmup', 10, 12], ['jog', 12, 16], ['sprints', 10, 14], ['jumpsq', 8, 10], ['cooldown', 8, 10]],
  },
  {
    title: 'Strength & Plyometrics',
    rpe: [5, 7],
    drills: [['warmup', 10, 12], ['pushups', 8, 10], ['situps', 8, 10], ['tuck', 8, 10], ['lateral', 8, 10], ['cooldown', 8, 10]],
  },
  {
    title: 'Speed & Footwork',
    rpe: [5, 6],
    drills: [['warmup', 10, 12], ['shuffle', 10, 12], ['sprints', 10, 12], ['lateral', 6, 8], ['cooldown', 6, 8]],
  },
  {
    title: 'Court Endurance Run',
    rpe: [4, 6],
    drills: [['warmup', 8, 10], ['jog', 25, 32], ['shuffle', 8, 10], ['cooldown', 8, 10]],
  },
];
const RECOVERY = {
  title: 'Recovery Session',
  rpe: [2, 3],
  drills: [['warmup', 8, 10], ['jog', 12, 15], ['cooldown', 12, 15]],
};

// ── One session ────────────────────────────────────────────────
// `level` scales the session: 1 = a normal week, < 1 lighter, > 1 harder.
// All random draws come from `t`, so the same draws with a higher level give a harder
// session (needed to size a block to its target ACWR).
function buildSession(day, tpl, level, t, endReason = 'completed', dropLastDrills = 0, fine = 1) {
  const durScale = Math.min(1.45, Math.max(0.7, 0.55 + 0.45 * level)) * fine;
  let drills = tpl.drills.map(([key, lo, hi]) => ({ d: DRILLS[key], seconds: Math.round(t.uni(lo, hi) * durScale * 60) }));
  if (dropLastDrills) drills = drills.slice(0, drills.length - dropLastDrills);

  const baseRpe = t.int(tpl.rpe[0], tpl.rpe[1]);
  const bump = t.rng() < 0.15 ? 1 : 0;
  const rpeCap = tpl === RECOVERY ? 3 : 9;
  const rpe = Math.min(rpeCap, Math.max(2, baseRpe + Math.round((level - 1) * 3) + bump));
  const hrBoost = (rpe - 5) * 2.5;

  const totalSeconds = drills.reduce((a, x) => a + x.seconds, 0);
  const sessionLoad = round1(rpe * (totalSeconds / 60)); // Session Load = RPE × minutes (CS-07)

  // Split the session load over the drills by minutes × how hard each drill is
  const weight = drills.reduce((a, x) => a + x.seconds * x.d.w, 0);
  let prevAvg = 0;
  const breakdown = drills.map((x) => {
    const { d } = x;
    const min = x.seconds / 60;
    const avg = Math.round(t.uni(d.hr[0], d.hr[1]) + hrBoost);
    const max = Math.min(196, Math.round(avg + t.uni(12, 24)));
    const steps = Math.round(min * t.uni(d.spm[0], d.spm[1]));
    const stride = d.category === 'Running' ? t.uni(0.82, 1.05) : t.uni(0.6, 0.72);
    const row = {
      drillName: d.name,
      category: d.category,
      durationFormatted: `${Math.floor(x.seconds / 60)}m ${x.seconds % 60}s`,
      totalSeconds: x.seconds,
      steps,
      meters: round1(steps * stride),
      jumps: 0,
      avgHeartRate: avg,
      maxHeartRate: max,
      playerLoadAU: round1((sessionLoad * x.seconds * d.w) / weight),
      hrRecoveryDrop: 0,
    };
    if (d.sets) {
      const target = t.int(d.reps[0], d.reps[1]);
      // Not elite: a rep or two short on some sets, now and then one the watch rejects
      const done = d.sets * target - t.int(0, 3);
      row.sets = d.sets;
      row.targetReps = target;
      row.reps = done;
      if (d.category === 'Plyometrics') row.jumps = done;
    }
    if (d.category === 'Cool-down') row.hrRecoveryDrop = Math.max(18, Math.round(prevAvg - avg + t.uni(-4, 6)));
    prevAvg = avg;
    return row;
  });

  const sum = (k) => breakdown.reduce((a, r) => a + (r[k] || 0), 0);
  const avgHr = Math.round(breakdown.reduce((a, r) => a + r.avgHeartRate * r.totalSeconds, 0) / totalSeconds);
  const maxHr = Math.max(...breakdown.map((r) => r.maxHeartRate));
  const runMin = breakdown.filter((r) => r.category === 'Running').reduce((a, r) => a + r.totalSeconds / 60, 0);
  const sprintMin = breakdown.filter((r) => r.drillName === 'Sprints').reduce((a, r) => a + r.totalSeconds / 60, 0);
  const sprints = Math.round(sprintMin * t.uni(0.55, 0.85) + runMin * t.uni(0, 0.06));
  const accelerations = Math.round(sprints * t.uni(1.1, 1.5) + runMin * t.uni(0.15, 0.35));
  const maxSpeed = sprints > 0 ? round1(t.uni(18.5, 24.5)) : round1(t.uni(11.5, 14.5));
  const highSpeedSeconds = Math.round(sprints * t.uni(2.2, 3.6));
  const calories = Math.round((totalSeconds / 60) * (0.075 * avgHr - 3.6) * t.uni(0.95, 1.05));

  const vertical = Math.round(totalSeconds * t.uni(0.48, 0.6));
  const side = Math.round(totalSeconds * t.uni(0.2, 0.28));
  const faceUp = Math.round(totalSeconds * t.uni(0.08, 0.14));
  const orientation = { vertical, faceUp, faceDown: Math.max(0, totalSeconds - vertical - side - faceUp), side };

  // Weekday practice after class; Saturday morning
  const sat = weekday(day) === 6;
  const startMin = sat ? t.int(8 * 60, 9 * 60 + 30) : t.int(15 * 60 + 30, 17 * 60 + 30);
  const endSec = startMin * 60 + totalSeconds + t.int(0, 59);
  const hh = String(Math.floor(endSec / 3600)).padStart(2, '0');
  const mm = String(Math.floor((endSec % 3600) / 60)).padStart(2, '0');
  const ss = String(endSec % 60).padStart(2, '0');

  return {
    day,
    completed_at: `${day}T${hh}:${mm}:${ss}${TZ}`,
    session_title: tpl.title,
    session_rpe: rpe,
    player_load_au: sessionLoad,
    total_seconds: totalSeconds,
    steps: sum('steps'),
    meters: round1(sum('meters')),
    jumps: sum('jumps'),
    avg_heart_rate: avgHr,
    max_heart_rate: maxHr,
    calories_burned: calories,
    end_reason: endReason,
    sprints,
    accelerations,
    max_speed_kmh: maxSpeed,
    high_speed_seconds: highSpeedSeconds,
    orientation,
    drill_breakdown: breakdown,
  };
}

// ── ACWR, the same way lib/workload.ts works it out ────────────
function dailyLoads(sessions) {
  const daily = Object.fromEntries(dates.map((d) => [d, 0]));
  for (const s of sessions) daily[s.day] += s.player_load_au;
  return daily;
}
function acwrOn(daily, day) {
  const idx = dates.indexOf(day);
  const total = (n) => dates.slice(Math.max(0, idx - n + 1), idx + 1).reduce((a, d) => a + daily[d], 0);
  const acuteTotal = total(7);
  const chronicTotal = total(28);
  const acute = acuteTotal / 7;
  const chronic = chronicTotal / 28;
  const historyDays = idx + 1; // the first session is on dates[0]
  return { acuteTotal, chronicTotal, acute, chronic, acwr: historyDays >= 28 && chronic > 0 ? acute / chronic : null };
}
const ZONES = [
  { name: 'Undertraining', lo: 0.6, hi: 0.75 },
  { name: 'Optimal', lo: 0.95, hi: 1.2 },
  { name: 'Elevated', lo: 1.34, hi: 1.46 },
  { name: 'High', lo: 1.58, hi: 1.75 },
];
const zoneOf = (a) => (a == null ? 'No data' : a < 0.8 ? 'Undertraining' : a <= 1.3 ? 'Optimal' : a <= 1.5 ? 'Elevated' : 'High');

const sessions = [];

// ── Baseline lead-in: Oct 3 .. Oct 29, steady normal training ──
// 4 sessions in a full week, Sundays off, one session cut short.
{
  const leadDates = dates.slice(0, LEAD_DAYS);
  const weeks = [...new Set(leadDates.map(mondayOf))];
  let earlyEndDone = false;
  for (const w of weeks) {
    const wd = leadDates.filter((d) => mondayOf(d) === w);
    const open = wd.filter((d) => weekday(d) !== 0);
    const n = Math.max(1, Math.round((open.length / 6) * 4));
    const level = main.uni(0.92, 1.08);
    const days = new Set(wd.includes(FIRST) ? [FIRST] : []); // day 1 must have a session
    const order = [...open].sort(() => main.rng() - 0.5);
    for (const d of order) if (days.size < n && !days.has(addDays(d, -1)) && !days.has(addDays(d, 1))) days.add(d);
    for (const d of order) if (days.size < n) days.add(d);
    [...days].sort().forEach((day, i, arr) => {
      const tpl = i === arr.length - 1 && arr.length >= 4 ? RECOVERY : main.pick(HARD);
      const early = !earlyEndDone && tpl !== RECOVERY && main.rng() < 0.25;
      if (early) earlyEndDone = true;
      sessions.push(buildSession(day, tpl, level, main, early ? 'ended_early' : 'completed', early ? 2 : 0));
    });
  }
}

// ── The 28-day window: four 7-day blocks, each sized to a random zone ──
const blocks = [];
{
  let prev = null;
  for (let b = 0; b < 4; b++) {
    const choices = ZONES.filter((z) => z !== prev);
    const zone = main.pick(choices);
    prev = zone;
    blocks.push({ dates: windowDates.slice(b * 7, b * 7 + 7), zone, target: main.uni(zone.lo, zone.hi) });
  }
}

// Sessions per block for each zone: a light week trains less often, a spike week more
const SESSIONS_FOR = { Undertraining: [2, 3], Optimal: [4, 4], Elevated: [4, 5], High: [5, 6] };

blocks.forEach((block, b) => {
  const open = block.dates.filter((d) => weekday(d) !== 0);
  const plan = tools(mulberry32(SEED * 31 + b + 1));
  const tplFor = Object.fromEntries(open.map((d) => [d, plan.pick(HARD)]));
  const offset = plan.rng();
  const drawSeed = SEED * 977 + b + 1;

  // n training days spread evenly over the block (no long gaps)
  const spread = (n) => {
    const step = open.length / n;
    return [...new Set(Array.from({ length: n }, (_, i) => open[Math.min(open.length - 1, Math.floor((i + offset) * step))]))];
  };
  const build = (n, level, fine = 1) => {
    const days = spread(n);
    const t = tools(mulberry32(drawSeed)); // same draws for every level tried
    const light = block.zone.name === 'Undertraining';
    return days.map((day, i) => buildSession(day, light && i === days.length - 1 ? RECOVERY : tplFor[day], level, t, 'completed', 0, fine));
  };
  const acwrWith = (n, level, fine) => acwrOn(dailyLoads([...sessions, ...build(n, level, fine)]), block.dates[6]).acwr;
  const solve = (f, lo, hi) => {
    // f grows with x: find x where f(x) is nearest the target
    for (let i = 0; i < 40; i++) {
      const mid = (lo + hi) / 2;
      if (f(mid) < block.target) lo = mid;
      else hi = mid;
    }
    return Math.abs(f(lo) - block.target) <= Math.abs(f(hi) - block.target) ? lo : hi;
  };

  // Try the zone's usual number of sessions first, then one fewer / one more
  const [nLo, nHi] = SESSIONS_FOR[block.zone.name];
  const tries = [plan.int(nLo, nHi), nLo - 1, nHi + 1].filter((n) => n >= 1 && n <= open.length);
  let chosen = null;
  for (const n of tries) {
    // Coarse: RPE and minutes together; fine: minutes only (±15%) to land on the target
    const level = solve((l) => acwrWith(n, l, 1), 0.45, 1.9);
    const fine = solve((f) => acwrWith(n, level, f), 0.85, 1.15);
    const result = acwrWith(n, level, fine);
    if (zoneOf(result) === block.zone.name) {
      chosen = { n, level, fine };
      break;
    }
  }
  if (!chosen) throw new Error(`week ${b + 1}: could not reach ${block.zone.name} (try another --seed)`);
  sessions.push(...build(chosen.n, chosen.level, chosen.fine));
});

sessions.sort((a, b) => a.completed_at.localeCompare(b.completed_at));

// "<title> 1" .. "<title> 28" by window day; the lead-in days count separately
if (TITLE) {
  for (const s of sessions) {
    const w = windowDates.indexOf(s.day);
    s.session_title = w >= 0 ? `${TITLE} ${w + 1}` : `${TITLE} Baseline ${dates.indexOf(s.day) + 1}`;
  }
}
const daily = dailyLoads(sessions);

// ── CSV for the Excel check (all days, so every 28-day window is complete) ──
const blockOf = (d) => blocks.findIndex((bl) => bl.dates.includes(d));
const csv = ['date,weekday,part,sessions,session_rpe,minutes,daily_load_au,acute_7d_total,chronic_28d_total,acute_load,chronic_load,acwr,zone'];
for (const d of dates) {
  const ss = sessions.filter((s) => s.day === d);
  const w = acwrOn(daily, d);
  const bi = blockOf(d);
  csv.push(
    [
      d,
      DAY_NAMES[weekday(d)],
      bi < 0 ? 'baseline lead-in' : `week ${bi + 1}`,
      ss.length,
      ss.map((s) => s.session_rpe).join('+'),
      ss.map((s) => round1(s.total_seconds / 60)).join('+'),
      round1(daily[d]),
      round1(w.acuteTotal),
      round1(w.chronicTotal),
      w.acute.toFixed(2),
      w.chronic.toFixed(2),
      w.acwr == null ? '' : w.acwr.toFixed(3),
      w.acwr == null ? 'No data (baseline incomplete)' : zoneOf(w.acwr),
    ].join(',')
  );
}
const CSV_NAME = `${OUT}_acwr_test_data.csv`;
writeFileSync(join(ROOT, CSV_NAME), csv.join('\n') + '\n');

// ── SQL ────────────────────────────────────────────────────────
const q = (s) => `'${String(s).replace(/'/g, "''")}'`;
const values = sessions
  .map(
    (s) =>
      `  (${q(s.completed_at)}::timestamptz, ${q(s.session_title)}, ${s.session_rpe}::double precision, ${s.player_load_au}::double precision, ` +
      `${s.total_seconds}, ${s.steps}, ${s.meters}::double precision, ${s.jumps}, ${s.avg_heart_rate}, ${s.max_heart_rate}, ${s.calories_burned}, ` +
      `${q(s.end_reason)}, ${s.sprints}, ${s.accelerations}, ${s.max_speed_kmh}::double precision, ${s.high_speed_seconds}, ` +
      `${q(JSON.stringify(s.orientation))}::jsonb,\n   ${q(JSON.stringify(s.drill_breakdown))}::jsonb)`
  )
  .join(',\n');

// How the SQL finds the account: real name with spaces collapsed, or username without separators
const NAME_KEY = ATHLETE.toLowerCase().replace(/\s+/g, ' ').trim();
const USER_KEY = ATHLETE.toLowerCase().replace(/[\s._-]/g, '');

// The seeded rows' times: how a re-run (or a clean-up) finds them
const seededAt = `ARRAY[${sessions.map((s) => q(s.completed_at)).join(', ')}]::timestamptz[]`;

const blockLines = blocks
  .map((bl, i) => {
    const w = acwrOn(daily, bl.dates[6]);
    return `--   Week ${i + 1} (${bl.dates[0]} .. ${bl.dates[6]}): ACWR ${w.acwr.toFixed(2)} on ${bl.dates[6]} (${zoneOf(w.acwr)})`;
  })
  .join('\n');

const sql = `-- ==============================================================================
-- SmartAthlete: TEST DATA for "${ATHLETE}", ACWR on every day ${WINDOW_START} .. ${END}
-- Generated by scripts/seed-tester-d1-acwr.mjs (seed ${SEED}). Do not edit by hand.
--
-- This is made-up test data, not pilot data. Use it only to show ACWR and to check the
-- formula against a hand calculation (${CSV_NAME}), and label it as
-- test data anywhere it appears. Only for a test or demo account, never a real athlete.
--
-- ${sessions.length} sessions from ${FIRST} (Asia/Manila). The ${LEAD_DAYS} days before ${WINDOW_START} are the
-- baseline the app needs before it reports ACWR (28 days since the first session).
${blockLines}
-- (Different if ${ATHLETE} already has real sessions in this period.)
--
-- Run in the Supabase SQL Editor (Dashboard -> SQL Editor -> New query).
-- Safe to run more than once: it first removes rows it added before (found by ${ATHLETE}
-- plus the exact completed_at times below). Notification triggers are off while it runs, so no push
-- alerts go out for these rows.
-- ==============================================================================

BEGIN;

-- Triggers off for this transaction only (no "training load high" pushes)
SET LOCAL session_replication_role = replica;

-- Find ${ATHLETE}. tbl_athletes only has masked names, so match the real name in Auth,
-- or the username. To pick the athlete by hand, replace this query with: SELECT <id>::bigint AS id
CREATE TEMP TABLE _seed_athlete ON COMMIT DROP AS
${
  ATHLETE_ID != null
    ? `SELECT ${ATHLETE_ID}::bigint AS id;`
    : `SELECT a.id
FROM public.tbl_athletes a
WHERE lower(regexp_replace(coalesce(public.sa_athlete_real_name(a.id), ''), '\\s+', ' ', 'g')) = ${q(NAME_KEY)}
   OR lower(regexp_replace(coalesce(a.username, ''), '[\\s._-]', '', 'g')) = ${q(USER_KEY)};`
}

DO $$
DECLARE n INT;
BEGIN
  SELECT count(*) INTO n FROM _seed_athlete;
  IF n <> 1 THEN
    RAISE EXCEPTION 'Expected exactly one athlete named ${ATHLETE.replace(/'/g, "''")}, found %. Set the id by hand in _seed_athlete.', n;
  END IF;
  -- Foreign keys are not checked while triggers are off, so check the id by hand
  IF NOT EXISTS (SELECT 1 FROM public.tbl_athletes WHERE id = (SELECT id FROM _seed_athlete)) THEN
    RAISE EXCEPTION 'No athlete with id % in tbl_athletes.', (SELECT id FROM _seed_athlete);
  END IF;
END $$;

-- Remove an earlier run of this seed
DELETE FROM public.tbl_session_metrics
WHERE athlete_id = (SELECT id FROM _seed_athlete)
  AND (completed_at = ANY (${seededAt}) OR watch_name = ${q(OLD_WATCH_NAME)});

INSERT INTO public.tbl_session_metrics (
  athlete_id, session_id, watch_name, completed_at, session_title, session_rpe, player_load_au,
  total_seconds, steps, meters, jumps, avg_heart_rate, max_heart_rate, calories_burned,
  end_reason, sprints, accelerations, max_speed_kmh, high_speed_seconds, orientation, drill_breakdown
)
SELECT (SELECT id FROM _seed_athlete), NULL, ${q(WATCH_NAME)}, v.*
FROM (VALUES
${values}
) AS v(completed_at, session_title, session_rpe, player_load_au, total_seconds, steps, meters, jumps,
       avg_heart_rate, max_heart_rate, calories_burned, end_reason, sprints, accelerations,
       max_speed_kmh, high_speed_seconds, orientation, drill_breakdown);

-- Check: ACWR on every day of the window, from what is now in the table (all rows),
-- with the account that was filled (username and registered name) on every line
WITH who AS (
  SELECT a.id, a.username, public.sa_athlete_real_name(a.id) AS registered_name
  FROM public.tbl_athletes a
  WHERE a.id = (SELECT id FROM _seed_athlete)
),
loads AS (
  SELECT (completed_at AT TIME ZONE 'Asia/Manila')::date AS d, sum(player_load_au) AS au
  FROM public.tbl_session_metrics
  WHERE athlete_id = (SELECT id FROM _seed_athlete)
  GROUP BY 1
),
days AS (
  SELECT generate_series(DATE '${WINDOW_START}', DATE '${END}', INTERVAL '1 day')::date AS day
)
SELECT (SELECT id FROM who) AS athlete_id,
       (SELECT username FROM who) AS username,
       (SELECT registered_name FROM who) AS registered_name,
       day,
       round((SELECT coalesce(sum(au), 0) FROM loads WHERE d > day - 7  AND d <= day)::numeric / 7, 2)  AS acute_load,
       round((SELECT coalesce(sum(au), 0) FROM loads WHERE d > day - 28 AND d <= day)::numeric / 28, 2) AS chronic_load,
       round(((SELECT coalesce(sum(au), 0) FROM loads WHERE d > day - 7  AND d <= day) / 7)::numeric
           / nullif((SELECT sum(au) FROM loads WHERE d > day - 28 AND d <= day) / 28, 0)::numeric, 2) AS acwr
FROM days
ORDER BY day;

COMMIT;

-- To remove the test data later:
-- DELETE FROM public.tbl_session_metrics
-- WHERE athlete_id = <${ATHLETE} id>
--   AND completed_at = ANY (${seededAt});
`;
writeFileSync(join(MOBILE, `supabase_seed_${OUT}.sql`), sql);

// ── Summary ────────────────────────────────────────────────────
console.log(`seed ${SEED}: ${sessions.length} sessions, ${FIRST} .. ${END} (window ${WINDOW_START} .. ${END})`);
const leadAu = sessions.filter((s) => s.day < WINDOW_START).reduce((a, s) => a + s.player_load_au, 0);
console.log(`baseline lead-in: ${sessions.filter((s) => s.day < WINDOW_START).length} sessions, ${Math.round(leadAu)} AU (${Math.round((leadAu / LEAD_DAYS) * 7)} AU/week)`);
blocks.forEach((bl, i) => {
  const ss = sessions.filter((s) => bl.dates.includes(s.day));
  const w = acwrOn(daily, bl.dates[6]);
  console.log(
    `week ${i + 1} ${bl.dates[0]}..${bl.dates[6]}: target ${bl.zone.name} ${bl.target.toFixed(2)}, ` +
      `${ss.length} sessions, ${Math.round(ss.reduce((a, s) => a + s.player_load_au, 0))} AU, ACWR ${w.acwr.toFixed(2)} (${zoneOf(w.acwr)})`
  );
});
for (const s of sessions)
  console.log(
    `  ${s.completed_at}  ${s.session_title.padEnd(23)} RPE ${s.session_rpe}  ${String(Math.round(s.total_seconds / 60)).padStart(3)} min  ${String(Math.round(s.player_load_au)).padStart(4)} AU  HR ${s.avg_heart_rate}/${s.max_heart_rate}  ${s.end_reason}`
  );
console.log('daily ACWR:', windowDates.map((d) => `${d.slice(5)} ${acwrOn(daily, d).acwr.toFixed(2)}`).join(' | '));
