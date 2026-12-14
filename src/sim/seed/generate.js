// Seed generation for every league not covered by the static data (DESIGN.md §3.12).
//
//   generateLeagueRoster({ discipline, tier, count, existingNames, rng, counters?, leagueTeams?, season? }) → { teams, people }
//       `count` new teams for one league, each with a full lineup (race seats, reserve, rally co-driver).
//       teams / people are arrays in creation order; generated teams are created in pace order (fastest first).
//   fillMissingSeats({ team, people, taken, rng, counters, season? }) → Person[]   (reserve / race / co-driver gaps)
//   generateFreeAgents({ discipline, count, role?, taken, rng, counters, season? }) → Person[]
//   seedUniverse({ staticSeed, rng, season? }) → { teams, people, contracts, counters, history, tierMeans }
//       The full day-0 roster: static tiers 1–2 of gp/endurance/rally (fromStatic, legacyId preserved), every other
//       team generated, reserves everywhere, an FA pool of 20 drivers per discipline + 10 rally co-drivers,
//       one active contract per seated person, prestige / budget by pace rank, tierMeans per league.
//
// `existingNames` / `taken` is a registry from people/generate.js#makeTaken() (a plain Set of person names is
// accepted by generateLeagueRoster too). Ids come from `counters` (world.counters shape), so the seed allocates
// 'p00001'…, 't0001'…, 'k000001'… in a deterministic order.
//
// Determinism: seedUniverse derives one independent stream per scope ('static', 'league:<id>', 'reserves:<id>',
// 'fa:<d>', 'contracts') from the passed rng, so adding a scope never shifts another.

import {
  DISCIPLINES, TIERS, ROSTER, ENDURANCE_CLASSES, leagueId as toLeagueId,
} from '../config/universe.js';
import { mulberry32, hash32, gaussian, randInt, chance, compareIds, sortedIds } from '../rng.js';
import {
  generatePerson, generateTeam, makeTaken, pickNumber, nextPersonId, nextTeamId, nextContractId,
  PYRAMID, prestigeFor, budgetFor,
} from '../people/generate.js';
import { fromStatic } from './fromStatic.js';

const round1 = (x) => Math.round(x * 10) / 10;
const clamp = (x, lo, hi) => Math.min(hi, Math.max(lo, x));
const newCounters = () => ({ person: 0, team: 0, contract: 0, bid: 0, saga: 0, transfer: 0 });
const NUMBERED = new Set(['gp', 'touring', 'drift']);

/** FA pool sizes (§3.12). */
export const FA_POOL = Object.freeze({ drivers: 20, codrivers: 10 });
/** Free agents: a broad mix of out-of-seat veterans and fringe youngsters. */
export const FA_PROFILE = Object.freeze({ skill: [46, 9], ages: [18, 36] });

const asRegistry = (t) => (t instanceof Set ? { ...makeTaken(), people: t } : (t ?? makeTaken()));

/**
 * n draws of N(mean, sd), shifted so their sample mean is exactly `mean` (stratified pyramid: a generated league's
 * mean pace / race-seat skill is always the §3.12 target, so tier means strictly decrease for every seed).
 */
export function centeredDraws(rng, n, mean, sd) {
  const xs = [];
  for (let i = 0; i < n; i++) xs.push(mean + gaussian(rng, sd));
  if (!n) return xs;
  const shift = mean - xs.reduce((a, b) => a + b, 0) / n;
  return xs.map((x) => x + shift);
}

/** Skill draw parameters for a seat. */
function seatSkill(tier, seat) {
  const pyr = PYRAMID[tier];
  if (seat === 'reserve') return pyr.reserve;
  if (seat === 'codriver') return [pyr.skill[0] - 4, pyr.skill[1]];
  return pyr.skill;
}

function newPerson({ discipline, tier, role, seat, taken, rng, counters, season, team, skill }) {
  const [mean, sd] = skill != null ? [skill, 0] : seatSkill(tier, seat);
  const p = generatePerson({ discipline, tier, role, skillMean: mean, skillSd: sd, rng, taken: taken.people, season,
    id: nextPersonId(counters) });
  if (team) {
    p.status = 'active';
    p.teamId = team.id;
    p.seat = seat;
    if (NUMBERED.has(discipline) && role === 'driver') p.number = pickNumber(rng, taken.league(team.leagueId).driverNumbers, 2, 99);
  }
  return p;
}

/**
 * Fills every empty seat of one team (race seats up to ROSTER, reserve, rally co-driver) with generated people.
 * Mutates team.lineup. Returns the new people (creation order: race, co-driver, reserve).
 */
