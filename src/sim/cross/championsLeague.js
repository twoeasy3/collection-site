// Apex Champions League (DESIGN.md §3.13), cycle days 19–21 (QF, SF, Final).
// 8 qualifiers: the five tier-1 drivers' champions plus the three highest-rated runners-up.
// Seeded by rating; bracket 1v8, 4v5, 3v6, 2v7 (unchanged from the static event). Each duel is
// raced in one discipline: QFs gp/endurance/rally/touring in bracket order, SFs drift + a seeded
// pick, the Final a seeded pick. Duel perf = effectiveSkill(person, discipline) + N(0, 6).
//
// State lives in world.cross.championsLeague (serialised inside world:meta):
//   { eventId, season, edition, label, status: 'qualified'|'live'|'complete', frozenDay, counts,
//     qualifiers, seeded, bracket: { rounds: Duel[][], champion: Qualifier|null } }
// `bracket` is the legacy BRACKET shape: { rounds: [qf[4], sf[2], [final]], champion } once complete.
// Pure ES module; all randomness through the rng passed in.

import { CROSS_EVENTS, CYCLE, DISCIPLINES, DISCIPLINE_META, crossSeasonLabel, cycleDay, seasonOfDay } from '../config/universe.js';
import { gaussian, pick, compareIds } from '../rng.js';
import { tierOneDriverTable, qualifier, qualifierCounts, eventSkill, round2 } from './qualify.js';

export const EVENT_ID = 'championsLeague';
export const DUEL_SD = 6;
export const QF_DISCIPLINES = Object.freeze(['gp', 'endurance', 'rally', 'touring']);
export const SF_FIRST_DISCIPLINE = 'drift';
export const ROUND_NAMES = Object.freeze(['Quarter-final', 'Semi-final', 'Final']);
/** Seed pairs per QF, in bracket order (static pattern). */
export const QF_PAIRS = Object.freeze([[1, 8], [4, 5], [3, 6], [2, 7]]);
export const UPSET_SEED_GAP = 3;

export const QUALIFICATION_NOTE = 'The five Tier 1 drivers’ champions (Grand Prix, Endurance, Rally, Touring Car and Drift) qualify automatically, joined by the three highest-rated runners-up — all drawn from this season’s World Championship final standings.';

/** Same thresholds as the static event. */
export function marginLabel(margin) {
  if (margin < 2) return 'Photo finish';
  if (margin < 5) return 'Close duel';
  if (margin < 10) return 'Clear win';
  return 'Dominant win';
}

const byRatingThenId = (a, b) => (b.rating - a.rating) || compareIds(a.personId, b.personId);

/**
 * The 8 qualifiers: per discipline, the champion (first person not already taken) and a runner-up
 * candidate (next one down); the three best-rated candidates join the five champions. If tables are
 * short, the remaining slots go to the best-rated remaining tier-1 drivers. Ordered by DISCIPLINES
 * then league rank (legacy QUALIFIERS order).
 */
export function selectQualifiers(world, season) {
  const tables = Object.fromEntries(DISCIPLINES.map((d) => [d, tierOneDriverTable(world, d, season)]));
  const taken = new Set();
  const cursor = Object.fromEntries(DISCIPLINES.map((d) => [d, 0]));
  const nextUnique = (d) => {
    const t = tables[d];
    while (cursor[d] < t.length && taken.has(t[cursor[d]].personId)) cursor[d]++;
    if (cursor[d] >= t.length) return null;
    const row = t[cursor[d]++];
    taken.add(row.personId);
    return qualifier(world, row.personId, d, row.rank, row.points, row.teamId);
  };

  const champions = [];
  for (const d of DISCIPLINES) {
    const q = nextUnique(d);
    if (q) champions.push(q);
  }
  const runnersUp = [];
  for (const d of DISCIPLINES) {
    const q = nextUnique(d);
    if (q) runnersUp.push(q);
  }
  runnersUp.sort(byRatingThenId);
  const picked = [...champions, ...runnersUp.slice(0, 8 - champions.length)];

  if (picked.length < 8) {
    // Fallback for short tables: best-rated remaining tier-1 drivers.
    const seen = new Set(picked.map((q) => q.personId));
    const rest = [];
    for (const d of DISCIPLINES) {
      for (const row of tables[d]) {
        if (seen.has(row.personId)) continue;
        seen.add(row.personId);
        rest.push(qualifier(world, row.personId, d, row.rank, row.points, row.teamId));
      }
    }
    rest.sort(byRatingThenId);
    picked.push(...rest.slice(0, 8 - picked.length));
  }
  if (picked.length < 8) throw new Error(`championsLeague: only ${picked.length} qualifiers for season ${season}`);

  const order = (q) => DISCIPLINES.indexOf(q.discipline);
  return picked.sort((a, b) => (order(a) - order(b)) || (a.leagueRank - b.leagueRank) || compareIds(a.personId, b.personId));
}

