// Finale day (cycle day 18, DESIGN.md §3.10 step 4): champions and final records, promotion/relegation decided
// (team.nextTier, applied at rollover), relegation-release clauses triggered, retirements announced
// (person.retiring = true, applied at rollover), cross-event qualifiers frozen, phase = 'offseason'.
// Pure ES module; mutates the (cloned) world passed in.

import { LEAGUES, DISCIPLINES, ROUNDS_PER_SEASON, BASE_YEAR, seasonLabel, seasonStartDay, leagueId as toLeagueId } from '../config/universe.js';
import { rngFor, sortedIds, compareIds } from '../rng.js';
import { standingsSnapshot, classStandings } from '../standings.js';
import { decidePromotion } from './promotion.js';
import { retirementCheck } from '../model/development.js';
import { age, skillIn } from '../model/rating.js';
import { nextId } from '../roster/lineup.js';
import * as championsLeague from '../cross/championsLeague.js';
import * as worldCup from '../cross/worldCup.js';
import { teamDTO } from '../serialize.js';
import {
  simEvent, personSlot, teamSlot, leagueSlot, pointsPhrase, tierOfTeam,
} from '../world.js';

const round1 = (x) => Math.round(x * 10) / 10;

/** Best-placed row (after the leader) whose person drives for a different team (endurance crews share points). */
export function rivalRow(world, rows, leaderId, teamOfPerson) {
  const lt = teamOfPerson(leaderId);
  for (const r of rows) {
    if (r.id === leaderId) continue;
    if (lt && teamOfPerson(r.id) === lt) continue;
    return r;
  }
  return null;
}

/** Person → the team they raced for in this league-season (personSeasons accumulator, else current team). */
export const seasonTeamOf = (world, league) => (pid) => (league.personSeasons && league.personSeasons[pid] && league.personSeasons[pid].teamId)
  || (world.people[pid] && world.people[pid].teamId) || null;

/** Full final standings object stored in sim_seasons.final_standings. */
export function finalStandings(world, league) {
  const snap = standingsSnapshot(league.standings || { drivers: {}, teams: {} });
  const out = { drivers: snap.drivers, teams: snap.teams };
  if (league.discipline === 'endurance') out.classes = classStandings(snap.teams, world.teams);
  if (snap.codrivers) out.codrivers = snap.codrivers;
  return out;
}

/** personSeasons rows (sim_person_seasons) for a league, with final ranks when `final`. */
export function personSeasonRows(world, league, { final = false } = {}) {
  const snap = standingsSnapshot(league.standings || { drivers: {}, teams: {} });
  const rank = {};
  snap.drivers.forEach((r, i) => { rank[r.id] = i + 1; });
  (snap.codrivers || []).forEach((r, i) => { rank[r.id] = i + 1; });
  const rows = [];
  const all = { ...(league.standings.drivers || {}), ...(league.standings.codrivers || {}) };
  for (const pid of sortedIds(league.personSeasons || {})) {
    const acc = league.personSeasons[pid];
    const st = all[pid];
    if (!st || !st.starts) continue;
    rows.push({
      person_id: pid, season: league.season, league_id: league.id, team_id: acc.teamId,
      starts: st.starts, wins: st.wins, podiums: st.podiums, points: st.points, dnfs: acc.dnfs || 0,
      best_finish: acc.best ?? null, final_rank: final ? (rank[pid] ?? null) : null,
      form_series: acc.form || [], morale_series: acc.morale || [],
    });
  }
  return rows;
}

