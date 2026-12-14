// Static universe → sim objects (DESIGN.md §3.12).
//
//   fromStatic(staticSeed, rng, { counters?, taken?, season? }) → { teams, people, history }
//
// staticSeed is src/sim/seed/static-seed.json (written by scripts/sim/export-static-seed.mjs).
// - Solaris tier 1/2 → gp-1 / gp-2, Horizon → endurance-1/2, Ridgeline crews → rally-1/2.
// - Every static team / driver keeps its `legacyId` ('t1', 'u3d1', 'r1', 'r1:driver', 'r1:codriver', ...),
//   name, nationality, rating (skill / pace), number, colours, car image, class and car number.
// - Each Ridgeline crew becomes a team (pace = crew.pace) plus a `driver` (skill = crew.pace,
//   affinity.rally = strongSurface) and a `codriver` (skill = pace − 4 + N(0,2)).
// - Gender: names/pools.js GENDER_OVERRIDES (hand-checked) then pool lookup.
// - Consistency: 60 + 0.5·(skill − 70) + N(0,5), +15 for notes matching /consisten|steady/i.
// - Static drivers without an age (rally crews) get one from the tier's age band.
//
// Lineups (race / codriver seats) are filled; reserves are NOT (seed/generate.js adds them). People start with
// status 'active' and seat set; contracts are created by seed/generate.js#seedUniverse.
// teams / people are Records keyed by the new ids ('t0001' / 'p00001'), allocated from `counters` in static order.
//
// history: { idMap: { teams, people }, seasons: { [leagueId]: Season0 }, cross: { championsLeague, worldCup } }
//   Season0 = { leagueId, discipline, tier, season: 0, label, staticLeagueName, staticLeagueShort,
//               rounds: [{ round, calendarRound, venue, compact }], final: {...} }   (all ids mapped to sim ids)
//   compact follows §3.8 per discipline; fields the static model never produced are empty
//   (gp gridOrder: null, dnf: {}, subs: []; rally gaps/stageWins/dnf: {}).

import { leagueId, BASE_YEAR } from '../config/universe.js';
import { gaussian, randInt, uniform } from '../rng.js';
import { splitName, genderOfFirstName, drawName } from '../names/pools.js';
import { shortCode } from '../names/teamNames.js';
import {
  buildPerson, makeTaken, registerTeam, nextPersonId, nextTeamId, pickNumber,
  PYRAMID, RELIABILITY_TARGET, prestigeFor, budgetFor,
} from '../people/generate.js';
import { STATIC_ROUND_MAP } from '../config/venues.js';

const round1 = (x) => Math.round(x * 10) / 10;
const clamp = (x, lo, hi) => Math.min(hi, Math.max(lo, x));
const newCounters = () => ({ person: 0, team: 0, contract: 0, bid: 0, saga: 0, transfer: 0 });

/** Every static person / principal / team name, so generated names never collide with them. */
export function staticNames(staticSeed) {
  const people = [];
  const teams = [];
  for (const d of ['gp', 'endurance']) {
    for (const t of ['tier1', 'tier2']) {
      for (const tm of staticSeed[d][t].teams) { teams.push(tm.name); people.push(tm.principal); }
      for (const dr of staticSeed[d][t].drivers) people.push(dr.name);
    }
  }
  for (const t of ['tier1', 'tier2']) {
    for (const c of staticSeed.rally[t].crews) { teams.push(c.team); people.push(c.driver, c.coDriver); }
  }
  return { people, teams };
}

/** Non-static fields every seeded team gets: reliability, scouting (2 draws). */
function teamExtras(tier, rng) {
  const reliability = round1(clamp(RELIABILITY_TARGET[tier] + gaussian(rng, 4), 40, 99));
  const scouting = round1(uniform(rng, 20, 80));
  return { reliability, scouting };
}

