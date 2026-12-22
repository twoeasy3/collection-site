// T5 acceptance tests: Drift engine (DESIGN.md §3.8, §7 row T5).
import { test } from 'node:test';
import assert from 'node:assert/strict';

import * as drift from '../../src/sim/engines/drift.js';
import { META, DRIFT, simulateRound, expectedPerformance, maxPointsPerRound } from '../../src/sim/engines/drift.js';
import { POINTS } from '../../src/sim/config/universe.js';
import { mulberry32, gaussian } from '../../src/sim/rng.js';

const VENUE = { round: 1, dayIndex: 1, name: 'Test Bowl', country: 'jp', style: 'technical' };
const sum = (arr) => arr.reduce((a, b) => a + b, 0);
const FINAL_TOTAL = sum(POINTS.drift.final);          // 127
const QUALI_TOTAL = sum(POINTS.drift.qualifying);     // 6

/** 8 teams × 2 drivers, drawn from the §3.12 rating pyramid for a tier. */
const PYRAMID = { 1: [80, 8, 80, 7], 2: [57, 5, 56, 5], 3: [44, 4, 45, 5], 4: [32, 4, 35, 6] };
function makeField(seed, tier = 1, nDrivers = 16) {
  const [cm, cs, em, es] = PYRAMID[tier];
  const rng = mulberry32(seed);
  const entrants = [];
  for (let t = 0; t < 8; t++) {
    const car = cm + gaussian(rng, cs);
    const reliability = 85;
    for (let k = 0; k < 2; k++) {
      const id = `p${seed % 1000}-${t}${k}`;
      entrants.push({
        entrantId: id, personId: id, teamId: `t${t}`,
        eff: em + gaussian(rng, es), consistency: 60 + gaussian(rng, 8),
        affinity: k ? 'technical' : 'high-speed', car, reliability,
      });
    }
  }
  return entrants.slice(0, nDrivers);
}

function input(entrants, round = 1) {
  return {
    leagueId: 'drift-1', discipline: 'drift', tier: 1, season: 1, round, venue: VENUE, dayIndex: round,
    isFinalRound: false, standingsBefore: { drivers: [], teams: [] }, entrants,
  };
}

/** Checks the bracket is a consistent single-elimination tree; returns the champion. */
function assertBracketConsistent(bracket, seededIds) {
  assert.equal(bracket.length, 4);
  assert.deepEqual(bracket.map((r) => r.length), [8, 4, 2, 1]);
  // R16 holds exactly the seeded drivers (plus nulls for byes), each once.
  const r16 = bracket[0].flatMap((m) => [m.a, m.b]).filter(Boolean);
  assert.deepEqual([...r16].sort(), [...seededIds].sort());
  for (let s = 0; s < 4; s++) {
    for (const m of bracket[s]) {
      for (const k of ['a', 'b', 'winner', 'scoreA', 'scoreB', 'omt']) assert.ok(k in m, `match key ${k}`);
      if (m.a && m.b) {
        assert.ok(m.winner === m.a || m.winner === m.b);
        assert.equal(typeof m.scoreA, 'number');
        assert.equal(typeof m.scoreB, 'number');
        if (m.scoreA !== m.scoreB) assert.equal(m.winner, m.scoreA > m.scoreB ? m.a : m.b);
      } else if (m.a || m.b) {
        assert.equal(m.winner, m.a || m.b, 'bye advances the lone driver');
        assert.equal(m.omt, false);
      } else {
        assert.equal(m.winner, null);
      }
    }
    if (s < 3) {
      // Each winner appears in the next round, in its tree position.
      const winners = bracket[s].map((m) => m.winner);
      const nextSlots = bracket[s + 1].flatMap((m) => [m.a, m.b]);
      assert.deepEqual(nextSlots, winners);
    }
  }
  return bracket[3][0].winner;
}

test('META and interface shape', () => {
  assert.equal(META.discipline, 'drift');
  assert.equal(META.entrantKind, 'driver');
  for (const fn of ['expectedPerformance', 'simulateRound', 'maxPointsPerRound']) assert.equal(typeof drift[fn], 'function');
  assert.equal(maxPointsPerRound(VENUE), 28);
});

test('expectedPerformance = 0.35*car + 0.65*eff + 3 on style match', () => {
  const e = { entrantId: 'a', personId: 'a', teamId: 't', eff: 80, consistency: 60, car: 90, reliability: 80, affinity: 'technical' };
  assert.ok(Math.abs(expectedPerformance(e, VENUE) - (0.35 * 90 + 0.65 * 80 + 3)) < 1e-9);
  assert.ok(Math.abs(expectedPerformance({ ...e, affinity: 'high-speed' }, VENUE) - (0.35 * 90 + 0.65 * 80)) < 1e-9);
});

