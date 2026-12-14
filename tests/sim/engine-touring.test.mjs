// T4 — Touring Car engine acceptance tests (DESIGN.md §3.8, §7 row T4).
import { test } from 'node:test';
import assert from 'node:assert/strict';

import * as touring from '../../src/sim/engines/touring.js';
import { POINTS } from '../../src/sim/config/universe.js';
import { mulberry32 } from '../../src/sim/rng.js';

const { simulateRound, expectedPerformance, maxPointsPerRound, META, reverseGrid, ballastForPosition } = touring;
const TABLE = POINTS.touring.race;
const TABLE_SUM = TABLE.reduce((a, b) => a + b, 0); // 131

/** 12 teams × 2 drivers, a realistic T1-like spread. Team index 0 is fastest. */
function makeField({ affinity = {} } = {}) {
  const ents = [];
  for (let t = 0; t < 12; t++) {
    for (let s = 0; s < 2; s++) {
      const id = `p${String(t * 2 + s + 1).padStart(5, '0')}`;
      ents.push({
        entrantId: id, personId: id, teamId: `t${String(t + 1).padStart(4, '0')}`,
        eff: 86 - t * 1.2 - s * 2, consistency: 65, car: 88 - t * 1.5, reliability: 85,
        ...(affinity[id] ? { affinity: affinity[id] } : {}),
      });
    }
  }
  return ents;
}

function makeInput(over = {}) {
  return {
    leagueId: 'touring-1', discipline: 'touring', tier: 1, season: 1, round: 5, dayIndex: 5,
    venue: { round: 5, dayIndex: 5, name: 'Test Ring', country: 'gb', weather: 'dry' },
    isFinalRound: false,
    standingsBefore: { drivers: [], teams: [] },
    entrants: makeField(),
    ...over,
  };
}

/** Standings with `leader` first, everyone scored (> 0 points). */
function standingsWithLeader(entrants, leader) {
  const ids = [leader, ...entrants.map((e) => e.personId).filter((x) => x !== leader)];
  return { drivers: ids.map((id, i) => ({ id, points: 240 - i * 10, wins: 0 })), teams: [] };
}

const sessionById = (res, id) => res.sessions.find((s) => s.id === id);
const sumVals = (m) => Object.values(m).reduce((a, b) => a + b, 0);

test('META and interface shape', () => {
  assert.equal(META.discipline, 'touring');
  assert.equal(META.entrantKind, 'driver');
  assert.deepEqual([...META.sessions], ['qualifying', 'race1', 'race2']);
  assert.equal(typeof simulateRound, 'function');
  assert.equal(typeof expectedPerformance, 'function');
  assert.equal(maxPointsPerRound({}), 1 + 2 * (20 + 1));
});

test('Race 2 grid: top 8 is exactly Race 1 top 8 reversed, then 9th+ in order, then DNFs', () => {
  const rng = mulberry32(101);
  let checked = 0;
  for (let k = 0; k < 2000; k++) {
    const res = simulateRound(makeInput(), rng);
    const { race1, race2 } = res.compact;
    const fin1 = race1.order.filter((id) => !race1.dnf[id]);
    const dnf1 = race1.order.filter((id) => race1.dnf[id]);
    assert.ok(fin1.length >= 8);
    assert.deepEqual(race2.grid.slice(0, 8), fin1.slice(0, 8).reverse());
    assert.deepEqual(race2.grid.slice(8), fin1.slice(8).concat(dnf1));
    assert.deepEqual(sessionById(res, 'race2').grid, race2.grid);
    assert.equal(race2.grid.length, 24);
    checked++;
  }
  assert.equal(checked, 2000);
  // Fewer than 8 finishers: all finishers reversed, DNFs at the back.
  assert.deepEqual(reverseGrid(['a', 'b', 'c', 'd'], { a: 'FIN', b: 'FIN', c: 'FIN', d: 'DNF_MECH' }), ['c', 'b', 'a', 'd']);
});

