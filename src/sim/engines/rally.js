// Rally engine (DESIGN.md §3.7 / §3.8). Stage-by-stage simulation with surface affinity,
// punctures, retirements and a power stage. Pure and deterministic: all randomness comes
// from the passed rng, except the stage lengths, which come from a venue-scoped stream
// (rngFor(universeSeed, dayIndex, 'rally:stages:<venue>')) so they are identical for every
// crew (and every tier racing the same venue on the same day).

import { POINTS } from '../config/universe.js';
import { gaussian, uniform, rngFor, compareIds } from '../rng.js';
import { rollDnf, awardTable, expectedRanks, sumPoints } from './common.js';

export const META = Object.freeze({
  discipline: 'rally',
  entrantKind: 'crew',
  sessions: Object.freeze(['overall', 'power']),
});

/** Tunables (§3.8). */
export const RALLY = Object.freeze({
  W: 0.8, CAR_W: 0.5, DRIVER_W: 0.4, CODRIVER_W: 0.1,
  SURFACE_BONUS: 6,
  DAY_SIGMA: 8,
  STAGE_MIN: 480, STAGE_MAX: 900,
  PACE_K: 0.0005, PACE_REF: 70,
  STAGE_SIGMA: 2.5,
  PUNCTURE_P: 0.01, PUNCTURE_MIN: 30, PUNCTURE_MAX: 120,
  RETIRE_CRASH_BASE: 0.004,   // × (1.5 − consistency/100)
  RETIRE_MECH_BASE: 0.002,    // × (1.6 − reliability/100)
  PUSH_SIGMA: 3,
  DEFAULT_STAGES: 18,
  DOMINATION_SHARE: 0.4,
  CODRIVER_FALLBACK_GAP: 10,  // no co-driver in the entrant ⇒ codriverEff = driver.eff − 10
});

const OVERALL_TABLE = POINTS.rally.rally;
const POWER_TABLE = POINTS.rally.powerStage;

function codriverEff(entrant) {
  if (entrant.codriver && typeof entrant.codriver.eff === 'number') return entrant.codriver.eff;
  return entrant.driver.eff - RALLY.CODRIVER_FALLBACK_GAP;
}

function surfaceBonus(entrant, venue) {
  return venue && venue.surface && entrant.driver && entrant.driver.affinity === venue.surface ? RALLY.SURFACE_BONUS : 0;
}

/** Noise-free rally-day performance P (rating points). */
export function expectedPerformance(entrant, venue /* , ctx */) {
  const base = RALLY.CAR_W * entrant.car + RALLY.DRIVER_W * entrant.driver.eff + RALLY.CODRIVER_W * codriverEff(entrant);
  return RALLY.W * base + surfaceBonus(entrant, venue);
}

/** Overall win + power-stage win. */
export function maxPointsPerRound(/* venue */) {
  return OVERALL_TABLE[0] + POWER_TABLE[0];
}

/** Stage lengths in seconds, identical for all crews of a venue on a given day. */
export function stageLengths(venue, { universeSeed = 0, dayIndex = 0 } = {}) {
  const n = Math.max(1, Math.floor((venue && venue.stages) || RALLY.DEFAULT_STAGES));
  const srng = rngFor(universeSeed, dayIndex, `rally:stages:${(venue && venue.name) || 'venue'}`);
  const out = [];
  for (let s = 0; s < n; s++) out.push(uniform(srng, RALLY.STAGE_MIN, RALLY.STAGE_MAX));
  return out;
}

const round1 = (x) => Math.round(x * 10) / 10;
const round3 = (x) => Math.round(x * 1000) / 1000;   // gaps keep ms precision so the order stays strict

/**
 * @param {import('../types.js').RoundInput} input
 * @param {import('../types.js').Rng} rng
 * @returns {import('../types.js').RoundResult}
 */
