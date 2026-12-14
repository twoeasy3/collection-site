// Person and team generation (DESIGN.md §3.11 rookies, §3.12 seed). Used by the seed (T7) and by the market's
// deadline-day / rookie generation (T8).
//
//   generatePerson({ discipline, tier, role, nationality?, age?, skillMean, skillSd, rng, taken, id?, season?, gender? }) → Person
//   generateTeam({ discipline, tier, cls?, rng, taken, id?, pace?, n? }) → Team (empty lineup)
//
// `taken` for generatePerson: a Set of person names (universe-unique; the new name is added to it), or a registry
// from makeTaken() (its `.people` set is used).
// `taken` for generateTeam: a registry from makeTaken(); per-league uniqueness (short code, livery, car number,
// car image) comes from `taken.league(leagueId)`, filled automatically. A plain Set is accepted as the team-name set.
//
// The returned objects follow types.js Person / Team exactly. `id` defaults to '' when not given (callers that own
// world.counters assign it: see nextPersonId / nextTeamId). Pure; all randomness through the passed rng, in a
// fixed draw order.

import { BASE_YEAR, DISCIPLINES, leagueId as toLeagueId } from '../config/universe.js';
import { gaussian, randInt, uniform, chance, pick } from '../rng.js';
import { drawName, pickNationality, NAME_POOLS } from '../names/pools.js';
import { generateTeamName, shortCode } from '../names/teamNames.js';
import { pickLivery, pickCarImage } from '../names/liveries.js';
import { VENUE_AFFINITY } from '../config/venues.js';

// ---------------------------------------------------------------- shared constants

/**
 * Discipline similarity — mirror of model/rating.js SIM (T6, §3.5). Duplicated so the seed does not depend on T6;
 * the seed test asserts the two stay equal once rating.js exists.
 */
export const SEED_SIM = Object.freeze({
  'gp|endurance': 0.85, 'gp|touring': 0.75, 'gp|rally': 0.45, 'gp|drift': 0.40,
  'endurance|touring': 0.80, 'endurance|rally': 0.50, 'endurance|drift': 0.45,
  'rally|touring': 0.55, 'rally|drift': 0.65, 'touring|drift': 0.60,
});
const CROSS_START_GAP = 30;   // RATING.CROSS_START_GAP (§3.5)

export function seedSimilarity(a, b) {
  if (a === b) return 1;
  return SEED_SIM[`${a}|${b}`] ?? SEED_SIM[`${b}|${a}`] ?? 0;
}

/** §3.5 crossSkillInitial: primarySkill − CROSS_START_GAP·(1 − SIM). */
export const crossSkillInitial = (primarySkill, d, primary) => primarySkill - CROSS_START_GAP * (1 - seedSimilarity(d, primary));

/**
 * Rating pyramid (§3.12). pace: [mean, sd, lo, hi]; skill: [mean, sd]; ages: [lo, hi]; reserve: [mean, sd].
 * Tier 1 pace clamps to 62–94; other tiers to DEV.TEAM_PACE MIN/MAX (20–99).
 */
export const PYRAMID = Object.freeze({
  1: Object.freeze({ pace: [80, 8, 62, 94], skill: [80, 7], ages: [21, 36], reserve: [62, 5] }),
  2: Object.freeze({ pace: [57, 5, 20, 99], skill: [56, 5], ages: [19, 30], reserve: [48, 5] }),
  3: Object.freeze({ pace: [44, 4, 20, 99], skill: [45, 5], ages: [18, 27], reserve: [38, 4] }),
  4: Object.freeze({ pace: [32, 4, 20, 99], skill: [35, 6], ages: [16, 22], reserve: [30, 4] }),
});

/** Reliability targets per tier (DEV.RELIABILITY.TARGET_T, §3.6). */
export const RELIABILITY_TARGET = Object.freeze({ 1: 88, 2: 82, 3: 76, 4: 70 });
/** §3.10 promotion.js prestige / budget bases. */
export const TIER_PRESTIGE = Object.freeze({ 1: 70, 2: 45, 3: 25, 4: 10 });
export const TIER_BASE = Object.freeze({ 1: 400, 2: 120, 3: 40, 4: 15 });

const SKILL_MIN = 10;
const SKILL_MAX = 99;
const CAREER_START_AGE = 17;
const STARTS_PER_YEAR = 12;

const clamp = (x, lo, hi) => Math.min(hi, Math.max(lo, x));
const round1 = (x) => Math.round(x * 10) / 10;

export const personIdOf = (n) => `p${String(n).padStart(5, '0')}`;
export const teamIdOf = (n) => `t${String(n).padStart(4, '0')}`;
export const contractIdOf = (n) => `k${String(n).padStart(6, '0')}`;
/** Increments counters.person and returns the new id ('p00001'). */
export const nextPersonId = (counters) => personIdOf(++counters.person);
export const nextTeamId = (counters) => teamIdOf(++counters.team);
export const nextContractId = (counters) => contractIdOf(++counters.contract);

