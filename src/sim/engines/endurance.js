// Endurance engine (DESIGN.md §3.7 / §3.8). Pure, deterministic, no Worker/DOM/Node APIs.
//
// Class-based racing: Prototype and GT cars race together on track but are scored per class
// (classes never mix). One car per team; its crew (normally 3 drivers, 2 when the lineup is
// short) shares the car's result: every crew member receives the car's class points.
//
//   perf     = 0.7*car + 0.3*mean(eff of the crew) + N(0, 6) − shortCrew
//   shortCrew = 0 with ≥ 3 drivers; 1.5 with fewer (3 when venue.hours ≥ 12)
//   DNF/car  p = (0.02 + 0.004*hours) * (1.6 − reliability/100); 40% of DNFs are driver error
//              (DNF_CRASH, attributed to one random crew member; the rest of the crew is DNF_MECH)
//
// RoundResult notes (endurance-specific, additive to §3.7):
//   sessions[0] = { id:'class', kind:'class', order, status, points, classOrders, positions, classOf }
//       order is Prototype class order then GT class order (finishers first, then retirements);
//       positions[entrantId] is the CLASS position (1-based, null for a DNF). Use positions, not indexOf.
//   sessions[1] = { id:'overall', kind:'overall', order, status, points:{} }   (no points; display only)
//       Overall order: Prototype finishers, then GT finishers (by perf), then retirements.
//   classified[personId].rank / expectedRank / fieldSize are per class.
//   winners = { main, class, overall, Prototype, GT }   (main = overall winner)

import { POINTS, ENDURANCE_CLASSES } from '../config/universe.js';
import { gaussian, pick, compareIds } from '../rng.js';
import { rankByPerf, awardTable, expectedRanks, sumPoints, clamp } from './common.js';

export const META = Object.freeze({
  discipline: 'endurance',
  entrantKind: 'car',
  sessions: Object.freeze(['class', 'overall']),
});

/** Tunables (exported for tests and balance reports). */
export const ENDURANCE = Object.freeze({
  CAR_W: 0.7,
  DRIVER_W: 0.3,
  SIGMA: 6,
  FULL_CREW: 3,
  SHORT_CREW: 1.5,
  SHORT_CREW_LONG: 3,       // venue.hours ≥ LONG_RACE_HOURS
  LONG_RACE_HOURS: 12,
  DNF_BASE: 0.02,
  DNF_PER_HOUR: 0.004,
  CRASH_SHARE: 0.4,
  DEFAULT_HOURS: 6,
  HERO_MIN_GAIN: 2,         // class places gained vs expected for an 'endurance_crew_hero'
});

const TABLE = POINTS.endurance.race;

function hoursOf(venue) {
  const h = venue && Number(venue.hours);
  return Number.isFinite(h) && h > 0 ? h : ENDURANCE.DEFAULT_HOURS;
}

function crewOf(entrant) {
  return Array.isArray(entrant.drivers) ? entrant.drivers : [];
}

function meanEff(entrant) {
  const ds = crewOf(entrant);
  return ds.length ? ds.reduce((a, d) => a + d.eff, 0) / ds.length : 0;
}

/** Penalty for a car running fewer than 3 drivers (§3.8). */
export function shortCrewPenalty(entrant, venue) {
  if (crewOf(entrant).length >= ENDURANCE.FULL_CREW) return 0;
  return hoursOf(venue) >= ENDURANCE.LONG_RACE_HOURS ? ENDURANCE.SHORT_CREW_LONG : ENDURANCE.SHORT_CREW;
}

/** Per-car DNF probability for a race of venue.hours at the given reliability. */
export function dnfProbability(reliability, venue) {
  return clamp((ENDURANCE.DNF_BASE + ENDURANCE.DNF_PER_HOUR * hoursOf(venue)) * (1.6 - reliability / 100), 0, 1);
}

/** Noise-free performance (rating points). */
export function expectedPerformance(entrant, venue /* , ctx */) {
  return ENDURANCE.CAR_W * entrant.car + ENDURANCE.DRIVER_W * meanEff(entrant) - shortCrewPenalty(entrant, venue);
}

/** Max points one person (or one car) can score in a round: the class win. */
export function maxPointsPerRound(/* venue */) {
  return TABLE[0];
}

