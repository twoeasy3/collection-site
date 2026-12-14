// GP engine (DESIGN.md §3.7 / §3.8): qualifying → optional sprint → race, fastest lap, DNFs.
// Pure and deterministic: reads only `input`, all randomness from the passed rng.
//
// Model
//   base perf  = 0.55*car + 0.45*eff + aff          (aff = +2 if entrant.affinity === venue.type)
//   qualifying = base + N(0, 4)                      → grid
//   sprint     = base + N(0, 7) − 0.10*(grid − 1)    (DNF probabilities halved)
//   race       = base + N(0, 7) − 0.10*(grid − 1)
//   DNF (one rollDnf draw per entrant per session): mech base*(1.6 − rel/100), crash crashBase*(1.5 − cons/100).
//   DNFs are appended after the finishers in lap-of-retirement order (later retirement = better place).
//   Fastest lap: weighted pick (11 − i) over the top-10 classified finishers → +1 point.
//
// Tuning note: §3.8 lists base 0.03 / crashBase 0.015. With seeded T1 reliability (~88) and
// consistency (~65) that gives ~3.4% DNFs per start, below the T1 acceptance band (4–9%), so
// the constants are raised to 0.045 / 0.022 (see GP_TUNING). Every realistic field then lands in
// roughly 4–6.5% per race start.
//
// RNG draw order (stable; entrants are processed in entrantId order):
//   quali: 2 draws per entrant; then, if venue.sprint: per entrant 2 (noise) + 1 (DNF) + 1 (retire lap);
//   race: same 4 per entrant; then 1 draw for the fastest lap (only if someone finished).

import { POINTS } from '../config/universe.js';
import { gaussian, weightedPick, compareIds } from '../rng.js';
import { rankByPerf, rollDnf, awardTable, expectedRanks, sumPoints } from './common.js';

export const META = Object.freeze({
  discipline: 'gp',
  entrantKind: 'driver',
  sessions: Object.freeze(['quali', 'sprint?', 'race']),
});

export const GP_TUNING = Object.freeze({
  CAR_W: 0.55,
  EFF_W: 0.45,
  AFFINITY_BONUS: 2,
  QUALI_SIGMA: 4,
  RACE_SIGMA: 7,
  SPRINT_SIGMA: 7,
  GRID_PENALTY: 0.10,
  DNF_MECH_BASE: 0.045,
  DNF_CRASH_BASE: 0.022,
  SPRINT_DNF_FACTOR: 0.5,
  COMEBACK_GRID: 8,
  IMPORTANCE: Object.freeze({
    pole_position: 35,
    team_one_two: 55,
    comeback_win: 60,
    gp_sprint_win: 35,
    gp_sprint_double: 65,
  }),
});

const T = GP_TUNING;
const RACE_TABLE = POINTS.gp.race;
const SPRINT_TABLE = POINTS.gp.sprint;
const FL_POINT = POINTS.gp.fastestLap;

/** Noise-free performance (no grid effect). Used for expectedRank and upset detection. */
export function expectedPerformance(entrant, venue /* , ctx */) {
  const aff = venue && venue.type && entrant.affinity === venue.type ? T.AFFINITY_BONUS : 0;
  return T.CAR_W * entrant.car + T.EFF_W * entrant.eff + aff;
}

/** Most points one driver can take from a round: race win + FL (+ sprint win). */
export function maxPointsPerRound(venue) {
  return RACE_TABLE[0] + FL_POINT + (venue && venue.sprint ? SPRINT_TABLE[0] : 0);
}

function isSub(e) {
  return e.sub === true || e.seat === 'reserve' || e.seat === 'standin';
}

/**
 * Run one racing session (sprint or race). Consumes exactly 4 draws per entrant.
 * @returns {{ order:string[], status:Record<string,string> }}
 */
function runRaceSession(entrants, base, gridPos, rng, { sigma, dnfFactor }) {
  const status = {};
  const finRows = [];
  const dnfRows = [];
  for (const e of entrants) {
    const id = e.entrantId;
    const perf = base[id] + gaussian(rng, sigma) - T.GRID_PENALTY * (gridPos[id] - 1);
    const dnf = rollDnf(rng, {
      base: T.DNF_MECH_BASE * dnfFactor,
      crashBase: T.DNF_CRASH_BASE * dnfFactor,
      reliability: e.reliability,
      consistency: e.consistency,
    });
    const retireAt = rng(); // fraction of race distance completed if retired (always drawn: stable stream)
    if (dnf) {
      status[id] = dnf;
      dnfRows.push({ id, perf: retireAt });
    } else {
      status[id] = 'FIN';
      finRows.push({ id, perf });
    }
  }
  const order = rankByPerf(finRows).concat(rankByPerf(dnfRows));
  return { order, status };
}

function dnfMap(order, status) {
  const out = {};
  for (const id of order) {
    if (status[id] === 'DNF_MECH') out[id] = 'mech';
    else if (status[id] === 'DNF_CRASH') out[id] = 'crash';
  }
  return out;
}

