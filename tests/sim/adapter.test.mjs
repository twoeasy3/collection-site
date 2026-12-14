// T14 acceptance: src/sim/adapters/legacy.js turns a §5.4 UniversePayload into modules with
// EXACTLY the export names of the static src/racingLeague/<league>/data.js files, with the
// same key sets on the nested objects the tabs read, and every id lookup resolving.
//
// Run: node --no-warnings --import ./tests/sim/register.mjs --test tests/sim/adapter.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

import * as S_SOLARIS from '../../src/racingLeague/solaris/data.js';
import * as S_HORIZON from '../../src/racingLeague/horizon/data.js';
import * as S_RIDGELINE from '../../src/racingLeague/ridgeline/data.js';
import * as S_CL from '../../src/racingLeague/championsLeague/data.js';
import * as S_WC from '../../src/racingLeague/worldCup/data.js';
import {
  buildLegacyModules, legacySolaris, legacyRidgeline, legacyChampionsLeague, LEGACY_EXTRA_KEYS, rebuildSnapshots,
} from '../../src/sim/adapters/legacy.js';

const FIXTURE = new URL('./fixtures/universe.sample.json', import.meta.url);
const loadUniverse = () => JSON.parse(readFileSync(FIXTURE, 'utf8'));

const universe = loadUniverse();
const live = buildLegacyModules(universe);
const STATIC = { solaris: S_SOLARIS, horizon: S_HORIZON, ridgeline: S_RIDGELINE, championsLeague: S_CL, worldCup: S_WC };
const DISC = { solaris: 'gp', horizon: 'endurance', ridgeline: 'rally' };

const keys = (o) => Object.keys(o).sort();

/** static ⊆ live ⊆ static ∪ allowedExtra */
function assertKeysCompatible(liveObj, staticObj, allowedExtra, label) {
  const lk = new Set(Object.keys(liveObj));
  const sk = new Set(Object.keys(staticObj));
  const missing = [...sk].filter((k) => !lk.has(k));
  const extra = [...lk].filter((k) => !sk.has(k) && !allowedExtra.includes(k));
  assert.deepEqual(missing, [], `${label}: missing static keys`);
  assert.deepEqual(extra, [], `${label}: undeclared extra keys`);
}

test('buildLegacyModules returns the seven modules', () => {
  assert.deepEqual(keys(live), ['championsLeague', 'drift', 'horizon', 'ridgeline', 'solaris', 'touring', 'worldCup']);
});

for (const name of Object.keys(STATIC)) {
  test(`${name}: export names exactly match the static data.js`, () => {
    assert.deepEqual(keys(live[name]), keys(STATIC[name]));
  });
}

for (const name of ['solaris', 'horizon', 'ridgeline']) {
  test(`${name}: TIERS has tier1..tier4, each with the static tier1 key set`, () => {
    assert.deepEqual(keys(live[name].TIERS), ['tier1', 'tier2', 'tier3', 'tier4']);
    for (const t of Object.values(live[name].TIERS)) {
      assert.deepEqual(keys(t), keys(STATIC[name].TIERS.tier1), `${name} ${t.id}`);
      assert.deepEqual(keys(t.season), keys(STATIC[name].TIERS.tier1.season), `${name} ${t.id} season`);
    }
  });

  test(`${name}: SEASON / TIER2_SEASON key sets match`, () => {
    assert.deepEqual(keys(live[name].SEASON), keys(STATIC[name].SEASON));
    assert.deepEqual(keys(live[name].TIER2_SEASON), keys(STATIC[name].TIER2_SEASON));
  });

  test(`${name}: completed rounds only, full calendar, round key sets compatible`, () => {
    const bundle = universe.disciplines[DISC[name]];
    const listKey = name === 'ridgeline' ? 'rallies' : 'races';
    const calKey = name === 'ridgeline' ? 'RALLIES' : 'RACES';
    assert.equal(live[name][calKey].length, 16);
    assert.equal(live[name].SEASON[listKey].length, bundle.roundsDone);
    assertKeysCompatible(live[name][calKey][0], STATIC[name][calKey][0], LEGACY_EXTRA_KEYS.venue, `${name} ${calKey}[0]`);
    const extras = {
      solaris: [...LEGACY_EXTRA_KEYS.venue, ...LEGACY_EXTRA_KEYS.gpRace],
      horizon: [...LEGACY_EXTRA_KEYS.venue, ...LEGACY_EXTRA_KEYS.enduranceRace],
      ridgeline: [...LEGACY_EXTRA_KEYS.venue, ...LEGACY_EXTRA_KEYS.rally],
    }[name];
    const staticFirst = STATIC[name].SEASON[listKey][0];
    for (const r of live[name].SEASON[listKey]) {
      // sprint keys exist only on sprint rounds, in the static data as well
      const ref = r.sprintOrder ? STATIC[name].SEASON[listKey].find((x) => x.sprintOrder) : staticFirst;
      assertKeysCompatible(r, ref, extras, `${name} ${listKey}[round ${r.round}]`);
    }
  });
}

