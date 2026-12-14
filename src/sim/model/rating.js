// Rating model (DESIGN.md §3.5). Pure ES module, no Worker/DOM/Node APIs.
//
// Skill scale: "rating points" (0..100), the same scale as team pace.
// effectiveSkill is what engines receive as `eff` (they never touch Person objects).

import { BASE_YEAR } from '../config/universe.js';

/** Symmetric discipline similarity (1 on the diagonal). */
export const SIM = Object.freeze({
  'gp|endurance': 0.85, 'gp|touring': 0.75, 'gp|rally': 0.45, 'gp|drift': 0.40,
  'endurance|touring': 0.80, 'endurance|rally': 0.50, 'endurance|drift': 0.45,
  'rally|touring': 0.55, 'rally|drift': 0.65, 'touring|drift': 0.60,
});

export const RATING = Object.freeze({
  FORM_W: 0.5, MORALE_W: 0.06, ADAPT_MAX: 6, ADAPT_TAU: 8, LEARN_RATE: 0.04,
  CROSS_START_GAP: 30, CROSS_CEIL_GAP: 15,
});

/** similarity('gp','gp') = 1; similarity('rally','gp') = 0.45. Unknown pairs → 0. */
export function similarity(a, b) {
  if (a === b) return 1;
  const v = SIM[`${a}|${b}`] ?? SIM[`${b}|${a}`];
  return typeof v === 'number' ? v : 0;
}

function startsIn(person, d) {
  return (person.starts && person.starts[d]) || 0;
}

/** d === primary ? 0 : ADAPT_MAX * exp(-starts[d] / ADAPT_TAU) */
export function adaptationPenalty(person, d) {
  if (d === person.primary) return 0;
  return RATING.ADAPT_MAX * Math.exp(-startsIn(person, d) / RATING.ADAPT_TAU);
}

/**
 * Raw skill in discipline d. When the person has no stored skill there (should not happen for
 * seeded/generated drivers, but e.g. a co-driver pressed into a GP duel) it is derived with
 * crossSkillInitial from the primary skill.
 */
export function skillIn(person, d) {
  const skills = person.skills || {};
  if (typeof skills[d] === 'number') return skills[d];
  const base = typeof skills[person.primary] === 'number' ? skills[person.primary] : 0;
  return crossSkillInitial(base, d, person.primary);
}

/** skills[d] − adaptationPenalty + FORM_W·form + MORALE_W·(morale − 50) */
export function effectiveSkill(person, d) {
  const form = typeof person.form === 'number' ? person.form : 0;
  const morale = typeof person.morale === 'number' ? person.morale : 50;
  return skillIn(person, d) - adaptationPenalty(person, d) + RATING.FORM_W * form + RATING.MORALE_W * (morale - 50);
}

/** skills[d] − 0.5·adaptationPenalty (what scouts expect; ignores form and morale). */
export function projectedSkill(person, d) {
  return skillIn(person, d) - 0.5 * adaptationPenalty(person, d);
}

/** primarySkill − CROSS_START_GAP·(1 − SIM(d, primary)) */
export function crossSkillInitial(primarySkill, d, primary) {
  return primarySkill - RATING.CROSS_START_GAP * (1 - similarity(d, primary));
}

/** potential − CROSS_CEIL_GAP·(1 − SIM(d, primary)) */
export function crossSkillCeiling(potential, d, primary) {
  return potential - RATING.CROSS_CEIL_GAP * (1 - similarity(d, primary));
}

/**
 * Credit one start in discipline d (mutates person). Non-primary: skills[d] moves LEARN_RATE of the way
 * toward the cross ceiling (never downward — a skill already above its ceiling is left alone).
 * Always increments starts[d]. Returns the person.
 */
export function learnFromStart(person, d) {
  if (!person.starts) person.starts = {};
  if (!person.skills) person.skills = {};
  if (d !== person.primary) {
    const cur = skillIn(person, d);
    const ceil = crossSkillCeiling(typeof person.potential === 'number' ? person.potential : cur, d, person.primary);
    person.skills[d] = ceil > cur ? cur + RATING.LEARN_RATE * (ceil - cur) : cur;
  }
  person.starts[d] = startsIn(person, d) + 1;
  return person;
}

/** In-universe age during `season` (season 0 = 2031). */
export function age(person, season) {
  return BASE_YEAR + season - person.birthYear;
}