export function simulateRound(input, rng) {
  const venue = input.venue || {};
  const entrants = input.entrants.slice().sort((a, b) => compareIds(a.entrantId, b.entrantId));
  const ids = entrants.map((e) => e.entrantId);
  const byId = Object.fromEntries(entrants.map((e) => [e.entrantId, e]));
  const lengths = stageLengths(venue, { universeSeed: input.universeSeed ?? 0, dayIndex: input.dayIndex ?? 0 });
  const nStages = lengths.length;

  // 1. Rally-day performance (one gaussian per crew, id order).
  const P = {};
  for (const e of entrants) P[e.entrantId] = expectedPerformance(e, venue) + gaussian(rng, RALLY.DAY_SIGMA);

  // 2. Stages.
  const total = Object.fromEntries(ids.map((id) => [id, 0]));
  const running = new Set(ids);
  const dnfInfo = {};                       // id → { stage, kind }
  const punctures = {};                     // id → [{ stage, loss }]
  const stageWins = {};
  const leaderBefore = [];                  // leaderBefore[s] = overall leader before stage s+1 (null at start)
  let lastStageTimes = {};
  let currentLeader = null;

  for (let s = 0; s < nStages; s++) {
    leaderBefore.push(currentLeader);
    const L = lengths[s];
    const times = {};
    for (const id of ids) {
      if (!running.has(id)) continue;
      const e = byId[id];
      let t = L * (1 - RALLY.PACE_K * (P[id] - RALLY.PACE_REF)) + gaussian(rng, RALLY.STAGE_SIGMA);
      if (rng() < RALLY.PUNCTURE_P) {
        const loss = uniform(rng, RALLY.PUNCTURE_MIN, RALLY.PUNCTURE_MAX);
        t += loss;
        (punctures[id] ||= []).push({ stage: s + 1, loss: round1(loss) });
      }
      const dnf = rollDnf(rng, {
        base: RALLY.RETIRE_MECH_BASE, reliability: e.reliability,
        crashBase: RALLY.RETIRE_CRASH_BASE, consistency: e.driver.consistency,
      });
      if (dnf) {
        running.delete(id);
        dnfInfo[id] = { stage: s + 1, kind: dnf === 'DNF_CRASH' ? 'crash' : 'mech', status: dnf };
        continue;
      }
      times[id] = t;
      total[id] += t;
    }
    const stageIds = Object.keys(times).sort(compareIds);
    if (stageIds.length) {
      let best = stageIds[0];
      for (const id of stageIds) if (times[id] < times[best]) best = id;
      stageWins[best] = (stageWins[best] || 0) + 1;
      let lead = stageIds[0];
      for (const id of stageIds) if (total[id] < total[lead]) lead = id;
      currentLeader = lead;
    } else {
      currentLeader = null;
    }
    lastStageTimes = times;
  }

  // 3. Overall classification: finishers by total time, then retirements (furthest stage first, id).
  const finishers = ids.filter((id) => running.has(id))
    .sort((a, b) => (total[a] - total[b]) || compareIds(a, b));
  const retired = ids.filter((id) => !running.has(id))
    .sort((a, b) => (dnfInfo[b].stage - dnfInfo[a].stage) || compareIds(a, b));
  const overallOrder = finishers.concat(retired);
  const status = {};
  for (const id of ids) status[id] = running.has(id) ? 'FIN' : dnfInfo[id].status;
  const overallPoints = awardTable(overallOrder, status, OVERALL_TABLE);

  // 4. Power stage: last stage's time + push noise, crews still running only.
  const powerRows = finishers.slice().sort(compareIds)
    .map((id) => ({ id, t: lastStageTimes[id] + gaussian(rng, RALLY.PUSH_SIGMA) }));
  const powerStageOrder = powerRows.sort((a, b) => (a.t - b.t) || compareIds(a.id, b.id)).map((r) => r.id);
  const powerStatus = Object.fromEntries(powerStageOrder.map((id) => [id, 'FIN']));
  const powerStagePoints = awardTable(powerStageOrder, powerStatus, POWER_TABLE);

  // 5. Points to crews, drivers and co-drivers.
  const crewPoints = sumPoints(overallPoints, powerStagePoints);
  const personPoints = {};
  const teamPoints = {};
  const lineups = {};
  for (const e of entrants) {
    const pts = crewPoints[e.entrantId] || 0;
    personPoints[e.driver.personId] = (personPoints[e.driver.personId] || 0) + pts;
    if (e.codriver && e.codriver.personId) personPoints[e.codriver.personId] = (personPoints[e.codriver.personId] || 0) + pts;
    teamPoints[e.teamId] = (teamPoints[e.teamId] || 0) + pts;
    lineups[e.entrantId] = { driver: e.driver.personId, codriver: e.codriver ? e.codriver.personId ?? null : null };
  }

  // 6. Classification for form.
  const exp = expectedRanks(entrants, (e) => expectedPerformance(e, venue));
  const classified = {};
  for (const e of entrants) {
    const id = e.entrantId;
    const row = {
      rank: status[id] === 'FIN' ? finishers.indexOf(id) + 1 : null,
      expectedRank: exp[id], fieldSize: entrants.length, status: status[id],
    };
    classified[e.driver.personId] = row;
    if (e.codriver && e.codriver.personId) classified[e.codriver.personId] = { ...row };
  }

  const winners = {};
  if (finishers.length) { winners.main = finishers[0]; winners.overall = finishers[0]; }
  if (powerStageOrder.length) winners.power = powerStageOrder[0];

  const gaps = {};
  if (finishers.length) for (const id of finishers) gaps[id] = round3(total[id] - total[finishers[0]]);
  const dnf = {};
  for (const id of retired) dnf[id] = { stage: dnfInfo[id].stage, kind: dnfInfo[id].kind };
  const stageWinsSorted = sumPoints(stageWins);

  // 7. Highlights.
  const highlights = [];
  const base = { leagueId: input.leagueId, round: input.round, venue: venue.name, surface: venue.surface, stages: nStages };
  const ents = (id) => {
    const e = byId[id];
    const out = [e.driver.personId];
    if (e.codriver && e.codriver.personId) out.push(e.codriver.personId);
    out.push(e.teamId);
    return out;
  };
  if (winners.power) {
    const id = winners.power;
    highlights.push({
      type: 'rally_power_stage', importance: 35, entities: ents(id),
      data: { ...base, teamId: byId[id].teamId, personId: byId[id].driver.personId, codriverId: lineups[id].codriver,
        points: powerStagePoints[id] || 0, overallPos: finishers.indexOf(id) + 1, alsoWon: winners.main === id },
    });
  }
  for (const id of Object.keys(stageWinsSorted)) {
    const n = stageWinsSorted[id];
    if (n >= RALLY.DOMINATION_SHARE * nStages) {
      highlights.push({
        type: 'rally_stage_domination', importance: 50, entities: ents(id),
        data: { ...base, teamId: byId[id].teamId, personId: byId[id].driver.personId, stageWins: n,
          share: round1((100 * n) / nStages), won: winners.main === id, overallPos: status[id] === 'FIN' ? finishers.indexOf(id) + 1 : null },
      });
    }
  }
  for (const id of Object.keys(punctures).sort(compareIds)) {
    const pos = status[id] === 'FIN' ? finishers.indexOf(id) + 1 : null;
    const ledBefore = punctures[id].some((p) => leaderBefore[p.stage - 1] === id);
    const lostLead = ledBefore && winners.main !== id;
    const podium = pos !== null && pos <= 3;
    if (!podium && !lostLead) continue;
    const timeLost = round1(punctures[id].reduce((a, p) => a + p.loss, 0));
    highlights.push({
      type: 'rally_puncture', importance: lostLead ? 55 : 40, entities: ents(id),
      data: { ...base, teamId: byId[id].teamId, personId: byId[id].driver.personId, stage: punctures[id][0].stage,
        timeLost, finalPos: pos, lostLead, podium },
    });
  }

  const compact = {
    round: input.round,
    overallOrder,
    overallPoints,
    powerStageOrder,
    powerStagePoints,
    gaps,
    stageWins: stageWinsSorted,
    lineups,
    dnf,
  };

  return {
    sessions: [
      { id: 'overall', kind: 'overall', order: overallOrder, status, points: overallPoints },
      { id: 'power', kind: 'power', order: powerStageOrder, status: powerStatus, points: powerStagePoints },
    ],
    personPoints: sumPoints(personPoints),
    teamPoints: sumPoints(teamPoints),
    classified,
    winners,
    highlights,
    compact,
  };
}