test('bracket 16 → 8 → 4 → 2 → 1 is consistent and seeded 1v16, 8v9, 5v12, 4v13, 3v14, 6v11, 7v10, 2v15', () => {
  for (let i = 0; i < 300; i++) {
    const entrants = makeField(i + 1);
    const r = simulateRound(input(entrants), mulberry32(5000 + i));
    const q = r.compact.qualifying.order;
    assert.equal(q.length, 16);
    const seedPairs = r.compact.bracket[0].map((m) => [q.indexOf(m.a) + 1, q.indexOf(m.b) + 1]);
    assert.deepEqual(seedPairs, [[1, 16], [8, 9], [5, 12], [4, 13], [3, 14], [6, 11], [7, 10], [2, 15]]);
    const champ = assertBracketConsistent(r.compact.bracket, q);
    assert.equal(champ, r.winners.main);
    assert.equal(r.compact.finalOrder[0], champ);
    assert.equal(r.compact.finalOrder[1], r.compact.bracket[3][0].winner === r.compact.bracket[3][0].a ? r.compact.bracket[3][0].b : r.compact.bracket[3][0].a);
  }
});

test('final positions are a permutation of 1..16, banded by elimination round, ties by qualifying rank', () => {
  for (let i = 0; i < 300; i++) {
    const entrants = makeField(i + 1);
    const r = simulateRound(input(entrants), mulberry32(9000 + i));
    const { finalOrder, bracket, qualifying } = r.compact;
    assert.equal(finalOrder.length, 16);
    assert.equal(new Set(finalOrder).size, 16);
    const ranks = Object.values(r.classified).map((c) => c.rank).sort((a, b) => a - b);
    assert.deepEqual(ranks, Array.from({ length: 16 }, (_, k) => k + 1));
    const loserOf = (m) => (m.winner === m.a ? m.b : m.a);
    const bands = [[2, 4, 2], [4, 8, 1], [8, 16, 0]];   // [from, to, stage]
    for (const [from, to, stage] of bands) {
      const expected = bracket[stage].map(loserOf).sort((x, y) => qualifying.order.indexOf(x) - qualifying.order.indexOf(y));
      assert.deepEqual(finalOrder.slice(from, to), expected);
    }
  }
});

test('points per round = 127 + 6; team points = sum over its two drivers', () => {
  assert.equal(FINAL_TOTAL, 127);
  assert.equal(QUALI_TOTAL, 6);
  for (let i = 0; i < 500; i++) {
    const entrants = makeField(i + 1);
    const r = simulateRound(input(entrants), mulberry32(20000 + i));
    assert.equal(sum(Object.values(r.personPoints)), 127 + 6);
    assert.equal(sum(Object.values(r.teamPoints)), 127 + 6);
    assert.equal(sum(Object.values(r.compact.points)), 127 + 6);
    const final = r.sessions.find((s) => s.id === 'final');
    const quali = r.sessions.find((s) => s.id === 'qualifying');
    assert.equal(sum(Object.values(final.points)), 127);
    assert.equal(sum(Object.values(quali.points)), 6);
    // Per-person: final table by position + qualifying top 3.
    for (const e of entrants) {
      const pos = r.compact.finalOrder.indexOf(e.personId);
      const qpos = r.compact.qualifying.order.indexOf(e.personId);
      const exp = POINTS.drift.final[pos] + (POINTS.drift.qualifying[qpos] || 0);
      assert.equal(r.personPoints[e.personId] || 0, exp);
    }
    for (let t = 0; t < 8; t++) {
      const ids = entrants.filter((e) => e.teamId === `t${t}`).map((e) => e.personId);
      assert.equal(r.teamPoints[`t${t}`] || 0, sum(ids.map((id) => r.personPoints[id] || 0)));
    }
    assert.ok(Math.max(...Object.values(r.personPoints)) <= maxPointsPerRound(VENUE));
  }
});

test('OMT rate is 3–12% of battles', () => {
  let battles = 0;
  let omt = 0;
  for (let i = 0; i < 2000; i++) {
    const r = simulateRound(input(makeField((i % 50) + 1)), mulberry32(40000 + i));
    for (const stage of r.compact.bracket) {
      for (const m of stage) {
        if (m.a && m.b) {
          battles++;
          if (m.omt) {
            omt++;
            assert.ok(Math.abs(m.firstA - m.firstB) < 1.05, 'OMT only when the first battle was within 1.0');
          }
        }
      }
    }
    const omtHl = r.highlights.filter((h) => h.type === 'drift_omt').length;
    assert.equal(omtHl, r.compact.bracket.flat().filter((m) => m.omt).length);
  }
  const rate = omt / battles;
  assert.ok(rate >= 0.03 && rate <= 0.12, `OMT rate ${(rate * 100).toFixed(2)}%`);
});