export function fromStatic(staticSeed, rng, { counters = newCounters(), taken = makeTaken(), season = 0 } = {}) {
  const teams = {};
  const people = {};
  const idMap = { teams: {}, people: {} };

  const names = staticNames(staticSeed);
  for (const n of names.people) taken.people.add(n);
  for (const n of names.teams) taken.teams.add(n);

  const addTeam = (team) => { teams[team.id] = team; idMap.teams[team.legacyId] = team.id; registerTeam(taken, team); return team; };
  const addPerson = (p) => { people[p.id] = p; idMap.people[p.legacyId] = p.id; return p; };

  const staticPerson = ({ legacyId, fullName, nationality, age, skill, discipline, role = 'driver', note = '', number = null, affinity, teamId, seat }) => {
    const { first, last } = splitName(fullName);
    const gender = genderOfFirstName(first, nationality);
    const p = buildPerson({
      id: nextPersonId(counters), legacyId, first, last, name: fullName, gender, nationality, age, season, role,
      primary: discipline, skill, note, number, rng, affinity,
    });
    p.status = 'active';
    p.teamId = teamId;
    p.seat = seat;
    return addPerson(p);
  };

  // ---------------------------------------------------------------- GP (Solaris) and Endurance (Horizon)
  for (const discipline of ['gp', 'endurance']) {
    for (const [tierKey, tier] of [['tier1', 1], ['tier2', 2]]) {
      const src = staticSeed[discipline][tierKey];
      const lid = leagueId(discipline, tier);
      const lg = taken.league(lid);
      for (const st of src.teams) {
        const team = {
          id: nextTeamId(counters), legacyId: st.id, discipline, leagueId: lid,
          name: st.name, short: st.short, country: st.country, principal: st.principal,
          colors: [st.colorPrimary, st.colorSecondary],
          ...(discipline === 'endurance' ? { class: st.class } : {}),
          carNumber: discipline === 'endurance' ? st.car : null,
          carImageId: st.carImageId ?? null,
          pace: st.pace,
          ...teamExtras(tier, rng),
          prestige: prestigeFor(tier, 0.5), budget: 0, budgetUsed: 0,
          lineup: { race: [], reserve: null },
          titles: [],
        };
        team.budget = budgetFor(tier, team.prestige);
        addTeam(team);
        for (const dr of src.drivers.filter((x) => x.teamId === st.id)) {
          if (dr.number != null) lg.driverNumbers.add(dr.number);
          const affinity = /wet/i.test(dr.note ?? '') ? { touring: 'wet' } : undefined;
          const p = staticPerson({
            legacyId: dr.id, fullName: dr.name, nationality: dr.nationality, age: dr.age, skill: dr.skill, discipline,
            note: dr.note ?? '', number: dr.number ?? null, affinity, teamId: team.id, seat: 'race',
          });
          team.lineup.race.push(p.id);
        }
      }
      // GP teams have no static car number: give each a unique one now (after registering every static team).
      if (discipline === 'gp') {
        for (const st of src.teams) {
          const team = teams[idMap.teams[st.id]];
          team.carNumber = pickNumber(rng, lg.carNumbers, 2, 99);
        }
      }
    }
  }

  // ---------------------------------------------------------------- Rally (Ridgeline crews)
  for (const [tierKey, tier] of [['tier1', 1], ['tier2', 2]]) {
    const lid = leagueId('rally', tier);
    const lg = taken.league(lid);
    for (const crew of staticSeed.rally[tierKey].crews) {
      const short = shortCode(crew.team, lg.shorts);
      const pg = rng() < 0.3 ? 'f' : 'm';
      const principal = drawName(rng, crew.country, pg, taken.people).name;
      taken.people.add(principal);
      const team = {
        id: nextTeamId(counters), legacyId: crew.id, discipline: 'rally', leagueId: lid,
        name: crew.team, short, country: crew.country, principal,
        colors: [crew.colorPrimary, crew.colorSecondary],
        carNumber: pickNumber(rng, lg.carNumbers, 2, 99),
        carImageId: crew.carImageId ?? null,
        pace: crew.pace,
        ...teamExtras(tier, rng),
        prestige: prestigeFor(tier, 0.5), budget: 0, budgetUsed: 0,
        lineup: { race: [], reserve: null, codriver: null },
        titles: [],
      };
      team.budget = budgetFor(tier, team.prestige);
      addTeam(team);
      const [alo, ahi] = PYRAMID[tier].ages;
      const driverAge = randInt(rng, alo, ahi);
      const driver = staticPerson({
        legacyId: `${crew.id}:driver`, fullName: crew.driver, nationality: crew.driverNat, age: driverAge, skill: crew.pace,
        discipline: 'rally', affinity: { rally: crew.strongSurface }, teamId: team.id, seat: 'race',
      });
      const coAge = randInt(rng, alo, ahi + 4);
      const coSkill = round1(clamp(crew.pace - 4 + gaussian(rng, 2), 10, 99));
      const codriver = staticPerson({
        legacyId: `${crew.id}:codriver`, fullName: crew.coDriver, nationality: crew.coDriverNat, age: coAge, skill: coSkill,
        discipline: 'rally', role: 'codriver', teamId: team.id, seat: 'codriver',
      });
      team.lineup.race.push(driver.id);
      team.lineup.codriver = codriver.id;
    }
  }

  const history = buildHistory(staticSeed, { teams, people, idMap, season });
  return { teams, people, history };
}

// ---------------------------------------------------------------- season-0 history

const mapIds = (arr, m) => arr.map((id) => m[id]);
const mapKeys = (obj, m) => Object.fromEntries(Object.entries(obj).map(([k, v]) => [m[k], v]));
const mapRows = (rows, m) => rows.map((r) => ({ ...r, id: m[r.id] }));

function gpHistory(src, tier, idMap) {
  const P = idMap.people;
  const T = idMap.teams;
  const rounds = src.season.races.map((race) => {
    const { raceOrder, racePoints, sprintOrder, sprintPoints, fastestLapDriver, ...venue } = race;
    const compact = {
      round: race.round,
      gridOrder: null,
      ...(sprintOrder ? { sprintOrder: mapIds(sprintOrder, P), sprintPoints: mapKeys(sprintPoints, P) } : {}),
      raceOrder: mapIds(raceOrder, P),
      racePoints: mapKeys(racePoints, P),
      fastestLapDriver: P[fastestLapDriver],
      dnf: {},
      subs: [],
    };
    return { round: race.round, calendarRound: STATIC_ROUND_MAP.gp[race.round], venue, compact };
  });
  return {
    rounds,
    final: { drivers: mapRows(src.season.finalDriverStandings, P), teams: mapRows(src.season.finalTeamStandings, T) },
  };
}