test('ballast follows 57 − 6·pos, is 0 in the final round and for unscored drivers', () => {
  for (let pos = 1; pos <= 12; pos++) assert.equal(ballastForPosition(pos), Math.max(0, 57 - 6 * pos));
  assert.equal(ballastForPosition(1), 51);
  assert.equal(ballastForPosition(9), 3);
  assert.equal(ballastForPosition(10), 0);

  const entrants = makeField();
  const standings = standingsWithLeader(entrants, 'p00007');
  const res = simulateRound(makeInput({ entrants, standingsBefore: standings }), mulberry32(7));
  standings.drivers.forEach((row, i) => {
    const expected = Math.max(0, 57 - 6 * (i + 1));
    assert.equal(res.compact.ballast[row.id] || 0, expected, `pos ${i + 1}`);
  });
  assert.equal(Object.keys(res.compact.ballast).length, 9);

  const fin = simulateRound(makeInput({ entrants, standingsBefore: standings, isFinalRound: true, round: 16 }), mulberry32(7));
  assert.deepEqual(fin.compact.ballast, {});

  const r1 = simulateRound(makeInput({ round: 1 }), mulberry32(7));
  assert.deepEqual(r1.compact.ballast, {});

  // Zero-point rows carry nothing even if listed.
  const zero = { drivers: entrants.map((e) => ({ id: e.personId, points: 0, wins: 0 })), teams: [] };
  assert.deepEqual(simulateRound(makeInput({ standingsBefore: zero }), mulberry32(7)).compact.ballast, {});
});

test('ballast leader mean finish worsens by 1–4 places versus no ballast', () => {
  for (const leader of ['p00001', 'p00005', 'p00011']) {
    const entrants = makeField();
    const standingsBefore = standingsWithLeader(entrants, leader);
    const mean = (isFinalRound, seed) => {
      const rng = mulberry32(seed);
      let s1 = 0, n1 = 0, s2 = 0, n2 = 0;
      for (let k = 0; k < 3000; k++) {
        const { compact } = simulateRound(makeInput({ entrants, standingsBefore, isFinalRound }), rng);
        if (!compact.race1.dnf[leader]) { s1 += compact.race1.order.indexOf(leader) + 1; n1++; }
        if (!compact.race2.dnf[leader]) { s2 += compact.race2.order.indexOf(leader) + 1; n2++; }
      }
      return { r1: s1 / n1, r2: s2 / n2 };
    };
    const withB = mean(false, 11);
    const without = mean(true, 11);
    const d1 = withB.r1 - without.r1;
    const d2 = withB.r2 - without.r2;
    assert.ok(d1 >= 1 && d1 <= 4, `${leader} race1 Δ=${d1.toFixed(2)}`);
    assert.ok(d2 >= 1 && d2 <= 4, `${leader} race2 Δ=${d2.toFixed(2)}`);
  }
});

test('pole earns exactly +1 and polePerson is the Race 1 pole sitter', () => {
  const rng = mulberry32(55);
  for (let k = 0; k < 300; k++) {
    const res = simulateRound(makeInput(), rng);
    const q = sessionById(res, 'qualifying');
    const r1 = sessionById(res, 'race1');
    assert.deepEqual(q.points, { [q.order[0]]: 1 });
    assert.equal(res.compact.polePerson, q.order[0]);
    assert.deepEqual(r1.grid, q.order);
    assert.deepEqual(res.compact.race1.grid, q.order);
    assert.equal(res.winners.qualifying, q.order[0]);
  }
});

