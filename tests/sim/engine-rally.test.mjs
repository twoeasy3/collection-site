import test from 'node:test';
import assert from 'node:assert/strict';

import * as rally from '../../src/sim/engines/rally.js';
import { simulateRound, expectedPerformance, maxPointsPerRound, stageLengths, META } from '../../src/sim/engines/rally.js';
import { mulberry32, rngFor } from '../../src/sim/rng.js';
import { POINTS } from '../../src/sim/config/universe.js';

const SURFACES = ['Gravel', 'Tarmac', 'Snow'];
const STATIC_PACE = [92, 89, 86, 82, 78, 74, 70, 66];
const STATIC_SURF = ['Gravel', 'Tarmac', 'Snow', 'Tarmac', 'Gravel', 'Tarmac', 'Gravel', 'Gravel'];

function crew(i, { pace, eff = pace, codEff = pace - 4, affinity = null, consistency = 70, reliability = 85 }) {
  return {
    entrantId: `t${String(i).padStart(4, '0')}`,
    teamId: `t${String(i).padStart(4, '0')}`,
    car: pace,
    reliability,
    driver: { personId: `p${String(2 * i).padStart(5, '0')}`, eff, consistency, affinity },
    codriver: { personId: `p${String(2 * i + 1).padStart(5, '0')}`, eff: codEff },
  };
}

const T1_FIELD = STATIC_PACE.map((pace, i) => crew(i + 1, { pace, affinity: STATIC_SURF[i] }));

function venueFor(k) {
  return { round: (k % 16) + 1, name: `Venue ${k % 16}`, country: 'fi', surface: SURFACES[k % 3], stages: 15 + (k % 7) };
}

function input(k, entrants = T1_FIELD, venue = venueFor(k)) {
  return {
    leagueId: 'rally-1', discipline: 'rally', tier: 1, season: 1, round: venue.round, venue, dayIndex: k + 1,
    isFinalRound: false, standingsBefore: { drivers: [], teams: [] }, entrants, universeSeed: 7,
  };
}

function run(k, entrants, venue) {
  return simulateRound(input(k, entrants, venue), rngFor(7, k + 1, 'race:rally-1'));
}

test('META and interface', () => {
  assert.equal(META.discipline, 'rally');
  assert.equal(META.entrantKind, 'crew');
  for (const fn of ['expectedPerformance', 'simulateRound', 'maxPointsPerRound']) assert.equal(typeof rally[fn], 'function');
  assert.equal(maxPointsPerRound(venueFor(0)), POINTS.rally.rally[0] + POINTS.rally.powerStage[0]);
});

test('expectedPerformance follows the §3.8 formula, with +6 surface affinity', () => {
  const e = crew(1, { pace: 80, eff: 70, codEff: 60, affinity: 'Snow' });
  const base = 0.8 * (0.5 * 80 + 0.4 * 70 + 0.1 * 60);
  assert.ok(Math.abs(expectedPerformance(e, { surface: 'Gravel' }) - base) < 1e-9);
  assert.ok(Math.abs(expectedPerformance(e, { surface: 'Snow' }) - (base + 6)) < 1e-9);
});

test('stage lengths are U(480, 900), venue-scoped and identical across calls', () => {
  const v = { name: 'Arctic Circle Rally', stages: 20, surface: 'Snow' };
  const a = stageLengths(v, { universeSeed: 3, dayIndex: 5 });
  const b = stageLengths(v, { universeSeed: 3, dayIndex: 5 });
  assert.equal(a.length, 20);
  assert.deepEqual(a, b);
  for (const L of a) assert.ok(L >= 480 && L < 900);
  assert.notDeepEqual(a, stageLengths(v, { universeSeed: 4, dayIndex: 5 }));
});

test('deterministic for the same rng; different for different seeds', () => {
  const a = simulateRound(input(3), mulberry32(99));
  const b = simulateRound(input(3), mulberry32(99));
  assert.deepEqual(a, b);
  const c = simulateRound(input(3), mulberry32(100));
  assert.notDeepEqual(a.compact, c.compact);
  // Entrant order in the input does not matter.
  const d = simulateRound(input(3, T1_FIELD.slice().reverse()), mulberry32(99));
  assert.deepEqual(a, d);
});

test('input is not mutated', () => {
  const inp = input(5);
  const snap = JSON.parse(JSON.stringify(inp));
  simulateRound(inp, mulberry32(5));
  assert.deepEqual(JSON.parse(JSON.stringify(inp)), snap);
});

