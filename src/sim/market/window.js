// Transfer window (DESIGN.md §3.11): one deterministic market round per call.
//
//   runMarketDay(world, { kind: 'midseason'|'offseason'|'deadline', marketDay?, dayIndex?, retirements? }, rng)
//     → { events, transfers, bids, contractsEnded }
//
// MUTATES `world` in place (stepDay clones once at the top, then mutates the clone).
//
// Fixed processing order for one round (MUST, see §3.11):
//   0. window bookkeeping; day 19: window_open + rookie intake; deadline: deadline_day;
//      mid-season: reserve promotions into vacant race seats.
//   1. day 19 only: renewal bids (teams in priority order, expiring people in seat order).
//   2. needs for every team.
//   3. teams act in priority order (tier asc, prestige desc, id asc) across all disciplines:
//      1 bid per team (2 on deadline day), each to the top shortlisted candidate of a distinct need.
//   4. current teams counter rival bids (persons in id order, one counter per person per day).
//   5. persons decide in id order; accepted bids execute immediately; rejections open/advance sagas.
//   6. 0–3 rumour_linked events from shortlist entries without a bid (30% false: never followed up).
//   7. deadline: unrenewed contracts expire (and announced retirements leave), every empty race and
//      co-driver seat is filled (reserve promotion, best FA, or a generated rookie), reserves too in
//      tiers 1–2 (tiers 3–4 only if an affordable FA exists); unsigned FAs' seasonsUnsigned++; open sagas end.
//
// Records are snake_case rows matching the sim_transfers / sim_bids / sim_contracts columns.
// Events are SimEvents WITHOUT `id` (the orchestrator numbers the day's events e<day>-<seq>).
//
// Pure ES module, deterministic, no Worker/DOM/Node APIs.

import { BASE_YEAR, CYCLE, DISCIPLINES, ROSTER, cycleDay } from '../config/universe.js';
import { chance, compareIds, randInt, sortedIds, uniform } from '../rng.js';
import { age, similarity } from '../model/rating.js';
import { MORALE, bumpMorale } from '../model/morale.js';
import { generatePerson } from '../people/generate.js';
import { fairSalary, releaseClause, round1 } from './valuation.js';
import {
  SCOUT, available, availability, contractOf, createMarketContext, isLeaving, pairKey, replacementCosts, severanceFor,
  shortlist, teamNeeds, teamTier,
} from './scouting.js';
import { bidCost, contractYears, counterOffer, makeBid, startSeasonFor } from './offers.js';
import { decide, utility } from './decide.js';

export const MARKET = {
  BIDS_PER_DAY: 1, BIDS_DEADLINE: 2, RUMOURS_MAX: 3, FALSE_RUMOUR_P: 0.3,
  ROOKIES_MIN: 8, ROOKIES_EXTRA: 2, ROOKIE_CODRIVERS: 2,
  ROOKIE: { skillMean: 34, skillSd: 6, minAge: 16, maxAge: 20, tier: 4 },
  RESERVE_PROMOTE_MARGIN: 2, RELEGATION_RELEASE_AMBITION: 0.75,
};

const TIER_BONUS = { 1: 30, 2: 15, 3: 0, 4: -10 };
const EPS = 1e-9;
const money = (x) => Math.round(x * 1000) / 1000;
const floor1 = (x) => Math.floor(x * 10 + 1e-9) / 10;
const pad = (n, w) => String(n).padStart(w, '0');

/** Team ids in market priority order: tier asc, prestige desc, id asc (all disciplines together). */
export function priorityOrder(world) {
  return sortedIds(world.teams).sort((a, b) => {
    const ta = world.teams[a];
    const tb = world.teams[b];
    return (teamTier(ta) - teamTier(tb)) || ((tb.prestige ?? 0) - (ta.prestige ?? 0)) || compareIds(a, b);
  });
}

/** Ensure world.market has every field the market uses. */
export function ensureMarketState(world) {
  world.market ||= {};
  const m = world.market;
  m.sagas ||= {};
  m.rejections ||= {};
  m.blocked ||= {};
  m.upgradesDone ||= {};
  m.feesPaid ||= {};
  world.counters ||= {};
  for (const k of ['person', 'team', 'contract', 'bid', 'saga', 'transfer']) world.counters[k] ||= 0;
  return m;
}

// ------------------------------------------------------------------ small helpers

function eventFor(out, ctx, type, team, base, entities, data) {
  const tier = team ? teamTier(team) : null;
  const imp = Math.max(0, Math.min(100, Math.round(base + (tier ? TIER_BONUS[tier] : 0))));
  const e = { day: ctx.day, type, importance: imp, entities: entities.filter(Boolean), data };
  if (team) { e.leagueId = team.leagueId; e.discipline = team.discipline; e.tier = tier; }
  out.events.push(e);
  return e;
}