test('top seed wins 20–40% of rounds (T1 fields, and pooled over all four tiers)', () => {
  // Averaged over 30 fields per tier drawn from the §3.12 rating pyramid, 150 rounds each.
  // The narrower T2–T4 pyramids make qualifying a noisier predictor, so each lower tier only
  // gets a sanity floor; the 20–40% target is asserted for T1 and for the pooled universe.
  let allWins = 0;
  let allRounds = 0;
  const rates = {};
  for (const tier of [1, 2, 3, 4]) {
    let wins = 0;
    let rounds = 0;
    for (let f = 0; f < 30; f++) {
      const entrants = makeField(tier * 100003 + f * 7919, tier);
      for (let i = 0; i < 150; i++) {
        const r = simulateRound(input(entrants), mulberry32(tier * 1e6 + f * 1000 + i));
        rounds++;
        if (r.winners.main === r.compact.qualifying.order[0]) wins++;
      }
    }
    rates[tier] = wins / rounds;
    allWins += wins;
    allRounds += rounds;
    assert.ok(rates[tier] >= 0.15 && rates[tier] <= 0.40, `tier ${tier}: top seed won ${(rates[tier] * 100).toFixed(1)}%`);
  }
  assert.ok(rates[1] >= 0.20 && rates[1] <= 0.40, `T1: top seed won ${(rates[1] * 100).toFixed(1)}%`);
  const pooled = allWins / allRounds;
  assert.ok(pooled >= 0.20 && pooled <= 0.40, `pooled: top seed won ${(pooled * 100).toFixed(1)}%`);
});

test('stronger drivers go further: best P beats worst P in expectation', () => {
  const entrants = makeField(77);
  const byP = entrants.slice().sort((a, b) => expectedPerformance(b, VENUE) - expectedPerformance(a, VENUE));
  const best = byP[0].personId;
  const worst = byP[15].personId;
  let bestPos = 0;
  let worstPos = 0;
  for (let i = 0; i < 1000; i++) {
    const r = simulateRound(input(entrants), mulberry32(70000 + i));
    bestPos += r.classified[best].rank;
    worstPos += r.classified[worst].rank;
  }
  assert.ok(bestPos / 1000 < worstPos / 1000 - 4);
});

test('qualifying: scores in [0,100], breakdown sums to the score, spins happen', () => {
  let spins = 0;
  let runs = 0;
  for (let i = 0; i < 200; i++) {
    const entrants = makeField(i + 1);
    const r = simulateRound(input(entrants), mulberry32(80000 + i));
    const { order, scores, breakdown } = r.compact.qualifying;
    for (let k = 0; k < order.length; k++) {
      const s = scores[order[k]];
      assert.ok(s >= 0 && s <= 100);
      if (k > 0) assert.ok(scores[order[k - 1]] >= s);
      const b = breakdown[order[k]];
      assert.equal(b.length, 3);
      assert.ok(Math.abs(sum(b) - s) < 0.051, `breakdown ${b} vs ${s}`);
    }
    assert.equal(r.winners.qualifying, order[0]);
  }
  // Spin model directly: p = 0.06*(1.5 − consistency/100) per run.
  const rng = mulberry32(3);
  for (let i = 0; i < 20000; i++) {
    runs++;
    if (drift._internal.qualifyingRun(80, 50, rng).spin) spins++;
  }
  const p = spins / runs;
  assert.ok(Math.abs(p - 0.06) < 0.006, `spin rate ${p}`);
});

test('byes: smaller fields give a consistent bracket and a permutation of the field', () => {
  for (const n of [1, 2, 3, 5, 9, 12, 14, 15]) {
    for (let i = 0; i < 40; i++) {
      const entrants = makeField(i + 1).slice(0, n);
      const r = simulateRound(input(entrants), mulberry32(n * 1000 + i));
      const q = r.compact.qualifying.order;
      assert.equal(q.length, n);
      const champ = assertBracketConsistent(r.compact.bracket, q);
      assert.equal(champ, r.winners.main);
      assert.equal(r.compact.finalOrder.length, n);
      assert.deepEqual([...r.compact.finalOrder].sort(), entrants.map((e) => e.personId).sort());
      const ranks = Object.values(r.classified).map((c) => c.rank).sort((a, b) => a - b);
      assert.deepEqual(ranks, Array.from({ length: n }, (_, k) => k + 1));
      const expPts = sum(POINTS.drift.final.slice(0, n)) + sum(POINTS.drift.qualifying.slice(0, n));
      assert.equal(sum(Object.values(r.personPoints)), expPts);
      // Seed 1 always gets a bye when seed 16 is missing.
      if (n < 16 && n >= 1) assert.equal(r.compact.bracket[0][0].b, null);
    }
  }
});

