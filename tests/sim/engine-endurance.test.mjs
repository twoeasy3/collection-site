import test from 'node:test';
import assert from 'node:assert/strict';

import * as engine from '../../src/sim/engines/endurance.js';
import { simulateRound, expectedPerformance, maxPointsPerRound, META, dnfProbability } from '../../src/sim/engines/endurance.js';
import { mulberry32 } from '../../src/sim/rng.js';
import { POINTS } from '../../src/sim/config/universe.js';

const TABLE = POINTS.endurance.race;

function car(id, cls, pace, effs, reliability = 85) {
  return {
    entrantId: id, teamId: id, class: cls, car: pace, reliability,
    drivers: effs.map((eff, i) => ({ personId: `${id}d${i + 1}`, eff, consistency: 70 })),
  };
}

function field() {
  return [
    car('t01', 'Prototype', 92, [90, 85, 80], 88),
    car('t02', 'Prototype', 88, [86, 84, 78], 85),
    car('t03', 'Prototype', 84, [82, 80, 76], 84),
    car('t04', 'Prototype', 80, [80, 75, 70], 82),
    car('t05', 'GT', 76, [78, 74, 70], 86),
    car('t06', 'GT', 74, [76, 72, 68], 85),
    car('t07', 'GT', 72, [74, 70, 66], 83),
    car('t08', 'GT', 70, [72, 68, 64], 80),
  ];
}

function input(venue, entrants = field(), round = 1) {
  return {
    leagueId: 'endurance-1', discipline: 'endurance', tier: 1, season: 1, round, venue, dayIndex: round,
    isFinalRound: false, standingsBefore: { drivers: [], teams: [] }, entrants,
  };
}

const V6 = { round: 1, name: 'Serra Alta 6 Hours', country: 'pt', circuit: 'Serra Alta Circuit', hours: 6 };
const V24 = { round: 8, name: 'Sarthe Valley 24 Hours', country: 'fr', circuit: 'Sarthe Valley Circuit', hours: 24 };

test('interface: META and exports', () => {
  assert.equal(META.discipline, 'endurance');
  assert.equal(META.entrantKind, 'car');
  for (const k of ['META', 'expectedPerformance', 'simulateRound', 'maxPointsPerRound']) assert.ok(k in engine, k);
  assert.equal(maxPointsPerRound(V6), 25);
});

test('every crew member gets exactly the car\'s class points; team points = car points', () => {
  const rng = mulberry32(11);
  for (let r = 0; r < 500; r++) {
    const ents = field();
    // sprinkle in short crews
    if (r % 3 === 0) ents[r % 8].drivers.pop();
    const res = simulateRound(input(r % 2 ? V24 : V6, ents, (r % 16) + 1), rng);
    for (const e of ents) {
      const pts = res.compact.classPoints[e.class][e.teamId] || 0;
      assert.equal(res.teamPoints[e.teamId], pts);
      assert.equal(res.sessions[0].points[e.entrantId] || 0, pts);
      assert.deepEqual(res.compact.crews[e.teamId], e.drivers.map((d) => d.personId));
      for (const d of e.drivers) assert.equal(res.personPoints[d.personId], pts, `${d.personId} round ${r}`);
    }
    // personPoints covers exactly the crew members
    assert.equal(Object.keys(res.personPoints).length, ents.reduce((a, e) => a + e.drivers.length, 0));
    // points per class = table over classified finishers
    for (const cls of ['Prototype', 'GT']) {
      const nFin = res.compact.classOrders[cls].filter((id) => res.sessions[0].status[id] === 'FIN').length;
      const sum = Object.values(res.compact.classPoints[cls]).reduce((a, b) => a + b, 0);
      assert.equal(sum, TABLE.slice(0, nFin).reduce((a, b) => a + b, 0));
    }
  }
});

