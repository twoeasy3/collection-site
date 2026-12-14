// Promotion / relegation (DESIGN.md §3.10). Between every adjacent tier pair (k, k+1) the bottom `count` teams of
// tier k (by team standings) swap with the top `count` of tier k+1; endurance does this per class
// (PROMOTION.endurance.countPerClass), so class sizes per tier are invariant. Pure ES module, no randomness.

import { PROMOTION, TIERS, ENDURANCE_CLASSES, leagueId, parseLeagueId } from '../config/universe.js';
import { compareIds } from '../rng.js';
import { compareStandingEntries, emptyRow } from '../standings.js';
import { TIER_PRESTIGE, TIER_BASE } from '../people/generate.js';
import { clamp } from '../engines/common.js';

const round1 = (x) => Math.round(x * 10) / 10;

/** Team ids of a league ordered by its team standings (teams without a row rank last, by id). */
export function rankedTeams(world, lid, cls = null) {
  const L = world.leagues[lid];
  const rows = (L && L.standings && L.standings.teams) || {};
  const ids = Object.keys(world.teams).filter((id) => world.teams[id].leagueId === lid && (!cls || world.teams[id].class === cls));
  return ids.map((id) => [id, rows[id] || emptyRow()]).sort(compareStandingEntries).map(([id]) => id);
}

/**
 * @returns {{ teamId:string, from:number, to:number, cls?:string }[]} moves for one discipline (tier pairs in order,
 *   relegations before promotions within a pair; ids in standings order)
 */
export function decidePromotion(world, discipline) {
  const moves = [];
  const cfg = PROMOTION[discipline];
  const groups = discipline === 'endurance' ? ENDURANCE_CLASSES.map((c) => [c, cfg.countPerClass]) : [[null, cfg.count]];
  for (const t of TIERS) {
    if (t === TIERS[TIERS.length - 1]) break;
    const upper = leagueId(discipline, t);
    const lower = leagueId(discipline, t + 1);
    for (const [cls, n] of groups) {
      const up = rankedTeams(world, upper, cls);
      const lo = rankedTeams(world, lower, cls);
      const k = Math.min(n, up.length, lo.length);
      for (const id of up.slice(up.length - k)) moves.push({ teamId: id, from: t, to: t + 1, ...(cls ? { cls } : {}) });
      for (const id of lo.slice(0, k)) moves.push({ teamId: id, from: t + 1, to: t, ...(cls ? { cls } : {}) });
    }
  }
  return moves;
}

/** prestige = clamp(TIER_PRESTIGE[tier] + 20·rankPct + 2·min(titlesLast10, 5), 0, 100) */
export function prestigeOf(tier, rankPct, titlesLast10) {
  return round1(clamp(TIER_PRESTIGE[tier] + 20 * rankPct + 2 * Math.min(titlesLast10, 5), 0, 100));
}

/** budget = TIER_BASE[tier]·(0.7 + 0.6·prestige/100) */
export function budgetOf(tier, prestige) {
  return round1(TIER_BASE[tier] * (0.7 + 0.6 * prestige / 100));
}

/**
 * Apply moves (team.leagueId changes) and recompute prestige/budget for every team of the discipline from its
 * rank in the season that just ended. Mutates world. `season` = the season that ended.
 * @returns {{ promoted:Set<string>, relegated:Set<string> }}
 */
export function applyPromotion(world, discipline, moves, season) {
  const rankPct = {};
  for (const t of TIERS) {
    const lid = leagueId(discipline, t);
    const ids = rankedTeams(world, lid);
    ids.forEach((id, i) => { rankPct[id] = ids.length > 1 ? 1 - i / (ids.length - 1) : 1; });
  }
  const promoted = new Set();
  const relegated = new Set();
  for (const m of moves) {
    const team = world.teams[m.teamId];
    team.leagueId = leagueId(discipline, m.to);
    (m.to < m.from ? promoted : relegated).add(m.teamId);
    delete team.nextTier;
  }
  for (const id of Object.keys(world.teams).sort(compareIds)) {
    const team = world.teams[id];
    if (team.discipline !== discipline) continue;
    delete team.nextTier;
    const tier = parseLeagueId(team.leagueId).tier;
    const titles = (team.titles || []).filter((s) => s > season - 10).length;
    team.prestige = prestigeOf(tier, rankPct[id] ?? 0.5, titles);
    team.budget = budgetOf(tier, team.prestige);
  }
  return { promoted, relegated };
}