/** §3.12 prestige: TIER_PRESTIGE + 20·rankPct (+ title bonus); §3.10 budget: TIER_BASE·(0.7 + 0.6·prestige/100). */
export function prestigeFor(tier, rankPct, titlesLast10 = 0) {
  return round1(clamp(TIER_PRESTIGE[tier] + 20 * rankPct + 2 * Math.min(titlesLast10, 5), 0, 100));
}
export const budgetFor = (tier, prestige) => round1(TIER_BASE[tier] * (0.7 + 0.6 * prestige / 100));

/** Seed consistency (§3.12): 60 + 0.5·(skill − 70) + N(0,5), +15 for "consistent/steady" notes; clamped 5..99. One gaussian. */
export function seedConsistency(skill, note, rng) {
  const bonus = /consisten|steady/i.test(note ?? '') ? 15 : 0;
  return round1(clamp(60 + 0.5 * (skill - 70) + gaussian(rng, 5) + bonus, 5, 99));
}

/**
 * Potential (0..100 scale, ≥ skill): young people get headroom. Rookies (age ≤ 20) follow §3.11:
 * min(97, skill + 10 + U(0, 40)). One draw.
 */
export function seedPotential(skill, age, rng) {
  let p;
  if (age <= 20) p = skill + 10 + uniform(rng, 0, 40);
  else if (age <= 24) p = skill + 4 + uniform(rng, 0, 20);
  else if (age <= 28) p = skill + uniform(rng, 0, 8);
  else p = skill + uniform(rng, 0, 2);
  return round1(Math.max(skill, Math.min(97, p)));
}

/** Estimated career starts in the primary discipline at seed time. */
export const seedStarts = (age) => Math.max(0, age - CAREER_START_AGE) * STARTS_PER_YEAR;

/** Random affinity for every discipline (fixed key order: gp, rally, touring, drift). 4 draws. */
export function randomAffinity(rng) {
  const out = {};
  for (const d of ['gp', 'rally', 'touring', 'drift']) out[d] = pick(rng, VENUE_AFFINITY[d].values);
  return out;
}

/** Off-discipline skills: crossSkillInitial ± N(0,3) for every discipline ≠ primary, in DISCIPLINES order. */
export function crossSkills(primary, primarySkill, rng) {
  const skills = {};
  for (const d of DISCIPLINES) {
    if (d === primary) skills[d] = primarySkill;
    else skills[d] = round1(clamp(crossSkillInitial(primarySkill, d, primary) + gaussian(rng, 3), SKILL_MIN, SKILL_MAX));
  }
  return skills;
}

const round2 = (x) => Math.round(x * 100) / 100;
const randomTraits = (rng) => ({
  ambition: round2(rng()),
  loyalty: round2(rng()),
  greed: round2(rng()),
  disciplineLoyalty: round2(rng()),
});

/** Name set from a Set or a makeTaken() registry. */
const personSet = (taken) => (taken instanceof Set ? taken : taken?.people);

/**
 * Builds a complete Person around already-decided identity and rating values. Shared by generatePerson and
 * seed/fromStatic. Draw order: consistency, potential, cross skills (drivers), affinity, traits.
 */
export function buildPerson({ id = '', legacyId, first, last, name, gender, nationality, age, season = 0, role = 'driver',
  primary, skill, note = '', number = null, rng, affinity, potential, consistency }) {
  const cons = consistency ?? seedConsistency(skill, note, rng);
  const pot = potential ?? seedPotential(skill, age, rng);
  const skills = role === 'codriver' ? { rally: skill } : crossSkills(primary, skill, rng);
  const aff = role === 'codriver' ? {} : { ...randomAffinity(rng), ...(affinity ?? {}) };
  const traits = randomTraits(rng);
  const starts = role === 'codriver' ? { rally: seedStarts(age) } : { [primary]: seedStarts(age) };
  const person = {
    id, name, first, last, gender, nationality,
    birthYear: BASE_YEAR + season - age,
    role, primary: role === 'codriver' ? 'rally' : primary,
    skills, starts,
    potential: pot, consistency: cons,
    affinity: aff, traits,
    form: 0, morale: 55, recentResiduals: [],
    status: 'free_agent', injury: null,
    teamId: null, seat: null, contractId: null,
    number, note, seasonsUnsigned: 0, bannedLeagueThisSeason: null,
  };
  if (legacyId) person.legacyId = legacyId;
  return person;
}

/**
 * Generates one person (§3.11 / §3.12).
 * Defaults: role 'driver'; nationality from NATIONALITY_WEIGHTS[discipline]; age U(tier age band);
 * skillMean/skillSd from PYRAMID[tier].skill. Gender 70/30 m/f. Adds the name to `taken`.
 * Draw order (MUST stay stable within an ENGINE_VERSION): nationality?, gender, name, age?, skill, consistency,
 * potential, cross skills, affinity, traits.
 * @returns {import('../types.js').Person}
 */