test('compact has the legacy-compatible keys and consistent structure (2,000 rallies)', () => {
  const ov = POINTS.rally.rally, ps = POINTS.rally.powerStage;
  for (let k = 0; k < 2000; k++) {
    const r = run(k);
    const c = r.compact;
    assert.deepEqual(Object.keys(c).sort(),
      ['dnf', 'gaps', 'lineups', 'overallOrder', 'overallPoints', 'powerStageOrder', 'powerStagePoints', 'round', 'stageWins'].sort());
    assert.equal(c.round, input(k).round);
    // overallOrder is a permutation of all crews
    assert.deepEqual(c.overallOrder.slice().sort(), T1_FIELD.map((e) => e.entrantId).sort());
    const finishers = c.overallOrder.filter((id) => !c.dnf[id]);
    const retired = c.overallOrder.filter((id) => c.dnf[id]);
    // finishers first, then retirements
    assert.deepEqual(c.overallOrder, finishers.concat(retired));
    // Overall order strictly increasing in time
    assert.equal(c.gaps[finishers[0]] ?? 0, 0);
    for (let i = 1; i < finishers.length; i++) assert.ok(c.gaps[finishers[i]] > c.gaps[finishers[i - 1]], `k=${k}`);
    assert.deepEqual(Object.keys(c.gaps).sort(), finishers.slice().sort());
    // Retired crews absent from the power stage; every finisher is present
    for (const id of retired) assert.ok(!c.powerStageOrder.includes(id), `retired ${id} in power stage (k=${k})`);
    assert.deepEqual(c.powerStageOrder.slice().sort(), finishers.slice().sort());
    for (const id of retired) {
      assert.ok(c.dnf[id].stage >= 1 && c.dnf[id].stage <= venueFor(k).stages);
      assert.ok(['mech', 'crash'].includes(c.dnf[id].kind));
      assert.equal(c.overallPoints[id], undefined);
      assert.equal(c.powerStagePoints[id], undefined);
    }
    // Points tables
    finishers.slice(0, ov.length).forEach((id, i) => assert.equal(c.overallPoints[id], ov[i]));
    c.powerStageOrder.slice(0, ps.length).forEach((id, i) => assert.equal(c.powerStagePoints[id], ps[i]));
    assert.equal(Object.keys(c.overallPoints).length, Math.min(ov.length, finishers.length));
    // Stage wins sum to the number of stages that had at least one runner
    const sw = Object.values(c.stageWins).reduce((a, b) => a + b, 0);
    assert.ok(sw <= venueFor(k).stages && sw >= 1);
    // Lineups
    for (const e of T1_FIELD) assert.deepEqual(c.lineups[e.entrantId], { driver: e.driver.personId, codriver: e.codriver.personId });
    // Points: driver and co-driver both get the crew's points; teamPoints = crew points
    for (const e of T1_FIELD) {
      const pts = (c.overallPoints[e.entrantId] || 0) + (c.powerStagePoints[e.entrantId] || 0);
      assert.equal(r.personPoints[e.driver.personId] || 0, pts);
      assert.equal(r.personPoints[e.codriver.personId] || 0, pts);
      assert.equal(r.teamPoints[e.teamId] || 0, pts);
    }
    const teamTotal = Object.values(r.teamPoints).reduce((a, b) => a + b, 0);
    assert.ok(teamTotal <= maxPointsPerRound(venueFor(k)) + 18 + 15 + 12 + 10 + 8 + 6 + 4 + 4 + 3 + 2 + 1);
    // Sessions mirror compact
    const [o, p] = r.sessions;
    assert.equal(o.id, 'overall'); assert.equal(p.id, 'power');
    assert.deepEqual(o.order, c.overallOrder); assert.deepEqual(o.points, c.overallPoints);
    assert.deepEqual(p.order, c.powerStageOrder); assert.deepEqual(p.points, c.powerStagePoints);
    for (const id of retired) assert.ok(['DNF_MECH', 'DNF_CRASH'].includes(o.status[id]));
    // classified: both crew members, rank among finishers
    for (const e of T1_FIELD) {
      const cl = r.classified[e.driver.personId];
      assert.deepEqual(r.classified[e.codriver.personId], cl);
      assert.equal(cl.fieldSize, T1_FIELD.length);
      if (c.dnf[e.entrantId]) assert.equal(cl.rank, null);
      else assert.equal(cl.rank, finishers.indexOf(e.entrantId) + 1);
    }
    // winners
    if (finishers.length) {
      assert.equal(r.winners.main, finishers[0]);
      assert.equal(r.winners.overall, finishers[0]);
      assert.equal(r.winners.power, c.powerStageOrder[0]);
    }
  }
});