const starBonus = (v) => Math.max(0, Math.min(15, (v - 60) / 2));

function personSlots(world, ctx, p, d) {
  return {
    personId: p.id, personName: p.name, first: p.first, last: p.last, gender: p.gender, nationality: p.nationality,
    age: age(p, ctx.season), primary: p.primary, role: p.role,
    value: Number.isFinite(ctx.value(p.id, d || p.primary)) ? round1(ctx.value(p.id, d || p.primary)) : null,
  };
}

function teamSlots(team, prefix) {
  if (!team) return { [`${prefix}Id`]: null, [`${prefix}Name`]: null, [`${prefix}Short`]: null, [`${prefix}LeagueId`]: null, [`${prefix}Discipline`]: null, [`${prefix}Tier`]: null };
  return {
    [`${prefix}Id`]: team.id, [`${prefix}Name`]: team.name, [`${prefix}Short`]: team.short,
    [`${prefix}LeagueId`]: team.leagueId, [`${prefix}Discipline`]: team.discipline, [`${prefix}Tier`]: teamTier(team),
  };
}

function contractRow(c, status, reason, day) {
  return {
    id: c.id, person_id: c.personId, team_id: c.teamId, seat: c.seat, salary: c.salary,
    start_season: c.startSeason, end_season: c.endSeason, release_clause: c.releaseClause,
    relegation_release: c.relegationRelease ? 1 : 0, status, signed_day: c.signedDay, ended_day: day, end_reason: reason,
  };
}

function endContract(world, ctx, out, c, status, reason) {
  delete world.contracts[c.id];
  const team = world.teams[c.teamId];
  if (team) team.budgetUsed = Math.max(0, money((team.budgetUsed ?? 0) - c.salary));
  out.contractsEnded.push(contractRow(c, status, reason, ctx.day));
}

function removeFromLineup(team, pid) {
  const l = team.lineup;
  l.race = (l.race || []).filter((x) => x !== pid);
  if (l.reserve === pid) l.reserve = null;
  if ('codriver' in l && l.codriver === pid) l.codriver = null;
}

function addToLineup(team, pid, seat) {
  const l = team.lineup;
  if (seat === 'race' || seat === 'standin') {
    l.race ||= [];
    if (!l.race.includes(pid)) l.race.push(pid);
  } else if (seat === 'reserve') l.reserve = pid;
  else if (seat === 'codriver') l.codriver = pid;
}

function detach(world, p) {
  if (p.teamId && world.teams[p.teamId]) removeFromLineup(world.teams[p.teamId], p.id);
  p.teamId = null;
  p.seat = null;
  p.contractId = null;
  if (p.status !== 'retired') p.status = 'free_agent';
}

function createContract(world, ctx, p, team, seat, salary, years) {
  world.counters.contract += 1;
  const id = `k${pad(world.counters.contract, 6)}`;
  const start = startSeasonFor(ctx);
  const c = {
    id, personId: p.id, teamId: team.id, seat, salary,
    startSeason: start, endSeason: start + years - 1,
    releaseClause: releaseClause(salary, years, teamTier(team)),
    relegationRelease: (p.traits?.ambition ?? 0) > MARKET.RELEGATION_RELEASE_AMBITION,
    signedDay: ctx.day,
  };
  world.contracts[id] = c;
  return c;
}

function transferRow(world, ctx, out, { type, personId, fromTeamId, toTeamId, fee = 0, salary = 0, years = 0, cross = false, sagaId = null }) {
  world.counters.transfer += 1;
  const row = {
    id: `x${pad(world.counters.transfer, 6)}`, day_index: ctx.day, season: startSeasonFor(ctx),
    window: ctx.offseason ? 'offseason' : 'midseason', type, person_id: personId,
    from_team_id: fromTeamId || null, to_team_id: toTeamId || null,
    fee: money(fee), salary: money(salary), years, cross_discipline: cross ? 1 : 0, saga_id: sagaId || null,
  };
  out.transfers.push(row);
  return row;
}

const isRookie = (p) => !p.contractId && !p.teamId && Object.values(p.starts || {}).every((n) => !n) && !p.everSigned;

/**
 * Sign `p` to `team` (shared by accepted bids and forced deadline fills). Ends any old contract,
 * moves the lineup, books salary + fee, credits the fee to the selling team.
 */
