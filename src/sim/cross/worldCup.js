// Apex World Cup (DESIGN.md §3.13), cycle days 22–27: one trial per discipline, then the Grand Final.
// Qualifiers: the top 5 of each tier-1 table (25), grouped by nationality into SQUADS.
// Trial perf = effectiveSkill(person, trialDiscipline) + N(0, 8); the Grand Final uses each driver's
// primary discipline. STANDARD points (top 10) feed the golden-driver and nations standings.
// Exhibitions are not starts: nothing here calls learnFromStart or touches a Person.
//
// State lives in world.cross.worldCup (serialised inside world:meta):
//   { eventId, season, edition, label, status: 'qualified'|'live'|'complete', frozenDay, counts,
//     qualifiers, squads, roundsMeta, result: RESULT }
// `result` is the legacy RESULT shape: { rounds: [{ id, name, inspiredBy, order, pointsAwarded }],
//   goldenDriverStandings, nationsStandings } (partial while live).
// Pure ES module; all randomness through the rng passed in.

import { CROSS_EVENTS, CYCLE, DISCIPLINES, DISCIPLINE_META, crossSeasonLabel, cycleDay, seasonOfDay, leagueName } from '../config/universe.js';
import { gaussian, compareIds } from '../rng.js';
import { getQualifiers, qualifierCounts, eventSkill } from './qualify.js';

export const EVENT_ID = 'worldCup';
export const TRIAL_SD = 8;
export const PER_TABLE = 5;
/** Same as shared/pointsSystem.js STANDARD_POINTS. */
export const STANDARD_POINTS = Object.freeze([25, 18, 15, 12, 10, 8, 6, 4, 2, 1]);

export const ROUNDS_META = Object.freeze([
  ...DISCIPLINES.map((d) => Object.freeze({ id: d, name: `${DISCIPLINE_META[d].noun} Trial`, inspiredBy: leagueName(d, 1) })),
  Object.freeze({ id: 'final', name: 'Grand Final', inspiredBy: 'All five World Championships' }),
]);

export const QUALIFICATION_NOTE = 'The top 5 drivers from each of the five World Championships’ final standings qualify and race for their home nation, grouped by nationality.';

/** { [nationality]: Qualifier[] } in qualifier order (legacy SQUADS). */
export function buildSquads(qualifiers) {
  const acc = {};
  for (const q of qualifiers) (acc[q.nationality] ||= []).push(q);
  return acc;
}

/** Fresh edition state (status 'qualified'), without touching the world. */
export function createEdition(world, season, { dayIndex = null } = {}) {
  const qualifiers = getQualifiers(world, season, PER_TABLE);
  if (!qualifiers.length) throw new Error(`worldCup: no qualifiers for season ${season}`);
  const squads = buildSquads(qualifiers);
  const state = {
    eventId: EVENT_ID,
    season,
    edition: season + CROSS_EVENTS[EVENT_ID].editionOffset,
    label: crossSeasonLabel(EVENT_ID, season),
    status: 'qualified',
    frozenDay: dayIndex,
    counts: qualifierCounts(qualifiers),
    qualifiers,
    squads,
    roundsMeta: ROUNDS_META.map((m) => ({ ...m })),
    result: null,
  };
  state.result = buildResult(state, []);
  return state;
}

/** Legacy RESULT from the rounds raced so far. */
function buildResult(state, rounds) {
  const driverPoints = Object.fromEntries(state.qualifiers.map((q) => [q.id, 0]));
  const countryPoints = Object.fromEntries(Object.keys(state.squads).map((c) => [c, 0]));
  const natById = Object.fromEntries(state.qualifiers.map((q) => [q.id, q.nationality]));
  for (const r of rounds) {
    for (const [id, pts] of Object.entries(r.pointsAwarded)) {
      driverPoints[id] += pts;
      countryPoints[natById[id]] += pts;
    }
  }
  const goldenDriverStandings = state.qualifiers
    .map((q, i) => ({ q: { ...q, points: driverPoints[q.id] }, i }))
    .sort((a, b) => (b.q.points - a.q.points) || (a.i - b.i))
    .map((x) => x.q);
  const nationsStandings = Object.entries(countryPoints)
    .map(([country, points], i) => ({ country, points, squad: state.squads[country], i }))
    .sort((a, b) => (b.points - a.points) || (a.i - b.i))
    .map(({ i, ...row }) => row);
  return { rounds, goldenDriverStandings, nationsStandings };
}

/**
 * Race round `ri` (0..5) in place. One gaussian per qualifier in qualifier order.
 * @returns {object[]} SimEvent-like (no id/day)
 */