export function generatePerson({ discipline, tier = 4, role = 'driver', nationality, age, skillMean, skillSd, rng, taken,
  id = '', season = 0, gender, note = '' }) {
  if (!rng) throw new Error('generatePerson: rng is required');
  const primary = role === 'codriver' ? 'rally' : discipline;
  const nat = nationality && NAME_POOLS[nationality] ? nationality : (nationality ?? pickNationality(rng, primary));
  const g = gender ?? (chance(rng, 0.3) ? 'f' : 'm');
  const names = personSet(taken);
  const { first, last, name } = drawName(rng, nat, g, names);
  if (names) names.add(name);
  const band = PYRAMID[tier]?.ages ?? PYRAMID[4].ages;
  const a = age ?? randInt(rng, band[0], band[1]);
  const mean = skillMean ?? PYRAMID[tier]?.skill[0] ?? 35;
  const sd = skillSd ?? PYRAMID[tier]?.skill[1] ?? 6;
  const skill = round1(clamp(mean + gaussian(rng, sd), SKILL_MIN, SKILL_MAX));
  return buildPerson({ id, first, last, name, gender: g, nationality: nat, age: a, season, role, primary, skill, note, rng });
}

// ---------------------------------------------------------------- teams

/**
 * Name registry shared by a whole seed / market run.
 *   people: Set of person + principal names (universe-unique)
 *   teams: Set of team names (universe-unique)
 *   league(id): per-league { shorts:Set, liveries:Set, carNumbers:Set, carImages:Set, driverNumbers:Set, generated:number }
 */
export function makeTaken() {
  const leagues = new Map();
  return {
    people: new Set(),
    teams: new Set(),
    league(id) {
      if (!leagues.has(id)) {
        leagues.set(id, { shorts: new Set(), liveries: new Set(), carNumbers: new Set(), carImages: new Set(), driverNumbers: new Set(), generated: 0 });
      }
      return leagues.get(id);
    },
  };
}

/** Registers an existing team (static or loaded) in a registry so generated ones avoid its name/short/livery/numbers. */
export function registerTeam(taken, team) {
  taken.teams.add(team.name);
  if (team.principal) taken.people.add(team.principal);
  const lg = taken.league(team.leagueId);
  lg.shorts.add(team.short);
  lg.liveries.add(`${team.colors[0]}|${team.colors[1]}`.toLowerCase());
  if (team.carNumber != null) lg.carNumbers.add(team.carNumber);
  if (team.carImageId != null) lg.carImages.add(team.carImageId);
}

/** Unique number in 2..99 for a league set (one draw + deterministic probing). */
export function pickNumber(rng, used, lo = 2, hi = 99) {
  const span = hi - lo + 1;
  const start = randInt(rng, lo, hi);
  for (let k = 0; k < span; k++) {
    const n = lo + ((start - lo + k) % span);
    if (!used.has(n)) { used.add(n); return n; }
  }
  return null;
}

/**
 * Generates one team (§3.12): name + 3-letter short (unique in league), country from the discipline's nationality
 * weights, principal from that country's name pool, curated livery (no repeat in league), car image from
 * CAR_IMAGE_POOL, car number unique in league, pace (given, or drawn from PYRAMID[tier].pace),
 * reliability TARGET_T[tier] + N(0,4), scouting U(20,80), prestige/budget at mid-table (the seed re-ranks).
 * Draw order: name, country, principal gender, principal name, livery, car number, pace?, reliability, scouting.
 * @returns {import('../types.js').Team}
 */
export function generateTeam({ discipline, tier, cls, rng, taken, id = '', pace, n }) {
  if (!rng) throw new Error('generateTeam: rng is required');
  const reg = taken instanceof Set ? { ...makeTaken(), teams: taken } : (taken ?? makeTaken());
  const lid = toLeagueId(discipline, tier);
  const lg = reg.league(lid);
  const name = generateTeamName(rng, discipline, { cls, takenNames: reg.teams });
  reg.teams.add(name);
  const short = shortCode(name, lg.shorts);
  lg.shorts.add(short);
  const country = pickNationality(rng, discipline);
  const pg = chance(rng, 0.3) ? 'f' : 'm';
  const principal = drawName(rng, country, pg, reg.people).name;
  reg.people.add(principal);
  const colors = pickLivery(rng, lg.liveries);
  const carNumber = pickNumber(rng, lg.carNumbers, 2, 99);
  const idx = n ?? lg.generated;
  lg.generated += 1;
  const carImageId = pickCarImage(discipline, tier, idx, lg.carImages);
  const [pm, psd, plo, phi] = PYRAMID[tier].pace;
  const p = pace ?? round1(clamp(pm + gaussian(rng, psd), plo, phi));
  const reliability = round1(clamp(RELIABILITY_TARGET[tier] + gaussian(rng, 4), 40, 99));
  const scouting = round1(uniform(rng, 20, 80));
  const prestige = prestigeFor(tier, 0.5);
  const team = {
    id, discipline, leagueId: lid, name, short, country, principal, colors,
    ...(discipline === 'endurance' ? { class: cls ?? 'Prototype' } : {}),
    carNumber, carImageId,
    pace: round1(p), reliability, prestige, budget: budgetFor(tier, prestige), budgetUsed: 0, scouting,
    lineup: discipline === 'rally' ? { race: [], reserve: null, codriver: null } : { race: [], reserve: null },
    titles: [],
  };
  return team;
}