function signPerson(world, ctx, out, { p, team, seat, salary, years, fee = 0, sagaId = null, isCounter = false, forced = false }) {
  const oldTeam = p.teamId ? world.teams[p.teamId] : null;
  const oldC = contractOf(world, p);
  const same = !!oldTeam && oldTeam.id === team.id;
  const rookie = isRookie(p);
  const leaving = oldC ? isLeaving(ctx, p, oldC) : false;
  const type = same ? 'renewal' : fee > 0 ? 'buyout' : rookie ? 'rookie' : 'signing';
  if (oldC) {
    const status = same ? (leaving ? 'expired' : 'terminated') : fee > 0 ? 'bought_out' : leaving ? 'expired' : 'terminated';
    endContract(world, ctx, out, oldC, status, same ? (isCounter ? 'renegotiated' : 'renewed') : fee > 0 ? 'buyout' : 'transfer');
  }
  if (oldTeam && !same) {
    removeFromLineup(oldTeam, p.id);
    if (fee > 0) oldTeam.budget = money((oldTeam.budget ?? 0) + fee);
  }
  const c = createContract(world, ctx, p, team, seat, salary, years);
  team.budgetUsed = money((team.budgetUsed ?? 0) + salary + fee);
  if (fee > 0) world.market.feesPaid[team.id] = money((world.market.feesPaid[team.id] || 0) + fee);
  if (same && p.seat !== seat) removeFromLineup(team, p.id);
  addToLineup(team, p.id, seat);
  p.teamId = team.id;
  p.seat = seat;
  p.contractId = c.id;
  p.status = 'active';
  p.seasonsUnsigned = 0;
  p.everSigned = true;
  p.morale = bumpMorale(p.morale ?? MORALE.NEUTRAL, same ? MORALE.RENEWED : MORALE.NEW_CONTRACT);
  ctx.moved.add(p.id);
  const cross = p.primary !== team.discipline;
  const row = transferRow(world, ctx, out, {
    type, personId: p.id, fromTeamId: oldTeam ? oldTeam.id : null, toTeamId: team.id, fee, salary, years, cross: !same && cross, sagaId,
  });
  const v = ctx.value(p.id, team.discipline);
  const data = {
    ...personSlots(world, ctx, p, team.discipline), ...teamSlots(team, 'team'), ...teamSlots(oldTeam, 'fromTeam'),
    seat, salary, years, fee, crossDiscipline: !same && cross, fromDiscipline: p.primary, toDiscipline: team.discipline,
    transferId: row.id, sagaId, forced,
  };
  if (same) eventFor(out, ctx, 'renewal', team, 25 + starBonus(v), [p.id, team.id], data);
  else if (fee > 0) eventFor(out, ctx, 'buyout', team, 45 + starBonus(v) + (cross ? 5 : 0), [p.id, team.id, oldTeam && oldTeam.id], data);
  else if (rookie) eventFor(out, ctx, 'rookie_signing', team, 20 + starBonus(v), [p.id, team.id], data);
  else if (cross) eventFor(out, ctx, 'signing_cross_discipline', team, 45 + starBonus(v), [p.id, team.id, oldTeam && oldTeam.id], data);
  else eventFor(out, ctx, 'signing', team, 35 + starBonus(v), [p.id, team.id, oldTeam && oldTeam.id], data);
  return { contract: c, transfer: row };
}

/** Release the person a new signing replaces (expiring/retiring: contract just ends; else severance). */
function releaseReplaced(world, ctx, out, team, pid) {
  const p = world.people[pid];
  if (!p || p.teamId !== team.id) return;
  const c = contractOf(world, p);
  const leaving = c ? isLeaving(ctx, p, c) : true;
  const sev = !leaving && c ? severanceFor(ctx, c) : 0;
  if (c) endContract(world, ctx, out, c, leaving ? (p.retiring ? 'retired' : 'expired') : 'terminated', leaving ? 'replaced' : 'released');
  detach(world, p);
  if (sev > 0) team.budgetUsed = money((team.budgetUsed ?? 0) + sev);
  if (!leaving) {
    p.morale = bumpMorale(p.morale ?? MORALE.NEUTRAL, MORALE.DEMOTED);
    transferRow(world, ctx, out, { type: 'release', personId: pid, fromTeamId: team.id, toTeamId: null, fee: sev, salary: c ? c.salary : 0 });
    eventFor(out, ctx, 'release', team, 25 + starBonus(ctx.value(pid, team.discipline)), [pid, team.id],
      { ...personSlots(world, ctx, p, team.discipline), ...teamSlots(team, 'team'), severance: sev });
  }
}

function promoteReserve(world, ctx, out, team) {
  const pid = team.lineup.reserve;
  const p = pid && world.people[pid];
  if (!p || p.retiring) return false;
  const c = contractOf(world, p);
  team.lineup.reserve = null;
  addToLineup(team, pid, 'race');
  p.seat = 'race';
  if (c) c.seat = 'race';
  p.morale = bumpMorale(p.morale ?? MORALE.NEUTRAL, MORALE.NEW_CONTRACT / 2);
  transferRow(world, ctx, out, { type: 'promotion_to_race', personId: pid, fromTeamId: team.id, toTeamId: team.id, salary: c ? c.salary : 0 });
  eventFor(out, ctx, 'promotion_to_race', team, 20 + starBonus(ctx.value(pid, team.discipline)), [pid, team.id],
    { ...personSlots(world, ctx, p, team.discipline), ...teamSlots(team, 'team') });
  return true;
}