function releaseOnRelegation(world, team, ctx) {
  const out = [];
  const l = team.lineup || {};
  const seats = [...(l.race || []), ...(l.codriver ? [l.codriver] : []), ...(l.reserve ? [l.reserve] : [])];
  for (const pid of seats) {
    const p = world.people[pid];
    const c = p && p.contractId ? world.contracts[p.contractId] : null;
    if (!c || !c.relegationRelease || p.retiring) continue;
    delete world.contracts[c.id];
    ctx.records.contractsEnded.push({
      id: c.id, person_id: pid, team_id: team.id, seat: c.seat, salary: c.salary, start_season: c.startSeason,
      end_season: c.endSeason, release_clause: c.releaseClause, relegation_release: 1, status: 'terminated',
      signed_day: c.signedDay, ended_day: ctx.day, end_reason: 'relegation_release',
    });
    team.budgetUsed = Math.max(0, round1((team.budgetUsed || 0) - c.salary));
    l.race = (l.race || []).filter((x) => x !== pid);
    if (l.reserve === pid) l.reserve = null;
    if (l.codriver === pid) l.codriver = null;
    const before = personSlot(world, pid, { season: world.season, teamName: team.name });
    p.teamId = null; p.seat = null; p.contractId = null; p.status = 'free_agent';
    ctx.records.transfers.push({
      id: nextId(world, 'transfer', 'x', 6), day_index: ctx.day, season: world.season + 1, window: 'offseason', type: 'release',
      person_id: pid, from_team_id: team.id, to_team_id: null, fee: 0, salary: c.salary, years: 0, cross_discipline: 0, saga_id: null,
    });
    out.push(simEvent('release', team.leagueId, 40, [pid, team.id], {
      driver: before, team: teamSlot(world, team.id), from_team: teamSlot(world, team.id), reason: 'relegation_release', window: 'offseason',
    }));
  }
  return out;
}

/**
 * @param {object} world  mutated
 * @param {{ day:number, records:object, quiet?:boolean, freezeCross?:boolean, retire?:boolean }} ctx
 * @returns {object[]} events (no id/day)
 */
