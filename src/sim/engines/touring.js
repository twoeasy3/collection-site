// Touring Car engine (DESIGN.md §3.7 / §3.8, task T4).
// Short sprints: qualifying (pole +1) → Race 1 → reverse-grid Race 2, with success ballast.
// Pure and deterministic: every random draw comes from the passed `rng`, in a fixed order
// (entrants are processed in entrantId order). Never reads anything outside `input`.

import { POINTS } from '../config/universe.js';
import { gaussian, shuffle, weightedPick, compareIds } from '../rng.js';
import { rankByPerf, rollDnf, awardTable, expectedRanks, sumPoints } from './common.js';

export const META = Object.freeze({
  discipline: 'touring',
  entrantKind: 'driver',
  sessions: Object.freeze(['qualifying', 'race1', 'race2']),
});

/** Tunables (rating-point scale). Exported for tests / balance tooling. */
export const TOURING = Object.freeze({
  CAR_W: 0.45,
  EFF_W: 0.55,
  KG_W: 0.07,               // rating points lost per kg of ballast
  GRID_W: 0.35,             // rating points lost per grid slot behind pole
  AFFINITY: 2,              // wet/dry specialist at a matching venue
  SIGMA_QUALI: 4,
  SIGMA_RACE: 6,
  BALLAST_BASE: 57,         // kg = max(0, 57 − 6·pos)
  BALLAST_STEP: 6,
  CONTACT_BASE: 0.04,       // crash p = 0.04·(1.5 − consistency/100)
  MECH_BASE: 0.02,          // mech  p = 0.02·(1.6 − reliability/100)
  FL_POOL: 10,              // fastest lap: weighted pick (11 − i) over the top-10 finishers
});

const PTS = POINTS.touring;

/** Success ballast for a championship position (1-based). */
export function ballastForPosition(pos) {
  if (!Number.isFinite(pos) || pos < 1) return 0;
  return Math.max(0, TOURING.BALLAST_BASE - TOURING.BALLAST_STEP * pos);
}

/**
 * Ballast per entrant for this round: { personId: kg } (only kg > 0 listed).
 * Position = index in the sorted `standingsBefore.drivers` (1-based). No ballast in the final
 * round, and none for a driver who has not scored yet (round 1 / empty standings).
 */
export function computeBallast(input) {
  const out = {};
  if (input.isFinalRound) return out;
  const rows = (input.standingsBefore && input.standingsBefore.drivers) || [];
  const present = new Set(input.entrants.map((e) => e.personId));
  rows.forEach((row, i) => {
    if (!present.has(row.id) || !(row.points > 0)) return;
    const kg = ballastForPosition(i + 1);
    if (kg > 0) out[row.id] = kg;
  });
  return out;
}

function affinityBonus(entrant, venue) {
  return entrant.affinity && venue && venue.weather && entrant.affinity === venue.weather ? TOURING.AFFINITY : 0;
}

/** Noise-free pace (no grid term). ctx.kg = ballast carried (default 0). */
export function expectedPerformance(entrant, venue, ctx) {
  const kg = (ctx && ctx.kg) || 0;
  return TOURING.CAR_W * entrant.car + TOURING.EFF_W * entrant.eff - TOURING.KG_W * kg + affinityBonus(entrant, venue);
}

/** Most points one driver can take in a round: pole + 2 × (win + fastest lap). */
export function maxPointsPerRound(/* venue */) {
  return PTS.pole + 2 * (PTS.race[0] + PTS.fastestLap);
}

/**
 * One race. Returns { order, status, points, fastestLap, dnf }.
 * Draws: per entrant in `grid` order → gaussian (2) + DNF roll (1); then DNF shuffle; then FL pick.
 */
function runRace(grid, byId, base, rng) {
  const status = {};
  const rows = [];
  grid.forEach((id, i) => {
    const e = byId[id];
    const perf = base[id] - TOURING.GRID_W * i + gaussian(rng, TOURING.SIGMA_RACE);
    const dnf = rollDnf(rng, { base: TOURING.MECH_BASE, crashBase: TOURING.CONTACT_BASE, reliability: e.reliability, consistency: e.consistency });
    status[id] = dnf || 'FIN';
    rows.push({ id, perf });
  });
  const ranked = rankByPerf(rows);
  const finishers = ranked.filter((id) => status[id] === 'FIN');
  // Retirements after all finishers, in random lap-of-retirement order.
  const retired = shuffle(rng, grid.filter((id) => status[id] !== 'FIN'));
  const order = finishers.concat(retired);
  const points = awardTable(order, status, PTS.race);
  let fastestLap = null;
  const flPool = finishers.slice(0, TOURING.FL_POOL);
  if (flPool.length) {
    fastestLap = weightedPick(rng, flPool, (_id, i) => TOURING.FL_POOL + 1 - i);
    points[fastestLap] = (points[fastestLap] || 0) + PTS.fastestLap;
  }
  const dnf = {};
  for (const id of retired) dnf[id] = status[id] === 'DNF_CRASH' ? 'crash' : 'mech';
  return { order, status, points: sumPoints(points), fastestLap, dnf, finishers };
}