// ------------------------------------------------------------------ bids

function bidStillValid(world, ctx, bid) {
  const p = world.people[bid.personId];
  const team = world.teams[bid.teamId];
  if (!p || !team || p.status === 'retired' || p.retiring || ctx.moved.has(p.id)) return false;
  if ((p.teamId || null) !== (bid.fromTeamId || null)) return false;
  const l = team.lineup;
  const R = ROSTER[team.discipline];
  if (bid.isRenewal) {
    if (p.teamId !== team.id || !contractOf(world, p)) return false;
  } else {
    const need = bid.need;
    if (need.reason === 'vacancy') {
      if (need.seat === 'race' && (l.race || []).length >= R.raceSeats) return false;
      if (need.seat === 'reserve' && l.reserve) return false;
      if (need.seat === 'codriver' && l.codriver) return false;
    } else if (need.replaces) {
      const r = world.people[need.replaces];
      if (!r || r.teamId !== team.id || ctx.moved.has(r.id)) return false;   // renewed/re-signed today ⇒ need gone
      if (need.seat === 'codriver' ? l.codriver !== r.id : !(l.race || []).includes(r.id)) return false;
      const rc = replacementCosts(world, team, need, ctx);
      bid.freed = rc.freed;
      bid.severance = rc.severance;
    }
  }
  return bidCost(bid) <= available(team) + EPS;
}

function bidRow(ctx, b) {
  return {
    id: b.id, day_index: ctx.day, season: startSeasonFor(ctx), team_id: b.teamId, person_id: b.personId, seat: b.seat,
    salary: money(b.salary), years: b.years, fee: money(b.fee), status: b.status, is_counter: b.isCounter ? 1 : 0,
    saga_id: b.sagaId || null,
  };
}

function bidEventData(world, ctx, b) {
  const team = world.teams[b.teamId];
  const p = world.people[b.personId];
  return {
    ...personSlots(world, ctx, p, team.discipline), ...teamSlots(team, 'team'), ...teamSlots(world.teams[b.fromTeamId], 'fromTeam'),
    bidId: b.id, seat: b.seat, salary: b.salary, years: b.years, fee: b.fee, attempt: b.attempt + 1,
    crossDiscipline: b.cross, sagaId: b.sagaId || null, reason: b.need.reason,
  };
}

function openOrAdvanceSaga(world, ctx, out, b) {
  const m = world.market;
  const key = pairKey(b.teamId, b.personId);
  const n = (m.rejections[key] || 0) + 1;
  m.rejections[key] = n;
  let saga = b.sagaId ? m.sagas[b.sagaId] : null;
  if (!saga) {
    world.counters.saga += 1;
    const id = `s${pad(world.counters.saga, 5)}`;
    saga = {
      id, personId: b.personId, teamId: b.teamId, fromTeamId: b.fromTeamId, status: 'open', attempts: 0,
      openedDay: ctx.day, lastDay: ctx.day, bids: [], windowKey: m.windowKey,
    };
    m.sagas[id] = saga;
    b.sagaId = id;
  }
  saga.attempts = n;
  saga.lastDay = ctx.day;
  if (!saga.bids.includes(b.id)) saga.bids.push(b.id);
  const team = world.teams[b.teamId];
  const data = { ...bidEventData(world, ctx, b), sagaId: saga.id, attempts: n, maxAttempts: SCOUT.MAX_REJECTIONS };
  const v = ctx.value(b.personId, team.discipline);
  if (n >= SCOUT.MAX_REJECTIONS) {
    saga.status = 'stayed';
    eventFor(out, ctx, 'saga_end_stays', team, 30 + starBonus(v), [b.personId, b.teamId, b.fromTeamId], data);
  } else {
    eventFor(out, ctx, 'saga_update', team, 30 + starBonus(v), [b.personId, b.teamId, b.fromTeamId], { ...data, opened: n === 1 });
  }
}

