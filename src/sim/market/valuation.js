// Market valuation (DESIGN.md §3.11): what a person is worth in a discipline, what that
// costs per season, and the release clause a contract carries.
// Pure ES module, deterministic, no Worker/DOM/Node APIs.

import { projectedSkill, age } from '../model/rating.js';
import { compareIds } from '../rng.js';

export const VALUE = { AGE_ADJ: [[21, +3], [25, +2], [30, 0], [33, -3], [99, -7]], RESULT_BONUS: 4, POTENTIAL_K: 0.1 };

/** Round to one decimal place (k Cr amounts). */
export const round1 = (x) => Math.round(x * 10) / 10;

/** Age adjustment band: the first [maxAge, adj] with age ≤ maxAge. */
export function ageAdjust(a) {
  for (const [k, v] of VALUE.AGE_ADJ) if (a <= k) return v;
  return VALUE.AGE_ADJ[VALUE.AGE_ADJ.length - 1][1];
}

function rankPctOf(ctx, personId) {
  const rp = ctx && ctx.rankPct;
  if (!rp) return 0;
  const v = typeof rp === 'function' ? rp(personId) : rp[personId];
  return typeof v === 'number' && Number.isFinite(v) ? v : 0;
}

/**
 * Market value of `person` in discipline `discipline`:
 *   projectedSkill_d + ageAdj + POTENTIAL_K*(potential − primarySkill)*(age<25) + RESULT_BONUS*rankPct(last season)
 * ctx: { season, rankPct?: Record<pid, 0..1> | (pid) => number }.
 * The potential term uses the PRIMARY skill (potential is defined for the primary discipline) and is never negative.
 * A person without a skill in `discipline` (co-drivers outside rally) is worth -Infinity there.
 */
export function marketValue(person, discipline, ctx = {}) {
  const s = person.skills ? person.skills[discipline] : undefined;
  if (typeof s !== 'number' || !Number.isFinite(s)) return -Infinity;
  const season = ctx.season ?? 0;
  const a = age(person, season);
  const primarySkill = person.skills[person.primary] ?? s;
  const pot = a < 25 ? VALUE.POTENTIAL_K * Math.max(0, (person.potential ?? primarySkill) - primarySkill) : 0;
  return projectedSkill(person, discipline) + ageAdjust(a) + pot + VALUE.RESULT_BONUS * rankPctOf(ctx, person.id);
}

/** k Cr per season: v40→2, v60→7.7, v80→29.9, v95→82.6. */
export function fairSalary(value) {
  return round1(2 * 1.07 ** (value - 40));
}

/** k Cr; tier-1 clauses are 1.5× salary × years. */
export function releaseClause(salary, years, tier) {
  return round1(salary * years * (tier === 1 ? 1.5 : 1.0));
}

/**
 * rankPct per person from the current league standings (the season just finished during the
 * off-season): 1 for the leader … 0 for last, by points desc, wins desc, id asc.
 * A person listed in several leagues keeps the best value.
 * @returns {Record<string, number>}
 */
export function rankPctFromStandings(world) {
  const out = {};
  const leagues = world.leagues || {};
  for (const lid of Object.keys(leagues).sort(compareIds)) {
    const drivers = leagues[lid]?.standings?.drivers || {};
    const rows = Object.keys(drivers).map((id) => ({ id, points: drivers[id]?.points ?? 0, wins: drivers[id]?.wins ?? 0 }));
    rows.sort((a, b) => (b.points - a.points) || (b.wins - a.wins) || compareIds(a.id, b.id));
    const n = rows.length;
    rows.forEach((r, i) => {
      const pct = n > 1 ? 1 - i / (n - 1) : 1;
      if (!(r.id in out) || out[r.id] < pct) out[r.id] = pct;
    });
  }
  return out;
}

/** Valuation context for a world: { season, rankPct }. */
export function valuationContext(world) {
  return { season: world.season, rankPct: rankPctFromStandings(world) };
}
