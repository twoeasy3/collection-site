// Rollover (end of cycle day 28, DESIGN.md §3.10 step 7), after the deadline market round:
//   apply P/R (team.nextTier → leagueId) + prestige/budget · development and aging (season that is ending) ·
//   announced retirements take effect · team pace/reliability drift · payroll reset · new calendars and empty
//   standings · season++ · phase 'racing' · season_preview events.
// Contracts are NOT expired here (the deadline market round already did that), and seasonsUnsigned is not touched
// (the deadline round increments it). Pure ES module; mutates the (cloned) world passed in.

import { DISCIPLINES, LEAGUES, ROSTER, BASE_YEAR, seasonStartDay, parseLeagueId } from '../config/universe.js';
import { rngFor, sortedIds } from '../rng.js';
import { developPerson, developTeam, reassignPrimary } from '../model/development.js';
import { bumpMorale, MORALE } from '../model/morale.js';
import { applyPromotion, rankedTeams } from './promotion.js';
import { buildCalendar } from './calendar.js';
import { emptyStandings } from '../standings.js';
import { simEvent, leagueSlot, personSlot, teamSlot, uniqIds } from '../world.js';

const round1 = (x) => Math.round(x * 10) / 10;

/** Pace lost by each tier-1 teams' champion over the winter (rivals copy the concept; T9 balance knob that keeps
 *  dynasties finite: 20-season acceptance needs no team with > 60% of a T1 league's titles). */
export const CHAMPION_PACE_DRAG = 2.5;

/** Fresh LeagueState for `season` (standings pre-seeded with the league's teams and race-seat drivers). */
export function newLeagueState(world, L, season) {
  const teams = sortedIds(world.teams).map((id) => world.teams[id]).filter((t) => t.leagueId === L.id);
  const drivers = uniqIds(teams.flatMap((t) => (t.lineup && t.lineup.race) || []));
  const ids = { teams: teams.map((t) => t.id), drivers };
  if (ROSTER[L.discipline].codriverSeats) ids.codrivers = uniqIds(teams.map((t) => t.lineup && t.lineup.codriver));
  return {
    id: L.id, discipline: L.discipline, tier: L.tier, season,
    calendar: buildCalendar(L.discipline, season, seasonStartDay(season)),
    roundsDone: 0, standings: emptyStandings(ids), rounds: [], personSeasons: {}, arc: {},
  };
}

/**
 * @param {object} world mutated
 * @param {{ day:number, records:object, quiet?:boolean, develop?:boolean }} ctx
 * @returns {object[]} events (season_preview per league)
 */
