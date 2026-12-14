// Cron driver (DESIGN.md §1.3): runDueDays(env) is called by scheduled() every hour at :07.
// Loads state → stepDay → commits one atomic D1 batch per day → rebuilds the API cache.

import { readMeta, loadWorld, commitStep, setMeta, logMessage } from './db.js';
import { rebuildCache } from './payload.js';
import { targetDayOf } from '../sim/serialize.js';

/** Re-anchor when more than this many days are due (§1.3 step 3). */
export const MAX_BACKLOG = 7;

let depsPromise = null;

/**
 * Sim-core dependencies, loaded lazily so the public GET routes never depend on the sim core loading.
 * Tests (and admin dry-runs in tests) inject `deps` instead.
 * @returns {Promise<{ stepDay:Function, bootstrapUniverse:Function, templates:any, loadStaticSeed:() => Promise<any> }>}
 */
export function loadSimDeps() {
  depsPromise ||= (async () => {
    const step = await import('../sim/step.js');
    let templates;
    try {
      const m = await import('../sim/news/templates/_index.generated.js');
      templates = m.TEMPLATES ?? m.templates ?? m.default;
    } catch { templates = undefined; /* stepDay falls back to its own default */ }
    return {
      stepDay: step.stepDay,
      bootstrapUniverse: step.bootstrapUniverse,
      templates,
      loadStaticSeed: async () => (await import('../sim/seed/static-seed.json', { with: { type: 'json' } })).default,
    };
  })().catch((err) => { depsPromise = null; throw err; });
  return depsPromise;
}

const isDuplicateRun = (err) => /UNIQUE constraint failed: sim_runs|PRIMARY KEY.*sim_runs|sim_runs\.day_index/i.test(String(err && err.message));

/**
 * Process due universe days.
 * @param {{ DB:any }} env
 * @param {{ maxDays?:number, trigger?:'cron'|'admin', now?:number, deps?:object }} [opts]
 * @returns {Promise<{ status:'unseeded'|'paused'|'idle'|'ok'|'error'|'duplicate', processed:number[], reanchored?:number, error?:string }>}
 */
export async function runDueDays(env, opts = {}) {
  const { maxDays = 2, trigger = 'cron' } = opts;
  const now = opts.now ?? Date.now();
  const db = env.DB;
  const meta = await readMeta(db);
  if (!meta) return { status: 'unseeded', processed: [] };
  if (meta.paused) return { status: 'paused', processed: [] };

  let backlog = targetDayOf(meta, now) - meta.lastDay;
  if (backlog <= 0) return { status: 'idle', processed: [] };

  let reanchored;
  if (backlog > MAX_BACKLOG) {
    reanchored = backlog - 1;
    meta.clockOffset -= reanchored;
    await setMeta(db, { clock_offset: meta.clockOffset });
    await logMessage(db, { dayIndex: meta.lastDay + 1, level: 'warn', message: `Backlog of ${backlog} days: re-anchored clock_offset by -${reanchored}`, data: { backlog, clockOffset: meta.clockOffset } });
    backlog = 1;
  }

  const deps = opts.deps || await loadSimDeps();
  const processed = [];
  let lastWorld = null;
  const n = Math.min(backlog, Math.max(1, maxDays));
  for (let i = 0; i < n; i++) {
    const d = meta.lastDay + 1;
    try {
      const loaded = await loadWorld(db);
      if (!loaded) throw new Error('sim_state is empty');
      if (loaded.world.dayIndex !== d - 1) throw new Error(`state dayIndex ${loaded.world.dayIndex} !== ${d - 1}`);
      const t0 = Date.now();
      const output = deps.stepDay(loaded.world, d, { templates: deps.templates });
      const computeMs = Date.now() - t0;
      if (!output || !output.world) throw new Error('stepDay returned no world');
      if (output.world.dayIndex !== d) output.world.dayIndex = d;
      await commitStep(db, { dayIndex: d, trigger, world: output.world, output, prevRows: loaded.rows, prevWorld: loaded.world, computeMs });
      meta.lastDay = d;
      lastWorld = output.world;
      processed.push(d);
    } catch (err) {
      const dup = isDuplicateRun(err);
      await logMessage(db, { dayIndex: d, level: dup ? 'warn' : 'error', message: dup ? `Day ${d} already processed (duplicate run rolled back)` : `Day ${d} failed: ${err && err.message}`, data: { trigger, stack: String(err && err.stack).slice(0, 4000) } });
      if (lastWorld) await safeRebuild(db, lastWorld, meta, now);
      return { status: dup ? 'duplicate' : 'error', processed, reanchored, error: String(err && err.message) };
    }
  }
  if (lastWorld) await safeRebuild(db, lastWorld, meta, now);
  return { status: 'ok', processed, reanchored };
}

async function safeRebuild(db, world, meta, now) {
  try {
    await rebuildCache(db, { world, meta, now });
  } catch (err) {
    await logMessage(db, { dayIndex: meta.lastDay, level: 'error', message: `Cache rebuild failed: ${err && err.message}`, data: {} });
  }
}
