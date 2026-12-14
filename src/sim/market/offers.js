// Offers (DESIGN.md §3.11): bids from suitors and counter-offers from current teams.
// Pure ES module, deterministic, no Worker/DOM/Node APIs.

import { age } from '../model/rating.js';
import { fairSalary, round1 } from './valuation.js';
import {
  available, contractOf, createMarketContext, isLeaving, pairKey, replacementCosts, shortlist,
} from './scouting.js';

export const OFFER = { SALARY_STEP: 0.1, FEE_STEP: 0.15, COUNTER_RAISE: 1.2, COUNTER_MARGIN: 2, MIN_SALARY: 0.1, MAX_YEARS: 5 };

const floor1 = (x) => Math.floor(x * 10 + 1e-9) / 10;
const pad = (n, w) => String(n).padStart(w, '0');

/** Contract length offered by age: <25 ⇒ 3, <31 ⇒ 2, else 1. */
export function contractYears(a) {
  return a < 25 ? 3 : a < 31 ? 2 : 1;
}

/** Next bid id 'b000001' (world.counters.bid). */
export function nextBidId(world) {
  world.counters.bid = (world.counters.bid || 0) + 1;
  return `b${pad(world.counters.bid, 6)}`;
}

/** First season a contract signed now covers. */
export const startSeasonFor = (ctx) => (ctx.offseason ? ctx.season + 1 : ctx.season);

/**
 * Total extra spend if `bid` executes (salary + fee + severance − salary freed by whoever it replaces).
 */
export function bidCost(bid) {
  return bid.salary + bid.fee + (bid.severance || 0) - (bid.freed || 0);
}

function sagaIdFor(world, teamId, personId) {
  const sagas = world.market?.sagas || {};
  for (const id of Object.keys(sagas).sort()) {
    const s = sagas[id];
    if (s.status === 'open' && s.teamId === teamId && s.personId === personId) return id;
  }
  return null;
}

/**
 * Bid from `team` for `candidate` (a shortlist entry, or { personId }) to fill `need`.
 *   salary = fairSalary(perceived value) × (1 + 0.1·attempt)   (capped by what the team can afford)
 *   years  = age<25 ? 3 : age<31 ? 2 : 1
 *   fee    = release clause × (1 + 0.15·attempt) if contracted (0 for FA / expiring)
 * attempt = how many times this person has already rejected this team this window (saga).
 * Returns null when the team cannot afford a positive salary.
 */
export function makeBid(world, team, candidate, need, ctx = createMarketContext(world)) {
  const person = world.people[candidate.personId];
  const key = pairKey(team.id, person.id);
  const attempt = candidate.attempt ?? (ctx.rejections[key] || 0);
  const value = candidate.perceived ?? candidate.value ?? ctx.value(person.id, team.discipline);
  const isRenewal = person.teamId === team.id;
  const { freed, severance } = isRenewal
    ? { freed: contractOf(world, person)?.salary ?? 0, severance: 0 }
    : replacementCosts(world, team, need, ctx);
  const fee = round1((candidate.fee ?? 0) * (1 + OFFER.FEE_STEP * attempt));
  let salary = Math.max(OFFER.MIN_SALARY, round1(fairSalary(value) * (1 + OFFER.SALARY_STEP * attempt)));
  const maxSalary = floor1(available(team) - fee - severance + freed);
  if (salary > maxSalary) salary = maxSalary;
  if (!(salary >= OFFER.MIN_SALARY)) return null;
  const years = contractYears(age(person, ctx.season + (ctx.offseason ? 1 : 0)));
  return {
    id: nextBidId(world),
    teamId: team.id,
    personId: person.id,
    fromTeamId: person.teamId || null,
    seat: need.seat,
    need: { ...need },
    salary, years, fee, severance, freed, attempt,
    isCounter: false,
    isRenewal,
    sagaId: sagaIdFor(world, team.id, person.id),
    cross: person.primary !== team.discipline,
    status: 'pending',
  };
}

/**
 * Counter-offer from the person's current team after rival bids.
 * Made when the team values the person ≥ its best affordable alternative + 2 and the budget allows:
 * salary = max(current, best rival) × 1.2 (capped by budget), years = max(remaining, rival years) + 1.
 * Consumes rng draws for the alternative's shortlist. Returns a bid object (isCounter: true) or null.
 */
export function counterOffer(world, currentTeam, person, bestRival, ctx = createMarketContext(world), rng) {
  const c = contractOf(world, person);
  // Stand-ins (lineup.js emergency contracts) are not in the lineup and run to season end: no counter.
  if (!c || c.teamId !== currentTeam.id || person.retiring || c.seat === 'standin') return null;
  const seat = c.seat;
  const teamValue = ctx.value(person.id, currentTeam.discipline);
  const alt = rng ? shortlist(world, currentTeam, { seat, reason: 'counter', replaces: person.id }, rng, 1, ctx)[0] : null;
  const altValue = alt ? alt.perceived : -Infinity;
  if (teamValue < altValue + OFFER.COUNTER_MARGIN) return null;
  const target = round1(Math.max(c.salary, bestRival.salary) * OFFER.COUNTER_RAISE);
  const cap = floor1(c.salary + available(currentTeam));
  const salary = Math.min(target, cap);
  if (!(salary > c.salary)) return null;
  const start = startSeasonFor(ctx);
  const remaining = isLeaving(ctx, person, c) ? 0 : Math.max(0, c.endSeason - start + 1);
  const years = Math.min(OFFER.MAX_YEARS, Math.max(remaining, bestRival.years) + 1);
  return {
    id: nextBidId(world),
    teamId: currentTeam.id,
    personId: person.id,
    fromTeamId: currentTeam.id,
    seat,
    need: { seat, reason: 'counter', replaces: null },
    salary, years, fee: 0, severance: 0, freed: c.salary, attempt: 0,
    isCounter: true,
    isRenewal: true,
    sagaId: null,
    cross: person.primary !== currentTeam.discipline,
    status: 'pending',
  };
}