test('classes never mix', () => {
  const rng = mulberry32(22);
  const ents = field();
  const clsOf = Object.fromEntries(ents.map((e) => [e.entrantId, e.class]));
  for (let r = 0; r < 300; r++) {
    const res = simulateRound(input(V24, ents), rng);
    for (const cls of ['Prototype', 'GT']) {
      const order = res.compact.classOrders[cls];
      assert.equal(order.length, 4);
      assert.equal(new Set(order).size, 4);
      for (const id of order) assert.equal(clsOf[id], cls);
      for (const id of Object.keys(res.compact.classPoints[cls])) assert.equal(clsOf[id], cls);
      // class positions are per class, finishers first
      const fin = order.filter((id) => res.sessions[0].status[id] === 'FIN');
      fin.forEach((id, i) => assert.equal(res.sessions[0].positions[id], i + 1));
      assert.deepEqual(order.slice(0, fin.length), fin);
    }
    for (const e of ents) for (const d of e.drivers) {
      assert.equal(res.classified[d.personId].fieldSize, 4);
      const rank = res.classified[d.personId].rank;
      assert.ok(rank === null || (rank >= 1 && rank <= 4));
    }
    // overall winner is a prototype unless every prototype retired
    const protoFin = res.compact.classOrders.Prototype.some((id) => res.sessions[0].status[id] === 'FIN');
    if (protoFin) assert.equal(clsOf[res.compact.overallWinner], 'Prototype');
    assert.equal(res.winners.main, res.compact.overallWinner);
  }
});

function dnfRate(venue, rounds, seed) {
  const rng = mulberry32(seed);
  let starts = 0;
  let dnfs = 0;
  let crashes = 0;
  for (let r = 0; r < rounds; r++) {
    const res = simulateRound(input(venue), rng);
    for (const st of Object.values(res.sessions[0].status)) {
      starts++;
      if (st !== 'FIN') dnfs++;
      if (st === 'DNF_CRASH') crashes++;
    }
  }
  return { rate: dnfs / starts, crashShare: crashes / dnfs };
}

test('DNF rates: 24h is 6–12%, 6h is 2–5%; ~40% of DNFs are driver error', () => {
  const r24 = dnfRate(V24, 4000, 33);
  const r6 = dnfRate(V6, 4000, 44);
  assert.ok(r24.rate >= 0.06 && r24.rate <= 0.12, `24h DNF ${r24.rate}`);
  assert.ok(r6.rate >= 0.02 && r6.rate <= 0.05, `6h DNF ${r6.rate}`);
  assert.ok(r24.crashShare > 0.3 && r24.crashShare < 0.5, `crash share ${r24.crashShare}`);
  // analytic check from Appendix A
  assert.ok(Math.abs(dnfProbability(85, V24) - 0.087) < 0.001);
  assert.ok(Math.abs(dnfProbability(85, V6) - 0.033) < 0.001);
});

test('a crash DNF is attributed to exactly one crew member; the rest are mechanical', () => {
  const rng = mulberry32(55);
  let seen = 0;
  for (let r = 0; r < 2000 && seen < 50; r++) {
    const ents = field();
    const res = simulateRound(input(V24, ents), rng);
    for (const e of ents) {
      if (res.sessions[0].status[e.entrantId] !== 'DNF_CRASH') continue;
      seen++;
      const sts = e.drivers.map((d) => res.classified[d.personId].status);
      assert.equal(sts.filter((s) => s === 'DNF_CRASH').length, 1);
      assert.equal(sts.filter((s) => s === 'DNF_MECH').length, e.drivers.length - 1);
      assert.equal(res.compact.dnf[e.teamId], 'crash');
      assert.ok(e.drivers.some((d) => d.personId === res.compact.crashBy[e.teamId]));
      for (const d of e.drivers) assert.equal(res.classified[d.personId].rank, null);
    }
  }
  assert.ok(seen >= 50);
});

test('a 2-driver car is slower on average (and more so at ≥12h)', () => {
  const full = car('t09', 'GT', 74, [74, 74, 74]);
  const short = car('t09', 'GT', 74, [74, 74]);
  assert.equal(expectedPerformance(full, V6) - expectedPerformance(short, V6), 1.5);
  assert.equal(expectedPerformance(full, V24) - expectedPerformance(short, V24), 3);

  // Empirical: identical cars in one class; one runs two drivers.
  for (const venue of [V6, V24]) {
    const rng = mulberry32(venue.hours);
    const posSum = { short: 0, full: 0 };
    const n = { short: 0, full: 0 };
    for (let r = 0; r < 4000; r++) {
      const ents = ['a', 'b', 'c', 'd'].map((x) => car(`g${x}`, 'GT', 74, [74, 74, 74], 100));
      const shortId = `g${'abcd'[r % 4]}`;
      ents.find((e) => e.entrantId === shortId).drivers.pop();
      const res = simulateRound(input(venue, ents), rng);
      for (const e of ents) {
        const pos = res.compact.classOrders.GT.indexOf(e.entrantId) + 1;
        const k = e.entrantId === shortId ? 'short' : 'full';
        posSum[k] += pos; n[k]++;
      }
    }
    const mShort = posSum.short / n.short;
    const mFull = posSum.full / n.full;
    assert.ok(mShort - mFull > 0.15, `${venue.hours}h short ${mShort} vs full ${mFull}`);
  }
});