/** Race 2 grid: Race 1 finishers' top 8 reversed, then 9th onward in Race 1 order, then DNFs. */
export function reverseGrid(race1Order, race1Status, topN = PTS.reverseGridTop) {
  const fin = race1Order.filter((id) => race1Status[id] === 'FIN');
  const out = race1Order.filter((id) => race1Status[id] !== 'FIN');
  const n = Math.min(topN, fin.length);
  return fin.slice(0, n).reverse().concat(fin.slice(n), out);
}

/** @param {import('../types.js').RoundInput} input @param {() => number} rng */
export function simulateRound(input, rng) {
  const venue = input.venue || {};
  const entrants = input.entrants.slice().sort((a, b) => compareIds(a.entrantId, b.entrantId));
  const byId = Object.fromEntries(entrants.map((e) => [e.entrantId, e]));
  const ballast = computeBallast(input);
  const kgOf = (e) => ballast[e.personId] || 0;
  const base = Object.fromEntries(entrants.map((e) => [e.entrantId, expectedPerformance(e, venue, { kg: kgOf(e) })]));

  // ---- Qualifying (σ = 4) → Race 1 grid; pole +1.
  const qRows = entrants.map((e) => ({ id: e.entrantId, perf: base[e.entrantId] + gaussian(rng, TOURING.SIGMA_QUALI) }));
  const grid1 = rankByPerf(qRows);
  const pole = grid1[0] || null;
  const qStatus = Object.fromEntries(grid1.map((id) => [id, 'FIN']));
  const qPoints = pole ? { [pole]: PTS.pole } : {};

  // ---- Race 1 and Race 2.
  const r1 = runRace(grid1, byId, base, rng);
  const grid2 = reverseGrid(r1.order, r1.status);
  const r2 = runRace(grid2, byId, base, rng);

  const sessions = [
    { id: 'qualifying', kind: 'qualifying', order: grid1, status: qStatus, points: qPoints, grid: grid1.slice() },
    { id: 'race1', kind: 'race', order: r1.order, status: r1.status, points: r1.points, grid: grid1.slice() },
    { id: 'race2', kind: 'race', order: r2.order, status: r2.status, points: r2.points, grid: grid2 },
  ];

  // ---- Points per person / team (every entrant and team listed, 0 if none).
  const total = sumPoints(qPoints, r1.points, r2.points);
  const personPoints = {};
  const teamPoints = {};
  for (const e of entrants) {
    const pts = total[e.entrantId] || 0;
    personPoints[e.personId] = (personPoints[e.personId] || 0) + pts;
    teamPoints[e.teamId] = (teamPoints[e.teamId] || 0) + pts;
  }

  // ---- Classification for form: Race 1 is the main (merit-grid) session.
  const exp = expectedRanks(entrants, (e) => base[e.entrantId]);
  const classified = {};
  for (const e of entrants) {
    const st = r1.status[e.entrantId];
    classified[e.personId] = {
      rank: st === 'FIN' ? r1.order.indexOf(e.entrantId) + 1 : null,
      expectedRank: exp[e.entrantId],
      fieldSize: entrants.length,
      status: st,
    };
  }

  const win1 = r1.finishers[0] || null;
  const win2 = r2.finishers[0] || null;
  const winners = {};
  if (win1) { winners.main = win1; winners.race1 = win1; }
  if (win2) winners.race2 = win2;
  if (pole) winners.qualifying = pole;

  // ---- Highlights.
  const highlights = [];
  const v = { name: venue.name, country: venue.country, weather: venue.weather };
  const common = (id) => ({ personId: byId[id].personId, teamId: byId[id].teamId, round: input.round, venue: v });
  const ents = (id) => [byId[id].personId, byId[id].teamId];
  if (pole) {
    highlights.push({ type: 'pole_position', importance: 30, entities: ents(pole), data: { ...common(pole), kg: ballast[byId[pole].personId] || 0 } });
  }
  if (win2) {
    const g = grid2.indexOf(win2) + 1;
    if (g >= 6) {
      highlights.push({ type: 'touring_reverse_grid_win', importance: 45 + Math.min(20, 2 * (g - 6)), entities: ents(win2), data: { ...common(win2), race: 2, grid: g } });
    }
  }
  const leaderRow = !input.isFinalRound && input.standingsBefore && input.standingsBefore.drivers && input.standingsBefore.drivers[0];
  if (leaderRow && ballast[leaderRow.id]) {
    for (const [race, w] of [[1, win1], [2, win2]]) {
      if (w && byId[w].personId === leaderRow.id) {
        highlights.push({ type: 'touring_ballast_leader_win', importance: 50, entities: ents(w), data: { ...common(w), race, kg: ballast[leaderRow.id] } });
      }
    }
  }
  if (win1 && win1 === win2) {
    highlights.push({ type: 'touring_double', importance: 60, entities: ents(win1), data: { ...common(win1), wins: 2 } });
  }

  const compactRace = (grid, r) => ({ grid: grid.slice(), order: r.order, points: r.points, fastestLap: r.fastestLap, dnf: r.dnf });
  const compact = {
    round: input.round,
    polePerson: pole ? byId[pole].personId : null,
    ballast: { ...ballast },
    race1: compactRace(grid1, r1),
    race2: compactRace(grid2, r2),
  };

  return {
    sessions,
    personPoints: sumPoints(personPoints),
    teamPoints: sumPoints(teamPoints),
    classified,
    winners,
    highlights,
    compact,
  };
}
