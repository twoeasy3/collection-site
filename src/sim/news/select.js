// Template eligibility and anti-repeat selection (DESIGN.md §4.5).
// Pure ES module: no Worker, DOM or Node APIs.

import { weightedPick } from '../rng.js';
import { analyzeTemplate, isPresent, resolveSlot } from './render.js';

/** A template is not reused for the same lead entity within this many days (unless that empties the set). */
export const ENTITY_COOLDOWN_DAYS = 60;

const needsCache = new WeakMap();

/** Slots a template requires: every {slot} outside optional fragments plus its explicit `needs`. Cached per template object. */
export function templateNeeds(tpl) {
  let n = needsCache.get(tpl);
  if (!n) {
    const a = analyzeTemplate(tpl.t);
    n = { required: [...new Set([...a.required, ...(Array.isArray(tpl.needs) ? tpl.needs : [])])], syntaxOk: a.errors.length === 0 };
    needsCache.set(tpl, n);
  }
  return n;
}

/** Is `path` available in the flat slot map? A bare root ('driver') means '<root>.name'. */
export function hasSlot(slots, path) {
  if (isPresent(slots[path]) && (typeof slots[path] !== 'object' || Array.isArray(slots[path]))) return true;
  if (isPresent(slots[`${path}.name`])) return true;
  return resolveSlot(path, slots) !== undefined;
}

function whenOk(when, slots) {
  if (!when) return true;
  for (const k of Object.keys(when)) {
    const v = slots[k];
    if (v === undefined || v === null) return false;
    const vals = when[k];
    if (!Array.isArray(vals) || !vals.some((x) => x === v || String(x) === String(v))) return false;
  }
  return true;
}

/**
 * Filter a pool by tone, discipline, tier, `when` and `needs` (§4.5 step 1).
 * @param {any[]} pool
 * @param {{ tone?:string|null, discipline?:string|null, tier?:number|null, slots:Record<string,any>, genericOnly?:boolean, sentiments?:string[], speaker?:string }} ctx
 *   tone null ⇒ any tone; discipline null or genericOnly ⇒ only disc "*" (or the event's own discipline when not genericOnly);
 *   tier null ⇒ any tier; sentiments ⇒ quote filter.
 */
export function eligible(pool, ctx) {
  if (!Array.isArray(pool)) return [];
  const slots = ctx.slots || {};
  return pool.filter((tpl) => {
    if (!tpl || typeof tpl.t !== 'string' || typeof tpl.id !== 'string') return false;
    if (ctx.tone) {
      const tones = Array.isArray(tpl.tones) && tpl.tones.length ? tpl.tones : ['neutral'];
      if (!tones.includes(ctx.tone)) return false;
    }
    const disc = Array.isArray(tpl.disc) && tpl.disc.length ? tpl.disc : ['*'];
    if (!disc.includes('*') && (ctx.genericOnly || !ctx.discipline || !disc.includes(ctx.discipline))) return false;
    if (ctx.tier != null && Array.isArray(tpl.tiers) && tpl.tiers.length && !tpl.tiers.includes(ctx.tier)) return false;
    if (ctx.sentiments && !ctx.sentiments.includes(tpl.sentiment)) return false;
    if (ctx.speaker && tpl.speaker && tpl.speaker !== ctx.speaker) return false;
    if (!whenOk(tpl.when, slots)) return false;
    const n = templateNeeds(tpl);
    if (!n.syntaxOk) return false;
    for (const p of n.required) if (!hasSlot(slots, p)) return false;
    return true;
  });
}

/**
 * Pool with the §4.5 relaxation chain: exact → tone neutral → any tone but generic (disc "*") only → fallback (any tone).
 * @returns {{ pool:any[], source:'event'|'fallback'|'none', relaxed:number }}
 */