function enduranceHistory(src, idMap, teams) {
  const P = idMap.people;
  const T = idMap.teams;
  const rounds = src.season.races.map((race) => {
    const { classOrders, classPoints, ...venue } = race;
    const crews = {};
    const orders = {};
    const points = {};
    for (const cls of Object.keys(classOrders)) {
      orders[cls] = mapIds(classOrders[cls], T);
      points[cls] = mapKeys(classPoints[cls], T);
      for (const tid of orders[cls]) crews[tid] = [...teams[tid].lineup.race];
    }
    const compact = { round: race.round, classOrders: orders, classPoints: points, crews, dnf: {}, overallWinner: orders.Prototype?.[0] ?? null };
    return { round: race.round, calendarRound: STATIC_ROUND_MAP.endurance[race.round], venue, compact };
  });
  const classes = Object.fromEntries(Object.entries(src.season.finalStandings).map(([cls, rows]) => [cls, mapRows(rows, T)]));
  const drivers = Object.entries(src.season.finalDriverPoints)
    .map(([id, pts]) => ({ id: P[id], points: pts }))
    .sort((a, b) => b.points - a.points || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  return { rounds, final: { classes, drivers, driverPoints: mapKeys(src.season.finalDriverPoints, P) } };
}

function rallyHistory(src, idMap, teams) {
  const T = idMap.teams;
  const rounds = src.season.rallies.map((rally) => {
    const { overallOrder, overallPoints, powerStageOrder, powerStagePoints, ...venue } = rally;
    const order = mapIds(overallOrder, T);
    const lineups = Object.fromEntries(order.map((tid) => [tid, { driver: teams[tid].lineup.race[0], codriver: teams[tid].lineup.codriver }]));
    const compact = {
      round: rally.round,
      overallOrder: order, overallPoints: mapKeys(overallPoints, T),
      powerStageOrder: mapIds(powerStageOrder, T), powerStagePoints: mapKeys(powerStagePoints, T),
      gaps: {}, stageWins: {}, lineups, dnf: {},
    };
    return { round: rally.round, calendarRound: STATIC_ROUND_MAP.rally[rally.round], venue, compact };
  });
  const crewRows = src.season.finalStandings.map((r) => ({ ...r, id: T[r.id] }));
  return {
    rounds,
    final: {
      teams: crewRows,
      drivers: crewRows.map((r) => ({ id: teams[r.id].lineup.race[0], points: r.points, wins: r.wins })),
      codrivers: crewRows.map((r) => ({ id: teams[r.id].lineup.codriver, points: r.points, wins: r.wins })),
    },
  };
}

const LEGACY_PERSON = {
  solaris: (id) => id,
  horizon: (id) => id,
  ridgeline: (id) => `${id}:driver`,
};

/** 'solaris-d1' → sim person id (via legacy key + legacy id). */
function qualifierPersonId(qid, idMap) {
  const dash = qid.indexOf('-');
  const key = qid.slice(0, dash);
  const legacy = qid.slice(dash + 1);
  return idMap.people[(LEGACY_PERSON[key] ?? ((x) => x))(legacy)] ?? null;
}

function buildHistory(staticSeed, { teams, idMap, season }) {
  const seasons = {};
  const meta = (discipline, tier, src) => ({
    leagueId: leagueId(discipline, tier), discipline, tier, season,
    label: src.seasonLabel, staticLeagueName: src.leagueName, staticLeagueShort: src.leagueShort,
  });
  for (const [k, tier] of [['tier1', 1], ['tier2', 2]]) {
    const gp = staticSeed.gp[k];
    seasons[leagueId('gp', tier)] = { ...meta('gp', tier, gp), ...gpHistory(gp, tier, idMap) };
    const en = staticSeed.endurance[k];
    seasons[leagueId('endurance', tier)] = { ...meta('endurance', tier, en), ...enduranceHistory(en, idMap, teams) };
    const rl = staticSeed.rally[k];
    seasons[leagueId('rally', tier)] = { ...meta('rally', tier, rl), ...rallyHistory(rl, idMap, teams) };
  }

  const withPerson = (q) => ({ ...q, personId: qualifierPersonId(q.id, idMap) });
  const cl = staticSeed.championsLeague;
  const wc = staticSeed.worldCup;
  const cross = {
    championsLeague: {
      season, eventName: cl.eventName, label: cl.seasonLabel,
      qualifiers: cl.seeded.map(withPerson),
      bracket: cl.bracket,
      champion: cl.bracket.champion,
    },
    worldCup: {
      season, eventName: wc.eventName, label: wc.seasonLabel,
      qualifiers: wc.qualifiers.map(withPerson),
      roundsMeta: wc.roundsMeta,
      result: wc.result,
    },
  };
  return { year: BASE_YEAR + season, idMap, seasons, cross };
}