export function fillMissingSeats({ team, taken, rng, counters = newCounters(), season = 0 }) {
  const reg = asRegistry(taken);
  const d = team.discipline;
  const tier = Number(team.leagueId.split('-')[1]);
  const roster = ROSTER[d];
  const out = [];
  while (team.lineup.race.length < roster.raceSeats) {
    const p = newPerson({ discipline: d, tier, role: 'driver', seat: 'race', taken: reg, rng, counters, season, team });
    team.lineup.race.push(p.id);
    out.push(p);
  }
  if (d === 'rally' && !team.lineup.codriver) {
    const p = newPerson({ discipline: d, tier, role: 'codriver', seat: 'codriver', taken: reg, rng, counters, season, team });
    team.lineup.codriver = p.id;
    out.push(p);
  }
  if (roster.reserve && !team.lineup.reserve) {
    const p = newPerson({ discipline: d, tier, role: 'driver', seat: 'reserve', taken: reg, rng, counters, season, team });
    team.lineup.reserve = p.id;
    out.push(p);
  }
  return out;
}

/** Class slots still free in an endurance league, in ENDURANCE_CLASSES order (faster class first). */
function classSlots(leagueTeams, count) {
  const want = ROSTER.endurance.classes;
  const slots = [];
  for (const cls of ENDURANCE_CLASSES) {
    const have = leagueTeams.filter((t) => t.class === cls).length;
    for (let i = have; i < want[cls]; i++) slots.push(cls);
  }
  if (slots.length !== count) throw new Error(`generateLeagueRoster: endurance count ${count} ≠ free class slots ${slots.length}`);
  return slots;
}

/**
 * Generates `count` complete teams for one league (§3.12 pyramid). Paces are drawn first and sorted so that the
 * creation order is the pace order; endurance Prototype slots get the faster cars. Race drivers are drawn as a
 * pool, sorted by skill + N(0,4) and dealt to teams in pace order (better teams sign better drivers).
 */
export function generateLeagueRoster({ discipline, tier, count, existingNames, rng, counters = newCounters(), leagueTeams = [], season = 0 }) {
  const reg = asRegistry(existingNames);
  const lid = toLeagueId(discipline, tier);
  const roster = ROSTER[discipline];
  const [pm, psd, plo, phi] = PYRAMID[tier].pace;
  const paces = centeredDraws(rng, count, pm, psd).map((x) => round1(clamp(x, plo, phi)));
  paces.sort((a, b) => b - a);
  const classes = discipline === 'endurance' ? classSlots(leagueTeams, count) : null;

  const teams = [];
  for (let i = 0; i < count; i++) {
    const team = generateTeam({ discipline, tier, cls: classes?.[i], rng, taken: reg, id: nextTeamId(counters), pace: paces[i] });
    teams.push(team);
  }

  // Race drivers: draw the pool, then deal by (skill + noise) to teams in pace order.
  const [sm, ssd] = PYRAMID[tier].skill;
  const skills = centeredDraws(rng, count * roster.raceSeats, sm, ssd);
  const drivers = skills.map((skill) => newPerson({ discipline, tier, role: 'driver', seat: 'race', taken: reg, rng, counters, season,
    team: null, skill }));
  const keyed = drivers.map((p) => ({ p, k: p.skills[discipline] + gaussian(rng, 4) }));
  keyed.sort((a, b) => b.k - a.k || compareIds(a.p.id, b.p.id));
  const people = [...drivers];
  keyed.forEach(({ p }, i) => {
    const team = teams[Math.floor(i / roster.raceSeats)];
    p.status = 'active';
    p.teamId = team.id;
    p.seat = 'race';
    team.lineup.race.push(p.id);
  });
  // Driver numbers after dealing (stable: creation order).
  if (NUMBERED.has(discipline)) {
    const used = reg.league(lid).driverNumbers;
    for (const p of drivers) p.number = pickNumber(rng, used, 2, 99);
  }
  for (const team of teams) people.push(...fillMissingSeats({ team, taken: reg, rng, counters, season }));
  return { teams, people };
}

/** Free agents for one discipline: status 'free_agent', no team. */
export function generateFreeAgents({ discipline, count, role = 'driver', taken, rng, counters = newCounters(), season = 0 }) {
  const reg = asRegistry(taken);
  const out = [];
  for (let i = 0; i < count; i++) {
    const age = randInt(rng, FA_PROFILE.ages[0], FA_PROFILE.ages[1]);
    const [mean, sd] = role === 'codriver' ? [FA_PROFILE.skill[0] - 4, FA_PROFILE.skill[1]] : FA_PROFILE.skill;
    const p = generatePerson({ discipline, tier: 3, role, age, skillMean: mean, skillSd: sd, rng, taken: reg.people, season,
      id: nextPersonId(counters) });
    p.status = 'free_agent';
    out.push(p);
  }
  return out;
}

