// Tests for the fatigue score and training-load windows, mobile and web together:
//   Mobile/lib/workload.ts, Mobile/lib/fatigue.ts, Web/src/coach/fatigue.js
//
// Run (Node 23.6+ for the .ts imports):
//   node --test Mobile/scripts/test-fatigue-workload.mjs
//
// The process time zone is set to America/Los_Angeles on purpose: a calendar day must be
// an Asia/Manila day whatever the phone or browser is set to.
process.env.TZ = 'America/Los_Angeles';

import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import { test } from 'node:test';

// lib/*.ts import each other without the .ts extension (Metro resolves it); do the same here
registerHooks({
  resolve(specifier, context, next) {
    try {
      return next(specifier, context);
    } catch (e) {
      if (/^\.\.?\//.test(specifier) && !/\.[a-z]+$/i.test(specifier)) return next(`${specifier}.ts`, context);
      throw e;
    }
  },
});

const W = await import('../lib/workload.ts');
const M = await import('../lib/fatigue.ts');
const Web = await import('../../Web/src/coach/fatigue.js');

const HOUR = 3600000;
const DAY = 24 * HOUR;
/** A Manila wall-clock time as a timestamp, e.g. manila('2026-12-09 14:47'). */
const manila = (s) => new Date(`${s.replace(' ', 'T')}:00+08:00`).getTime();

/** One session in both shapes: mobile FatigueSession and the web row (toFatigueRow output). */
function session(t, o = {}) {
  const base = {
    load: 300,
    totalSeconds: 40 * 60,
    meters: 4000,
    jumps: 20,
    avgHeartRate: 140,
    sprints: 10,
    accelerations: 30,
    hrRecovery: 25,
    ...o,
  };
  return { mobile: { completedAt: new Date(t).toISOString(), ...base }, web: { t, ...base } };
}
const both = (list) => ({ mobile: list.map((s) => s.mobile), web: list.map((s) => s.web) });

/** Steady training every other day for `days` days before `now` (Manila 16:00). */
function steadyHistory(now, days = 40, o = {}) {
  const out = [];
  for (let ago = days; ago >= 1; ago -= 2) {
    const d = new Date(now - ago * DAY + 8 * HOUR).toISOString().slice(0, 10);
    out.push(session(manila(`${d} 16:00`), o));
  }
  return out;
}

// ─── Asia/Manila calendar days ───────────────────────────────

test('a calendar day is an Asia/Manila day, not the process time zone', () => {
  assert.equal(Intl.DateTimeFormat().resolvedOptions().timeZone, 'America/Los_Angeles');
  assert.equal(W.APP_TIME_ZONE, 'Asia/Manila');
  assert.equal(Web.APP_TIME_ZONE, 'Asia/Manila');
  // 00:30 and 23:59 on Dec 9 in Manila are the same day; 23:59 on Dec 8 is the day before
  assert.equal(W.manilaDayKey(manila('2026-12-09 00:30')), '2026-12-09');
  assert.equal(W.manilaDayKey(manila('2026-12-09 23:59')), '2026-12-09');
  assert.equal(W.manilaDaysAgo(manila('2026-12-08 23:59'), manila('2026-12-09 00:01')), 1);
  assert.equal(W.manilaDaysAgo(manila('2026-12-09 00:00'), manila('2026-12-09 23:59')), 0);
  for (const t of [manila('2026-12-09 00:00'), manila('2026-12-08 23:59'), manila('2026-01-01 07:59')]) {
    assert.equal(Web.manilaDayNumber(t), W.manilaDayNumber(t));
  }
});

// ─── Acute / chronic windows and units ───────────────────────

test('acute window is today + 6 calendar days before; chronic today + 27 before', () => {
  const now = manila('2026-12-09 14:47');
  const rows = [
    { completedAt: new Date(manila('2026-12-09 08:00')).toISOString(), load: 70 }, // today
    { completedAt: new Date(manila('2026-12-03 00:05')).toISOString(), load: 140 }, // 6 days ago: acute
    { completedAt: new Date(manila('2026-12-02 15:00')).toISOString(), load: 137 }, // 7 days ago, < 7×24 h: chronic only
    { completedAt: new Date(manila('2026-11-12 10:00')).toISOString(), load: 280 }, // 27 days ago: chronic
    { completedAt: new Date(manila('2026-11-11 23:00')).toISOString(), load: 999 }, // 28 days ago: neither
  ];
  const wl = W.computeWorkload(rows, now);
  assert.equal(wl.acuteTotal, 210);
  assert.equal(wl.chronicTotal, 627);
  // Daily averages (AU/day)
  assert.equal(wl.acuteLoad, 210 / 7);
  assert.equal(wl.chronicLoad, 627 / 28);

  const web = Web.loadWindowsOf(rows.map((r) => ({ t: new Date(r.completedAt).getTime(), load: r.load })), now);
  assert.deepEqual(web, {
    acuteTotal: wl.acuteTotal,
    chronicTotal: wl.chronicTotal,
    acuteLoad: wl.acuteLoad,
    chronicLoad: wl.chronicLoad,
  });
});

test('web acute load and ACWR use the same window (no "ACWR 0.00 next to 137 AU")', () => {
  // Last session Dec 2 at 3 PM, looked at Dec 9 at 2:47 PM: inside 7×24 h, outside 7 calendar days
  const now = manila('2026-12-09 14:47');
  const rows = steadyHistory(manila('2026-12-02 23:00'), 40).map((s) => s.web);
  rows.push({ t: manila('2026-12-02 15:00'), load: 137 });
  const win = Web.loadWindowsOf(rows, now);
  const acwr = Web.acwrOf(rows, now);
  assert.equal(win.acuteTotal, 0);
  assert.equal(acwr, 0);
  assert.equal(win.acuteLoad, 0);
});

test('ACWR is the same on web and mobile, and still waits for 28 days of history', () => {
  const now = manila('2026-12-09 18:00');
  const s = both(steadyHistory(now, 40));
  const wl = W.computeWorkload(s.mobile, now);
  assert.ok(wl.acwr != null);
  assert.ok(Math.abs(Web.acwrOf(s.web, now) - wl.acwr) < 1e-12);

  const young = both(steadyHistory(now, 20));
  assert.equal(W.computeWorkload(young.mobile, now).acwr, null);
  assert.equal(Web.acwrOf(young.web, now), null);
});

// ─── Comparable sessions (fix 3) ─────────────────────────────

test('short test runs and no-movement sessions are not compared (Tester D1 case)', () => {
  const now = manila('2026-12-09 14:49');
  const history = steadyHistory(manila('2026-12-05 08:00'), 40);
  // Newest three: a 2m18s tuck-jump run with no distance or jumps, and two sub-minute plyo runs
  const tests = [
    session(manila('2026-12-05 10:00'), { totalSeconds: 138, meters: 0, jumps: 0, accelerations: 0, sprints: 0, load: 18.4 }),
    session(manila('2026-12-05 10:10'), { totalSeconds: 34, meters: 0, jumps: 2, load: 1.1 }),
    session(manila('2026-12-05 10:20'), { totalSeconds: 29, meters: 0, jumps: 0, load: 0 }),
  ];
  const s = both([...history, ...tests]);
  for (const r of [M.computeFatigue(s.mobile, now), Web.computeFatigue(s.web, now)]) {
    const by = Object.fromEntries(r.components.map((c) => [c.key, c]));
    assert.equal(by.intensity.points, 0, 'intensity compares 40-min sessions with 40-min sessions');
    assert.equal(by.acceleration.points, 0);
    assert.equal(by.heartRate.points, 0);
  }
});

test('a session of 5+ min with no distance and no jumps is skipped', () => {
  assert.equal(M.isComparableSession({ totalSeconds: 600, meters: 0, jumps: 0 }), false);
  assert.equal(M.isComparableSession({ totalSeconds: 299, meters: 900, jumps: 0 }), false);
  assert.equal(M.isComparableSession({ totalSeconds: 300, meters: 0, jumps: 1 }), true);
  assert.equal(M.isComparableSession({ totalSeconds: 300, meters: 1, jumps: 0 }), true);
  for (const r of [
    { totalSeconds: 600, meters: 0, jumps: 0 },
    { totalSeconds: 299, meters: 900, jumps: 0 },
    { totalSeconds: 300, meters: 0, jumps: 1 },
  ]) {
    assert.equal(Web.isComparableSession(r), M.isComparableSession(r));
  }
});

test('a real drop in output still scores', () => {
  const now = manila('2026-12-09 18:00');
  const history = steadyHistory(manila('2026-12-03 08:00'), 40);
  const tired = [5, 7, 9].map((d) =>
    session(manila(`2026-12-0${d} 16:00`), { meters: 2400, jumps: 10, accelerations: 15, sprints: 5 })
  );
  const s = both([...history, ...tired]);
  for (const r of [M.computeFatigue(s.mobile, now), Web.computeFatigue(s.web, now)]) {
    const by = Object.fromEntries(r.components.map((c) => [c.key, c]));
    assert.equal(by.intensity.points, 20);
    assert.equal(by.acceleration.points, 20);
  }
});

// ─── All five components (fix 1) ────────────────────────────

test('all five components are listed, in order, with "no data" ones explained', () => {
  const now = manila('2026-12-09 18:00');
  // No accelerations/sprints recorded, and only 20 days of history (no ACWR yet)
  const s = both(steadyHistory(manila('2026-12-08 08:00'), 20, { accelerations: null, sprints: null }));
  for (const r of [M.computeFatigue(s.mobile, now), Web.computeFatigue(s.web, now)]) {
    assert.deepEqual(r.components.map((c) => c.key), ['load', 'intensity', 'acceleration', 'heartRate', 'recovery']);
    assert.deepEqual(r.components.map((c) => c.max), [30, 20, 20, 15, 15]);
    const by = Object.fromEntries(r.components.map((c) => [c.key, c]));
    assert.equal(by.load.points, null);
    assert.match(by.load.detail, /28 days/);
    assert.equal(by.acceleration.points, null);
    assert.match(by.acceleration.detail, /No acceleration/);
    assert.notEqual(by.intensity.points, null);
    // The score uses only the components with data
    assert.deepEqual(r.factors.map((f) => f.key), ['intensity', 'heartRate', 'recovery']);
  }
});

test('empty history still lists the five components', () => {
  for (const r of [M.computeFatigue([]), Web.computeFatigue([])]) {
    assert.equal(r.score, null);
    assert.equal(r.components.length, 5);
    assert.ok(r.components.every((c) => c.points == null));
  }
});

// ─── Recovery uses Manila calendar days ──────────────────────

test('rest days count Manila calendar days in the acute window', () => {
  const now = manila('2026-12-09 14:47');
  const s = both([
    ...steadyHistory(manila('2026-11-30 08:00'), 40),
    session(manila('2026-12-02 15:00')), // 7 calendar days ago: not this week
    session(manila('2026-12-05 23:30')), // late evening Manila (morning in Los Angeles)
    session(manila('2026-12-06 00:30')), // just after midnight Manila: a different day
  ]);
  for (const r of [M.computeFatigue(s.mobile, now), Web.computeFatigue(s.web, now)]) {
    const rec = r.components.find((c) => c.key === 'recovery');
    assert.match(rec.detail, /^5 rest days/);
  }
});

// ─── Web and mobile give the same result ─────────────────────

test('web and mobile agree on score and components for random histories', () => {
  let seed = 7;
  const rand = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
  const now = manila('2026-12-09 14:47');
  for (let k = 0; k < 200; k++) {
    const list = [];
    const n = Math.floor(rand() * 40);
    for (let i = 0; i < n; i++) {
      list.push(
        session(now - rand() * 50 * DAY, {
          load: Math.round(rand() * 600),
          totalSeconds: Math.round(rand() * 3600),
          meters: rand() < 0.3 ? 0 : Math.round(rand() * 6000),
          jumps: rand() < 0.5 ? 0 : Math.round(rand() * 80),
          avgHeartRate: rand() < 0.2 ? null : 90 + Math.round(rand() * 90),
          accelerations: rand() < 0.3 ? null : Math.round(rand() * 50),
          sprints: rand() < 0.3 ? null : Math.round(rand() * 20),
          hrRecovery: rand() < 0.3 ? null : Math.round(rand() * 40),
        })
      );
    }
    const s = both(list);
    const m = M.computeFatigue(s.mobile, now);
    const w = Web.computeFatigue(s.web, now);
    assert.equal(w.score, m.score, `case ${k}`);
    assert.equal(w.level, m.level, `case ${k}`);
    assert.deepEqual(w.components, m.components, `case ${k}`);
    assert.equal(w.recommendation, m.recommendation, `case ${k}`);
  }
});
