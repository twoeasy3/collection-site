// Sacking / demotion for poor performance (DESIGN.md §3.6). Run after each round (P_ROUND) and on
// cycle day 9 (P_MIDSEASON).
//
// A race-seat driver is at risk when ALL hold: season starts in this league ≥ MIN_STARTS, mean(recentResiduals)
// < RESIDUAL_AVG, morale < MORALE_MAX, and a fit reserve or eligible FA exists with
// projectedSkill ≥ effectiveSkill + REPLACEMENT_MARGIN. With probability P:
//   - contract has ≥ 2 seasons left (endSeason − season ≥ 2) and the reserve slot can take them ⇒ DEMOTE
//     (swap with the fit reserve; with an empty reserve slot the race seat is left vacant for resolveLineup)
//   - otherwise ⇒ SACK: contract terminated, team pays SEVERANCE × remaining salary (added to budgetUsed),
//     person becomes a free agent with bannedLeagueThisSeason = leagueId, morale −20.
// The vacancy is filled by promoting the fit reserve (event 'promotion_to_race'), or by an FA stand-in
// via resolveLineup before the next round. Rally: only the driver seat is evaluated (co-drivers are not).
//
// Draws: one per at-risk driver (teams in sorted id order, race seats in lineup order).

import { ROUNDS_PER_SEASON } from '../config/universe.js';
import { sortedIds, chance } from '../rng.js';
import { effectiveSkill, projectedSkill } from '../model/rating.js';
import { meanResidual } from '../model/form.js';
import { bumpMorale, MORALE } from '../model/morale.js';
import {
  isFit, leagueSeasonStarts, freeAgentCandidates, nextId, personSlots, teamSlots, rosterEvent,
} from './lineup.js';

export const SACK = Object.freeze({
  MIN_STARTS: 6, RESIDUAL_AVG: -4, MORALE_MAX: 30, P_ROUND: 0.15, P_MIDSEASON: 0.5,
  REPLACEMENT_MARGIN: 1, SEVERANCE: 0.5,
});

const round1 = (x) => Math.round(x * 10) / 10;

function transferRow(world, day, type, personId, fromTeamId, toTeamId, extra = {}) {
  return {
    id: nextId(world, 'transfer', 'x', 6), day_index: day, season: world.season, window: 'midseason', type,
    person_id: personId, from_team_id: fromTeamId, to_team_id: toTeamId, fee: 0, salary: 0, years: 0,
    cross_discipline: 0, saga_id: null, ...extra,
  };
}

/** Is this race-seat driver at risk? Returns { atRisk, eff, bestReplacement } (no draws). */
export function sackRisk(world, team, personId) {
  const p = world.people[personId];
  const d = team.discipline;
  const no = { atRisk: false, eff: null, bestReplacement: null };
  if (!p || p.status !== 'active' || !p.contractId || !world.contracts[p.contractId]) return no;
  if (leagueSeasonStarts(world, team.leagueId, personId) < SACK.MIN_STARTS) return no;
  if (!(p.recentResiduals && p.recentResiduals.length)) return no;
  if (!(meanResidual(p) < SACK.RESIDUAL_AVG)) return no;
  if (!((p.morale ?? MORALE.NEUTRAL) < SACK.MORALE_MAX)) return no;
  const eff = effectiveSkill(p, d);
  const bar = eff + SACK.REPLACEMENT_MARGIN;
  const res = team.lineup && team.lineup.reserve ? world.people[team.lineup.reserve] : null;
  if (isFit(res) && (res.role || 'driver') === 'driver' && projectedSkill(res, d) >= bar) {
    return { atRisk: true, eff, bestReplacement: res.id };
  }
  const fa = freeAgentCandidates(world, team, 'driver')[0];
  if (fa && projectedSkill(world.people[fa], d) >= bar) return { atRisk: true, eff, bestReplacement: fa };
  return { atRisk: false, eff, bestReplacement: null };
}

/**
 * @param {object} world   mutated
 * @param {string} leagueId
 * @param {() => number} rng   rngFor(seed, day, 'sack:' + leagueId)
 * @param {{ p?:number, midseason?:boolean, day?:number, records?:{ transfers:any[], contractsEnded:any[] } }} [opts]
 * @returns {object[]} SimEvent-like objects: 'sacking' | 'demotion_to_reserve' | 'promotion_to_race' (no id/day).
 *   Transfer rows (sim_transfers columns) and ended-contract rows (sim_contracts columns) go to opts.records.
 */
