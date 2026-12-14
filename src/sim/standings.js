// Standings accumulators (DESIGN.md §3.9), shared by the sim and the adapter.
// Pure ES module: no Worker, DOM or Node APIs.
//
// StandingRow = { points, wins, podiums, starts, finishes:number[] }  (finishes[i] = count of (i+1)-th places)
// LeagueState.standings = { drivers: { [personId]: StandingRow }, teams: { [teamId]: StandingRow },
//                           codrivers?: { [personId]: StandingRow } }   (rally only: co-drivers are kept apart so that
//                           the drivers' table is the crews' drivers; co-drivers still receive personPoints)
// "Race sessions" (positions that count for wins / podiums / countback):
//   gp: race · endurance: class position · rally: overall · touring: race1 + race2 · drift: final.
// Tie-break (static-compatible): points desc, wins desc, countback (more 1sts, 2nds, …), id asc.

import { ENDURANCE_CLASSES } from './config/universe.js';
import { compareIds } from './rng.js';
import { entrantPersonIds } from './engines/common.js';

const num = (x) => (typeof x === 'number' && Number.isFinite(x) ? x : 0);
const round2 = (x) => Math.round(x * 100) / 100;

export const emptyRow = () => ({ points: 0, wins: 0, podiums: 0, starts: 0, finishes: [] });

/**
 * Empty standings. entrantIds: { drivers?: string[], teams?: string[], codrivers?: string[] } or a plain array (drivers).
 */
export function emptyStandings(entrantIds = {}) {
  const ids = Array.isArray(entrantIds) ? { drivers: entrantIds } : entrantIds;
  const out = { drivers: {}, teams: {} };
  for (const id of ids.drivers || []) out.drivers[id] = emptyRow();
  for (const id of ids.teams || []) out.teams[id] = emptyRow();
  if (ids.codrivers) {
    out.codrivers = {};
    for (const id of ids.codrivers) out.codrivers[id] = emptyRow();
  }
  return out;
}

const RACE_SESSIONS = { gp: ['race'], endurance: ['class'], rally: ['overall'], touring: ['race1', 'race2'], drift: ['final'] };

/** Positions (1-based, null when not classified) per entrant for one session. */
function sessionPositions(session) {
  const pos = {};
  if (!session) return pos;
  if (session.positions) {
    for (const [id, p] of Object.entries(session.positions)) pos[id] = p ?? null;
    return pos;
  }
  let i = 0;
  for (const id of session.order || []) {
    const st = session.status ? session.status[id] : 'FIN';
    i++;
    pos[id] = st === undefined || st === 'FIN' ? i : null;
  }
  return pos;
}

/**
 * Who is who in a round: { teamOf: {pid: tid}, personsOf: {entrantId: [pid]}, teamOfEntrant: {entrantId: tid},
 *   codrivers: Set<pid> }. From the engine entrants when given, else from compact (endurance crews, rally lineups).
 */
export function roundRoster(discipline, result, entrants) {
  const teamOf = {};
  const personsOf = {};
  const teamOfEntrant = {};
  const codrivers = new Set();
  if (Array.isArray(entrants) && entrants.length) {
    for (const e of entrants) {
      teamOfEntrant[e.entrantId] = e.teamId;
      const pids = entrantPersonIds(e);
      personsOf[e.entrantId] = discipline === 'rally' ? [e.driver.personId] : pids;
      for (const pid of pids) teamOf[pid] = e.teamId;
      if (discipline === 'rally' && e.codriver && e.codriver.personId) codrivers.add(e.codriver.personId);
    }
    return { teamOf, personsOf, teamOfEntrant, codrivers };
  }
  const c = (result && result.compact) || {};
  if (discipline === 'endurance') {
    for (const [tid, crew] of Object.entries(c.crews || {})) {
      teamOfEntrant[tid] = tid;
      personsOf[tid] = crew.slice();
      for (const pid of crew) teamOf[pid] = tid;
    }
  } else if (discipline === 'rally') {
    for (const [tid, l] of Object.entries(c.lineups || {})) {
      teamOfEntrant[tid] = tid;
      personsOf[tid] = l.driver ? [l.driver] : [];
      if (l.driver) teamOf[l.driver] = tid;
      if (l.codriver) { teamOf[l.codriver] = tid; codrivers.add(l.codriver); }
    }
  }
  return { teamOf, personsOf, teamOfEntrant, codrivers };
}