export function runRound(world, state, ri, rng) {
  const done = state.result.rounds;
  if (done.length !== ri) throw new Error(`worldCup: round ${ri} out of order`);
  const meta = state.roundsMeta[ri];
  const perf = state.qualifiers.map((q) => {
    const person = world.people[q.personId];
    const d = meta.id === 'final' ? (person?.primary || q.discipline) : meta.id;
    return { id: q.id, perf: eventSkill(world, q, d) + gaussian(rng, TRIAL_SD) };
  });
  const order = perf.sort((a, b) => (b.perf - a.perf) || compareIds(a.id, b.id)).map((r) => r.id);
  const pointsAwarded = {};
  order.slice(0, STANDARD_POINTS.length).forEach((id, i) => { pointsAwarded[id] = STANDARD_POINTS[i]; });
  const round = { id: meta.id, name: meta.name, inspiredBy: meta.inspiredBy, order, pointsAwarded };
  state.result = buildResult(state, [...done, round]);
  const isLast = ri === state.roundsMeta.length - 1;
  state.status = isLast ? 'complete' : 'live';

  const byId = Object.fromEntries(state.qualifiers.map((q) => [q.id, q]));
  const winner = byId[order[0]];
  const base = {
    eventId: EVENT_ID,
    eventName: CROSS_EVENTS[EVENT_ID].name,
    eventShort: CROSS_EVENTS[EVENT_ID].short,
    edition: state.label,
    season: state.season,
  };
  const leadNation = state.result.nationsStandings[0];
  const events = [{
    type: 'wc_round',
    importance: 45,
    discipline: null,
    entities: order.slice(0, 3).map((id) => byId[id].personId),
    data: {
      ...base,
      roundId: meta.id,
      roundName: meta.name,
      roundNumber: ri + 1,
      roundsTotal: state.roundsMeta.length,
      trialDiscipline: meta.id === 'final' ? null : meta.id,
      winner: winner.name,
      winnerId: winner.personId,
      winnerNationality: winner.nationality,
      winnerLeague: winner.sourceShort,
      winnerDiscipline: winner.discipline,
      offDiscipline: meta.id !== 'final' && winner.discipline !== meta.id,
      podium: order.slice(0, 3).map((id) => byId[id].name),
      leadingNation: leadNation.country,
      leadingNationPoints: leadNation.points,
    },
  }];
  if (isLast) {
    const golden = state.result.goldenDriverStandings[0];
    const runnerUpNation = state.result.nationsStandings[1] || null;
    events.push({
      type: 'wc_nation_champion',
      importance: 80,
      discipline: null,
      entities: leadNation.squad.map((q) => q.personId),
      data: {
        ...base,
        nation: leadNation.country,
        points: leadNation.points,
        squad: leadNation.squad.map((q) => q.name),
        runnerUpNation: runnerUpNation ? runnerUpNation.country : null,
        margin: runnerUpNation ? leadNation.points - runnerUpNation.points : leadNation.points,
      },
    }, {
      type: 'wc_golden_driver',
      importance: 75,
      discipline: null,
      entities: [golden.personId],
      data: {
        ...base,
        driver: golden.name,
        driverId: golden.personId,
        nationality: golden.nationality,
        league: golden.sourceShort,
        driverDiscipline: golden.discipline,
        points: golden.points,
      },
    });
  }
  return events;
}

function squadsEvent(state) {
  const sizes = Object.entries(state.squads).map(([country, squad]) => ({ country, size: squad.length }));
  const largest = sizes.reduce((best, s) => (s.size > best.size ? s : best), sizes[0]);
  return {
    type: 'wc_squads',
    importance: 55,
    discipline: null,
    entities: state.qualifiers.map((q) => q.personId),
    data: {
      eventId: EVENT_ID,
      eventName: CROSS_EVENTS[EVENT_ID].name,
      eventShort: CROSS_EVENTS[EVENT_ID].short,
      edition: state.label,
      season: state.season,
      nations: sizes.length,
      drivers: state.qualifiers.length,
      largestSquad: largest.country,
      largestSquadSize: largest.size,
      squads: sizes,
    },
  };
}

/**
 * Freeze this season's qualifiers into world.cross.worldCup (finale day 18, §3.10 step 4).
 * The `wc_squads` event is emitted on the first trial day instead. @returns {{ events, records }}
 */
export function freezeQualifiers(world, season, { dayIndex = null } = {}) {
  const state = createEdition(world, season, { dayIndex });
  world.cross = world.cross || {};
  world.cross[EVENT_ID] = state;
  return { events: [], records: [crossRecord(state)] };
}

/**
 * Daily hook (§3.10 step 5). Cycle days 22..27 race trials 1..5 and the Grand Final; other days
 * are no-ops. Freezes qualifiers first if needed. Idempotent per round. Mutates world.cross.
 * @returns {{ events:object[], records:object[] }}
 */
export function runDay(world, dayIndex, rng) {
  const ri = CYCLE.worldCupDays.indexOf(cycleDay(dayIndex));
  if (ri === -1) return { events: [], records: [] };
  const season = typeof world.season === 'number' ? world.season : seasonOfDay(dayIndex);
  let state = world.cross?.[EVENT_ID];
  if (!state || state.season !== season) {
    freezeQualifiers(world, season, { dayIndex });
    state = world.cross[EVENT_ID];
  }
  const events = [];
  if (state.result.rounds.length === 0) events.push(squadsEvent(state));
  while (state.result.rounds.length <= ri) {
    events.push(...runRound(world, state, state.result.rounds.length, rng));
  }
  return { events, records: [crossRecord(state)] };
}

/** A whole edition in one go (bootstrap / tests). Does not mutate the world. */
export function simulateEdition(world, season, rng) {
  const state = createEdition(world, season);
  const events = [squadsEvent(state)];
  for (let ri = 0; ri < state.roundsMeta.length; ri++) events.push(...runRound(world, state, ri, rng));
  return { state, events };
}

/** sim_cross_events row (§2). */
export function crossRecord(state) {
  return {
    event_id: EVENT_ID,
    season: state.season,
    edition: state.edition,
    status: state.status,
    qualifiers: state.qualifiers,
    result: state.result,
  };
}

/** Legacy worldCup/data.js export set built from an edition state. */
export function legacyView(state) {
  return {
    EVENT_NAME: CROSS_EVENTS[EVENT_ID].name,
    EVENT_SHORT: CROSS_EVENTS[EVENT_ID].short,
    SEASON_LABEL: state.label,
    QUALIFICATION_NOTE,
    QUALIFIER_COUNTS: state.counts,
    QUALIFIERS: state.qualifiers,
    ROUNDS_META: state.roundsMeta,
    SQUADS: state.squads,
    RESULT: state.result,
  };
}