// ---------------------------------------------------------------- contracts (seed only)

/** Mirror of market/valuation.js fairSalary (§3.11): 2·1.07^(value − 40) k Cr per season. */
export const seedSalary = (value) => round1(2 * 1.07 ** (value - 40));
/** Mirror of market/valuation.js releaseClause (§3.11). */
export const seedReleaseClause = (salary, years, tier) => round1(salary * years * (tier === 1 ? 1.5 : 1.0));

function seatContract(person, team, rng, counters, season) {
  const tier = Number(team.leagueId.split('-')[1]);
  const years = randInt(rng, 1, 3);
  const skill = person.skills[person.primary] ?? 0;
  const salary = seedSalary(person.seat === 'race' || person.seat === 'codriver' ? skill : skill - 3);
  return {
    id: nextContractId(counters), personId: person.id, teamId: team.id, seat: person.seat, salary,
    startSeason: season, endSeason: season + years,
    releaseClause: seedReleaseClause(salary, years, tier),
    relegationRelease: tier <= 3 && chance(rng, 0.25),
    signedDay: 0,
  };
}

// ---------------------------------------------------------------- the whole universe

/** Pace-rank prestige and budget for every team of one league (ties by id). */
function rankLeague(teams, tier) {
  const sorted = [...teams].sort((a, b) => b.pace - a.pace || compareIds(a.id, b.id));
  const n = sorted.length;
  sorted.forEach((t, i) => {
    const rankPct = n > 1 ? 1 - i / (n - 1) : 1;
    t.prestige = prestigeFor(tier, rankPct);
    t.budget = budgetFor(tier, t.prestige);
  });
}

const mean = (xs) => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : 0);

/** tierMeans[leagueId] = { pace: mean team pace, skill: mean race-seat primary skill }. */
export function computeTierMeans(teams, people) {
  const out = {};
  for (const d of DISCIPLINES) {
    for (const t of TIERS) {
      const lid = toLeagueId(d, t);
      const lt = Object.values(teams).filter((x) => x.leagueId === lid);
      const skills = lt.flatMap((x) => x.lineup.race.map((pid) => people[pid].skills[d]));
      out[lid] = { pace: round1(mean(lt.map((x) => x.pace))), skill: round1(mean(skills)) };
    }
  }
  return out;
}

export function seedUniverse({ staticSeed, rng, season = 0 }) {
  if (!staticSeed) throw new Error('seedUniverse: staticSeed is required');
  const base = Math.floor(rng() * 4294967296);
  const sub = (scope) => mulberry32(hash32(`${base}|seed|${scope}`));
  const counters = newCounters();
  const taken = makeTaken();

  const st = fromStatic(staticSeed, sub('static'), { counters, taken, season });
  const teams = { ...st.teams };
  const people = { ...st.people };

  for (const d of DISCIPLINES) {
    for (const t of TIERS) {
      const lid = toLeagueId(d, t);
      const existing = sortedIds(teams).map((id) => teams[id]).filter((x) => x.leagueId === lid);
      const need = ROSTER[d].teams - existing.length;
      if (need > 0) {
        const r = generateLeagueRoster({ discipline: d, tier: t, count: need, existingNames: taken, rng: sub(`league:${lid}`), counters, leagueTeams: existing, season });
        for (const x of r.teams) teams[x.id] = x;
        for (const p of r.people) people[p.id] = p;
      }
      const rr = sub(`reserves:${lid}`);
      for (const team of existing) {
        for (const p of fillMissingSeats({ team, taken, rng: rr, counters, season })) people[p.id] = p;
      }
      rankLeague(sortedIds(teams).map((id) => teams[id]).filter((x) => x.leagueId === lid), t);
    }
  }

  for (const d of DISCIPLINES) {
    const fr = sub(`fa:${d}`);
    for (const p of generateFreeAgents({ discipline: d, count: FA_POOL.drivers, taken, rng: fr, counters, season })) people[p.id] = p;
    if (d === 'rally') {
      for (const p of generateFreeAgents({ discipline: d, count: FA_POOL.codrivers, role: 'codriver', taken, rng: fr, counters, season })) people[p.id] = p;
    }
  }

  const contracts = {};
  const cr = sub('contracts');
  for (const pid of sortedIds(people)) {
    const p = people[pid];
    if (!p.teamId) continue;
    const team = teams[p.teamId];
    const k = seatContract(p, team, cr, counters, season);
    contracts[k.id] = k;
    p.contractId = k.id;
    team.budgetUsed = round1(team.budgetUsed + k.salary);
  }

  return { teams, people, contracts, counters, history: st.history, tierMeans: computeTierMeans(teams, people) };
}