function bump(row, pos) {
  if (pos == null) return;
  const f = row.finishes;
  while (f.length < pos) f.push(0);
  f[pos - 1] += 1;
  if (pos === 1) row.wins += 1;
  if (pos <= 3) row.podiums += 1;
}

const cloneRows = (rows) => {
  const out = {};
  for (const [k, r] of Object.entries(rows || {})) out[k] = { ...r, finishes: (r.finishes || []).slice() };
  return out;
};

/**
 * Apply one RoundResult. Returns NEW standings (input untouched).
 * @param {{drivers:object, teams:object, codrivers?:object}} standings
 * @param {object} roundResult engine RoundResult
 * @param {{ discipline:string, entrants?:object[] }} ctx  (discipline is required; entrants give the person→team map)
 */
export function applyRound(standings, roundResult, ctx = {}) {
  const discipline = ctx.discipline || ctx;
  const out = { drivers: cloneRows(standings && standings.drivers), teams: cloneRows(standings && standings.teams) };
  if (discipline === 'rally' || (standings && standings.codrivers)) out.codrivers = cloneRows(standings && standings.codrivers);
  const { personsOf, teamOfEntrant, codrivers } = roundRoster(discipline, roundResult, ctx.entrants);
  const sessions = Object.fromEntries((roundResult.sessions || []).map((s) => [s.id, s]));
  const posLists = (RACE_SESSIONS[discipline] || ['race']).map((sid) => sessionPositions(sessions[sid]));
  const pp = roundResult.personPoints || {};
  const tp = roundResult.teamPoints || {};

  const teamBest = {};   // tid → [best pos per session]
  const entrantIds = Object.keys(personsOf).sort(compareIds);
  for (const eid of entrantIds) {
    const tid = teamOfEntrant[eid];
    const positions = posLists.map((m) => (m[eid] === undefined ? null : m[eid]));
    for (const pid of personsOf[eid]) {
      const row = out.drivers[pid] || (out.drivers[pid] = emptyRow());
      row.points = round2(row.points + num(pp[pid]));
      row.starts += 1;
      for (const p of positions) bump(row, p);
    }
    if (tid) {
      const tb = teamBest[tid] || (teamBest[tid] = positions.map(() => null));
      positions.forEach((p, i) => { if (p != null && (tb[i] == null || p < tb[i])) tb[i] = p; });
    }
  }
  for (const pid of [...codrivers].sort(compareIds)) {
    const row = out.codrivers[pid] || (out.codrivers[pid] = emptyRow());
    row.points = round2(row.points + num(pp[pid]));
    row.starts += 1;
    const eid = Object.keys(personsOf).find((e) => (roundResult.compact?.lineups?.[e]?.codriver === pid)) ?? null;
    if (eid) for (const m of posLists) bump(row, m[eid] ?? null);
  }
  for (const tid of Object.keys(teamBest).sort(compareIds)) {
    const row = out.teams[tid] || (out.teams[tid] = emptyRow());
    row.points = round2(row.points + num(tp[tid]));
    row.starts += 1;
    for (const p of teamBest[tid]) bump(row, p);
  }
  return out;
}

/** Comparator over [id, row] pairs. */
export function compareStandingEntries([idA, a], [idB, b]) {
  const dp = num(b.points) - num(a.points);
  if (dp) return dp;
  const dw = num(b.wins) - num(a.wins);
  if (dw) return dw;
  const fa = a.finishes || [];
  const fb = b.finishes || [];
  for (let i = 0; i < Math.max(fa.length, fb.length); i++) {
    const d = num(fb[i]) - num(fa[i]);
    if (d) return d;
  }
  return compareIds(idA, idB);
}

/** Ids sorted by points desc, wins desc, countback, id asc. */
export function sortStandings(rowsById) {
  return Object.entries(rowsById || {}).sort(compareStandingEntries).map(([id]) => id);
}

/** → { drivers:[{id,points,wins}], teams:[...] } (legacy row shape, sorted). */
export function standingsSnapshot(standings) {
  const rows = (m) => sortStandings(m).map((id) => ({ id, points: num(m[id].points), wins: num(m[id].wins) }));
  const out = { drivers: rows(standings.drivers || {}), teams: rows(standings.teams || {}) };
  if (standings.codrivers) out.codrivers = rows(standings.codrivers);
  return out;
}

/** Endurance: { Prototype:[...], GT:[...] } from sorted team rows. teamsById: { [tid]: { class } }. */
export function classStandings(teamRows, teamsById) {
  const out = {};
  for (const cls of ENDURANCE_CLASSES) out[cls] = (teamRows || []).filter((r) => teamsById[r.id] && teamsById[r.id].class === cls);
  return out;
}