test('faster car wins its class more often', () => {
  const rng = mulberry32(66);
  let fastWins = 0;
  const N = 2000;
  for (let r = 0; r < N; r++) {
    const res = simulateRound(input(V6), rng);
    if (res.winners.Prototype === 't01') fastWins++;
  }
  assert.ok(fastWins / N > 0.4, `t01 win rate ${fastWins / N}`);
});

test('deterministic for the same rng seed; input not mutated', () => {
  const inp = input(V24);
  const snapshot = JSON.stringify(inp);
  const a = simulateRound(inp, mulberry32(777));
  const b = simulateRound(input(V24), mulberry32(777));
  assert.deepEqual(a, b);
  assert.equal(JSON.stringify(inp), snapshot);
  // entrant order in input does not matter
  const c = simulateRound(input(V24, field().reverse()), mulberry32(777));
  assert.deepEqual(a, c);
  const d = simulateRound(input(V24), mulberry32(778));
  assert.notDeepEqual(a.compact, d.compact);
});

test('compact has the legacy-compatible keys and is JSON-safe', () => {
  const res = simulateRound(input(V6, field(), 3), mulberry32(5));
  for (const k of ['round', 'classOrders', 'classPoints', 'crews', 'dnf', 'overallWinner']) assert.ok(k in res.compact, k);
  assert.equal(res.compact.round, 3);
  assert.deepEqual(Object.keys(res.compact.classOrders), ['Prototype', 'GT']);
  assert.deepEqual(Object.keys(res.compact.classPoints), ['Prototype', 'GT']);
  assert.deepEqual(JSON.parse(JSON.stringify(res.compact)), res.compact);
  for (const v of Object.values(res.compact.dnf)) assert.ok(v === 'mech' || v === 'crash');
});

test('classified covers every crew member with expectedRank and status', () => {
  const ents = field();
  const res = simulateRound(input(V6, ents), mulberry32(9));
  for (const e of ents) for (const d of e.drivers) {
    const c = res.classified[d.personId];
    assert.ok(c, d.personId);
    assert.ok(c.expectedRank >= 1 && c.expectedRank <= 4);
    assert.ok(['FIN', 'DNF_MECH', 'DNF_CRASH'].includes(c.status));
  }
  assert.equal(res.classified.t01d1.expectedRank, 1);
  assert.equal(res.classified.t08d1.expectedRank, 4);
});

test('highlights: class wins every round, 24h win only at ≥24h, crew hero fires sometimes', () => {
  const rng = mulberry32(99);
  let hero = 0;
  let w24 = 0;
  for (let r = 0; r < 400; r++) {
    const ents = field();
    if (r % 5 === 0) ents[3].drivers.pop();
    const venue = r % 2 ? V24 : V6;
    const res = simulateRound(input(venue, ents), rng);
    const types = res.highlights.map((h) => h.type);
    const classWins = res.highlights.filter((h) => h.type === 'endurance_class_win');
    assert.equal(classWins.length, ['Prototype', 'GT'].filter((c) => res.winners[c]).length);
    for (const h of classWins) {
      assert.equal(h.data.teamId, res.winners[h.data.class]);
      assert.ok(h.importance >= 0 && h.importance <= 100);
      assert.deepEqual(h.entities.slice(1), res.compact.crews[h.data.teamId]);
    }
    if (venue.hours < 24) assert.ok(!types.includes('endurance_24h_win'));
    else if (res.compact.overallWinner) { assert.ok(types.includes('endurance_24h_win')); w24++; }
    for (const h of res.highlights.filter((x) => x.type === 'endurance_crew_hero')) {
      hero++;
      assert.ok(h.data.position <= 3);
      assert.ok(res.compact.crews[h.data.teamId].includes(h.data.personId));
    }
  }
  assert.ok(w24 > 150);
  assert.ok(hero > 10, `hero ${hero}`);
});