/** SEEDED: qualifiers by rating desc (ties by personId), with seed 1..8. */
export function seedQualifiers(qualifiers) {
  return [...qualifiers].sort(byRatingThenId).map((q, i) => ({ ...q, seed: i + 1 }));
}

/** Fresh edition state (status 'qualified'), without touching the world. */
export function createEdition(world, season, { dayIndex = null } = {}) {
  const qualifiers = selectQualifiers(world, season);
  return {
    eventId: EVENT_ID,
    season,
    edition: season + CROSS_EVENTS[EVENT_ID].editionOffset,
    label: crossSeasonLabel(EVENT_ID, season),
    status: 'qualified',
    frozenDay: dayIndex,
    counts: qualifierCounts(qualifiers),
    qualifiers,
    seeded: seedQualifiers(qualifiers),
    bracket: { rounds: [], champion: null },
  };
}

function duel(world, a, b, discipline, rng) {
  const perfA = round2(eventSkill(world, a, discipline) + gaussian(rng, DUEL_SD));
  const perfB = round2(eventSkill(world, b, discipline) + gaussian(rng, DUEL_SD));
  const winner = perfA >= perfB ? a : b;
  const margin = round2(Math.abs(perfA - perfB));
  return { a, b, perfA, perfB, winner, margin, marginLabel: marginLabel(margin), discipline };
}

/** Disciplines of round `ri` (0 QF, 1 SF, 2 Final). SF/Final draw their seeded picks from rng. */
function roundDisciplines(ri, rng) {
  if (ri === 0) return [...QF_DISCIPLINES];
  if (ri === 1) return [SF_FIRST_DISCIPLINE, pick(rng, QF_DISCIPLINES)];
  return [pick(rng, DISCIPLINES)];
}

function pairsFor(state, ri) {
  if (ri === 0) {
    const bySeed = (n) => state.seeded.find((q) => q.seed === n);
    return QF_PAIRS.map(([x, y]) => [bySeed(x), bySeed(y)]);
  }
  const prev = state.bracket.rounds[ri - 1];
  const pairs = [];
  for (let i = 0; i < prev.length; i += 2) pairs.push([prev[i].winner, prev[i + 1].winner]);
  return pairs;
}

function duelEvent(state, ri, d) {
  const loser = d.winner === d.a ? d.b : d.a;
  const isFinal = ri === 2;
  const upset = d.winner.seed - loser.seed >= UPSET_SEED_GAP;
  const type = isFinal ? 'cl_champion' : upset ? 'cl_upset' : 'cl_duel';
  return {
    type,
    importance: isFinal ? 85 : upset ? 60 : 45,
    discipline: null,
    entities: [d.winner.personId, loser.personId],
    data: {
      eventId: EVENT_ID,
      eventName: CROSS_EVENTS[EVENT_ID].name,
      eventShort: CROSS_EVENTS[EVENT_ID].short,
      edition: state.label,
      season: state.season,
      stage: ROUND_NAMES[ri],
      duelDiscipline: d.discipline,
      duelDisciplineNoun: DISCIPLINE_META[d.discipline].noun,
      winner: d.winner.name,
      winnerId: d.winner.personId,
      winnerNationality: d.winner.nationality,
      winnerLeague: d.winner.sourceShort,
      winnerDiscipline: d.winner.discipline,
      winnerSeed: d.winner.seed,
      winnerTeam: d.winner.teamName,
      loser: loser.name,
      loserId: loser.personId,
      loserNationality: loser.nationality,
      loserLeague: loser.sourceShort,
      loserDiscipline: loser.discipline,
      loserSeed: loser.seed,
      margin: d.margin,
      marginLabel: d.marginLabel,
      offDiscipline: d.winner.discipline !== d.discipline,
      upset,
    },
  };
}

