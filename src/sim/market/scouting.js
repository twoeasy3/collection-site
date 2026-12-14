// Scouting (DESIGN.md §3.11): what a team needs and who it would chase for it.
// Candidates are the whole universe (every discipline, every tier), filtered by role,
// status, "already moved today", and availability (FA / expiring / buyable).
// Pure ES module, deterministic, no Worker/DOM/Node APIs.

import { ROSTER, parseLeagueId } from '../config/universe.js';
import { gaussian, compareIds } from '../rng.js';
import { marketValue, fairSalary, valuationContext, round1 } from './valuation.js';

/** Scouting constants. PREFILTER = how many eligible candidates (by true value) get a noisy look. */
export const SCOUT = { PREFILTER: 12, MIN_SD: 0.5, UPGRADE_MARGIN: 4, MAX_REJECTIONS: 3, SEVERANCE: 0.5 };

export const teamTier = (team) => parseLeagueId(team.leagueId)?.tier ?? 4;
export const available = (team) => (team.budget ?? 0) - (team.budgetUsed ?? 0);
export const pairKey = (teamId, personId) => `${teamId}|${personId}`;

/** Every person id currently holding a seat on `team`, in seat order (race…, codriver, reserve). */
export function teamSeatPeople(team) {
  const l = team.lineup || {};
  const out = [];
  for (const pid of l.race || []) if (pid) out.push({ pid, seat: 'race' });
  if (l.codriver) out.push({ pid: l.codriver, seat: 'codriver' });
  if (l.reserve) out.push({ pid: l.reserve, seat: 'reserve' });
  return out;
}

/**
 * Per-day market context: cached values, sorted candidate pools and per-day bookkeeping.
 * opts: { kind: 'midseason'|'offseason'|'deadline', day }
 */
export function createMarketContext(world, opts = {}) {
  const kind = opts.kind ?? (world.phase === 'offseason' ? 'offseason' : 'midseason');
  const vctx = valuationContext(world);
  const market = world.market || {};
  const valueCache = new Map();
  const pools = new Map();
  const ctx = {
    kind,
    offseason: kind !== 'midseason',
    season: world.season,
    day: opts.day ?? (world.dayIndex ?? 0) + 1,
    vctx,
    moved: new Set(),
    renewalTargets: new Set(),
    rejections: market.rejections || {},
    blocked: market.blocked || {},
    upgradesDone: market.upgradesDone || {},
    value(pid, d) {
      const key = `${pid}|${d}`;
      let v = valueCache.get(key);
      if (v === undefined) {
        const p = world.people[pid];
        v = p ? marketValue(p, d, vctx) : -Infinity;
        valueCache.set(key, v);
      }
      return v;
    },
    invalidate(pid) {
      for (const k of [...valueCache.keys()]) if (k.startsWith(`${pid}|`)) valueCache.delete(k);
      pools.clear();
    },
    /** Non-retired, non-retiring people of `role`, by value in `d` desc, id asc. */
    pool(d, role) {
      const key = `${d}|${role}`;
      let arr = pools.get(key);
      if (!arr) {
        arr = Object.keys(world.people).filter((pid) => {
          const p = world.people[pid];
          return p.role === role && p.status !== 'retired' && !p.retiring;
        });
        const vals = new Map(arr.map((pid) => [pid, ctx.value(pid, d)]));
        arr = arr.filter((pid) => Number.isFinite(vals.get(pid)));
        arr.sort((a, b) => (vals.get(b) - vals.get(a)) || compareIds(a, b));
        pools.set(key, arr);
      }
      return arr;
    },
    racedIn: null,
  };
  // Mid-season rule: never to another team in a league the person already raced in this season.
  const racedIn = {};
  for (const lid of Object.keys(world.leagues || {}).sort(compareIds)) {
    for (const pid of Object.keys(world.leagues[lid]?.standings?.drivers || {})) (racedIn[pid] ||= new Set()).add(lid);
  }
  ctx.racedIn = racedIn;
  return ctx;
}

export function contractOf(world, person) {
  return person && person.contractId ? world.contracts[person.contractId] || null : null;
}

/** Contract ends this season (only meaningful in the off-season window). */
export function isExpiring(ctx, contract) {
  return !!contract && ctx.offseason && contract.endSeason <= ctx.season;
}

/** Leaving at the end of this season: expiring contract or announced retirement. */
export function isLeaving(ctx, person, contract) {
  return !!person.retiring || isExpiring(ctx, contract);
}

/** 50% of the salary still owed for the seasons after this one. */
export function severanceFor(ctx, contract) {
  if (!contract) return 0;
  const remaining = Math.max(0, contract.endSeason - ctx.season + (ctx.offseason ? 0 : 1));
  return round1(SCOUT.SEVERANCE * contract.salary * remaining);
}

/**
 * Can `team` sign `person` right now, and for what fee?
 * → { ok:false } | { ok:true, kind:'fa'|'expiring'|'contracted', fee }
 */