export function evaluateSackings(world, leagueId, rng, opts = {}) {
  const P = typeof opts.p === 'number' ? opts.p : (opts.midseason ? SACK.P_MIDSEASON : SACK.P_ROUND);
  const day = typeof opts.day === 'number' ? opts.day : (world.dayIndex || 0) + 1;
  const records = opts.records || { transfers: [], contractsEnded: [] };
  if (!records.transfers) records.transfers = [];
  if (!records.contractsEnded) records.contractsEnded = [];
  const league = world.leagues && world.leagues[leagueId];
  const roundsLeft = ROUNDS_PER_SEASON - ((league && league.roundsDone) || 0);
  const events = [];
  const touched = new Set();

  const teamIds = sortedIds(world.teams).filter((id) => world.teams[id].leagueId === leagueId);
  for (const tid of teamIds) {
    const team = world.teams[tid];
    if (!team.lineup) continue;
    for (const pid of (team.lineup.race || []).slice()) {
      if (touched.has(pid)) continue;
      const risk = sackRisk(world, team, pid);
      if (!risk.atRisk) continue;
      if (!chance(rng, P)) continue;
      const p = world.people[pid];
      const contract = world.contracts[p.contractId];
      const seasonsLeft = contract.endSeason - world.season;
      const resId = team.lineup.reserve;
      const res = resId ? world.people[resId] : null;
      const reserveFit = isFit(res) && (res.role || 'driver') === 'driver';
      touched.add(pid);

      const promoteReserve = () => {
        if (!reserveFit) return;
        const rc = res.contractId && world.contracts[res.contractId];
        team.lineup.race = team.lineup.race.map((x) => (x === pid ? resId : x));
        if (!team.lineup.race.includes(resId)) team.lineup.race.push(resId);
        team.lineup.reserve = null;   // reserve slot stays empty until the market (day 9 / offseason) fills it
        res.seat = 'race';
        if (rc) rc.seat = 'race';
        touched.add(resId);
        records.transfers.push(transferRow(world, day, 'promotion_to_race', resId, tid, tid, { salary: rc ? rc.salary : 0 }));
        events.push(rosterEvent(world, 'promotion_to_race', leagueId, 45, [resId, tid, pid], {
          driver: personSlots(world, res), team: teamSlots(team), replaced: personSlots(world, p),
        }));
      };

      if (seasonsLeft >= 2 && (reserveFit || !resId)) {
        // Demotion: the driver takes the reserve slot; the reserve (if fit) takes the race seat.
        if (reserveFit) promoteReserve();
        else team.lineup.race = team.lineup.race.filter((x) => x !== pid);
        team.lineup.reserve = pid;
        p.seat = 'reserve';
        contract.seat = 'reserve';
        p.morale = bumpMorale(p.morale ?? MORALE.NEUTRAL, MORALE.DEMOTED);
        records.transfers.push(transferRow(world, day, 'demotion_to_reserve', pid, tid, tid, { salary: contract.salary }));
        events.push(rosterEvent(world, 'demotion_to_reserve', leagueId, 55, [pid, tid], {
          driver: personSlots(world, p), team: teamSlots(team), seasonsLeft,
        }));
        continue;
      }

      // Sacking.
      const remaining = contract.salary * (Math.max(0, seasonsLeft) + roundsLeft / ROUNDS_PER_SEASON);
      const severance = round1(SACK.SEVERANCE * remaining);
      team.budgetUsed = round1((team.budgetUsed || 0) + severance);
      delete world.contracts[contract.id];
      records.contractsEnded.push({
        id: contract.id, person_id: pid, team_id: tid, seat: contract.seat, salary: contract.salary,
        start_season: contract.startSeason, end_season: contract.endSeason, release_clause: contract.releaseClause,
        relegation_release: contract.relegationRelease ? 1 : 0, status: 'terminated', signed_day: contract.signedDay,
        ended_day: day, end_reason: 'sacked',
      });
      const teamSlotsBefore = teamSlots(team);
      const slotsBefore = personSlots(world, p);
      if (reserveFit) promoteReserve();
      else team.lineup.race = team.lineup.race.filter((x) => x !== pid);
      p.status = 'free_agent';
      p.teamId = null;
      p.seat = null;
      p.contractId = null;
      p.bannedLeagueThisSeason = leagueId;
      p.morale = bumpMorale(p.morale ?? MORALE.NEUTRAL, MORALE.SACKED);
      records.transfers.push(transferRow(world, day, 'sacking', pid, tid, null, { fee: severance }));
      events.push(rosterEvent(world, 'sacking', leagueId, 65, [pid, tid], {
        driver: slotsBefore, team: teamSlotsBefore, severance,
      }));
    }
  }
  return events;
}