export function relaxedPool(pool, fallbackPool, ctx) {
  let p = eligible(pool, ctx);
  if (p.length) return { pool: p, source: 'event', relaxed: 0 };
  if (ctx.tone && ctx.tone !== 'neutral') {
    p = eligible(pool, { ...ctx, tone: 'neutral' });
    if (p.length) return { pool: p, source: 'event', relaxed: 1 };
  }
  p = eligible(pool, { ...ctx, tone: null, genericOnly: true });
  if (p.length) return { pool: p, source: 'event', relaxed: 2 };
  p = eligible(fallbackPool, { ...ctx, tone: null });
  if (p.length) return { pool: p, source: 'fallback', relaxed: 3 };
  return { pool: [], source: 'none', relaxed: 4 };
}

/** Max ids stored per pool key in memory.recent (bounds world:meta size). */
export const RECENT_STORE_MAX = 18;

/** LRU window length for a pool of n eligible templates. */
export const recentWindow = (n) => Math.max(3, Math.floor(0.6 * n));

/** Fresh, empty news memory. */
export const emptyMemory = () => ({ recent: {}, entityRecent: {} });

/**
 * Anti-repeat weighted choice (§4.5 steps 2–6). MUTATES `memory` (push onto recent, stamp entityRecent).
 * @param {any[]} pool eligible templates
 * @param {{ poolKey:string, leadEntity?:string|null, day:number, stampEntity?:boolean }} ctx
 *   stampEntity false ⇒ the entity rule still filters, but this pick is not recorded in entityRecent
 * @param {{ recent:Record<string,string[]>, entityRecent:Record<string,Record<string,number>> }} memory
 * @param {() => number} rng exactly one draw when the pool is non-empty
 * @returns {any|null}
 */
export function chooseTemplate(pool, ctx, memory, rng) {
  if (!pool.length) return null;
  memory.recent = memory.recent || {};
  memory.entityRecent = memory.entityRecent || {};
  const key = ctx.poolKey;
  const recent = memory.recent[key] || [];
  const maxLen = recentWindow(pool.length);
  const windowIds = new Set(recent.slice(0, maxLen));
  let candidates = pool.filter((t) => !windowIds.has(t.id));
  if (!candidates.length) {
    // least recently used: the pool item appearing deepest in `recent`
    let best = pool[0];
    let bestIdx = -1;
    for (const t of pool) {
      const i = recent.indexOf(t.id);
      const idx = i === -1 ? Infinity : i;
      if (idx > bestIdx) { best = t; bestIdx = idx; }
    }
    candidates = [best];
  }
  const lead = ctx.leadEntity;
  if (lead && memory.entityRecent[lead]) {
    const er = memory.entityRecent[lead];
    const fresh = candidates.filter((t) => !(er[t.id] != null && ctx.day - er[t.id] < ENTITY_COOLDOWN_DAYS));
    if (fresh.length) candidates = fresh;
  }
  const chosen = weightedPick(rng, candidates, (t) => (typeof t.w === 'number' ? t.w : 1));
  // Keep the longest window seen for this key (capped), so a temporarily smaller pool (e.g. a tone switch) does not
  // erase history needed by the larger pool.
  const keep = Math.min(RECENT_STORE_MAX, Math.max(maxLen, recent.length));
  memory.recent[key] = [chosen.id, ...recent.filter((id) => id !== chosen.id)].slice(0, keep);
  if (lead && ctx.stampEntity !== false) {
    if (!memory.entityRecent[lead]) memory.entityRecent[lead] = {};
    memory.entityRecent[lead][chosen.id] = ctx.day;
  }
  return chosen;
}

/** Drop entityRecent stamps older than the cooldown (keeps world:meta small). Mutates and returns memory. */
export function pruneMemory(memory, day) {
  for (const ent of Object.keys(memory.entityRecent || {})) {
    const m = memory.entityRecent[ent];
    for (const id of Object.keys(m)) if (day - m[id] >= ENTITY_COOLDOWN_DAYS) delete m[id];
    if (!Object.keys(m).length) delete memory.entityRecent[ent];
  }
  return memory;
}