function closeSagasOnMove(world, ctx, out, personId, toTeamId, acceptedSagaId) {
  const m = world.market;
  for (const id of sortedIds(m.sagas)) {
    const s = m.sagas[id];
    if (s.status !== 'open' || s.personId !== personId) continue;
    s.status = s.teamId === toTeamId ? 'moved' : 'moved_elsewhere';
    s.lastDay = ctx.day;
    const team = world.teams[s.teamId];
    const dest = world.teams[toTeamId];
    const p = world.people[personId];
    eventFor(out, ctx, 'saga_end_moves', dest || team, 45 + starBonus(ctx.value(personId, (dest || team).discipline)), [personId, s.teamId, toTeamId],
      { ...personSlots(world, ctx, p, (dest || team).discipline), ...teamSlots(team, 'suitor'), ...teamSlots(dest, 'team'),
        ...teamSlots(world.teams[s.fromTeamId], 'fromTeam'), sagaId: id, attempts: s.attempts, suitorWon: s.teamId === toTeamId,
        viaThisSaga: id === acceptedSagaId });
  }
}

// ------------------------------------------------------------------ rookies & deadline fills

function takenNames(world, ctx) {
  if (!ctx.taken) ctx.taken = new Set(sortedIds(world.people).map((id) => world.people[id].name));
  return ctx.taken;
}

/** Generate one rookie FA via people/generate.js and normalise it to a full Person. */
export function createRookie(world, ctx, discipline, role, rng) {
  const a = randInt(rng, MARKET.ROOKIE.minAge, MARKET.ROOKIE.maxAge);
  const primary = role === 'codriver' ? 'rally' : discipline;
  const taken = takenNames(world, ctx);
  const g = generatePerson({
    discipline: primary, tier: MARKET.ROOKIE.tier, role, age: a,
    skillMean: MARKET.ROOKIE.skillMean, skillSd: MARKET.ROOKIE.skillSd, rng, taken,
  });
  world.counters.person += 1;
  const p = { ...g };
  p.id = `p${pad(world.counters.person, 5)}`;
  p.role = role;
  p.primary = primary;
  p.birthYear = BASE_YEAR + ctx.season - a;
  p.skills = { ...(g.skills || {}) };
  if (typeof p.skills[primary] !== 'number') p.skills[primary] = MARKET.ROOKIE.skillMean;
  const skill = p.skills[primary];
  if (role === 'driver') {
    for (const d of DISCIPLINES) if (typeof p.skills[d] !== 'number') p.skills[d] = round1(skill - 30 * (1 - similarity(primary, d)));
  }
  p.potential = Math.min(97, round1(skill + 10 + uniform(rng, 0, 40)));
  p.starts = { ...(g.starts || {}) };
  p.consistency ??= 60;
  p.affinity ||= {};
  p.traits ||= { ambition: 0.5, loyalty: 0.5, greed: 0.5, disciplineLoyalty: 0.5 };
  p.form ??= 0;
  p.morale ??= MORALE.NEUTRAL;
  p.recentResiduals ||= [];
  p.status = 'free_agent';
  p.injury = null;
  p.teamId = null;
  p.seat = null;
  p.contractId = null;
  p.number = null;
  p.note ??= '';
  p.seasonsUnsigned = 0;
  p.bannedLeagueThisSeason = null;
  world.people[p.id] = p;
  taken.add(p.name);
  ctx.invalidate(p.id);
  return p;
}

function retirementsIn(world, d, season, opts) {
  if (opts.retirements && typeof opts.retirements[d] === 'number') return opts.retirements[d];
  let n = 0;
  for (const pid of sortedIds(world.people)) {
    const p = world.people[pid];
    if (p.role !== 'driver' || p.primary !== d) continue;
    // unsigned free agents walking away are not replaced by rookies (T9: keeps the FA pool bounded)
    if (p.retireReason === 'unsigned') continue;
    if (p.retiring || (p.status === 'retired' && p.retiredSeason === season)) n++;
  }
  return n;
}

function rookieIntake(world, ctx, out, opts, rng) {
  const made = [];
  for (const d of DISCIPLINES) {
    const r = Math.max(MARKET.ROOKIES_MIN, retirementsIn(world, d, ctx.season, opts) + MARKET.ROOKIES_EXTRA);
    for (let i = 0; i < r; i++) made.push(createRookie(world, ctx, d, 'driver', rng));
    if (ROSTER[d].codriverSeats) for (let i = 0; i < MARKET.ROOKIE_CODRIVERS; i++) made.push(createRookie(world, ctx, d, 'codriver', rng));
  }
  return made;
}

/** Best free agent for `team` in seat `role` (by value in the team's discipline), or null. */
function bestFreeAgent(world, ctx, team, role, { affordableOnly = false } = {}) {
  const avail = available(team);
  for (const pid of ctx.pool(team.discipline, role)) {
    const p = world.people[pid];
    if (p.teamId || p.contractId || p.retiring || p.status === 'retired') continue;
    if (!availability(world, team, p, ctx).ok) continue;
    if (affordableOnly && fairSalary(ctx.value(pid, team.discipline)) > avail + EPS) continue;
    return p;
  }
  return null;
}