export function finalizeSeason(world, ctx) {
  const season = world.season;
  const events = [];
  const quiet = !!ctx.quiet;

  // ---- champions, season records, final person-season rows
  const moves = {};
  for (const d of DISCIPLINES) moves[d] = decidePromotion(world, d);
  const movesByTeam = {};
  for (const d of DISCIPLINES) for (const m of moves[d]) movesByTeam[m.teamId] = m;

  for (const L of LEAGUES) {
    const league = world.leagues[L.id];
    if (!league) continue;
    const fs = finalStandings(world, league);
    const champ = fs.drivers[0] ? fs.drivers[0].id : null;
    const champTeam = fs.teams[0] ? fs.teams[0].id : null;
    if (champTeam && L.tier === 1) {
      const t = world.teams[champTeam];
      t.titles = [...(t.titles || []), season];
    }
    if (champ && world.people[champ]) {
      const p = world.people[champ];
      p.titles = [...(p.titles || []), { season, leagueId: L.id }];
    }
    const teamsHere = sortedIds(world.teams).map((id) => world.teams[id]).filter((t) => t.leagueId === L.id);
    ctx.records.seasons.push({
      league_id: L.id, season, label: seasonLabel(L.discipline, season), year: BASE_YEAR + season,
      start_day: seasonStartDay(season), status: 'complete', rounds_total: ROUNDS_PER_SEASON, rounds_done: league.roundsDone,
      champion_person_id: champ, champion_team_id: champTeam,
      promoted: teamsHere.filter((t) => movesByTeam[t.id] && movesByTeam[t.id].to < movesByTeam[t.id].from).map((t) => t.id),
      relegated: teamsHere.filter((t) => movesByTeam[t.id] && movesByTeam[t.id].to > movesByTeam[t.id].from).map((t) => t.id),
      final_standings: fs, teams_snapshot: teamsHere.map(teamDTO),
    });
    ctx.records.personSeasons.push(...personSeasonRows(world, league, { final: true }));

    if (!quiet && champ) {
      const tof = seasonTeamOf(world, league);
      const rival = rivalRow(world, fs.drivers, champ, tof);
      const snap = { drivers: fs.drivers, teams: fs.teams };
      const c = { season, discipline: L.discipline, snapshot: snap };
      events.push(simEvent('season_recap', L.id, 50, [champ, tof(champ), rival && rival.id], {
        driver: personSlot(world, champ, { ...c, teamName: world.teams[tof(champ)]?.name }),
        rival: rival ? personSlot(world, rival.id, c) : null,
        team: teamSlot(world, tof(champ), c),
        'points.ahead': rival ? pointsPhrase(fs.drivers[0].points - rival.points) : null,
        champion: true, year: BASE_YEAR + season,
      }));
    }
  }

  // ---- promotion / relegation decided (applied at rollover)
  for (const d of DISCIPLINES) {
    for (const m of moves[d]) {
      const team = world.teams[m.teamId];
      team.nextTier = m.to;
      if (quiet) continue;
      const up = m.to < m.from;
      const from = toLeagueId(d, m.from);
      const to = toLeagueId(d, m.to);
      const snap = standingsSnapshot(world.leagues[from].standings);
      events.push(simEvent(up ? 'promotion_clinched' : 'relegation_confirmed', from, up ? 50 : 50, [team.id], {
        team: teamSlot(world, team.id, { snapshot: snap }), from_league: leagueSlot(from), to_league: leagueSlot(to),
        direction: up ? 'up' : 'down', 'rounds.left': 0, cls: m.cls || null,
      }));
    }
  }
  for (const id of sortedIds(world.teams)) {
    const t = world.teams[id];
    if (t.nextTier && t.nextTier > tierOfTeam(t)) {
      const ev = releaseOnRelegation(world, t, ctx);
      if (!quiet) events.push(...ev);
    }
  }

  // ---- retirements announced (season that is ending; one draw per person, sorted ids)
  if (ctx.retire !== false) {
    const rng = rngFor(world.universeSeed, ctx.day, 'retire');
    const notable = [];
    for (const pid of sortedIds(world.people)) {
      const p = world.people[pid];
      if (p.status === 'retired') continue;
      const r = retirementCheck(p, season, rng);
      // T9 pool control: a free agent who never held a contract quits after two unsigned windows (not three)
      if (!r.retire && p.status === 'free_agent' && !p.teamId && !p.everSigned && (p.seasonsUnsigned || 0) >= 2) {
        r.retire = true;
        r.reason = 'unsigned';
      }
      if (!r.retire) continue;
      p.retiring = true;
      p.retireReason = r.reason;
      const team = p.teamId ? world.teams[p.teamId] : null;
      const skill = skillIn(p, p.primary);
      if (team || skill >= 60) notable.push({ p, team, skill });
    }
    notable.sort((a, b) => (b.skill - a.skill) || compareIds(a.p.id, b.p.id));
    if (!quiet) {
      for (const { p, team } of notable.slice(0, 12)) {
        const lid = team ? team.leagueId : toLeagueId(p.primary, 4);
        const wins = Object.values(p.careerWins || {}).reduce((a, b) => a + b, 0);
        events.push(simEvent('retirement', team ? team.leagueId : null, team ? 55 : 30, [p.id, team && team.id], {
          driver: personSlot(world, p.id, { season, discipline: p.primary }),
          team: team ? teamSlot(world, team.id) : null,
          league: team ? leagueSlot(lid) : null,
          starts: (p.starts && p.starts[p.primary]) || 0, wins, age: age(p, season), reason: p.retireReason,
        }, { discipline: p.primary }));
      }
    }
  }

  // ---- cross-event qualifiers frozen
  if (ctx.freezeCross !== false) {
    for (const mod of [championsLeague, worldCup]) {
      const r = mod.freezeQualifiers(world, season, { dayIndex: ctx.day });
      if (!quiet) events.push(...r.events);
      ctx.records.cross.push(...r.records);
    }
  }

  world.phase = 'offseason';
  return events;
}