export function rollover(world, ctx) {
  const season = world.season;
  const events = [];
  const develop = ctx.develop !== false;

  // ---- tier-1 teams' champions (before P/R; nobody is relegated from first place)
  const t1Champions = new Set();
  for (const L of LEAGUES) {
    if (L.tier !== 1 || !world.leagues[L.id] || !world.leagues[L.id].roundsDone) continue;
    const top = rankedTeams(world, L.id)[0];
    if (top) t1Champions.add(top);
  }

  // ---- P/R
  const promoted = new Set();
  const relegated = new Set();
  for (const d of DISCIPLINES) {
    const moves = [];
    for (const id of sortedIds(world.teams)) {
      const t = world.teams[id];
      if (t.discipline !== d || !t.nextTier) continue;
      const from = parseLeagueId(t.leagueId).tier;
      if (t.nextTier !== from) moves.push({ teamId: id, from, to: t.nextTier });
    }
    const r = applyPromotion(world, d, moves, season);
    for (const id of r.promoted) promoted.add(id);
    for (const id of r.relegated) relegated.add(id);
  }

  // ---- retirements take effect; development (age taken in the ending season)
  const prng = rngFor(world.universeSeed, ctx.day, 'develop');
  for (const pid of sortedIds(world.people)) {
    const p = world.people[pid];
    if (p.status === 'retired') continue;
    if (p.retiring) {
      if (p.teamId && world.teams[p.teamId]) {
        const l = world.teams[p.teamId].lineup;
        l.race = (l.race || []).filter((x) => x !== pid);
        if (l.reserve === pid) l.reserve = null;
        if (l.codriver === pid) l.codriver = null;
      }
      if (p.contractId && world.contracts[p.contractId]) {
        const c = world.contracts[p.contractId];
        delete world.contracts[c.id];
        ctx.records.contractsEnded.push({
          id: c.id, person_id: pid, team_id: c.teamId, seat: c.seat, salary: c.salary, start_season: c.startSeason,
          end_season: c.endSeason, release_clause: c.releaseClause, relegation_release: c.relegationRelease ? 1 : 0,
          status: 'retired', signed_day: c.signedDay, ended_day: ctx.day, end_reason: 'retired',
        });
      }
      p.status = 'retired';
      p.retiredSeason = season;
      p.teamId = null; p.seat = null; p.contractId = null; p.injury = null;
      delete p.retiring;
      continue;
    }
    if (develop) {
      developPerson(p, season, prng);
      reassignPrimary(p);
    }
    p.bannedLeagueThisSeason = null;
    if (p.teamId && (promoted.has(p.teamId) || relegated.has(p.teamId))) {
      p.morale = bumpMorale(p.morale ?? MORALE.NEUTRAL, promoted.has(p.teamId) ? MORALE.PROMOTED_TEAM : MORALE.RELEGATED_TEAM);
    }
  }

  // ---- teams: pace / reliability drift, payroll
  const trng = rngFor(world.universeSeed, ctx.day, 'teamdev');
  const payroll = {};
  for (const cid of sortedIds(world.contracts)) {
    const c = world.contracts[cid];
    payroll[c.teamId] = (payroll[c.teamId] || 0) + c.salary;
  }
  for (const id of sortedIds(world.teams)) {
    const t = world.teams[id];
    if (develop) {
      developTeam(t, { promoted: promoted.has(id), relegated: relegated.has(id), tierMean: world.tierMeans && world.tierMeans[t.leagueId] }, trng);
      if (t1Champions.has(id)) t.pace = Math.max(20, t.pace - CHAMPION_PACE_DRAG);
      t.pace = round1(t.pace);
      t.reliability = round1(t.reliability);
    }
    t.budgetUsed = round1(payroll[id] || 0);
  }

  // ---- prune people retired more than a season ago (their final projection row was written when they retired)
  for (const pid of sortedIds(world.people)) {
    const p = world.people[pid];
    if (p.status === 'retired' && typeof p.retiredSeason === 'number' && p.retiredSeason < season) delete world.people[pid];
  }

  // ---- new season
  world.season = season + 1;
  for (const L of LEAGUES) world.leagues[L.id] = newLeagueState(world, L, world.season);
  world.phase = 'racing';

  if (!ctx.quiet) {
    for (const L of LEAGUES) {
      const teams = sortedIds(world.teams).map((id) => world.teams[id]).filter((t) => t.leagueId === L.id);
      const fav = teams.slice().sort((a, b) => (b.pace - a.pace) || (a.id < b.id ? -1 : 1))[0];
      const star = fav && fav.lineup && fav.lineup.race && fav.lineup.race[0];
      events.push(simEvent('season_preview', L.id, 45, [fav && fav.id, star], {
        league: leagueSlot(L.id), team: fav ? teamSlot(world, fav.id) : null,
        driver: star ? personSlot(world, star, { season: world.season, discipline: L.discipline }) : null,
        year: BASE_YEAR + world.season, 'rounds.total': 16,
        promoted: teams.filter((t) => promoted.has(t.id)).map((t) => t.name),
        relegated: teams.filter((t) => relegated.has(t.id)).map((t) => t.name),
      }));
    }
  }
  return events;
}