test('solaris: every driverById[raceOrder[i]] and teamById[driver.teamId] resolves in every tier', () => {
  let checked = 0;
  for (const t of Object.values(live.solaris.TIERS)) {
    for (const r of t.season.races) {
      for (const id of [...r.raceOrder, ...(r.sprintOrder ?? []), ...(r.gridOrder ?? [])]) {
        const d = t.driverById[id];
        assert.ok(d, `${t.id} round ${r.round}: driver ${id}`);
        assert.ok(t.teamById[d.teamId], `${t.id}: team ${d.teamId} of ${id}`);
        checked++;
      }
      assert.ok(t.driverById[r.fastestLapDriver]);
      for (const row of r.driverStandingsAfter) assert.ok(t.driverById[row.id]);
      for (const row of r.teamStandingsAfter) assert.ok(t.teamById[row.id]);
    }
    for (const d of t.drivers) assert.ok(t.teamById[d.teamId], `${t.id}: team of ${d.id}`);
  }
  assert.ok(checked > 200);
});

test('solaris: a reserve who substituted is in DRIVERS and driversByTeam', () => {
  const r3 = live.solaris.SEASON.races.find((r) => r.round === 3);
  assert.ok(r3.subs.length >= 1, 'fixture has a stand-in in GP tier 1 round 3');
  for (const id of r3.subs) {
    const d = live.solaris.driverById[id];
    assert.ok(d);
    assert.ok(live.solaris.driversByTeam[d.teamId].some((x) => x.id === id));
  }
});

test('horizon: crews resolve, finalDriverPoints covers every driver, class standings stay within class', () => {
  for (const t of Object.values(live.horizon.TIERS)) {
    for (const r of t.season.races) {
      for (const cls of live.horizon.CLASSES) {
        for (const id of r.classOrders[cls]) assert.equal(t.teamById[id].class, cls);
        for (const row of r.standingsAfter[cls]) assert.equal(t.teamById[row.id].class, cls);
      }
      for (const crew of Object.values(r.crews)) for (const pid of crew) assert.ok(t.driverById[pid]);
    }
    for (const d of t.drivers) assert.equal(typeof t.season.finalDriverPoints[d.id], 'number');
    assert.deepEqual(keys(t.teamsByClass), ['GT', 'Prototype']);
  }
  assert.equal(live.horizon.driverCategory(90), 'Platinum');
});

test('ridgeline: CREWS have the static crew key set; every order id resolves in crewById', () => {
  const crewKeys = keys(S_RIDGELINE.CREWS[0]);
  for (const t of Object.values(live.ridgeline.TIERS)) {
    for (const c of t.crews) {
      for (const k of crewKeys) assert.ok(k in c, `crew ${c.id} missing ${k}`);
      assert.ok(['Gravel', 'Tarmac', 'Snow'].includes(c.strongSurface));
    }
    for (const r of t.season.rallies) {
      for (const id of [...r.overallOrder, ...r.powerStageOrder]) assert.ok(t.crewById[id], `crew ${id}`);
      assert.deepEqual(keys(r.standingsAfter[0]), keys(S_RIDGELINE.SEASON.rallies[0].standingsAfter[0]));
    }
  }
});

