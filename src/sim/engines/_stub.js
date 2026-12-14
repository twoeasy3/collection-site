// Placeholder engines that satisfy the §3.7 interface for every discipline, for builders
// whose real dependency (T1–T5) has not landed yet. NOT used in production.
//
//   import { makeStubEngine, STUB_ENGINES } from './engines/_stub.js';
//   const engine = STUB_ENGINES.rally;   // { META, expectedPerformance, simulateRound, maxPointsPerRound }
//
// Model: perf = 0.5*car + 0.5*mean(eff) + N(0, 6); one 'race' session; DNFs via rollDnf;
// points = the discipline's main table (POINTS.gp.race / endurance.race per class / rally.rally /
// touring.race / drift.final). Every person of an entrant receives the entrant's points.
// `compact` is a generic { round, stub: true, order, points, dnf } — real engines define their own.

import { POINTS, ENTRANT_KIND, ENDURANCE_CLASSES } from '../config/universe.js';
import { gaussian } from '../rng.js';
import { rankByPerf, rollDnf, awardTable, expectedRanks, sumPoints, entrantPersonIds } from './common.js';

const MAIN_TABLE = {
  gp: POINTS.gp.race,
  endurance: POINTS.endurance.race,
  rally: POINTS.rally.rally,
  touring: POINTS.touring.race,
  drift: POINTS.drift.final,
};

function meanEff(entrant) {
  if (typeof entrant.eff === 'number') return entrant.eff;
  if (Array.isArray(entrant.drivers)) {
    const ds = entrant.drivers;
    return ds.length ? ds.reduce((a, d) => a + d.eff, 0) / ds.length : 0;
  }
  if (entrant.driver) return entrant.driver.eff;
  return 0;
}

function meanConsistency(entrant) {
  if (typeof entrant.consistency === 'number') return entrant.consistency;
  if (Array.isArray(entrant.drivers) && entrant.drivers.length) {
    return entrant.drivers.reduce((a, d) => a + d.consistency, 0) / entrant.drivers.length;
  }
  if (entrant.driver) return entrant.driver.consistency;
  return 60;
}

/** @param {import('../types.js').Discipline} discipline @returns {import('../types.js').Engine} */
export function makeStubEngine(discipline) {
  const table = MAIN_TABLE[discipline];
  if (!table) throw new Error(`makeStubEngine: unknown discipline ${discipline}`);
  const META = Object.freeze({ discipline, entrantKind: ENTRANT_KIND[discipline], sessions: Object.freeze(['race']), stub: true });

  function expectedPerformance(entrant /* , venue, ctx */) {
    return 0.5 * entrant.car + 0.5 * meanEff(entrant);
  }

  function maxPointsPerRound(/* venue */) {
    return table[0];
  }

  function simulateRound(input, rng) {
    const entrants = input.entrants.slice().sort((a, b) => (a.entrantId < b.entrantId ? -1 : a.entrantId > b.entrantId ? 1 : 0));
    const groups = discipline === 'endurance'
      ? ENDURANCE_CLASSES.map((cls) => entrants.filter((e) => e.class === cls))
      : [entrants];

    const status = {};
    const perfRows = [];
    for (const e of entrants) {
      const perf = expectedPerformance(e, input.venue) + gaussian(rng, 6);
      const dnf = rollDnf(rng, { base: 0.03, crashBase: 0.015, reliability: e.reliability, consistency: meanConsistency(e) });
      status[e.entrantId] = dnf || 'FIN';
      perfRows.push({ id: e.entrantId, perf });
    }
    const perfById = Object.fromEntries(perfRows.map((r) => [r.id, r.perf]));

    let order = [];
    const entrantPoints = {};
    const classified = {};
    const winners = {};
    for (const group of groups) {
      if (!group.length) continue;
      const rows = group.map((e) => ({ id: e.entrantId, perf: perfById[e.entrantId] }));
      const ranked = rankByPerf(rows);
      const groupOrder = ranked.filter((id) => status[id] === 'FIN').concat(ranked.filter((id) => status[id] !== 'FIN'));
      order = order.concat(groupOrder);
      Object.assign(entrantPoints, awardTable(groupOrder, status, table));
      const exp = expectedRanks(group, (e) => expectedPerformance(e, input.venue));
      for (const e of group) {
        const pos = groupOrder.indexOf(e.entrantId);
        const st = status[e.entrantId];
        for (const pid of entrantPersonIds(e)) {
          classified[pid] = { rank: st === 'FIN' ? pos + 1 : null, expectedRank: exp[e.entrantId], fieldSize: group.length, status: st };
        }
      }
      if (!winners.main && status[groupOrder[0]] === 'FIN') winners.main = groupOrder[0];
    }
    if (winners.main) winners.race = winners.main;

    const personPoints = {};
    const teamPoints = {};
    for (const e of entrants) {
      const pts = entrantPoints[e.entrantId] || 0;
      for (const pid of entrantPersonIds(e)) personPoints[pid] = pts;
      teamPoints[e.teamId] = (teamPoints[e.teamId] || 0) + pts;
    }

    const dnf = {};
    for (const id of order) if (status[id] !== 'FIN') dnf[id] = status[id] === 'DNF_CRASH' ? 'crash' : 'mech';

    return {
      sessions: [{ id: 'race', kind: 'race', order, status, points: entrantPoints }],
      personPoints: sumPoints(personPoints),
      teamPoints: sumPoints(teamPoints),
      classified,
      winners,
      highlights: [],
      compact: { round: input.round, stub: true, order, points: entrantPoints, dnf },
    };
  }

  return Object.freeze({ META, expectedPerformance, simulateRound, maxPointsPerRound });
}

/** { gp, endurance, rally, touring, drift } stub engines, same shape as engines/index.js ENGINES. */
export const STUB_ENGINES = Object.freeze({
  gp: makeStubEngine('gp'),
  endurance: makeStubEngine('endurance'),
  rally: makeStubEngine('rally'),
  touring: makeStubEngine('touring'),
  drift: makeStubEngine('drift'),
});
