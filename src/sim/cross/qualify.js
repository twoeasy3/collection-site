// Cross-league qualification (DESIGN.md §3.13). Re-implements the semantics of
// src/racingLeague/shared/qualification.js over the sim World: each discipline's tier-1
// final table is turned into legacy-shaped qualifier objects for the Apex Champions League
// and the Apex World Cup. Pure ES module, no RNG (qualification is fully determined by
// the standings).

import { DISCIPLINES, DISCIPLINE_META, leagueId, leagueName, leagueShort } from '../config/universe.js';
import { compareIds } from '../rng.js';
import { effectiveSkill } from '../model/rating.js';

const num = (x) => (typeof x === 'number' && Number.isFinite(x) ? x : 0);

/** Countback comparator over StandingRow: points desc, wins desc, more 1sts/2nds/3rds…, id asc (§3.9). */
function compareRows([idA, a], [idB, b]) {
  const dp = num(b.points) - num(a.points);
  if (dp) return dp;
  const dw = num(b.wins) - num(a.wins);
  if (dw) return dw;
  const fa = Array.isArray(a.finishes) ? a.finishes : [];
  const fb = Array.isArray(b.finishes) ? b.finishes : [];
  const n = Math.max(fa.length, fb.length);
  for (let i = 0; i < n; i++) {
    const d = num(fb[i]) - num(fa[i]);
    if (d) return d;
  }
  return compareIds(idA, idB);
}

function sortedRows(rowsById) {
  return Object.entries(rowsById || {}).sort(compareRows);
}

/** Tier-1 LeagueState of a discipline for `season`, or null if it does not describe that season. */
function tierOneLeague(world, discipline, season) {
  const league = world.leagues?.[leagueId(discipline, 1)];
  if (!league) return null;
  if (typeof league.season === 'number' && typeof season === 'number' && league.season !== season) return null;
  return league;
}

/**
 * Rally crew → the person who drove the car this season: the most frequent `lineups[teamId].driver`
 * over the season's compact rounds (ties: first seen), falling back to the team's current race seat.
 */
function rallyCrewDriver(world, league, teamId) {
  const counts = new Map();
  for (const r of league.rounds || []) {
    const pid = r?.lineups?.[teamId]?.driver;
    if (pid) counts.set(pid, (counts.get(pid) || 0) + 1);
  }
  let best = null;
  let bestN = 0;
  for (const [pid, n] of counts) if (n > bestN) { best = pid; bestN = n; }
  if (best && world.people[best]) return best;
  const seat = world.teams[teamId]?.lineup?.race?.[0];
  return seat && world.people[seat] ? seat : null;
}

/**
 * A tier-1 final table as individual drivers.
 * gp / touring / drift / endurance: driver standings (endurance personPoints already credit the car's
 * points to every crew member, as today). rally: crew (team) standings → the crew's driver.
 * Co-drivers are never listed.
 * @returns {{ personId:string, points:number, rank:number, teamId?:string }[]}
 */
export function tierOneDriverTable(world, discipline, season) {
  const league = tierOneLeague(world, discipline, season);
  if (!league) return [];
  const out = [];
  if (discipline === 'rally') {
    for (const [teamId, row] of sortedRows(league.standings?.teams)) {
      const personId = rallyCrewDriver(world, league, teamId);
      if (!personId) continue;
      out.push({ personId, points: num(row.points), rank: out.length + 1, teamId });
    }
    return out;
  }
  for (const [personId, row] of sortedRows(league.standings?.drivers)) {
    const p = world.people[personId];
    if (!p || p.role === 'codriver') continue;
    out.push({ personId, points: num(row.points), rank: out.length + 1 });
  }
  return out;
}

/** Team a person raced for in a discipline's tier-1 league (sim invariant: one team per league-season). */
function seasonTeam(world, personId, discipline, teamIdHint) {
  if (teamIdHint && world.teams[teamIdHint]) return world.teams[teamIdHint];
  const lid = leagueId(discipline, 1);
  const p = world.people[personId];
  const cur = p?.teamId ? world.teams[p.teamId] : null;
  if (cur && cur.leagueId === lid) return cur;
  for (const id of Object.keys(world.teams).sort(compareIds)) {
    const t = world.teams[id];
    if (t.leagueId !== lid) continue;
    const l = t.lineup || {};
    if ((l.race || []).includes(personId) || l.reserve === personId) return t;
  }
  return cur || null;
}

/**
 * Legacy-shaped qualifier (shared/qualification.js) plus sim extras.
 * @returns {{ id:string, personId:string, name:string, nationality:string, sourceLeague:string, sourceShort:string,
 *   discipline:string, teamId:string|null, teamName:string, teamColor:string|null, carImageId:number|null,
 *   rating:number, leaguePoints:number, leagueRank:number }}
 */
export function qualifier(world, personId, discipline, rank, points, teamIdHint) {
  const person = world.people[personId];
  if (!person) throw new Error(`qualifier: unknown person ${personId}`);
  const team = seasonTeam(world, personId, discipline, teamIdHint);
  return {
    id: `${DISCIPLINE_META[discipline].legacyKey}-${personId}`,
    personId,
    name: person.name,
    nationality: person.nationality,
    sourceLeague: leagueName(discipline, 1),
    sourceShort: leagueShort(discipline, 1),
    discipline,
    teamId: team ? team.id : null,
    teamName: team ? team.name : '',
    teamColor: team?.colors?.[0] ?? null,
    carImageId: team?.carImageId ?? null,
    rating: round2(effectiveSkill(person, person.primary)),
    leaguePoints: points,
    leagueRank: rank,
  };
}

/**
 * Top `counts[d]` unique drivers of every tier-1 table, in DISCIPLINES order then rank
 * (the legacy getQualifiers order). A person already taken from an earlier table is skipped and
 * the next one down is used, so the result never holds a person twice.
 * @param {number|Record<string,number>} counts number for every discipline, or { [discipline]: n }
 */
export function getQualifiers(world, season, counts) {
  const taken = new Set();
  const out = [];
  for (const d of DISCIPLINES) {
    const n = typeof counts === 'number' ? counts : num(counts?.[d]);
    let got = 0;
    for (const row of tierOneDriverTable(world, d, season)) {
      if (got >= n) break;
      if (taken.has(row.personId)) continue;
      taken.add(row.personId);
      out.push(qualifier(world, row.personId, d, row.rank, row.points, row.teamId));
      got++;
    }
  }
  return out;
}

/** { solaris: n, horizon: n, ridgeline: n, touring: n, drift: n } — actual counts by legacy key. */
export function qualifierCounts(qualifiers) {
  const c = Object.fromEntries(DISCIPLINES.map((d) => [DISCIPLINE_META[d].legacyKey, 0]));
  for (const q of qualifiers) c[DISCIPLINE_META[q.discipline].legacyKey]++;
  return c;
}

/** Duel / trial performance basis: effectiveSkill in the event's discipline (includes adaptation penalty). */
export function eventSkill(world, q, discipline) {
  const person = world.people[q.personId];
  if (!person) return q.rating;
  return effectiveSkill(person, discipline);
}

export function round2(x) {
  return Math.round(x * 100) / 100;
}