test('rebuilt final standings equal the payload standings (points and wins) for all 20 leagues', () => {
  const pick = { gp: 'solaris', endurance: 'horizon', rally: 'ridgeline', touring: 'touring', drift: 'drift' };
  const asMap = (rows) => Object.fromEntries(rows.filter((r) => r.points > 0 || r.wins > 0).map((r) => [r.id, [r.points, r.wins]]));
  for (const [d, bundle] of Object.entries(universe.disciplines)) {
    for (const [tid, tb] of Object.entries(bundle.tiers)) {
      const lt = live[pick[d]].TIERS[tid];
      if (d === 'rally') {
        assert.deepEqual(asMap(lt.season.finalStandings), asMap(tb.standings.teams), `${d} ${tid} teams`);
      } else if (d === 'endurance') {
        const all = [...lt.season.finalStandings.Prototype, ...lt.season.finalStandings.GT];
        assert.deepEqual(asMap(all), asMap(tb.standings.teams), `${d} ${tid} teams`);
        const drv = Object.entries(lt.season.finalDriverPoints).filter(([, p]) => p > 0).map(([id, p]) => [id, p]);
        assert.deepEqual(Object.fromEntries(drv), Object.fromEntries(tb.standings.drivers.filter((r) => r.points > 0).map((r) => [r.id, r.points])), `${d} ${tid} drivers`);
      } else {
        assert.deepEqual(asMap(lt.season.finalDriverStandings), asMap(tb.standings.drivers), `${d} ${tid} drivers`);
        assert.deepEqual(asMap(lt.season.finalTeamStandings), asMap(tb.standings.teams), `${d} ${tid} teams`);
      }
    }
  }
});

test('standings snapshots are cumulative and sorted (points desc, wins desc)', () => {
  for (const t of Object.values(live.solaris.TIERS)) {
    let prevTotal = -1;
    for (const r of t.season.races) {
      const total = r.driverStandingsAfter.reduce((a, x) => a + x.points, 0);
      assert.ok(total > prevTotal);
      prevTotal = total;
      r.driverStandingsAfter.forEach((row, i, arr) => {
        if (i) assert.ok(arr[i - 1].points > row.points || (arr[i - 1].points === row.points && arr[i - 1].wins >= row.wins));
      });
    }
  }
});

test('championsLeague: BRACKET / RESULT nested key sets match the static shapes', () => {
  const cl = live.championsLeague;
  assert.deepEqual(keys(cl.BRACKET), keys(S_CL.BRACKET));
  assert.equal(cl.BRACKET.rounds.length, 3);
  assert.deepEqual(cl.BRACKET.rounds.map((r) => r.length), [4, 2, 1]);
  assertKeysCompatible(cl.BRACKET.rounds[0][0], S_CL.BRACKET.rounds[0][0], LEGACY_EXTRA_KEYS.duel, 'BRACKET.rounds[0][0]');
  assertKeysCompatible(cl.SEEDED[0], S_CL.SEEDED[0], ['personId', 'discipline'], 'SEEDED[0]');
  assertKeysCompatible(cl.QUALIFIERS[0], S_CL.QUALIFIERS[0], ['personId', 'discipline'], 'QUALIFIERS[0]');
  assert.equal(cl.QUALIFIERS.length, 8);
  assert.deepEqual(keys(cl.QUALIFIER_COUNTS), ['drift', 'horizon', 'ridgeline', 'solaris', 'touring']);
  assert.equal(Object.values(cl.QUALIFIER_COUNTS).reduce((a, b) => a + b, 0), 8);
  for (const round of cl.BRACKET.rounds) for (const m of round) {
    assert.ok(m.winner.id === m.a.id || m.winner.id === m.b.id);
    assert.equal(typeof m.a.seed, 'number');
    assert.ok(m.discipline);
  }
  assert.equal(cl.CHAMPION, cl.BRACKET.champion);
  assert.equal(cl.CHAMPION.id, cl.BRACKET.rounds[2][0].winner.id);
  assert.ok(cl.QUALIFIERS.filter((q) => q.id.startsWith('ridgeline-')).every((q) => /^ridgeline-t\d+/.test(q.id)), 'rally qualifier ids use the team id');
});

test('worldCup: RESULT.rounds[0] key set, golden driver points == nations points', () => {
  const wc = live.worldCup;
  assert.deepEqual(keys(wc.RESULT), keys(S_WC.RESULT));
  assert.deepEqual(keys(wc.RESULT.rounds[0]), keys(S_WC.RESULT.rounds[0]));
  assert.deepEqual(keys(wc.ROUNDS_META[0]), keys(S_WC.ROUNDS_META[0]));
  assert.equal(wc.RESULT.rounds.length, 6);
  assert.equal(wc.QUALIFIERS.length, 25);
  assertKeysCompatible(wc.RESULT.goldenDriverStandings[0], S_WC.RESULT.goldenDriverStandings[0], ['personId', 'discipline'], 'goldenDriverStandings[0]');
  assert.deepEqual(keys(wc.RESULT.nationsStandings[0]), keys(S_WC.RESULT.nationsStandings[0]));
  const gold = wc.RESULT.goldenDriverStandings.reduce((a, r) => a + r.points, 0);
  const nat = wc.RESULT.nationsStandings.reduce((a, r) => a + r.points, 0);
  assert.equal(gold, nat);
  assert.equal(gold, 6 * 101);
  const squadTotal = Object.values(wc.SQUADS).reduce((a, s) => a + s.length, 0);
  assert.equal(squadTotal, 25);
});