function forcedSign(world, ctx, out, team, p, seat) {
  const v = ctx.value(p.id, team.discipline);
  const salary = Math.max(0, Math.min(fairSalary(v), floor1(available(team))));
  const years = contractYears(age(p, ctx.season + (ctx.offseason ? 1 : 0)));
  signPerson(world, ctx, out, { p, team, seat, salary, years, forced: true });
}

function fillTeam(world, ctx, out, team, rng) {
  const R = ROSTER[team.discipline];
  const tier = teamTier(team);
  const l = team.lineup;
  l.race ||= [];
  let guard = 0;
  while (l.race.length < R.raceSeats && guard++ < 10) {
    const fa = bestFreeAgent(world, ctx, team, 'driver');
    const res = l.reserve && world.people[l.reserve];
    if (res && !res.retiring && (!fa || ctx.value(res.id, team.discipline) >= ctx.value(fa.id, team.discipline) - MARKET.RESERVE_PROMOTE_MARGIN)) {
      promoteReserve(world, ctx, out, team);
    } else {
      forcedSign(world, ctx, out, team, fa || createRookie(world, ctx, team.discipline, 'driver', rng), 'race');
    }
  }
  if (R.codriverSeats && !l.codriver) {
    const fa = bestFreeAgent(world, ctx, team, 'codriver');
    forcedSign(world, ctx, out, team, fa || createRookie(world, ctx, team.discipline, 'codriver', rng), 'codriver');
  }
  if (R.reserve && !l.reserve) {
    const fa = bestFreeAgent(world, ctx, team, 'driver', { affordableOnly: tier >= 3 });
    if (fa) forcedSign(world, ctx, out, team, fa, 'reserve');
    else if (tier <= 2) forcedSign(world, ctx, out, team, createRookie(world, ctx, team.discipline, 'driver', rng), 'reserve');
  }
}

// ------------------------------------------------------------------ the market round

/**
 * One market round. See the header for the fixed order.
 * opts: { kind, marketDay? (cycle day, default from dayIndex), dayIndex? (default world.dayIndex + 1),
 *         retirements?: { [discipline]: n } (rookie intake override; default: people flagged `retiring`) }
 * @returns {{ events:object[], transfers:object[], bids:object[], contractsEnded:object[] }}
 */
