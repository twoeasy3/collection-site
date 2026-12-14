// Pre-round lineup resolution (DESIGN.md §3.6). Run before every round for every team (sorted ids).
//
// Rules, in order:
//   1. Every injured (or missing/retired) race-seat person sits out; an empty race seat is a gap too.
//   2. The fit reserve fills the first gap (event `reserve_debut` the first time they start in this league-season).
//   3. Further gaps: a stand-in already signed by this team this season, else the best willing free agent by
//      projectedSkill in the team's discipline signs a `standin` contract to season end (event `standin_debut`).
//      FAs always accept; cross-discipline allowed; bannedLeagueThisSeason === team.leagueId is excluded, as is
//      anyone who already started in this league-season (one team per person per league-season).
//   4. Endurance: with no FA available the car runs short (2 drivers); the engine applies the penalty.
// Rally co-driver seat: fit co-driver, else team stand-in co-driver, else FA co-driver, else the unused
// reserve, else an FA driver (so the crew always starts while anyone is available).
//
// Mutates `world` (the orchestrator works on a clone). New contracts/transfers are returned and also pushed
// to `opts.records` ({ transfers: [], contractsEnded: [] }) when given.

import { ROSTER, DISCIPLINE_META, parseLeagueId, leagueName, leagueShort, TIER_KINDS, seasonLabel, ROUNDS_PER_SEASON } from '../config/universe.js';
import { compareIds, sortedIds } from '../rng.js';
import { effectiveSkill, projectedSkill, age } from '../model/rating.js';
import { bumpMorale, MORALE } from '../model/morale.js';

// ---------------------------------------------------------------- shared roster helpers (also used by injury/sacking)

const pad = (n, w) => String(n).padStart(w, '0');

/** Increment world.counters[kind] and return `${prefix}${counter padded}` (e.g. 'k000123'). */
export function nextId(world, kind, prefix, width) {
  if (!world.counters) world.counters = {};
  world.counters[kind] = (world.counters[kind] || 0) + 1;
  return prefix + pad(world.counters[kind], width);
}

const round1 = (x) => Math.round(x * 10) / 10;

/** fairSalary per §3.11 (k Cr / season), duplicated here so roster/* does not depend on market/*. */
export function standinSalary(value, roundsLeft = ROUNDS_PER_SEASON) {
  return round1(2 * 1.07 ** (value - 40) * Math.max(0, Math.min(ROUNDS_PER_SEASON, roundsLeft)) / ROUNDS_PER_SEASON);
}

/** Fit to drive: exists, not retired, not injured. */
export function isFit(person) {
  return !!person && person.status !== 'retired' && !person.injury;
}

/** Starts this person already has in the league's current-season standings (0 if none). */
export function leagueSeasonStarts(world, leagueId, personId) {
  const st = world.leagues && world.leagues[leagueId] && world.leagues[leagueId].standings;
  const row = st && st.drivers && st.drivers[personId];
  return (row && row.starts) || 0;
}

/** News slot values for a person (§4.3 dictionary subset). */
export function personSlots(world, person) {
  if (!person) return null;
  const team = person.teamId && world.teams ? world.teams[person.teamId] : null;
  return {
    id: person.id, name: person.name, first: person.first, last: person.last, nat: person.nationality,
    number: person.number ?? null, age: typeof world.season === 'number' ? age(person, world.season) : null,
    team: team ? team.name : null, gender: person.gender,
  };
}

export function teamSlots(team) {
  if (!team) return null;
  return { id: team.id, name: team.name, short: team.short, principal: team.principal, country: team.country };
}

export function leagueSlots(leagueId) {
  const p = parseLeagueId(leagueId);
  if (!p) return null;
  return { id: leagueId, name: leagueName(p.discipline, p.tier), short: leagueShort(p.discipline, p.tier), tierName: TIER_KINDS[p.tier] };
}

/** Base SimEvent-like object (no id/day: the orchestrator assigns them). */
export function rosterEvent(world, type, leagueId, baseImportance, entities, data) {
  const p = parseLeagueId(leagueId) || { discipline: undefined, tier: 4 };
  const tierK = { 1: 1, 2: 0.8, 3: 0.55, 4: 0.4 }[p.tier] || 0.4;
  return {
    type, leagueId, discipline: p.discipline, tier: p.tier,
    importance: Math.round(baseImportance * tierK),
    entities: entities.filter(Boolean),
    data: {
      league: leagueSlots(leagueId),
      discipline: p.discipline ? { noun: DISCIPLINE_META[p.discipline].noun, lower: DISCIPLINE_META[p.discipline].noun.toLowerCase() } : null,
      'season.label': p.discipline && typeof world.season === 'number' ? seasonLabel(p.discipline, world.season) : null,
      ...data,
    },
  };
}