test('touring and drift modules: races resolve and carry their format data', () => {
  for (const name of ['touring', 'drift']) {
    const m = live[name];
    assert.equal(m.RACES.length, 16);
    assert.deepEqual(keys(m.TIERS), ['tier1', 'tier2', 'tier3', 'tier4']);
    for (const t of Object.values(m.TIERS)) {
      for (const r of t.season.races) {
        const ids = name === 'touring' ? [...r.race1.order, ...r.race2.order] : [...r.finalOrder, ...r.qualifying.order];
        for (const id of ids) assert.ok(t.teamById[t.driverById[id].teamId], `${name} ${t.id} ${id}`);
      }
    }
  }
  const r = live.touring.SEASON.races[0];
  assert.deepEqual(r.race2.grid.slice(0, 8), r.race1.order.filter((id) => !r.race1.dnf[id]).slice(0, 8).reverse());
  const b = live.drift.SEASON.races[0].bracket;
  assert.deepEqual(b.map((x) => x.length), [8, 4, 2, 1]);
});

test('adapter is pure: the input payload is not mutated', () => {
  const u = loadUniverse();
  const before = JSON.stringify(u);
  buildLegacyModules(u);
  assert.equal(JSON.stringify(u), before);
});

test('missing people / teams are stubbed so lookups never fail', () => {
  const u = loadUniverse();
  const tb = u.disciplines.gp.tiers.tier1;
  const removed = tb.drivers.pop();
  tb.teams = tb.teams.filter((t) => t.id !== tb.drivers[0].teamId);
  const m = legacySolaris(u.disciplines.gp, u.config);
  assert.ok(m.driverById[removed.id], 'removed driver resolves to a stub');
  for (const d of m.DRIVERS) assert.ok(m.teamById[d.teamId]);
  for (const r of m.SEASON.races) for (const id of r.raceOrder) assert.ok(m.teamById[m.driverById[id].teamId]);
});

test('a season with no completed rounds yields all-zero standings, not undefined', () => {
  const u = loadUniverse();
  for (const tb of Object.values(u.disciplines.gp.tiers)) tb.rounds = [];
  for (const tb of Object.values(u.disciplines.rally.tiers)) tb.rounds = [];
  const m = legacySolaris(u.disciplines.gp, u.config);
  assert.equal(m.SEASON.races.length, 0);
  assert.equal(m.SEASON.finalDriverStandings.length, m.DRIVERS.length);
  assert.ok(m.SEASON.finalDriverStandings.every((r) => r.points === 0));
  const r = legacyRidgeline(u.disciplines.rally, u.config);
  assert.equal(r.SEASON.finalStandings.length, r.CREWS.length);
});

test('legacy-shaped cross input (objects instead of ids) is accepted', () => {
  const cl = legacyChampionsLeague({ QUALIFIERS: S_CL.QUALIFIERS, SEEDED: S_CL.SEEDED, BRACKET: S_CL.BRACKET, label: S_CL.SEASON_LABEL });
  assert.equal(cl.CHAMPION.id, S_CL.CHAMPION.id);
  assert.equal(cl.SEASON_LABEL, S_CL.SEASON_LABEL);
  assert.equal(cl.QUALIFIER_COUNTS.solaris, S_CL.QUALIFIER_COUNTS.solaris);
});

test('rebuildSnapshots: countback breaks equal points/wins ties', () => {
  // two drivers, equal points and wins; A has a 2nd place, B a 3rd → A ahead
  const rounds = [
    { round: 1, raceOrder: ['x', 'A', 'B'], racePoints: { x: 25, A: 18, B: 15 }, sprintOrder: ['B', 'z'], sprintPoints: { B: 3 }, fastestLapDriver: 'x', dnf: {} },
  ];
  const { snapshots } = rebuildSnapshots('gp', rounds, { personIds: ['A', 'B', 'x'], teamIds: [], teamOf: () => 'T' });
  const ids = snapshots[0].drivers.map((r) => r.id);
  assert.deepEqual(ids.slice(0, 3), ['x', 'A', 'B']);
});