test('retirement rate is 6–14% per rally', () => {
  let starts = 0, dnfs = 0;
  for (let k = 0; k < 3000; k++) {
    const r = run(k);
    starts += T1_FIELD.length;
    dnfs += Object.keys(r.compact.dnf).length;
  }
  const rate = dnfs / starts;
  assert.ok(rate >= 0.06 && rate <= 0.14, `retirement rate ${rate}`);
});

test('median P1–P2 gap is 5–60 s', () => {
  const gaps = [];
  for (let k = 0; k < 3000; k++) {
    const c = run(k).compact;
    const fin = c.overallOrder.filter((id) => !c.dnf[id]);
    if (fin.length >= 2) gaps.push(c.gaps[fin[1]]);
  }
  gaps.sort((a, b) => a - b);
  const median = gaps[Math.floor(gaps.length / 2)];
  assert.ok(median >= 5 && median <= 60, `median gap ${median}`);
});

test('surface-affinity crew is P1 at least 10 pp more often than an equal-pace non-affinity crew', () => {
  const N = 3000;
  let affWins = 0, plainWins = 0;
  for (let k = 0; k < N; k++) {
    const surface = SURFACES[k % 3];
    const field = [
      crew(1, { pace: 85, affinity: surface }),
      crew(2, { pace: 85, affinity: SURFACES[(k + 1) % 3] }),
      ...[80, 78, 76, 74, 72, 70].map((p, i) => crew(i + 3, { pace: p, affinity: SURFACES[(k + i) % 3] })),
    ];
    const v = { ...venueFor(k), surface };
    const w = run(k, field, v).winners.main;
    if (w === field[0].entrantId) affWins++;
    if (w === field[1].entrantId) plainWins++;
  }
  const diff = (affWins - plainWins) / N;
  assert.ok(diff >= 0.10, `affinity P1 ${affWins / N} vs ${plainWins / N}`);
});

test('the power stage is the last stage among crews still running (overall leader usually near the top)', () => {
  let leaderTop3 = 0, n = 0;
  for (let k = 0; k < 1000; k++) {
    const c = run(k).compact;
    if (!c.powerStageOrder.length) continue;
    n++;
    if (c.powerStageOrder.slice(0, 3).includes(c.overallOrder[0])) leaderTop3++;
  }
  // Correlated with rally-day pace, but not identical to the overall order.
  assert.ok(leaderTop3 / n > 0.5, `leader in PS top 3: ${leaderTop3 / n}`);
});

test('highlights: rally_power_stage every rally; domination and puncture rules hold', () => {
  let dom = 0, punct = 0;
  for (let k = 0; k < 2000; k++) {
    const r = run(k);
    const c = r.compact;
    const types = r.highlights.map((h) => h.type);
    assert.ok(types.includes('rally_power_stage'));
    for (const h of r.highlights) {
      assert.ok(Array.isArray(h.entities) && h.entities.length >= 2);
      assert.equal(typeof h.importance, 'number');
      assert.equal(typeof h.data, 'object');
      if (h.type === 'rally_power_stage') assert.equal(h.data.teamId, c.powerStageOrder[0]);
      if (h.type === 'rally_stage_domination') {
        dom++;
        assert.ok(c.stageWins[h.data.teamId] >= 0.4 * venueFor(k).stages);
      }
      if (h.type === 'rally_puncture') {
        punct++;
        assert.ok(h.data.podium || h.data.lostLead);
        if (h.data.podium) assert.ok(c.overallOrder.indexOf(h.data.teamId) < 3 && !c.dnf[h.data.teamId]);
      }
    }
  }
  assert.ok(dom > 0, 'some stage domination');
  assert.ok(punct > 0, 'some puncture highlight');
});

test('handles small fields, all-retired edge and missing co-driver', () => {
  const solo = [crew(1, { pace: 60 })];
  const r = run(1, solo);
  assert.equal(r.compact.overallOrder.length, 1);
  // Force retirements via terrible consistency/reliability on many stages.
  const wrecks = [crew(1, { pace: 50, consistency: -5000, reliability: -5000 }), crew(2, { pace: 50, consistency: -5000, reliability: -5000 })];
  const w = run(2, wrecks);
  assert.equal(Object.keys(w.compact.dnf).length, 2);
  assert.deepEqual(w.compact.powerStageOrder, []);
  assert.equal(w.winners.main, undefined);
  assert.ok(Object.values(w.teamPoints).every((v) => v === 0));
  const noCod = [{ ...crew(1, { pace: 70 }), codriver: null }, crew(2, { pace: 70 })];
  const x = run(3, noCod);
  assert.equal(x.compact.lineups[noCod[0].entrantId].codriver, null);
  assert.equal(x.compact.overallOrder.length, 2);
});