/**
 * Free agents a team may sign as a stand-in, best first (projectedSkill in the team's discipline desc, id asc).
 * role: 'driver' | 'codriver'. Excludes injured, retired, banned-from-this-league, and anyone who already
 * started in this league-season.
 */
export function freeAgentCandidates(world, team, role = 'driver', exclude = new Set()) {
  const d = team.discipline;
  const rows = [];
  for (const id of sortedIds(world.people)) {
    const p = world.people[id];
    if (p.status !== 'free_agent' || p.injury || exclude.has(id)) continue;
    if ((p.role || 'driver') !== role) continue;
    if (p.bannedLeagueThisSeason === team.leagueId) continue;
    if (leagueSeasonStarts(world, team.leagueId, id) > 0) continue;
    rows.push({ id, v: projectedSkill(p, d) });
  }
  rows.sort((a, b) => (b.v - a.v) || compareIds(a.id, b.id));
  return rows.map((r) => r.id);
}

/** Person ids holding a `standin` contract with this team, sorted. */
export function teamStandins(world, teamId) {
  const out = [];
  const cs = world.contracts || {};
  for (const cid in cs) {   // perf (T9): scan unsorted, sort only the matches — same result as iterating sorted ids
    const c = cs[cid];
    if (c.teamId === teamId && c.seat === 'standin') out.push([cid, c.personId]);
  }
  return out.sort((a, b) => compareIds(a[0], b[0])).map((x) => x[1]);
}

function dayOf(world, round, opts) {
  if (opts && typeof opts.day === 'number') return opts.day;
  if (round && typeof round === 'object' && typeof round.dayIndex === 'number') return round.dayIndex;
  return (world.dayIndex || 0) + 1;
}

function roundNo(round) {
  if (typeof round === 'number') return round;
  if (round && typeof round.round === 'number') return round.round;
  return null;
}

/**
 * Sign a free agent as a stand-in to season end. Mutates world; returns { contract, transfer }.
 */
export function signStandin(world, team, personId, { day, round } = {}) {
  const p = world.people[personId];
  const season = world.season;
  const roundsDone = Math.max(0, (round || 1) - 1);
  const salary = standinSalary(projectedSkill(p, team.discipline), ROUNDS_PER_SEASON - roundsDone);
  const contract = {
    id: nextId(world, 'contract', 'k', 6), personId, teamId: team.id, seat: 'standin', salary,
    startSeason: season, endSeason: season, releaseClause: 0, relegationRelease: false, signedDay: day,
  };
  if (!world.contracts) world.contracts = {};
  world.contracts[contract.id] = contract;
  p.status = 'active';
  p.teamId = team.id;
  p.seat = 'standin';
  p.contractId = contract.id;
  p.seasonsUnsigned = 0;
  p.morale = bumpMorale(typeof p.morale === 'number' ? p.morale : MORALE.NEUTRAL, MORALE.NEW_CONTRACT);
  const transfer = {
    id: nextId(world, 'transfer', 'x', 6), day_index: day, season, window: 'emergency', type: 'standin',
    person_id: personId, from_team_id: null, to_team_id: team.id, fee: 0, salary, years: 0,
    cross_discipline: p.primary !== team.discipline ? 1 : 0, saga_id: null,
  };
  return { contract, transfer };
}

// ---------------------------------------------------------------- entrants

function driverPart(p, d) {
  return { personId: p.id, eff: effectiveSkill(p, d), consistency: typeof p.consistency === 'number' ? p.consistency : 60 };
}

/**
 * Engine entrants (§3.7) for a resolved lineup. gp/touring/drift: one driver entrant per driver;
 * endurance: one car entrant; rally: one crew entrant (omitted when no driver or co-driver could be found).
 */
export function buildEntrants(world, team, { drivers, codriver }) {
  const d = team.discipline;
  const car = team.pace;
  const reliability = team.reliability;
  const kind = { gp: 'driver', touring: 'driver', drift: 'driver', endurance: 'car', rally: 'crew' }[d];
  if (kind === 'driver') {
    return drivers.map((pid) => {
      const p = world.people[pid];
      return { entrantId: pid, ...driverPart(p, d), affinity: p.affinity ? p.affinity[d] : undefined, teamId: team.id, car, reliability };
    });
  }
  if (kind === 'car') {
    if (!drivers.length) return [];
    return [{ entrantId: team.id, teamId: team.id, class: team.class, drivers: drivers.map((pid) => driverPart(world.people[pid], d)), car, reliability }];
  }
  if (!drivers.length || !codriver) return [];
  const dp = world.people[drivers[0]];
  const cp = world.people[codriver];
  return [{
    entrantId: team.id, teamId: team.id,
    driver: { ...driverPart(dp, d), affinity: dp.affinity ? dp.affinity.rally : undefined },
    codriver: { personId: cp.id, eff: effectiveSkill(cp, 'rally') },
    car, reliability,
  }];
}

