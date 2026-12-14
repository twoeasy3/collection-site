// Person decisions (DESIGN.md §3.11): utility of an offer and the choice among offers.
// Pure ES module, deterministic, no Worker/DOM/Node APIs.

import { compareIds } from '../rng.js';
import { fairSalary, marketValue } from './valuation.js';
import { contractOf, isLeaving } from './scouting.js';

export const PREF = { P: 0.35, M: 0.25, S: 0.30, D: 0.20, L: 0.15, MOR: 0.10, STAY_MARGIN: 0.03 };

const clamp = (x, lo, hi) => Math.min(hi, Math.max(lo, x));

/** The salary a person measures offers against: fairSalary of their value in their primary discipline. */
export function refSalary(person, world, ctx) {
  if (ctx && typeof ctx.value === 'function') return fairSalary(ctx.value(person.id, person.primary));
  return fairSalary(marketValue(person, person.primary, (ctx && ctx.vctx) || { season: world.season }));
}

/**
 * U = 0.35·P·(0.5+ambition) + 0.25·M·(0.5+greed) + 0.30·S + 0.20·D·disciplineLoyalty + 0.15·L·loyalty + 0.10·L·(morale−50)/50
 *   P = prestige/100 ; M = clamp(log2(salary/refSalary)/2, −0.5, 1) ; S = race/co-driver seat ? 1 : 0.2
 *   D = team discipline is the person's primary ? 0 : −1 ; L = offer from the current team ? 1 : 0
 * offer: { teamId, salary, seat }
 */
export function utility(person, offer, world, ctx) {
  const team = world.teams[offer.teamId];
  const tr = person.traits || {};
  const ambition = tr.ambition ?? 0.5;
  const greed = tr.greed ?? 0.5;
  const dLoyal = tr.disciplineLoyalty ?? 0.5;
  const loyalty = tr.loyalty ?? 0.5;
  const P = (team?.prestige ?? 0) / 100;
  const ref = Math.max(0.05, refSalary(person, world, ctx));
  const M = clamp(Math.log2(Math.max(0.01, offer.salary) / ref) / 2, -0.5, 1);
  const S = offer.seat === 'reserve' ? 0.2 : 1;
  const D = team && team.discipline === person.primary ? 0 : -1;
  const L = person.teamId && person.teamId === offer.teamId ? 1 : 0;
  return PREF.P * P * (0.5 + ambition) + PREF.M * M * (0.5 + greed) + PREF.S * S + PREF.D * D * dLoyal
    + PREF.L * L * loyalty + PREF.MOR * L * ((person.morale ?? 50) - 50) / 50;
}

/** Utility of staying on current terms; −Infinity for free agents and leaving (expiring/retiring) players. */
export function stayUtility(person, world, ctx) {
  const c = contractOf(world, person);
  if (!c || !person.teamId) return -Infinity;
  const offseason = ctx ? ctx.offseason : world.phase === 'offseason';
  const lctx = { offseason, season: ctx ? ctx.season : world.season };
  if (isLeaving(lctx, person, c)) return -Infinity;
  return utility(person, { teamId: c.teamId, salary: c.salary, seat: c.seat }, world, ctx);
}

/**
 * Pick the best offer by utility (ties: lower teamId, then lower bid id). Accept it when
 * U_best > U_stay + STAY_MARGIN (U_stay = −Infinity for FA / expiring, so any offer is accepted).
 * → { accepted: offer|null, best: offer|null, uBest, uStay, scored: [{ offer, u }] (best first) }
 */
export function decide(person, offers, world, ctx) {
  const scored = offers.map((offer) => ({ offer, u: utility(person, offer, world, ctx) }));
  scored.sort((a, b) => (b.u - a.u) || compareIds(a.offer.teamId, b.offer.teamId) || compareIds(String(a.offer.id ?? ''), String(b.offer.id ?? '')));
  const uStay = stayUtility(person, world, ctx);
  const best = scored.length ? scored[0] : null;
  const accepted = best && best.u > uStay + PREF.STAY_MARGIN ? best.offer : null;
  return { accepted, best: best ? best.offer : null, uBest: best ? best.u : -Infinity, uStay, scored };
}
