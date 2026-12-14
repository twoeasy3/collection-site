// Development, aging, retirement and team drift (DESIGN.md §3.6). Run at rollover (day 28),
// with `season` = the season that is ending (call before season++).

import { DISCIPLINES, parseLeagueId } from '../config/universe.js';
import { gaussian, uniform } from '../rng.js';
import { clamp } from '../engines/common.js';
import { age, similarity } from './rating.js';

export const DEV = Object.freeze({
  GROW_RATE: [[21, 0.20], [25, 0.12], [28, 0.05]],          // tuned from §3.6 [.25,.15,.05] (T6 acceptance); age ≤ k ⇒ skill += rate·(potential − skill) + N(0, 1.5)
  GROW_NOISE: 1.5,
  DECLINE: [[33, [0, 1.5]], [36, [1, 2.5]], [99, [2, 4]]],    // age > 30: subtract U(lo, hi) by band (31–33, 34–36, 37+)
  DECLINE_FROM: 30,
  RETIRE: { fromAge: 34, base: 0.08, perYear: 0.12, forcedAge: 42, lowSkillAge: 28, lowSkill: 25, unsignedSeasons: 3 },
  TEAM_PACE: { REVERT: 0.10, NOISE: 2.5, PROMOTED: +4, RELEGATED: -3, MIN: 20, MAX: 99 },
  RELIABILITY: { REVERT: 0.2, TARGET_T: { 1: 88, 2: 82, 3: 76, 4: 70 }, NOISE: 3, MIN: 40, MAX: 99 },
  SKILL_MIN: 1, SKILL_MAX: 99,
  PRIMARY_MIN_STARTS: 16,
});

function growRate(a) {
  for (const [k, rate] of DEV.GROW_RATE) if (a <= k) return rate;
  return 0;
}

function declineBand(a) {
  if (a <= DEV.DECLINE_FROM) return null;
  for (const [k, band] of DEV.DECLINE) if (a <= k) return band;
  return DEV.DECLINE[DEV.DECLINE.length - 1][1];
}

/**
 * One season of development for a person (mutates and returns it). Age is taken in `season`.
 * - age ≤ 28: primary skill += rate·(potential − skill) + N(0, 1.5) (rate by GROW_RATE band)
 * - 29–30: no change
 * - age > 30: primary skill −= U(lo, hi) by DECLINE band
 * The primary change Δ carries over to every other stored skill × SIM(primary, d).
 * Draws: growth consumes 2 (gaussian), decline 1, plateau 0.
 */
export function developPerson(person, season, rng) {
  const d0 = person.primary;
  const skills = person.skills || (person.skills = {});
  const cur = typeof skills[d0] === 'number' ? skills[d0] : 0;
  const a = age(person, season);
  let delta = 0;
  const rate = growRate(a);
  if (rate > 0) {
    const pot = typeof person.potential === 'number' ? person.potential : cur;
    delta = rate * (pot - cur) + gaussian(rng, DEV.GROW_NOISE);
  } else {
    const band = declineBand(a);
    if (band) delta = -uniform(rng, band[0], band[1]);
  }
  if (delta === 0) return person;
  const next = clamp(cur + delta, DEV.SKILL_MIN, DEV.SKILL_MAX);
  const applied = next - cur;
  skills[d0] = next;
  for (const d of DISCIPLINES) {
    if (d === d0 || typeof skills[d] !== 'number') continue;
    skills[d] = clamp(skills[d] + applied * similarity(d0, d), DEV.SKILL_MIN, DEV.SKILL_MAX);
  }
  return person;
}

/**
 * Retirement decision with its reason. Always consumes exactly ONE draw (stable streams).
 *   forced: age ≥ 42 · unsigned: free agent unsigned for ≥ 3 windows · low_skill: age ≥ 28 and primary skill < 25
 *   age: age ≥ 34 with P = base + perYear·(age − 34)
 * @returns {{ retire: boolean, reason: 'forced'|'unsigned'|'low_skill'|'age'|null }}
 */
export function retirementCheck(person, season, rng) {
  const u = rng();
  if (person.status === 'retired') return { retire: false, reason: null };
  const R = DEV.RETIRE;
  const a = age(person, season);
  if (a >= R.forcedAge) return { retire: true, reason: 'forced' };
  if (person.status === 'free_agent' && (person.seasonsUnsigned || 0) >= R.unsignedSeasons) return { retire: true, reason: 'unsigned' };
  const skill = (person.skills || {})[person.primary];
  if (a >= R.lowSkillAge && typeof skill === 'number' && skill < R.lowSkill) return { retire: true, reason: 'low_skill' };
  if (a >= R.fromAge && u < R.base + R.perYear * (a - R.fromAge)) return { retire: true, reason: 'age' };
  return { retire: false, reason: null };
}

/** P = base + perYear·(age − 34) from 34, forced at 42; FA unsigned 3 windows ⇒ retire. One draw. */
export function shouldRetire(person, season, rng) {
  return retirementCheck(person, season, rng).retire;
}

/**
 * Team pace and reliability drift for the coming season (mutates and returns team). Call AFTER P/R
 * has moved the team (team.leagueId = new league); the reliability target uses that tier.
 *   pace += REVERT·(tierMean − pace) + N(0, NOISE) + PROMOTED|RELEGATED, clamp [MIN, MAX]
 *   reliability += REVERT·(TARGET_T[tier] − reliability) + N(0, NOISE)
 * tierMean: number or { pace } (world.tierMeans entry). Missing ⇒ no reversion. Draws: 4.
 */
export function developTeam(team, { promoted = false, relegated = false, tierMean } = {}, rng) {
  const P = DEV.TEAM_PACE;
  const mean = typeof tierMean === 'number' ? tierMean : (tierMean && typeof tierMean.pace === 'number' ? tierMean.pace : team.pace);
  let pace = team.pace + P.REVERT * (mean - team.pace) + gaussian(rng, P.NOISE);
  if (promoted) pace += P.PROMOTED;
  if (relegated) pace += P.RELEGATED;
  team.pace = clamp(pace, P.MIN, P.MAX);

  const R = DEV.RELIABILITY;
  const tier = (parseLeagueId(team.leagueId) || { tier: 4 }).tier;
  const target = R.TARGET_T[tier];
  team.reliability = clamp(team.reliability + R.REVERT * (target - team.reliability) + gaussian(rng, R.NOISE), R.MIN, R.MAX);
  return team;
}

/**
 * primary = argmax skill over disciplines with ≥ 16 career starts, always including the current
 * primary; ties keep the current one, then canonical DISCIPLINES order. Mutates; returns the primary.
 * Co-drivers stay rally.
 */
export function reassignPrimary(person) {
  if (person.role === 'codriver') return person.primary;
  const skills = person.skills || {};
  let best = person.primary;
  let bestSkill = typeof skills[best] === 'number' ? skills[best] : -Infinity;
  for (const d of DISCIPLINES) {
    if (d === person.primary || typeof skills[d] !== 'number') continue;
    if (((person.starts || {})[d] || 0) < DEV.PRIMARY_MIN_STARTS) continue;
    if (skills[d] > bestSkill) { best = d; bestSkill = skills[d]; }
  }
  person.primary = best;
  return best;
}
