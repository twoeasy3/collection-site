// World helpers shared by the orchestrator (step.js, season/*) and tests (DESIGN.md §3.10).
// Pure ES module: no Worker, DOM or Node APIs. Nothing here draws randomness.
//
//   getLeague(world, leagueId)            → LeagueState | null
//   teamsInLeague(world, leagueId)        → Team[] (sorted by id)
//   activeContract(world, personId)       → Contract | null
//   seatPeople(world, teamOrId)           → { race:[pid], reserve:pid|null, codriver:pid|null, all:[pid] }
//
// Plus news-slot builders (§4.3 dictionary): personSlot / teamSlot / venueSlot / leagueSlot / disciplineSlot,
// used by step.js to turn raw ids in engine / market / roster / cross events into template slot values.

import {
  DISCIPLINE_META, BASE_YEAR, TIER_KINDS, parseLeagueId, leagueName, leagueShort,
} from './config/universe.js';
import { compareIds, sortedIds } from './rng.js';
import { NAME_POOLS } from './names/pools.js';

/** LeagueState for an id, or null. */
export function getLeague(world, leagueId) {
  return (world.leagues && world.leagues[leagueId]) || null;
}

/** Teams currently in a league, sorted by id. */
export function teamsInLeague(world, leagueId) {
  return sortedIds(world.teams || {}).map((id) => world.teams[id]).filter((t) => t.leagueId === leagueId);
}

/** The active contract a person holds (by person.contractId, else by scan), or null. */
export function activeContract(world, personId) {
  const p = world.people && world.people[personId];
  if (p && p.contractId && world.contracts && world.contracts[p.contractId]) return world.contracts[p.contractId];
  for (const id of sortedIds(world.contracts || {})) if (world.contracts[id].personId === personId) return world.contracts[id];
  return null;
}

/** Seat holders of a team (lineup order). */
export function seatPeople(world, teamOrId) {
  const team = typeof teamOrId === 'string' ? world.teams[teamOrId] : teamOrId;
  const l = (team && team.lineup) || {};
  const race = (l.race || []).slice();
  const reserve = l.reserve || null;
  const codriver = l.codriver || null;
  const all = [...race, ...(codriver ? [codriver] : []), ...(reserve ? [reserve] : [])];
  return { race, reserve, codriver, all };
}

/** Tier of a team (4 if unknown). */
export const tierOfTeam = (team) => (parseLeagueId(team && team.leagueId) || { tier: 4 }).tier;

// ---------------------------------------------------------------- news slots

/** ISO alpha-2 → { name, adj } (falls back to the upper-cased code). */
export function countryInfo(code) {
  const p = code && NAME_POOLS[code];
  if (p) return { name: p.name, adj: p.adj };
  return { name: code ? String(code).toUpperCase() : null, adj: code ? String(code).toUpperCase() : null };
}

export function disciplineSlot(d) {
  const m = DISCIPLINE_META[d];
  if (!m) return null;
  return { id: d, noun: m.noun, lower: m.noun.toLowerCase(), trophy: m.trophy };
}

export function leagueSlot(leagueId) {
  const p = parseLeagueId(leagueId);
  if (!p) return null;
  return { id: leagueId, name: leagueName(p.discipline, p.tier), short: leagueShort(p.discipline, p.tier), tierName: TIER_KINDS[p.tier], tier: p.tier };
}

/** Standings position / points / wins of an id in a sorted standings snapshot (rows [{id, points, wins}]). */
function rankIn(rows, id) {
  if (!rows) return null;
  const i = rows.findIndex((r) => r.id === id);
  return i === -1 ? null : { pos: i + 1, points: rows[i].points, wins: rows[i].wins };
}

/**
 * Person slot values. extra may carry round-level keys (finish, grid, seed). ctx: { season, discipline, snapshot }.
 * snapshot = standingsSnapshot of the league the event is about (drivers rows), used for pos/points/wins.
 */
