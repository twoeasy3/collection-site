import test from 'node:test';
import assert from 'node:assert/strict';

import * as gp from '../../src/sim/engines/gp.js';
import { POINTS } from '../../src/sim/config/universe.js';
import { mulberry32, rngFor } from '../../src/sim/rng.js';

const RACE_TABLE = POINTS.gp.race;
const SPRINT_TABLE = POINTS.gp.sprint;
const sum = (a) => a.reduce((x, y) => x + y, 0);

// Seeded field modelled on the static Solaris T1 grid: 10 teams × 2 drivers.
const PACES = [92, 90, 89, 87, 80, 78, 75, 73, 70, 65];
const SKILLS = [95, 86, 93, 84, 90, 85, 88, 82, 81, 77, 80, 76, 79, 74, 76, 73, 72, 70, 71, 68];
const RELIABILITY = [91, 89, 90, 87, 86, 88, 84, 85, 83, 86];
const AFFS = ['street', 'high-speed', 'technical'];

function seededField() {
  const entrants = [];
  for (let t = 0; t < 10; t++) {
    for (let s = 0; s < 2; s++) {
      const i = t * 2 + s;
      const pid = `p${String(i + 1).padStart(5, '0')}`;
      entrants.push({
        entrantId: pid, personId: pid, teamId: `t${String(t + 1).padStart(4, '0')}`,
        eff: SKILLS[i], consistency: Math.round(60 + 0.5 * (SKILLS[i] - 70)), affinity: AFFS[i % 3],
        car: PACES[t], reliability: RELIABILITY[t],
      });
    }
  }
  return entrants;
}

function makeInput(entrants, venue, round = 1) {
  return {
    leagueId: 'gp-1', discipline: 'gp', tier: 1, season: 1, round, venue, dayIndex: round,
    isFinalRound: false, standingsBefore: { drivers: [], teams: [] }, entrants,
  };
}

const VENUE_RACE = { round: 1, dayIndex: 1, name: 'Bahrain Grand Prix', country: 'bh', circuit: 'Ras Sakhir Circuit', laps: 57, sprint: false, type: 'high-speed' };
const VENUE_SPRINT = { round: 2, dayIndex: 2, name: 'Saudi Arabian Grand Prix', country: 'sa', circuit: 'Al-Balad Street Circuit', laps: 50, sprint: true, type: 'street' };

function deepFreeze(o) {
  if (o && typeof o === 'object' && !Object.isFrozen(o)) {
    Object.freeze(o);
    for (const v of Object.values(o)) deepFreeze(v);
  }
  return o;
}

test('META and interface', () => {
  assert.equal(gp.META.discipline, 'gp');
  assert.equal(gp.META.entrantKind, 'driver');
  assert.deepEqual([...gp.META.sessions], ['quali', 'sprint?', 'race']);
  assert.equal(typeof gp.expectedPerformance, 'function');
  assert.equal(typeof gp.simulateRound, 'function');
  assert.equal(gp.maxPointsPerRound(VENUE_RACE), 26);
  assert.equal(gp.maxPointsPerRound(VENUE_SPRINT), 34);
});

test('expectedPerformance: 0.55*car + 0.45*eff + affinity bonus', () => {
  const e = { entrantId: 'x', personId: 'x', teamId: 't', eff: 80, consistency: 60, affinity: 'street', car: 90, reliability: 85 };
  assert.ok(Math.abs(gp.expectedPerformance(e, VENUE_RACE) - (0.55 * 90 + 0.45 * 80)) < 1e-9);
  assert.ok(Math.abs(gp.expectedPerformance(e, VENUE_SPRINT) - (0.55 * 90 + 0.45 * 80 + 2)) < 1e-9);
});