test('more than 16 entrants: only the top 16 qualifiers enter the bracket', () => {
  const a = makeField(1);
  const b = makeField(2).map((e) => ({ ...e, entrantId: `x${e.entrantId}`, personId: `x${e.personId}`, teamId: `x${e.teamId}` }));
  const entrants = a.concat(b.slice(0, 4));
  const r = simulateRound(input(entrants), mulberry32(11));
  assertBracketConsistent(r.compact.bracket, r.compact.qualifying.order.slice(0, 16));
  assert.equal(r.compact.finalOrder.length, 20);
  assert.deepEqual(r.compact.finalOrder.slice(16), r.compact.qualifying.order.slice(16));
  assert.equal(sum(Object.values(r.personPoints)), 133);
});

test('RoundResult shape: sessions, classified, winners, highlights, compact keys', () => {
  const entrants = makeField(5);
  const r = simulateRound(input(entrants), mulberry32(99));
  assert.deepEqual(r.sessions.map((s) => s.id), ['qualifying', 'final']);
  for (const s of r.sessions) {
    assert.equal(s.order.length, 16);
    for (const id of s.order) assert.equal(s.status[id], 'FIN');
  }
  assert.equal(r.sessions[1].grid.length, 16);
  for (const k of ['round', 'qualifying', 'bracket', 'finalOrder', 'points']) assert.ok(k in r.compact, `compact.${k}`);
  for (const k of ['order', 'scores', 'breakdown']) assert.ok(k in r.compact.qualifying, `compact.qualifying.${k}`);
  for (const e of entrants) {
    const c = r.classified[e.personId];
    assert.ok(c.expectedRank >= 1 && c.expectedRank <= 16);
    assert.equal(c.fieldSize, 16);
    assert.equal(c.status, 'FIN');
  }
  const types = new Set(['drift_omt', 'drift_upset_battle', 'drift_perfect_run', 'drift_qualifying_top']);
  for (const h of r.highlights) {
    assert.ok(types.has(h.type), h.type);
    assert.equal(typeof h.importance, 'number');
    assert.ok(Array.isArray(h.entities) && h.entities.length >= 1);
    assert.equal(typeof h.data, 'object');
  }
  assert.equal(r.highlights.filter((h) => h.type === 'drift_qualifying_top').length, 1);
  assert.ok(JSON.parse(JSON.stringify(r.compact)), 'compact is JSON-serialisable');
});

test('highlights: upsets need a seed gap ≥ 8; perfect run fires at score ≥ 95', () => {
  let upsets = 0;
  for (let i = 0; i < 1000; i++) {
    const r = simulateRound(input(makeField((i % 40) + 1, 3)), mulberry32(123000 + i));
    for (const h of r.highlights.filter((x) => x.type === 'drift_upset_battle')) {
      upsets++;
      assert.ok(h.data.winnerSeed - h.data.loserSeed >= DRIFT.UPSET_SEED_GAP);
      assert.equal(h.entities[0], h.data.driverId);
    }
  }
  assert.ok(upsets > 0, 'some upsets occur');
  // A superstar in a super car on an affinity venue can clear the perfect-run bar.
  const star = { entrantId: 'star', personId: 'star', teamId: 'ts', eff: 140, consistency: 100, car: 140, reliability: 99, affinity: 'technical' };
  const r = simulateRound(input([star, ...makeField(1).slice(0, 15)]), mulberry32(1));
  const pr = r.highlights.find((h) => h.type === 'drift_perfect_run');
  assert.ok(pr && pr.data.driverId === 'star');
});

test('deterministic for the same rng; does not mutate input', () => {
  const entrants = makeField(9);
  const inp = input(entrants);
  const snapshot = JSON.stringify(inp);
  const a = simulateRound(inp, mulberry32(42));
  const b = simulateRound(JSON.parse(snapshot), mulberry32(42));
  assert.deepEqual(a, b);
  assert.equal(JSON.stringify(inp), snapshot);
  // Entrant order in the input does not matter.
  const c = simulateRound(input(entrants.slice().reverse()), mulberry32(42));
  assert.deepEqual(c, a);
  const d = simulateRound(inp, mulberry32(43));
  assert.notDeepEqual(d.compact, a.compact);
});
