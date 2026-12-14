// Injuries and illness (DESIGN.md §3.6).
//
// person.injury = { kind: 'injury'|'illness', roundsOut } where roundsOut = race rounds still to miss.
// tickRecoveries runs at the start of every race day (before resolveLineup): an injured person with
// roundsOut > 0 is decremented and still sits out today; one already at 0 is cleared and races again
// (event 'return_from_injury'). So an injury with roundsOut = N misses exactly the next N rounds.

import { parseLeagueId } from '../config/universe.js';
import { sortedIds } from '../rng.js';
import { bumpMorale, MORALE } from '../model/morale.js';
import { personSlots, teamSlots, rosterEvent } from './lineup.js';

export const INJURY = Object.freeze({
  CRASH_INJURY_P: Object.freeze({ gp: 0.25, endurance: 0.20, rally: 0.30, touring: 0.15, drift: 0.10 }),
  ILLNESS_P_PER_ROUND: 0.002,
  DURATION: (rng) => 1 + Math.floor(rng() ** 2 * 5),   // 1–5 rounds, mostly 1–2
});

/**
 * Roll injuries (DNF_CRASH ⇒ CRASH_INJURY_P[d]) and illness (every other classified person, ILLNESS_P_PER_ROUND)
 * for the people in roundResult.classified. Draws: one per classified person (sorted ids), plus one duration
 * draw per new injury/illness. Sets person.injury, applies MORALE.INJURED. Returns SimEvent-like objects
 * ('injury' | 'illness') without id/day (the orchestrator assigns them).
 */
export function rollInjuries(world, leagueId, roundResult, rng) {
  const d = (parseLeagueId(leagueId) || {}).discipline;
  const pCrash = INJURY.CRASH_INJURY_P[d] ?? 0;
  const classified = (roundResult && roundResult.classified) || {};
  const events = [];
  for (const pid of sortedIds(classified)) {
    const u = rng();
    const p = world.people[pid];
    if (!p || p.injury || p.status === 'retired') continue;
    const st = classified[pid].status;
    let kind = null;
    if (st === 'DNF_CRASH') { if (u < pCrash) kind = 'injury'; }
    else if (u < INJURY.ILLNESS_P_PER_ROUND) kind = 'illness';
    if (!kind) continue;
    const roundsOut = INJURY.DURATION(rng);
    p.injury = { kind, roundsOut };
    p.morale = bumpMorale(typeof p.morale === 'number' ? p.morale : MORALE.NEUTRAL, MORALE.INJURED);
    const team = p.teamId ? world.teams[p.teamId] : null;
    events.push(rosterEvent(world, kind, leagueId, kind === 'injury' ? 55 : 35, [pid, team && team.id], {
      driver: personSlots(world, p), team: teamSlots(team), roundsOut, rounds: { out: roundsOut }, kind,
    }));
  }
  return events;
}

/**
 * Start-of-race-day recovery tick over every person (sorted ids). No rng. Mutates world.
 * Returns 'return_from_injury' events for people cleared today (only for people with a team).
 */
export function tickRecoveries(world) {
  const events = [];
  for (const pid of sortedIds(world.people)) {
    const p = world.people[pid];
    if (!p.injury) continue;
    if (p.status === 'retired') { p.injury = null; continue; }
    if (p.injury.roundsOut > 0) { p.injury = { ...p.injury, roundsOut: p.injury.roundsOut - 1 }; continue; }
    const kind = p.injury.kind;
    p.injury = null;
    const team = p.teamId ? world.teams[p.teamId] : null;
    if (!team) continue;
    events.push(rosterEvent(world, 'return_from_injury', team.leagueId, 40, [pid, team.id], {
      driver: personSlots(world, p), team: teamSlots(team), kind,
    }));
  }
  return events;
}