/**
 * Points per person / team for a stored CompactRound (§3.8 shapes), without the engine RoundResult.
 * teamOf: { pid: tid } for driver-based disciplines (gp/touring/drift).
 * @returns {{ persons: Record<string,number>, teams: Record<string,number>, wins: { persons:string[], teams:string[] } }}
 */
export function compactPoints(discipline, c, teamOf = {}) {
  const persons = {};
  const teams = {};
  const add = (m, id, v) => { if (id) m[id] = round2((m[id] || 0) + num(v)); };
  const win = { persons: [], teams: [] };
  if (discipline === 'gp' || discipline === 'touring' || discipline === 'drift') {
    const maps = discipline === 'gp' ? [c.racePoints, c.sprintPoints]
      : discipline === 'touring' ? [c.race1 && c.race1.points, c.race2 && c.race2.points, c.polePerson ? { [c.polePerson]: 1 } : null]
        : [c.points];
    for (const m of maps) for (const [pid, v] of Object.entries(m || {})) { add(persons, pid, v); add(teams, teamOf[pid], v); }
    const winners = discipline === 'gp' ? [c.raceOrder && c.raceOrder[0]]
      : discipline === 'touring' ? [c.race1 && c.race1.order[0], c.race2 && c.race2.order[0]] : [c.finalOrder && c.finalOrder[0]];
    for (const w of winners) if (w) { win.persons.push(w); if (teamOf[w]) win.teams.push(teamOf[w]); }
  } else if (discipline === 'endurance') {
    for (const cls of Object.keys(c.classPoints || {})) {
      for (const [tid, v] of Object.entries(c.classPoints[cls])) {
        add(teams, tid, v);
        for (const pid of (c.crews && c.crews[tid]) || []) add(persons, pid, v);
      }
      const w = c.classOrders && c.classOrders[cls] && c.classOrders[cls][0];
      if (w && !(c.dnf && c.dnf[w])) { win.teams.push(w); for (const pid of (c.crews && c.crews[w]) || []) win.persons.push(pid); }
    }
  } else if (discipline === 'rally') {
    for (const m of [c.overallPoints, c.powerStagePoints]) {
      for (const [tid, v] of Object.entries(m || {})) {
        add(teams, tid, v);
        const l = c.lineups && c.lineups[tid];
        if (l && l.driver) add(persons, l.driver, v);
      }
    }
    const w = c.overallOrder && c.overallOrder[0];
    if (w && !(c.dnf && c.dnf[w])) { win.teams.push(w); const l = c.lineups && c.lineups[w]; if (l && l.driver) win.persons.push(l.driver); }
  }
  return { persons, teams, wins: win };
}

/**
 * Standings after every round, recomputed from stored compact rounds (adapter / history pages).
 * teams: Team[] or { [tid]: Team } (lineups give the person → team map for driver disciplines; teamOf overrides).
 * @returns {{ round:number, drivers:{id,points,wins}[], teams:{id,points,wins}[] }[]}
 */
export function rebuildLegacySnapshots(discipline, compactRounds, teams = [], teamOf = null) {
  const list = Array.isArray(teams) ? teams : Object.values(teams || {});
  const map = teamOf ? { ...teamOf } : {};
  if (!teamOf) for (const t of list) for (const pid of [...((t.lineup && t.lineup.race) || []), ...(t.lineup && t.lineup.reserve ? [t.lineup.reserve] : [])]) map[pid] = t.id;
  const d = {};
  const t = {};
  const out = [];
  for (const c of compactRounds || []) {
    const { persons, teams: tp, wins } = compactPoints(discipline, c, map);
    for (const [id, v] of Object.entries(persons)) (d[id] ||= { points: 0, wins: 0 }).points = round2(d[id].points + v);
    for (const [id, v] of Object.entries(tp)) (t[id] ||= { points: 0, wins: 0 }).points = round2(t[id].points + v);
    for (const id of wins.persons) (d[id] ||= { points: 0, wins: 0 }).wins += 1;
    for (const id of wins.teams) (t[id] ||= { points: 0, wins: 0 }).wins += 1;
    const rows = (m) => Object.entries(m).sort(([a, x], [b, y]) => (y.points - x.points) || (y.wins - x.wins) || compareIds(a, b))
      .map(([id, r]) => ({ id, points: r.points, wins: r.wins }));
    out.push({ round: c.round, drivers: rows(d), teams: rows(t) });
  }
  return out;
}