test('points per race ≤ 131 + FL (+1 pole in Race 1); totals reconcile', () => {
  const rng = mulberry32(2024);
  const entrants = makeField();
  let dnfs = 0, starts = 0;
  for (let k = 0; k < 2000; k++) {
    const standingsBefore = k % 2 ? standingsWithLeader(entrants, entrants[k % 24].personId) : { drivers: [], teams: [] };
    const res = simulateRound(makeInput({ entrants, standingsBefore, isFinalRound: k % 16 === 15 }), rng);
    const q = sessionById(res, 'qualifying');
    for (const sid of ['race1', 'race2']) {
      const s = sessionById(res, sid);
      const c = res.compact[sid];
      const finishers = s.order.filter((id) => s.status[id] === 'FIN');
      const expected = TABLE.slice(0, finishers.length).reduce((a, b) => a + b, 0) + (finishers.length ? 1 : 0);
      const total = sumVals(s.points);
      assert.equal(total, expected);
      assert.ok(total <= TABLE_SUM + 1);
      if (sid === 'race1') assert.ok(total + sumVals(q.points) <= TABLE_SUM + 2);
      // FL only within the top-10 finishers, and only to a classified finisher.
      assert.ok(finishers.slice(0, 10).includes(c.fastestLap), 'FL in top 10');
      assert.deepEqual(c.points, s.points);
      // Non-finishers never score; finishers' order precedes DNFs.
      for (const id of s.order) if (s.status[id] !== 'FIN') { assert.equal(s.points[id], undefined); dnfs++; }
      assert.deepEqual(s.order.slice(0, finishers.length), finishers);
      assert.equal(Object.keys(c.dnf).length, s.order.length - finishers.length);
      starts += s.order.length;
    }
    const all = sumVals(q.points) + sumVals(sessionById(res, 'race1').points) + sumVals(sessionById(res, 'race2').points);
    assert.equal(sumVals(res.personPoints), all);
    assert.equal(sumVals(res.teamPoints), all);
    assert.equal(Object.keys(res.personPoints).length, 24);
    assert.equal(Object.keys(res.teamPoints).length, 12);
    for (const v of Object.values(res.personPoints)) assert.ok(v <= maxPointsPerRound(res.compact));
    // Team points = sum of its two drivers.
    for (const e of entrants) assert.ok(res.teamPoints[e.teamId] >= res.personPoints[e.personId]);
  }
  const rate = dnfs / starts;
  assert.ok(rate >= 0.03 && rate <= 0.08, `DNF rate ${rate}`);
});

test('weather affinity: a wet specialist does better at wet venues than dry ones', () => {
  const spec = 'p00009';
  const entrants = makeField({ affinity: { [spec]: 'wet' } });
  const winsAndMean = (weather) => {
    const rng = mulberry32(303);
    let pos = 0, n = 0;
    for (let k = 0; k < 3000; k++) {
      const { compact } = simulateRound(makeInput({ entrants, venue: { name: 'V', country: 'gb', weather } }), rng);
      if (!compact.race1.dnf[spec]) { pos += compact.race1.order.indexOf(spec) + 1; n++; }
    }
    return pos / n;
  };
  const wet = winsAndMean('wet');
  const dry = winsAndMean('dry');
  assert.ok(dry - wet >= 0.8, `wet ${wet.toFixed(2)} vs dry ${dry.toFixed(2)}`);
  const e = entrants.find((x) => x.personId === spec);
  assert.equal(expectedPerformance(e, { weather: 'wet' }) - expectedPerformance(e, { weather: 'dry' }), 2);
  assert.ok(Math.abs(expectedPerformance(e, { weather: 'dry' }, { kg: 51 }) - (expectedPerformance(e, { weather: 'dry' }) - 3.57)) < 1e-9);
});