test('2,000 rounds: points sums, fastest lap, DNF rate, result shape', () => {
  const field = deepFreeze(seededField());
  const rng = mulberry32(20261214);
  let raceStarts = 0, raceDnfs = 0, sprintStarts = 0, sprintDnfs = 0, crashes = 0, mechs = 0;
  let flCount = 0;
  for (let r = 0; r < 2000; r++) {
    const venue = r % 3 === 0 ? VENUE_SPRINT : VENUE_RACE;
    const input = deepFreeze(makeInput(field, venue, (r % 16) + 1));
    const res = gp.simulateRound(input, rng);
    const race = res.sessions.find((s) => s.id === 'race');
    const quali = res.sessions.find((s) => s.id === 'quali');
    assert.ok(race && quali);
    assert.equal(race.order.length, 20);
    assert.equal(new Set(race.order).size, 20);
    assert.deepEqual([...race.order].sort(), field.map((e) => e.entrantId).sort());
    assert.deepEqual(quali.order, res.compact.gridOrder);

    // classified finishers precede all DNFs
    const firstDnf = race.order.findIndex((id) => race.status[id] !== 'FIN');
    if (firstDnf >= 0) assert.ok(race.order.slice(firstDnf).every((id) => race.status[id] !== 'FIN'));

    // race points = table over classified finishers (+ FL); ≤ 101 + 1
    const nFin = race.order.filter((id) => race.status[id] === 'FIN').length;
    const expRace = sum(RACE_TABLE.slice(0, Math.min(nFin, RACE_TABLE.length))) + (nFin > 0 ? POINTS.gp.fastestLap : 0);
    const raceSum = sum(Object.values(race.points));
    assert.equal(raceSum, expRace);
    assert.ok(raceSum <= 101 + 1);
    for (const id of Object.keys(race.points)) assert.equal(race.status[id], 'FIN');

    // fastest lap only within the top-10 classified finishers
    const fl = res.compact.fastestLapDriver;
    if (nFin > 0) {
      flCount++;
      const idx = race.order.indexOf(fl);
      assert.ok(idx >= 0 && idx < 10, `FL at P${idx + 1}`);
      assert.equal(race.status[fl], 'FIN');
    } else {
      assert.equal(fl, null);
    }

    let sprintSum = 0;
    if (venue.sprint) {
      const sp = res.sessions.find((s) => s.id === 'sprint');
      assert.ok(sp);
      const nFinS = sp.order.filter((id) => sp.status[id] === 'FIN').length;
      sprintSum = sum(Object.values(sp.points));
      assert.equal(sprintSum, sum(SPRINT_TABLE.slice(0, Math.min(nFinS, SPRINT_TABLE.length))));
      assert.ok(sprintSum <= 36);
      assert.deepEqual(sp.points, res.compact.sprintPoints);
      for (const id of sp.order) { sprintStarts++; if (sp.status[id] !== 'FIN') sprintDnfs++; }
    } else {
      assert.equal(res.sessions.find((s) => s.id === 'sprint'), undefined);
      assert.equal(res.compact.sprintOrder, undefined);
    }

    // person/team points equal session totals
    assert.equal(sum(Object.values(res.personPoints)), raceSum + sprintSum);
    assert.equal(sum(Object.values(res.teamPoints)), raceSum + sprintSum);
    assert.equal(Object.keys(res.personPoints).length, 20);
    assert.equal(Object.keys(res.teamPoints).length, 10);

    // classified covers everyone
    assert.equal(Object.keys(res.classified).length, 20);
    for (const [pid, c] of Object.entries(res.classified)) {
      assert.equal(c.fieldSize, 20);
      assert.ok(c.expectedRank >= 1 && c.expectedRank <= 20);
      assert.equal(c.status, race.status[pid]);
      assert.equal(c.rank === null, c.status !== 'FIN');
    }

    for (const id of race.order) {
      raceStarts++;
      if (race.status[id] === 'DNF_MECH') { raceDnfs++; mechs++; }
      if (race.status[id] === 'DNF_CRASH') { raceDnfs++; crashes++; }
    }
    // compact.dnf mirrors statuses
    for (const [pid, kind] of Object.entries(res.compact.dnf)) {
      assert.equal(race.status[pid], kind === 'mech' ? 'DNF_MECH' : 'DNF_CRASH');
    }
    assert.equal(Object.keys(res.compact.dnf).length, 20 - nFin);
  }
  const raceRate = raceDnfs / raceStarts;
  assert.ok(raceRate >= 0.04 && raceRate <= 0.09, `race DNF rate ${(raceRate * 100).toFixed(2)}%`);
  const sprintRate = sprintDnfs / sprintStarts;
  assert.ok(sprintRate > raceRate * 0.3 && sprintRate < raceRate * 0.7, `sprint DNF rate ${(sprintRate * 100).toFixed(2)}% (halved)`);
  assert.ok(mechs > 0 && crashes > 0);
  assert.ok(flCount > 1900);
});

test('car 92 vs 65 at equal skill: faster car wins ≥ 85% of head-to-heads', () => {
  const mk = (id, team, car) => ({ entrantId: id, personId: id, teamId: team, eff: 80, consistency: 65, affinity: 'technical', car, reliability: 86 });
  const filler = seededField().slice(4).map((e) => ({ ...e, car: 78, eff: 80 }));
  const field = [mk('pfast', 'tfast', 92), mk('pslow', 'tslow', 65), ...filler];
  const rng = mulberry32(777);
  let fastAhead = 0;
  const N = 2000;
  for (let r = 0; r < N; r++) {
    const res = gp.simulateRound(makeInput(field, VENUE_RACE), rng);
    const order = res.compact.raceOrder;
    if (order.indexOf('pfast') < order.indexOf('pslow')) fastAhead++;
  }
  assert.ok(fastAhead / N >= 0.85, `faster car ahead ${((fastAhead / N) * 100).toFixed(1)}%`);
});