/**
 * Race round `ri` (0..2) of an edition state in place. Draw order: SF/Final discipline picks, then
 * the duels in bracket order (a's noise, then b's). @returns {object[]} SimEvent-like (no id/day).
 */
export function runRound(world, state, ri, rng) {
  if (state.bracket.rounds.length !== ri) throw new Error(`championsLeague: round ${ri} out of order`);
  const disciplines = roundDisciplines(ri, rng);
  const pairs = pairsFor(state, ri);
  const duels = pairs.map(([a, b], i) => duel(world, a, b, disciplines[i], rng));
  state.bracket.rounds.push(duels);
  if (ri === 2) {
    state.bracket.champion = duels[0].winner;
    state.status = 'complete';
  } else {
    state.status = 'live';
  }
  return duels.map((d) => duelEvent(state, ri, d));
}

/** Qualifiers event emitted when an edition is frozen. */
function qualifiersEvent(state) {
  return {
    type: 'cl_qualifiers',
    importance: 60,
    discipline: null,
    entities: state.seeded.map((q) => q.personId),
    data: {
      eventId: EVENT_ID,
      eventName: CROSS_EVENTS[EVENT_ID].name,
      eventShort: CROSS_EVENTS[EVENT_ID].short,
      edition: state.label,
      season: state.season,
      topSeed: state.seeded[0].name,
      topSeedId: state.seeded[0].personId,
      topSeedLeague: state.seeded[0].sourceShort,
      count: state.seeded.length,
      qualifiers: state.seeded.map((q) => ({ id: q.personId, name: q.name, seed: q.seed, league: q.sourceShort, nationality: q.nationality })),
    },
  };
}

/**
 * Freeze this season's qualifiers into world.cross.championsLeague (finale day 18, §3.10 step 4).
 * Mutates world.cross. @returns {{ events:object[], records:object[] }}
 */
export function freezeQualifiers(world, season, { dayIndex = null } = {}) {
  const state = createEdition(world, season, { dayIndex });
  world.cross = world.cross || {};
  world.cross[EVENT_ID] = state;
  return { events: [qualifiersEvent(state)], records: [crossRecord(state)] };
}

/**
 * Daily hook (§3.10 step 5). On cycle days 19/20/21 races the QF/SF/Final; any other day is a no-op.
 * Freezes qualifiers first if that has not happened for this season. Idempotent per round.
 * Mutates world.cross (stepDay works on a clone). @returns {{ events:object[], records:object[] }}
 */
export function runDay(world, dayIndex, rng) {
  const ri = CYCLE.championsLeagueDays.indexOf(cycleDay(dayIndex));
  if (ri === -1) return { events: [], records: [] };
  const season = typeof world.season === 'number' ? world.season : seasonOfDay(dayIndex);
  const events = [];
  let state = world.cross?.[EVENT_ID];
  if (!state || state.season !== season) {
    events.push(...freezeQualifiers(world, season, { dayIndex }).events);
    state = world.cross[EVENT_ID];
  }
  // Catch up any earlier round that was missed, then race today's (never re-race a done round).
  while (state.bracket.rounds.length <= ri) {
    events.push(...runRound(world, state, state.bracket.rounds.length, rng));
  }
  return { events, records: [crossRecord(state)] };
}

/** A whole edition in one go (bootstrap / tests). Does not mutate the world. */
export function simulateEdition(world, season, rng) {
  const state = createEdition(world, season);
  const events = [qualifiersEvent(state)];
  for (let ri = 0; ri < 3; ri++) events.push(...runRound(world, state, ri, rng));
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
    result: state.bracket,
  };
}

/** Legacy championsLeague/data.js export set built from an edition state. */
export function legacyView(state) {
  return {
    EVENT_NAME: CROSS_EVENTS[EVENT_ID].name,
    EVENT_SHORT: CROSS_EVENTS[EVENT_ID].short,
    SEASON_LABEL: state.label,
    QUALIFICATION_NOTE,
    QUALIFIER_COUNTS: state.counts,
    QUALIFIERS: state.qualifiers,
    SEEDED: state.seeded,
    BRACKET: state.bracket,
    CHAMPION: state.bracket.champion,
  };
}