test('a 16-round season: multi-race rounds, standings-fed ballast, highlights fire', () => {
  const entrants = makeField();
  const rng = mulberry32(9);
  const seen = new Set();
  const pts = Object.fromEntries(entrants.map((e) => [e.personId, 0]));
  for (let season = 0; season < 20; season++) {
    for (const id of Object.keys(pts)) pts[id] = 0;
    for (let round = 1; round <= 16; round++) {
      const drivers = Object.entries(pts).map(([id, points]) => ({ id, points, wins: 0 }))
        .sort((a, b) => b.points - a.points || (a.id < b.id ? -1 : 1));
      const res = simulateRound(makeInput({ entrants, round, isFinalRound: round === 16, standingsBefore: { drivers, teams: [] } }), rng);
      assert.equal(res.sessions.length, 3);
      if (round === 1 || round === 16) assert.deepEqual(res.compact.ballast, {});
      else assert.equal(res.compact.ballast[drivers[0].id], 51);
      for (const [pid, p] of Object.entries(res.personPoints)) pts[pid] += p;
      for (const h of res.highlights) {
        seen.add(h.type);
        assert.ok(Array.isArray(h.entities) && h.entities.length === 2);
        assert.equal(typeof h.importance, 'number');
        if (h.type === 'touring_reverse_grid_win') {
          assert.ok(h.data.grid >= 6);
          assert.equal(res.compact.race2.order[0], h.data.personId);
          assert.equal(res.compact.race2.grid.indexOf(h.data.personId) + 1, h.data.grid);
        }
        if (h.type === 'touring_double') {
          assert.equal(res.compact.race1.order[0], h.data.personId);
          assert.equal(res.compact.race2.order[0], h.data.personId);
        }
        if (h.type === 'touring_ballast_leader_win') {
          assert.equal(h.data.personId, drivers[0].id);
          assert.equal(h.data.kg, 51);
        }
      }
    }
  }
  for (const t of ['pole_position', 'touring_reverse_grid_win', 'touring_ballast_leader_win', 'touring_double']) {
    assert.ok(seen.has(t), `highlight ${t} never fired`);
  }
});

test('classified (Race 1 for form) and winners are consistent', () => {
  const res = simulateRound(makeInput(), mulberry32(4));
  const r1 = res.compact.race1;
  assert.equal(Object.keys(res.classified).length, 24);
  for (const [pid, c] of Object.entries(res.classified)) {
    assert.equal(c.fieldSize, 24);
    assert.ok(c.expectedRank >= 1 && c.expectedRank <= 24);
    if (r1.dnf[pid]) { assert.equal(c.rank, null); assert.notEqual(c.status, 'FIN'); }
    else { assert.equal(c.rank, r1.order.indexOf(pid) + 1); assert.equal(c.status, 'FIN'); }
  }
  assert.equal(res.winners.main, r1.order[0]);
  assert.equal(res.winners.race1, r1.order[0]);
  assert.equal(res.winners.race2, res.compact.race2.order[0]);
  // Fastest field entrant has expectedRank 1.
  assert.equal(res.classified.p00001.expectedRank, 1);
});

test('deterministic, pure (input untouched), compact has the documented keys', () => {
  const input = makeInput({ standingsBefore: standingsWithLeader(makeField(), 'p00003') });
  const snapshot = JSON.stringify(input);
  const a = simulateRound(input, mulberry32(77));
  const b = simulateRound(input, mulberry32(77));
  const c = simulateRound(input, mulberry32(78));
  assert.deepEqual(a, b);
  assert.notDeepEqual(a.compact, c.compact);
  assert.equal(JSON.stringify(input), snapshot);
  // Entrant order in the input does not matter.
  const shuffled = { ...input, entrants: input.entrants.slice().reverse() };
  assert.deepEqual(simulateRound(shuffled, mulberry32(77)), a);

  assert.deepEqual(Object.keys(a.compact).sort(), ['ballast', 'polePerson', 'race1', 'race2', 'round']);
  for (const r of ['race1', 'race2']) {
    assert.deepEqual(Object.keys(a.compact[r]).sort(), ['dnf', 'fastestLap', 'grid', 'order', 'points']);
  }
  assert.deepEqual(Object.keys(a).sort(), ['classified', 'compact', 'highlights', 'personPoints', 'sessions', 'teamPoints', 'winners']);
  // Compact round is JSON-safe.
  assert.deepEqual(JSON.parse(JSON.stringify(a.compact)), a.compact);
});