/**
 * @param {import('../types.js').RoundInput} input
 * @param {import('../types.js').Rng} rng
 * @returns {import('../types.js').RoundResult}
 */
export function simulateRound(input, rng) {
  const venue = input.venue || {};
  const hours = hoursOf(venue);
  const tier = input.tier || 1;
  const entrants = input.entrants.slice().sort((a, b) => compareIds(a.entrantId, b.entrantId));

  // ---- draws, in sorted entrant order: perf (2), DNF (1), [crash share (1), [culprit (1)], retirement time (1)]
  const perf = {};
  const status = {};
  const retireAt = {};
  const crashBy = {};
  for (const e of entrants) {
    const id = e.entrantId;
    perf[id] = expectedPerformance(e, venue) + gaussian(rng, ENDURANCE.SIGMA);
    if (rng() < dnfProbability(e.reliability, venue)) {
      const crew = crewOf(e);
      if (rng() < ENDURANCE.CRASH_SHARE && crew.length) {
        status[id] = 'DNF_CRASH';
        crashBy[id] = pick(rng, crew).personId;
      } else {
        status[id] = 'DNF_MECH';
      }
      retireAt[id] = rng(); // fraction of race distance completed
    } else {
      status[id] = 'FIN';
    }
  }

  // ---- per-class orders (classes never mix)
  const byClass = {};
  for (const cls of ENDURANCE_CLASSES) byClass[cls] = entrants.filter((e) => e.class === cls);
  const extra = entrants.filter((e) => !ENDURANCE_CLASSES.includes(e.class));
  if (extra.length) throw new Error(`endurance.simulateRound: unknown class for ${extra.map((e) => e.entrantId).join(',')}`);

  const classOrders = {};
  const classPoints = {};
  const positions = {};
  const classOf = {};
  const expRank = {};
  const entrantPoints = {};
  const winnersByClass = {};
  for (const cls of ENDURANCE_CLASSES) {
    const group = byClass[cls];
    const fin = rankByPerf(group.filter((e) => status[e.entrantId] === 'FIN').map((e) => ({ id: e.entrantId, perf: perf[e.entrantId] })));
    // Later retirement ⇒ classified higher among retirements.
    const out = rankByPerf(group.filter((e) => status[e.entrantId] !== 'FIN').map((e) => ({ id: e.entrantId, perf: retireAt[e.entrantId] })));
    const order = fin.concat(out);
    classOrders[cls] = order;
    classPoints[cls] = awardTable(order, status, TABLE);
    Object.assign(entrantPoints, classPoints[cls]);
    order.forEach((id, i) => { positions[id] = status[id] === 'FIN' ? i + 1 : null; classOf[id] = cls; });
    Object.assign(expRank, expectedRanks(group, (e) => expectedPerformance(e, venue)));
    if (fin.length) winnersByClass[cls] = fin[0];
  }

  const overallOrder = [];
  for (const cls of ENDURANCE_CLASSES) overallOrder.push(...classOrders[cls].filter((id) => status[id] === 'FIN'));
  const allOut = rankByPerf(entrants.filter((e) => status[e.entrantId] !== 'FIN').map((e) => ({ id: e.entrantId, perf: retireAt[e.entrantId] })));
  overallOrder.push(...allOut);
  const overallWinner = overallOrder.length && status[overallOrder[0]] === 'FIN' ? overallOrder[0] : null;

  // ---- people
  const personPoints = {};
  const teamPoints = {};
  const classified = {};
  const crews = {};
  for (const e of entrants) {
    const id = e.entrantId;
    const pts = entrantPoints[id] || 0;
    const crew = crewOf(e);
    crews[e.teamId] = crew.map((d) => d.personId);
    teamPoints[e.teamId] = (teamPoints[e.teamId] || 0) + pts;
    for (const d of crew) {
      personPoints[d.personId] = pts;
      let st = status[id];
      if (st === 'DNF_CRASH' && crashBy[id] !== d.personId) st = 'DNF_MECH';
      classified[d.personId] = { rank: positions[id], expectedRank: expRank[id], fieldSize: byClass[e.class].length, status: st };
    }
  }

  // ---- compact (legacy horizon race shape: classOrders + classPoints, keyed by team id)
  const dnf = {};
  for (const id of overallOrder) if (status[id] !== 'FIN') dnf[id] = status[id] === 'DNF_CRASH' ? 'crash' : 'mech';
  const shortCrew = entrants.filter((e) => crewOf(e).length < ENDURANCE.FULL_CREW).map((e) => e.entrantId);
  const compact = {
    round: input.round,
    hours,
    classOrders,
    classPoints,
    crews,
    dnf,
    crashBy,
    shortCrew,
    overallWinner,
  };

  // ---- highlights
  const highlights = [];
  const base = { leagueId: input.leagueId, discipline: 'endurance', tier, season: input.season, round: input.round,
    venue: venue.name, country: venue.country, circuit: venue.circuit, hours };
  const byId = Object.fromEntries(entrants.map((e) => [e.entrantId, e]));
  const tierAdj = 10 * (tier - 1);
  for (const cls of ENDURANCE_CLASSES) {
    const w = winnersByClass[cls];
    if (!w) continue;
    const order = classOrders[cls];
    const second = order[1] && status[order[1]] === 'FIN' ? order[1] : null;
    highlights.push({
      type: 'endurance_class_win',
      importance: Math.max(5, (cls === 'Prototype' ? 60 : 50) - tierAdj + (hours >= 24 ? 10 : 0)),
      entities: [w, ...crews[byId[w].teamId]],
      data: { ...base, class: cls, teamId: w, crew: crews[byId[w].teamId], expectedRank: expRank[w],
        runnerUp: second, margin: second ? round2(perf[w] - perf[second]) : null, overall: w === overallWinner,
        shortCrew: shortCrew.includes(w) },
    });
  }
  if (hours >= 24 && overallWinner) {
    highlights.push({
      type: 'endurance_24h_win',
      importance: Math.max(10, 85 - tierAdj),
      entities: [overallWinner, ...crews[byId[overallWinner].teamId]],
      data: { ...base, class: classOf[overallWinner], teamId: overallWinner, crew: crews[byId[overallWinner].teamId],
        gtWinner: winnersByClass.GT || null },
    });
  }
  // Crew hero: best class-podium over-achiever (short-handed podium, or ≥ HERO_MIN_GAIN places above expectation).
  let hero = null;
  for (const e of entrants) {
    const id = e.entrantId;
    const pos = positions[id];
    if (!pos || pos > 3) continue;
    const gain = expRank[id] - pos;
    const short = shortCrew.includes(id);
    if (!short && gain < ENDURANCE.HERO_MIN_GAIN) continue;
    const score = gain + (short ? 2 : 0) + (4 - pos) * 0.1;
    if (!hero || score > hero.score) hero = { id, score, gain, short, pos };
  }
  if (hero) {
    const e = byId[hero.id];
    const star = crewOf(e).slice().sort((a, b) => (b.eff - a.eff) || compareIds(a.personId, b.personId))[0];
    if (star) {
      highlights.push({
        type: 'endurance_crew_hero',
        importance: Math.max(5, 45 - tierAdj + (hero.pos === 1 ? 5 : 0)),
        entities: [star.personId, e.teamId, ...crews[e.teamId].filter((p) => p !== star.personId)],
        data: { ...base, class: e.class, teamId: e.teamId, personId: star.personId, crew: crews[e.teamId],
          position: hero.pos, expectedRank: expRank[hero.id], placesGained: hero.gain, shortCrew: hero.short },
      });
    }
  }

  const sessionPoints = sumPoints(entrantPoints);
  return {
    sessions: [
      { id: 'class', kind: 'class', order: ENDURANCE_CLASSES.flatMap((c) => classOrders[c]), status, points: sessionPoints,
        classOrders, positions, classOf },
      { id: 'overall', kind: 'overall', order: overallOrder, status, points: {} },
    ],
    personPoints: sumPoints(personPoints),
    teamPoints: sumPoints(teamPoints),
    classified,
    winners: {
      main: overallWinner,
      class: overallWinner,
      overall: overallWinner,
      Prototype: winnersByClass.Prototype || null,
      GT: winnersByClass.GT || null,
    },
    highlights,
    compact,
  };
}

function round2(x) {
  return Math.round(x * 100) / 100;
}