export function personSlot(world, pid, ctx = {}, extra = {}) {
  const p = pid && world.people ? world.people[pid] : null;
  if (!p) return null;
  const team = p.teamId && world.teams ? world.teams[p.teamId] : null;
  const c = countryInfo(p.nationality);
  const season = typeof ctx.season === 'number' ? ctx.season : world.season;
  const d = ctx.discipline || p.primary;
  const out = {
    id: p.id, name: p.name, first: p.first, last: p.last, gender: p.gender, nat: c.name, natAdj: c.adj,
    number: p.number ?? null, age: typeof season === 'number' && p.birthYear ? BASE_YEAR + season - p.birthYear : null,
    team: ctx.teamName || (team ? team.name : null), starts: (p.starts && p.starts[d]) || 0,
  };
  const r = rankIn(ctx.snapshot && ctx.snapshot.drivers, p.id);
  if (r) { out.pos = r.pos; out.points = r.points; out.wins = r.wins; }
  for (const [k, v] of Object.entries(extra)) if (v !== undefined && v !== null) out[k] = v;
  return out;
}

export function teamSlot(world, tid, ctx = {}) {
  const t = tid && world.teams ? world.teams[tid] : null;
  if (!t) return null;
  const out = { id: t.id, name: t.name, short: t.short, principal: t.principal, country: countryInfo(t.country).name };
  const r = rankIn(ctx.snapshot && ctx.snapshot.teams, t.id);
  if (r) { out.pos = r.pos; out.points = r.points; }
  return out;
}

const SHORT_SUFFIX = /\s+(Street Circuit|Circuit|Raceway|Speedway|Speedland|Ring|Arena|Park|Drift Park|Bowl|Docks|Docklands Circuit|Riverside Circuit)$/i;

/** Short place name of a venue: 'Monaco Grand Prix' → 'Monte Carlo', 'Kuroyama Drift' → 'Kuroyama'. */
export function venueShort(v, discipline) {
  if (!v) return null;
  if (discipline === 'gp' && v.circuit) {
    let s = v.circuit;
    for (let i = 0; i < 2; i++) s = s.replace(SHORT_SUFFIX, '');
    return s.trim();
  }
  let s = String(v.name || '');
  s = s.replace(/^Rallye? (des |de |do |du )?/i, '')
    .replace(/\s+\d+\s+Hours$/i, '')
    .replace(/\s+(Grand Prix|Rally|Touring Race|Touring Finale|Night Drift|Drift Finale|Drift|Slide)$/i, '');
  return s.trim() || v.name;
}

export function venueSlot(v, discipline) {
  if (!v) return null;
  const out = { name: v.name, short: v.short || venueShort(v, discipline), country: countryInfo(v.country).name };
  for (const k of ['circuit', 'surface', 'hours', 'stages', 'weather', 'style', 'type', 'laps']) if (v[k] !== undefined && v[k] !== null) out[k] = v[k];
  return out;
}

/** News importance multiplier per tier (T3/T4 only feed digests). */
export const TIER_K = Object.freeze({ 1: 1, 2: 0.8, 3: 0.6, 4: 0.5 });

/**
 * SimEvent without id/day (step.js numbers them). importance is scaled by TIER_K unless opts.raw.
 */
export function simEvent(type, leagueIdOrNull, importance, entities, data, opts = {}) {
  const p = leagueIdOrNull ? parseLeagueId(leagueIdOrNull) : null;
  const k = p && !opts.raw ? TIER_K[p.tier] : 1;
  return {
    type,
    leagueId: leagueIdOrNull || null,
    discipline: p ? p.discipline : (opts.discipline ?? null),
    tier: p ? p.tier : null,
    importance: Math.max(0, Math.min(100, Math.round(importance * k))),
    entities: uniqIds(entities || []),
    data: data || {},
  };
}

/** '12 points' / 'a single point' / 'level on points'. */
export function pointsPhrase(n) {
  const x = Math.round(n * 10) / 10;
  if (x === 0) return 'level on points';
  if (x === 1) return 'a single point';
  return `${x} points`;
}

/** Stable unique list (keeps first occurrence, drops falsy). */
export function uniqIds(arr) {
  const seen = new Set();
  const out = [];
  for (const x of arr) if (x && !seen.has(x)) { seen.add(x); out.push(x); }
  return out;
}

export { compareIds };