// ---------------------------------------------------------------- resolveLineup

/**
 * @param {object} world
 * @param {object} team
 * @param {number|{round:number, dayIndex?:number}} round  round number or the Venue being raced
 * @param {() => number} _rng  unused today (selection is deterministic by rating then id); kept for the §3 signature
 * @param {{ day?:number, records?:{ transfers:any[] } }} [opts]
 * @returns {{ teamId:string, leagueId:string, discipline:string, drivers:string[], codriver:string|null,
 *   sitOut:string[], shortCrew:boolean, unfilled:number, entrants:any[], events:any[], transfers:any[], contracts:string[] }}
 */
export function resolveLineup(world, team, round, _rng, opts = {}) {
  const d = team.discipline;
  const R = ROSTER[d];
  const need = R.raceSeats;
  const day = dayOf(world, round, opts);
  const rnd = roundNo(round);
  const events = [];
  const transfers = [];
  const contracts = [];
  const sitOut = [];
  const used = new Set();
  const lineup = team.lineup || { race: [], reserve: null };

  const drivers = [];
  const gapsFor = []; // person ids being replaced (null for an empty seat)
  for (const pid of lineup.race || []) {
    const p = world.people[pid];
    if (isFit(p) && drivers.length < need) { drivers.push(pid); used.add(pid); }
    else if (p) { sitOut.push(pid); gapsFor.push(pid); }
  }
  while (drivers.length + gapsFor.length < need) gapsFor.push(null);

  const codriverSeat = !!R.codriverSeats;
  let codriver = null;
  let codriverGap;
  if (codriverSeat) {
    const cp = lineup.codriver ? world.people[lineup.codriver] : null;
    if (isFit(cp)) { codriver = cp.id; used.add(cp.id); }
    else { if (cp) sitOut.push(cp.id); codriverGap = cp ? cp.id : null; }
  }

  let standinsCache = null;   // perf (T9): only scanned when a gap actually needs a stand-in
  const standinList = () => (standinsCache ??= teamStandins(world, team.id).filter((pid) => isFit(world.people[pid]) && !used.has(pid)));
  let faCache = null;
  const faList = (role) => {
    if (!faCache) faCache = {};
    if (!faCache[role]) faCache[role] = freeAgentCandidates(world, team, role, used);
    return faCache[role].filter((id) => !used.has(id));
  };

  const replacedSlots = (pid) => (pid ? personSlots(world, world.people[pid]) : null);
  const useReserve = (replaces) => {
    const rid = lineup.reserve;
    const rp = rid ? world.people[rid] : null;
    if (!isFit(rp) || used.has(rid)) return null;
    used.add(rid);
    if (leagueSeasonStarts(world, team.leagueId, rid) === 0) {
      events.push(rosterEvent(world, 'reserve_debut', team.leagueId, 45, [rid, team.id, replaces], {
        driver: personSlots(world, rp), team: teamSlots(team), replaced: replacedSlots(replaces), round: rnd,
      }));
    }
    return rid;
  };
  const useStandin = (role) => {
    const standins = standinList();
    const i = standins.findIndex((pid) => (world.people[pid].role || 'driver') === role && !used.has(pid));
    if (i === -1) return null;
    const pid = standins[i];
    standins.splice(i, 1);
    used.add(pid);
    return pid;
  };
  const signFa = (role, replaces) => {
    const pid = faList(role)[0];
    if (!pid) return null;
    used.add(pid);
    const { contract, transfer } = signStandin(world, team, pid, { day, round: rnd });
    contracts.push(contract.id);
    transfers.push(transfer);
    const p = world.people[pid];
    events.push(rosterEvent(world, 'standin_debut', team.leagueId, 50, [pid, team.id, replaces], {
      driver: personSlots(world, p), team: teamSlots(team), replaced: replacedSlots(replaces), round: rnd,
      crossDiscipline: p.primary !== d,
    }));
    return pid;
  };

  for (const replaces of gapsFor) {
    if (drivers.length >= need) break;
    const pid = useReserve(replaces) || useStandin('driver') || signFa('driver', replaces);
    if (!pid) break;
    drivers.push(pid);
  }

  if (codriverSeat && !codriver) {
    codriver = useStandin('codriver') || signFa('codriver', codriverGap) || useReserve(codriverGap)
      || useStandin('driver') || signFa('driver', codriverGap) || null;
  }

  const unfilled = need - drivers.length + (codriverSeat && !codriver ? 1 : 0);
  const shortCrew = d === 'endurance' && drivers.length < need;
  if (opts.records && Array.isArray(opts.records.transfers)) opts.records.transfers.push(...transfers);

  return {
    teamId: team.id, leagueId: team.leagueId, discipline: d,
    drivers, codriver, sitOut, shortCrew, unfilled,
    entrants: buildEntrants(world, team, { drivers, codriver }),
    events, transfers, contracts,
  };
}