/** @param {import('../types.js').RoundInput} input @param {import('../types.js').Rng} rng */
export function simulateRound(input, rng) {
  const venue = input.venue || {};
  const entrants = input.entrants.slice().sort((a, b) => compareIds(a.entrantId, b.entrantId));
  const byId = Object.fromEntries(entrants.map((e) => [e.entrantId, e]));
  const base = Object.fromEntries(entrants.map((e) => [e.entrantId, expectedPerformance(e, venue)]));

  // ---- qualifying → grid
  const qRows = entrants.map((e) => ({ id: e.entrantId, perf: base[e.entrantId] + gaussian(rng, T.QUALI_SIGMA) }));
  const grid = rankByPerf(qRows);
  const gridPos = {};
  grid.forEach((id, i) => { gridPos[id] = i + 1; });
  const qualiStatus = Object.fromEntries(grid.map((id) => [id, 'FIN']));

  const sessions = [{ id: 'quali', kind: 'quali', order: grid, status: qualiStatus, points: {}, grid }];
  const winners = {};
  if (grid.length) winners.quali = grid[0];

  // ---- sprint
  let sprint = null;
  let sprintPoints = null;
  if (venue.sprint) {
    sprint = runRaceSession(entrants, base, gridPos, rng, { sigma: T.SPRINT_SIGMA, dnfFactor: T.SPRINT_DNF_FACTOR });
    sprintPoints = awardTable(sprint.order, sprint.status, SPRINT_TABLE);
    sessions.push({ id: 'sprint', kind: 'sprint', order: sprint.order, status: sprint.status, points: sprintPoints, grid });
    if (sprint.order.length && sprint.status[sprint.order[0]] === 'FIN') winners.sprint = sprint.order[0];
  }

  // ---- race
  const race = runRaceSession(entrants, base, gridPos, rng, { sigma: T.RACE_SIGMA, dnfFactor: 1 });
  const racePoints = awardTable(race.order, race.status, RACE_TABLE);
  const top10 = race.order.filter((id) => race.status[id] === 'FIN').slice(0, RACE_TABLE.length);
  const fastestLapDriver = top10.length ? weightedPick(rng, top10, (_, i) => 11 - i) : null;
  if (fastestLapDriver) racePoints[fastestLapDriver] = (racePoints[fastestLapDriver] || 0) + FL_POINT;
  sessions.push({ id: 'race', kind: 'race', order: race.order, status: race.status, points: racePoints, grid });
  if (race.order.length && race.status[race.order[0]] === 'FIN') {
    winners.race = race.order[0];
    winners.main = race.order[0];
  }

  // ---- points per person / team (every entrant and team present, zeros included)
  const personPoints = {};
  const teamPoints = {};
  for (const e of entrants) {
    const pts = (racePoints[e.entrantId] || 0) + ((sprintPoints && sprintPoints[e.entrantId]) || 0);
    personPoints[e.personId] = (personPoints[e.personId] || 0) + pts;
    teamPoints[e.teamId] = (teamPoints[e.teamId] || 0) + pts;
  }

  // ---- classification of the main session (for form)
  const exp = expectedRanks(entrants, (e) => base[e.entrantId]);
  const classified = {};
  race.order.forEach((id, i) => {
    const st = race.status[id];
    classified[byId[id].personId] = { rank: st === 'FIN' ? i + 1 : null, expectedRank: exp[id], fieldSize: entrants.length, status: st };
  });

  // ---- highlights
  const highlights = [];
  const vdata = { venue: venue.name, circuit: venue.circuit, country: venue.country, round: input.round };
  const hl = (type, entities, data) => highlights.push({ type, importance: T.IMPORTANCE[type], entities, data: { ...vdata, ...data } });
  if (grid.length) {
    const p = byId[grid[0]];
    hl('pole_position', [p.personId, p.teamId], { personId: p.personId, teamId: p.teamId });
  }
  if (winners.sprint) {
    const w = byId[winners.sprint];
    hl('gp_sprint_win', [w.personId, w.teamId], { personId: w.personId, teamId: w.teamId, grid: gridPos[w.entrantId] });
  }
  if (winners.race) {
    const w = byId[winners.race];
    const second = race.order[1] ? byId[race.order[1]] : null;
    if (second && race.status[second.entrantId] === 'FIN' && second.teamId === w.teamId) {
      hl('team_one_two', [w.teamId, w.personId, second.personId], { teamId: w.teamId, personId: w.personId, secondPersonId: second.personId });
    }
    if (gridPos[w.entrantId] >= T.COMEBACK_GRID) {
      hl('comeback_win', [w.personId, w.teamId], { personId: w.personId, teamId: w.teamId, grid: gridPos[w.entrantId] });
    }
    if (winners.sprint === winners.race) {
      hl('gp_sprint_double', [w.personId, w.teamId], { personId: w.personId, teamId: w.teamId });
    }
  }

  // ---- compact (legacy-compatible keys + gridOrder / dnf / subs)
  const compact = { round: input.round, gridOrder: grid };
  if (sprint) {
    compact.sprintOrder = sprint.order;
    compact.sprintPoints = sprintPoints;
    compact.sprintDnf = dnfMap(sprint.order, sprint.status);
  }
  compact.raceOrder = race.order;
  compact.racePoints = racePoints; // includes the fastest-lap point, as the static data.js does
  compact.fastestLapDriver = fastestLapDriver;
  compact.dnf = dnfMap(race.order, race.status);
  compact.subs = entrants.filter(isSub).map((e) => e.personId);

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