test('deterministic for the same rng; different seeds differ; input not mutated', () => {
  const field = seededField();
  const input = makeInput(field, VENUE_SPRINT, 2);
  const snapshot = JSON.parse(JSON.stringify(input));
  const a = gp.simulateRound(input, rngFor(1, 2, 'race:gp-1'));
  const b = gp.simulateRound(input, rngFor(1, 2, 'race:gp-1'));
  assert.deepEqual(a, b);
  assert.deepEqual(input, snapshot);
  // entrant order in the input does not matter
  const c = gp.simulateRound({ ...input, entrants: [...field].reverse() }, rngFor(1, 2, 'race:gp-1'));
  assert.deepEqual(a, c);
  let differs = false;
  for (let s = 2; s < 6 && !differs; s++) {
    const d = gp.simulateRound(input, rngFor(s, 2, 'race:gp-1'));
    differs = JSON.stringify(d.compact) !== JSON.stringify(a.compact);
  }
  assert.ok(differs);
});

test('compact has the legacy keys (raceOrder, racePoints, fastestLapDriver, sprintOrder, sprintPoints)', () => {
  const field = seededField();
  field[3] = { ...field[3], seat: 'standin' };
  field[7] = { ...field[7], sub: true };
  const sprintRes = gp.simulateRound(makeInput(field, VENUE_SPRINT, 2), mulberry32(5));
  const c = sprintRes.compact;
  for (const k of ['round', 'gridOrder', 'sprintOrder', 'sprintPoints', 'raceOrder', 'racePoints', 'fastestLapDriver', 'dnf', 'subs']) {
    assert.ok(k in c, `missing ${k}`);
  }
  assert.equal(c.round, 2);
  assert.ok(Array.isArray(c.raceOrder) && c.raceOrder.length === 20);
  assert.ok(Array.isArray(c.sprintOrder) && c.sprintOrder.length === 20);
  assert.deepEqual(c.subs.sort(), [field[3].personId, field[7].personId].sort());
  // racePoints includes the FL point (static data.js convention) and equals the race session points
  const race = sprintRes.sessions.find((s) => s.id === 'race');
  assert.deepEqual(c.racePoints, race.points);
  const flPts = c.racePoints[c.fastestLapDriver];
  const flPos = c.raceOrder.indexOf(c.fastestLapDriver);
  assert.equal(flPts, RACE_TABLE[c.raceOrder.slice(0, flPos).filter((id) => race.status[id] === 'FIN').length] + 1);
  // JSON-safe
  assert.deepEqual(JSON.parse(JSON.stringify(c)), c);

  const raceRes = gp.simulateRound(makeInput(seededField(), VENUE_RACE, 1), mulberry32(5));
  assert.ok(!('sprintOrder' in raceRes.compact));
  assert.ok(!('sprintPoints' in raceRes.compact));
  assert.deepEqual(raceRes.compact.subs, []);
});

test('winners and highlights', () => {
  const field = seededField();
  const seen = new Set();
  const rng = mulberry32(99);
  for (let r = 0; r < 600; r++) {
    const venue = r % 2 ? VENUE_SPRINT : VENUE_RACE;
    const res = gp.simulateRound(makeInput(field, venue, 1), rng);
    const race = res.sessions.find((s) => s.id === 'race');
    assert.equal(res.winners.main, race.order[0]);
    assert.equal(res.winners.race, race.order[0]);
    assert.equal(res.winners.quali, res.compact.gridOrder[0]);
    if (venue.sprint) assert.equal(res.winners.sprint, res.compact.sprintOrder[0]);
    const byType = Object.groupBy ? Object.groupBy(res.highlights, (h) => h.type) : null;
    for (const h of res.highlights) {
      seen.add(h.type);
      assert.ok(typeof h.importance === 'number' && h.importance > 0);
      assert.ok(Array.isArray(h.entities) && h.entities.length >= 2);
      assert.equal(typeof h.data, 'object');
      if (h.type === 'pole_position') assert.equal(h.data.personId, res.compact.gridOrder[0]);
      if (h.type === 'comeback_win') assert.ok(res.compact.gridOrder.indexOf(h.data.personId) + 1 >= 8);
      if (h.type === 'team_one_two') {
        const [a, b] = race.order;
        assert.equal(field.find((e) => e.entrantId === a).teamId, field.find((e) => e.entrantId === b).teamId);
      }
      if (h.type === 'gp_sprint_double') assert.equal(res.winners.sprint, res.winners.race);
    }
    if (byType) assert.equal((byType.pole_position || []).length, 1);
  }
  for (const t of ['pole_position', 'team_one_two', 'comeback_win', 'gp_sprint_win', 'gp_sprint_double']) {
    assert.ok(seen.has(t), `highlight ${t} never fired`);
  }
});

test('small fields and all-DNF edge cases do not break', () => {
  const field = seededField().slice(0, 3).map((e) => ({ ...e, reliability: -5000 })); // certain mech DNF
  const res = gp.simulateRound(makeInput(field, VENUE_SPRINT, 3), mulberry32(1));
  assert.equal(res.compact.fastestLapDriver, null);
  assert.equal(res.winners.main, undefined);
  assert.deepEqual(res.compact.racePoints, {});
  assert.equal(Object.keys(res.compact.dnf).length, 3);
  assert.ok(Object.values(res.personPoints).every((p) => p === 0));
});