export function runMarketDay(world, opts = {}, rng) {
  if (typeof rng !== 'function') throw new TypeError('runMarketDay: rng required');
  const kind = opts.kind || 'offseason';
  const day = opts.dayIndex ?? (world.dayIndex ?? 0) + 1;
  const marketDay = opts.marketDay ?? cycleDay(day);
  const out = { events: [], transfers: [], bids: [], contractsEnded: [] };
  const m = ensureMarketState(world);

  // ---- 0. window bookkeeping
  const windowKind = kind === 'midseason' ? 'midseason' : 'offseason';
  const windowKey = `${world.season}:${windowKind}`;
  const opening = m.windowKey !== windowKey;
  if (opening) {
    m.windowKey = windowKey;
    m.window = { season: world.season, kind: windowKind, openedDay: day };
    m.rejections = {};
    m.blocked = {};
    m.upgradesDone = {};
    m.feesPaid = {};
    for (const id of sortedIds(m.sagas)) if (m.sagas[id].windowKey !== windowKey) delete m.sagas[id];
  }
  m.open = true;
  m.day = day;
  const ctx = createMarketContext(world, { kind, day });
  const order = priorityOrder(world);
  const firstDay = kind === 'offseason' && marketDay === CYCLE.marketDays[0];

  if (firstDay) {
    eventFor(out, ctx, 'window_open', null, 60, [], { season: world.season, nextSeason: world.season + 1, day });
    if (m.rookiesSeason !== world.season) {
      m.rookiesSeason = world.season;
      rookieIntake(world, ctx, out, opts, rng);
    }
  }
  if (kind === 'deadline') eventFor(out, ctx, 'deadline_day', null, 60, [], { season: world.season, day });
  if (kind === 'midseason') {
    for (const tid of order) {
      const team = world.teams[tid];
      while ((team.lineup.race || []).length < ROSTER[team.discipline].raceSeats && team.lineup.reserve) {
        if (!promoteReserve(world, ctx, out, team)) break;
      }
    }
  }

  const bids = [];
  const bidsByPerson = new Map();
  const addBid = (b) => {
    bids.push(b);
    if (!bidsByPerson.has(b.personId)) bidsByPerson.set(b.personId, []);
    bidsByPerson.get(b.personId).push(b);
  };

  // ---- 1. renewals (day 19 only)
  if (firstDay) {
    for (const tid of order) {
      const team = world.teams[tid];
      const seats = [];
      for (const pid of team.lineup.race || []) seats.push([pid, 'race']);
      if (team.lineup.codriver) seats.push([team.lineup.codriver, 'codriver']);
      if (team.lineup.reserve) seats.push([team.lineup.reserve, 'reserve']);
      for (const [pid, seat] of seats) {
        const p = world.people[pid];
        const c = contractOf(world, p);
        if (!p || !c || p.retiring || !isLeaving(ctx, p, c)) continue;
        const v = ctx.value(pid, team.discipline);
        const alt = shortlist(world, team, { seat, reason: 'expiring', replaces: pid }, rng, 1, ctx)[0];
        if (alt && v < alt.perceived - 1) continue;
        const b = makeBid(world, team, { personId: pid, value: v, fee: 0, attempt: 0 }, { seat, reason: 'renewal', replaces: null }, ctx);
        if (!b) continue;
        addBid(b);
        ctx.renewalTargets.add(pid);
      }
    }
  }

  // ---- 2. needs
  const needsByTeam = new Map(order.map((tid) => [tid, teamNeeds(world, world.teams[tid], ctx)]));

  // ---- 3. team bids in priority order
  const perTeam = kind === 'deadline' ? MARKET.BIDS_DEADLINE : MARKET.BIDS_PER_DAY;
  const shortlisted = [];
  const bidPairs = new Set(bids.map((b) => pairKey(b.teamId, b.personId)));
  for (const tid of order) {
    const team = world.teams[tid];
    const chosen = new Set();
    let made = 0;
    for (const need of needsByTeam.get(tid)) {
      if (made >= perTeam) break;
      const sl = shortlist(world, team, need, rng, 5, ctx);
      for (const c of sl) shortlisted.push({ teamId: tid, personId: c.personId });
      const cand = sl.find((c) => !chosen.has(c.personId));
      if (!cand) continue;
      const b = makeBid(world, team, cand, need, ctx);
      if (!b) continue;
      chosen.add(cand.personId);
      bidPairs.add(pairKey(tid, cand.personId));
      addBid(b);
      made++;
      eventFor(out, ctx, 'bid_made', team, 15 + starBonus(cand.value) + (b.fee > 0 ? 10 : 0), [b.personId, tid, b.fromTeamId], bidEventData(world, ctx, b));
    }
  }

  // ---- 4. counter-offers (persons in id order, one per person per day)
  if (ctx.offseason) {
    for (const pid of [...bidsByPerson.keys()].sort(compareIds)) {
      const p = world.people[pid];
      if (!p.teamId || !contractOf(world, p)) continue;
      const cur = world.teams[p.teamId];
      const list = bidsByPerson.get(pid);
      const rivals = list.filter((b) => b.teamId !== cur.id);
      if (!rivals.length) continue;
      let bestRival = rivals[0];
      let bu = utility(p, bestRival, world, ctx);
      for (const r of rivals.slice(1)) {
        const u = utility(p, r, world, ctx);
        if (u > bu || (u === bu && compareIds(r.teamId, bestRival.teamId) < 0)) { bu = u; bestRival = r; }
      }
      const counter = counterOffer(world, cur, p, bestRival, ctx, rng);
      if (!counter) continue;
      for (const b of list) if (b.teamId === cur.id && b.status === 'pending') b.status = 'withdrawn';
      addBid(counter);
      eventFor(out, ctx, 'counter_offer', cur, 30 + starBonus(ctx.value(pid, cur.discipline)), [pid, cur.id, bestRival.teamId],
        { ...bidEventData(world, ctx, counter), ...teamSlots(world.teams[bestRival.teamId], 'rival'), rivalSalary: bestRival.salary });
    }
  }

  // ---- 5. persons decide in id order
  for (const pid of [...bidsByPerson.keys()].sort(compareIds)) {
    const p = world.people[pid];
    const valid = [];
    for (const b of bidsByPerson.get(pid)) {
      if (b.status !== 'pending') continue;
      if (bidStillValid(world, ctx, b)) valid.push(b);
      else b.status = 'withdrawn';
    }
    if (!valid.length) continue;
    const wasTeamId = p.teamId || null;
    const contracted = !!(wasTeamId && contractOf(world, p));
    const res = decide(p, valid, world, ctx);
    const acc = res.accepted;
    if (acc) {
      const team = world.teams[acc.teamId];
      if (!acc.isRenewal && acc.need.replaces) releaseReplaced(world, ctx, out, team, acc.need.replaces);
      signPerson(world, ctx, out, {
        p, team, seat: acc.seat, salary: acc.salary, years: acc.years, fee: acc.fee, sagaId: acc.sagaId, isCounter: acc.isCounter,
      });
      acc.status = 'accepted';
      if (acc.need.reason === 'upgrade') m.upgradesDone[team.id] = true;
      const stayed = acc.teamId === wasTeamId;
      for (const b of valid) {
        if (b === acc) continue;
        b.status = stayed ? (acc.isCounter ? 'countered' : 'rejected') : 'outbid';
        if (stayed && contracted) {
          openOrAdvanceSaga(world, ctx, out, b);
          eventFor(out, ctx, 'bid_rejected', world.teams[b.teamId], 20 + starBonus(ctx.value(pid, world.teams[b.teamId].discipline)),
            [pid, b.teamId, wasTeamId], bidEventData(world, ctx, b));
        }
      }
      if (!stayed) closeSagasOnMove(world, ctx, out, pid, acc.teamId, acc.sagaId);
    } else {
      for (const b of valid) {
        b.status = 'rejected';
        if (contracted && b.teamId !== wasTeamId) {
          openOrAdvanceSaga(world, ctx, out, b);
          eventFor(out, ctx, 'bid_rejected', world.teams[b.teamId], 20 + starBonus(ctx.value(pid, world.teams[b.teamId].discipline)),
            [pid, b.teamId, wasTeamId], bidEventData(world, ctx, b));
        }
      }
    }
  }

  // ---- 6. rumours
  {
    const seen = new Set();
    const pool = [];
    for (const e of shortlisted) {
      const k = pairKey(e.teamId, e.personId);
      if (seen.has(k) || bidPairs.has(k) || ctx.moved.has(e.personId)) continue;
      const p = world.people[e.personId];
      if (!p || p.teamId === e.teamId || p.status === 'retired') continue;
      seen.add(k);
      pool.push(e);
    }
    const n = Math.min(pool.length, randInt(rng, 0, MARKET.RUMOURS_MAX));
    for (let i = 0; i < n; i++) {
      const e = pool.splice(randInt(rng, 0, pool.length - 1), 1)[0];
      const isFalse = chance(rng, MARKET.FALSE_RUMOUR_P);
      if (isFalse) m.blocked[pairKey(e.teamId, e.personId)] = true;
      const team = world.teams[e.teamId];
      const p = world.people[e.personId];
      eventFor(out, ctx, 'rumour_linked', team, 20 + starBonus(ctx.value(p.id, team.discipline)), [p.id, team.id, p.teamId],
        { ...personSlots(world, ctx, p, team.discipline), ...teamSlots(team, 'team'), ...teamSlots(world.teams[p.teamId], 'fromTeam'),
          reliable: !isFalse, crossDiscipline: p.primary !== team.discipline });
    }
  }

  // ---- 7. deadline
  if (kind === 'deadline') {
    for (const cid of sortedIds(world.contracts)) {
      const c = world.contracts[cid];
      const p = world.people[c.personId];
      if (!p) continue;
      if (c.endSeason <= world.season || p.retiring) {
        endContract(world, ctx, out, c, p.retiring ? 'retired' : 'expired', p.retiring ? 'retired' : 'expired');
        detach(world, p);
      }
    }
    for (const tid of order) fillTeam(world, ctx, out, world.teams[tid], rng);
    const vets = [];
    for (const pid of sortedIds(world.people)) {
      const p = world.people[pid];
      if (p.status === 'retired' || p.retiring || p.teamId) continue;
      p.seasonsUnsigned = (p.seasonsUnsigned || 0) + 1;
      if (age(p, world.season) >= 30) vets.push(p);
    }
    vets.sort((a, b) => (ctx.value(b.id, b.primary) - ctx.value(a.id, a.primary)) || compareIds(a.id, b.id));
    for (const p of vets.slice(0, 3)) {
      eventFor(out, ctx, 'unsigned_veteran', null, 30 + starBonus(ctx.value(p.id, p.primary)), [p.id],
        { ...personSlots(world, ctx, p, p.primary), discipline: p.primary, seasonsUnsigned: p.seasonsUnsigned });
    }
    for (const id of sortedIds(m.sagas)) {
      const s = m.sagas[id];
      if (s.status !== 'open') continue;
      s.status = 'stayed';
      s.lastDay = day;
      const team = world.teams[s.teamId];
      const p = world.people[s.personId];
      eventFor(out, ctx, 'saga_end_stays', team, 35 + starBonus(ctx.value(p.id, team.discipline)), [p.id, s.teamId, p.teamId],
        { ...personSlots(world, ctx, p, team.discipline), ...teamSlots(team, 'team'), ...teamSlots(world.teams[p.teamId], 'fromTeam'),
          sagaId: id, attempts: s.attempts, atDeadline: true });
    }
    const signed = out.transfers.length;
    eventFor(out, ctx, 'window_close', null, 55, [], { season: world.season, day, transfersToday: signed });
    m.open = false;
  } else if (kind === 'midseason') {
    m.open = false;
  }

  out.bids = bids.map((b) => bidRow(ctx, b));
  return out;
}