export function availability(world, team, person, ctx) {
  if (!person || person.status === 'retired' || person.retiring) return { ok: false };
  if (person.teamId === team.id) return { ok: false };
  const c = contractOf(world, person);
  if (!c || !person.teamId || person.status === 'free_agent') {
    if (!ctx.offseason) {
      if (person.bannedLeagueThisSeason && person.bannedLeagueThisSeason === team.leagueId) return { ok: false };
      if (ctx.racedIn[person.id] && ctx.racedIn[person.id].has(team.leagueId)) return { ok: false };
    }
    return { ok: true, kind: 'fa', fee: 0 };
  }
  if (!ctx.offseason) return { ok: false };   // mid-season: FA only
  if (c.endSeason <= ctx.season) return { ok: true, kind: 'expiring', fee: 0 };
  const cur = world.teams[c.teamId];
  const clause = c.releaseClause || 0;
  if (clause <= 0) return { ok: false };      // 0 = no release clause
  const willing = (person.morale ?? 50) < 45 || (person.traits?.ambition ?? 0) > 0.6;
  if (clause <= available(team) && willing && (team.prestige ?? 0) >= (cur?.prestige ?? 0) + 10) {
    return { ok: true, kind: 'contracted', fee: clause };
  }
  return { ok: false };
}

/**
 * Needs of `team`, in priority order:
 *   race vacancies, co-driver vacancy, expiring race/co-driver seats (off-season),
 *   reserve vacancy, upgrade of the weakest race driver (off-season, once per window).
 * → [{ seat:'race'|'reserve'|'codriver', reason:'vacancy'|'upgrade'|'expiring', replaces?:pid, threshold?:number }]
 */
export function teamNeeds(world, team, ctx = createMarketContext(world)) {
  const d = team.discipline;
  const R = ROSTER[d];
  const l = team.lineup || { race: [], reserve: null };
  const race = (l.race || []).filter(Boolean);
  const needs = [];
  for (let i = race.length; i < R.raceSeats; i++) needs.push({ seat: 'race', reason: 'vacancy' });
  if (R.codriverSeats && !l.codriver) needs.push({ seat: 'codriver', reason: 'vacancy' });
  if (ctx.offseason) {
    for (const pid of race) {
      const p = world.people[pid];
      if (p && !ctx.renewalTargets.has(pid) && isLeaving(ctx, p, contractOf(world, p))) needs.push({ seat: 'race', reason: 'expiring', replaces: pid });
    }
    if (R.codriverSeats && l.codriver) {
      const p = world.people[l.codriver];
      if (p && !ctx.renewalTargets.has(p.id) && isLeaving(ctx, p, contractOf(world, p))) needs.push({ seat: 'codriver', reason: 'expiring', replaces: p.id });
    }
  }
  if (R.reserve && !l.reserve) needs.push({ seat: 'reserve', reason: 'vacancy' });
  if (ctx.offseason && race.length >= R.raceSeats && !ctx.upgradesDone[team.id]) {
    let weakest = null;
    let wv = Infinity;
    for (const pid of race) {
      const p = world.people[pid];
      if (!p || isLeaving(ctx, p, contractOf(world, p)) || ctx.renewalTargets.has(pid)) continue;
      const v = ctx.value(pid, d);
      if (v < wv || (v === wv && compareIds(pid, weakest) < 0)) { wv = v; weakest = pid; }
    }
    if (weakest) needs.push({ seat: 'race', reason: 'upgrade', replaces: weakest, threshold: wv + SCOUT.UPGRADE_MARGIN });
  }
  return needs;
}

/** Salary freed and severance owed when `need.replaces` leaves the team for a new signing. */
export function replacementCosts(world, team, need, ctx) {
  if (!need || !need.replaces) return { freed: 0, severance: 0 };
  const p = world.people[need.replaces];
  const c = contractOf(world, p);
  if (!p || !c || c.teamId !== team.id) return { freed: 0, severance: 0 };
  const leaving = isLeaving(ctx, p, c);
  return { freed: c.salary, severance: leaving ? 0 : severanceFor(ctx, c) };
}

/**
 * Up to k candidates for `need`, best perceived first.
 * perceived = marketValue_d + N(0, 6 − scouting/20). Only the top SCOUT.PREFILTER eligible
 * candidates by true value get a look (one gaussian each, in that order).
 * → [{ personId, value, perceived, fee, attempt, kind, cross }]
 */
export function shortlist(world, team, need, rng, k = 5, ctx = createMarketContext(world)) {
  const d = team.discipline;
  const role = need.seat === 'codriver' ? 'codriver' : 'driver';
  const sd = Math.max(SCOUT.MIN_SD, 6 - (team.scouting ?? 50) / 20);
  const avail = available(team);
  const { freed, severance } = replacementCosts(world, team, need, ctx);
  const minValue = need.reason === 'upgrade' ? need.threshold - 2 * sd : -Infinity;
  const collected = [];
  for (const pid of ctx.pool(d, role)) {
    if (collected.length >= SCOUT.PREFILTER) break;
    const v = ctx.value(pid, d);
    if (v < minValue) break;
    if (pid === need.replaces || ctx.moved.has(pid)) continue;
    const key = pairKey(team.id, pid);
    if (ctx.blocked[key]) continue;
    const attempt = ctx.rejections[key] || 0;
    if (attempt >= SCOUT.MAX_REJECTIONS) continue;
    const person = world.people[pid];
    const a = availability(world, team, person, ctx);
    if (!a.ok) continue;
    const cost = fairSalary(v) * (1 + 0.1 * attempt) + a.fee * (1 + 0.15 * attempt) + severance - freed;
    if (cost > avail + 1e-9) continue;
    collected.push({ personId: pid, value: v, fee: a.fee, attempt, kind: a.kind, cross: person.primary !== d });
  }
  for (const c of collected) c.perceived = c.value + gaussian(rng, sd);
  const kept = need.reason === 'upgrade' ? collected.filter((c) => c.perceived >= need.threshold) : collected;
  kept.sort((a, b) => (b.perceived - a.perceived) || compareIds(a.personId, b.personId));
  return kept.slice(0, k);
}
