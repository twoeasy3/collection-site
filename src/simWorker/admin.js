// Admin routes under /api/sim/admin/ (DESIGN.md §5.3). Every route requires the existing
// isAuthorized() Bearer API_KEY check passed in from src/worker.js.

import { ENGINE_VERSION, LEAGUES, CYCLE, cycleDay, phaseOfCycleDay, seasonStartDay } from '../sim/config/universe.js';
import { epochDayOf, epochDayOfIso, targetDayOf, projectionRows, PROJECTION_TARGET_BY_NAME } from '../sim/serialize.js';
import {
  readMeta, loadWorld, loadSnapshot, setMeta, setMetaStmt, logMessage, commitStatements, resetStatements,
  bulkStatements, runSummary,
} from './db.js';
import { runDueDays, loadSimDeps } from './cron.js';
import { rebuildCache } from './payload.js';

const MAIN_SESSIONS = new Set(['race', 'class', 'overall', 'final', 'race1', 'race2']);

async function body(request) {
  try { return await request.json(); } catch { return {}; }
}
const isInt = (x) => Number.isInteger(x);

async function rebuild(db, now) {
  const meta = await readMeta(db);
  const loaded = meta && await loadWorld(db);
  if (loaded) await rebuildCache(db, { world: loaded.world, meta, now });
}

// ---------------------------------------------------------------- seed

async function seed(env, b, { deps, now }) {
  if (b.confirm !== 'RESET') return [400, { error: "confirm must be 'RESET'" }];
  if (!isInt(b.universeSeed)) return [400, { error: 'universeSeed must be an integer' }];
  const anchor = epochDayOfIso(b.startDate);
  if (anchor === null) return [400, { error: "startDate must be 'YYYY-MM-DD'" }];
  const db = env.DB;
  const staticSeed = deps.loadStaticSeed ? await deps.loadStaticSeed() : undefined;
  const { world, output } = deps.bootstrapUniverse({ universeSeed: b.universeSeed, anchorEpochDay: anchor, staticSeed, templates: deps.templates });
  world.dayIndex = 0;

  await db.batch(resetStatements(db));
  const leagueStmts = LEAGUES.map((l) => db.prepare('INSERT INTO sim_leagues (id, discipline, tier, name, short) VALUES (?1, ?2, ?3, ?4, ?5)')
    .bind(l.id, l.discipline, l.tier, l.name, l.short));
  await db.batch(commitStatements(db, {
    dayIndex: 0, trigger: 'seed', world, output: output || {}, prevRows: null, prevWorld: null,
    engineVersion: world.engineVersion ?? ENGINE_VERSION,
    extraMeta: { anchor_epoch_day: anchor, clock_offset: 0, paused: 0, universe_seed: b.universeSeed, engine_version: world.engineVersion ?? ENGINE_VERSION },
    extraStatements: [...leagueStmts, db.prepare("INSERT INTO sim_log (day_index, level, message, data) VALUES (0, 'info', ?1, ?2)")
      .bind(`Universe seeded (seed ${b.universeSeed}, start ${b.startDate})`, JSON.stringify(runSummary(output)))],
  }));
  await rebuild(db, now);
  return [200, { ok: true, anchorEpochDay: anchor, lastDay: 0, summary: runSummary(output) }];
}

// ---------------------------------------------------------------- run / dry-run / pause

async function run(env, b, { deps, now }) {
  const days = b.days ?? 1;
  if (!isInt(days) || days < 1 || days > 7) return [400, { error: 'days must be an integer 1..7' }];
  const db = env.DB;
  const meta = await readMeta(db);
  if (!meta) return [409, { error: 'Simulation not seeded' }];
  if (meta.paused) return [409, { error: 'Simulation is paused' }];
  const backlog = targetDayOf(meta, now) - meta.lastDay;
  const clockOffset = meta.clockOffset + days - Math.max(0, backlog);
  await setMeta(db, { clock_offset: clockOffset });
  const result = await runDueDays(env, { maxDays: days, trigger: 'admin', now, deps });
  return [result.status === 'error' ? 500 : 200, { ...result, clockOffset }];
}

async function dryRun(env, b, { deps }) {
  const days = b.days ?? 1;
  if (!isInt(days) || days < 1 || days > 28) return [400, { error: 'days must be an integer 1..28' }];
  const loaded = await loadWorld(env.DB);
  if (!loaded) return [409, { error: 'Simulation not seeded' }];
  let world = loaded.world;
  const summaries = [];
  const news = [];
  const events = [];
  const transfers = [];
  for (let i = 0; i < days; i++) {
    const d = world.dayIndex + 1;
    const t0 = Date.now();
    const out = deps.stepDay(world, d, { templates: deps.templates });
    const cd = cycleDay(d);
    summaries.push({ dayIndex: d, cycleDay: cd, phase: phaseOfCycleDay(cd), computeMs: Date.now() - t0, ...runSummary(out) });
    for (const n of out.news || []) news.push({ id: n.id, dayIndex: n.dayIndex ?? d, discipline: n.discipline ?? null, leagueId: n.leagueId ?? null, eventType: n.eventType, tone: n.tone, outletId: n.outletId, importance: n.importance, headline: n.headline, body: n.body });
    for (const e of out.events || []) events.push({ id: e.id, day: e.day ?? d, type: e.type, leagueId: e.leagueId ?? null, importance: e.importance, entities: e.entities });
    for (const t of (out.records && out.records.transfers) || []) transfers.push(t);
    world = out.world;
    world.dayIndex = d;
  }
  return [200, { summaries, news, events, transfers }];
}

async function pause(env, b, { now }) {
  if (typeof b.paused !== 'boolean') return [400, { error: 'paused must be a boolean' }];
  const db = env.DB;
  const meta = await readMeta(db);
  if (!meta) return [409, { error: 'Simulation not seeded' }];
  const entries = { paused: b.paused ? 1 : 0 };
  if (!b.paused) {
    const backlog = targetDayOf(meta, now) - meta.lastDay;
    if (backlog > 0) entries.clock_offset = meta.clockOffset - backlog;
  }
  await setMeta(db, entries);
  await logMessage(db, { dayIndex: meta.lastDay, level: 'info', message: b.paused ? 'Paused' : 'Unpaused', data: entries });
  await rebuild(db, now);
  return [200, { ok: true, paused: b.paused, clockOffset: entries.clock_offset ?? meta.clockOffset }];
}

// ---------------------------------------------------------------- rollback

/** Recompute sim_person_seasons rows of `season` from the results that remain at toDay. */
async function personSeasonRebuild(db, world, season, toDay) {
  const [{ results: rows }, { results: res }] = await Promise.all([
    db.prepare('SELECT * FROM sim_person_seasons WHERE season = ?1').bind(season).all(),
    db.prepare('SELECT r.* FROM sim_results r JOIN sim_rounds o ON o.league_id = r.league_id AND o.season = r.season AND o.round = r.round WHERE r.season = ?1 AND o.day_index <= ?2')
      .bind(season, toDay).all(),
  ]);
  const agg = {};
  for (const r of res) {
    const k = `${r.person_id}|${r.league_id}`;
    const a = (agg[k] ||= { rounds: new Set(), dnfRounds: new Set(), wins: 0, podiums: 0, points: 0, best: null, team: r.team_id });
    a.rounds.add(r.round);
    a.points += r.points || 0;
    if (!MAIN_SESSIONS.has(r.session)) continue;
    if (r.status && r.status.startsWith('DNF')) a.dnfRounds.add(r.round);
    if (r.position === 1) a.wins++;
    if (r.position && r.position <= 3) a.podiums++;
    if (r.position && (a.best === null || r.position < a.best)) a.best = r.position;
  }
  const upserts = [];
  const deletes = [];
  for (const row of rows) {
    const a = agg[`${row.person_id}|${row.league_id}`];
    if (!a) { deletes.push([row.person_id, row.league_id]); continue; }
    const L = world.leagues[row.league_id];
    const done = L && L.season === season ? L.roundsDone : Infinity;
    const trim = (s) => JSON.stringify((JSON.parse(s || '[]') || []).filter((e) => Array.isArray(e) && e[0] <= done));
    upserts.push({
      person_id: row.person_id, season, league_id: row.league_id, team_id: row.team_id, starts: a.rounds.size, wins: a.wins,
      podiums: a.podiums, points: Math.round(a.points * 100) / 100, dnfs: a.dnfRounds.size, best_finish: a.best,
      final_rank: done === Infinity ? row.final_rank : null, form_series: trim(row.form_series), morale_series: trim(row.morale_series),
    });
  }
  return { upserts, deletes };
}

async function rollback(env, b, { now }) {
  const db = env.DB;
  const meta = await readMeta(db);
  if (!meta) return [409, { error: 'Simulation not seeded' }];
  const toDay = b.toDay;
  if (!isInt(toDay) || toDay < 0 || toDay >= meta.lastDay) return [400, { error: `toDay must be an integer in 0..${meta.lastDay - 1}` }];
  const snap = await loadSnapshot(db, toDay);
  if (!snap) return [404, { error: `No snapshot for day ${toDay}` }];
  const world = snap.world;
  const s = world.season;
  const finalised = toDay >= seasonStartDay(s) - 1 + CYCLE.finaleDay;
  const ps = await personSeasonRebuild(db, world, s, toDay);

  const st = (sql, ...args) => db.prepare(sql).bind(...args);
  const stmts = [
    st('DELETE FROM sim_state'),
    st('INSERT INTO sim_state (key, json, updated_day) SELECT key, json, ?1 FROM sim_state_snapshots WHERE day_index = ?1', toDay),
    st('DELETE FROM sim_state_snapshots WHERE day_index > ?1', toDay),
    st('DELETE FROM sim_results WHERE EXISTS (SELECT 1 FROM sim_rounds o WHERE o.league_id = sim_results.league_id AND o.season = sim_results.season AND o.round = sim_results.round AND o.day_index > ?1)', toDay),
    st('DELETE FROM sim_rounds WHERE day_index > ?1', toDay),
    st('DELETE FROM sim_news_entities WHERE news_id IN (SELECT id FROM sim_news WHERE day_index > ?1)', toDay),
    st('DELETE FROM sim_news WHERE day_index > ?1', toDay),
    st('DELETE FROM sim_events WHERE day_index > ?1', toDay),
    st('DELETE FROM sim_transfers WHERE day_index > ?1', toDay),
    st('DELETE FROM sim_bids WHERE day_index > ?1', toDay),
    st('DELETE FROM sim_runs WHERE day_index > ?1', toDay),
    st('DELETE FROM sim_contracts WHERE signed_day > ?1', toDay),
    st('DELETE FROM sim_seasons WHERE season > ?1', s),
    st('DELETE FROM sim_cross_events WHERE season > ?1', s),
    st('DELETE FROM sim_person_seasons WHERE season > ?1', s),
  ];
  if (!finalised) {
    stmts.push(st("UPDATE sim_seasons SET status = 'live', champion_person_id = NULL, champion_team_id = NULL, final_standings = NULL, promoted = '[]', relegated = '[]' WHERE season = ?1", s));
    stmts.push(st('DELETE FROM sim_cross_events WHERE season = ?1', s));
  }
  for (const [pid, lid] of ps.deletes) stmts.push(st('DELETE FROM sim_person_seasons WHERE person_id = ?1 AND season = ?2 AND league_id = ?3', pid, s, lid));
  stmts.push(...bulkStatements(db, PROJECTION_TARGET_BY_NAME.personSeasons, ps.upserts));
  // Re-project the current-view tables from the restored world (full rewrite, not changed-only).
  const proj = projectionRows(world, {}, { dayIndex: toDay });
  for (const name of ['teams', 'people', 'contracts', 'seasonsLive']) stmts.push(...bulkStatements(db, name, proj[name]));
  const clockOffset = toDay - (epochDayOf(now) - meta.anchorEpochDay + 1);
  stmts.push(setMetaStmt(db, 'last_day', toDay), setMetaStmt(db, 'clock_offset', clockOffset));
  stmts.push(st("INSERT INTO sim_log (day_index, level, message, data) VALUES (?1, 'warn', ?2, ?3)", toDay, `Rolled back from day ${meta.lastDay} to day ${toDay}`, JSON.stringify({ from: meta.lastDay, clockOffset })));
  await db.batch(stmts);
  await rebuild(db, now);
  return [200, { ok: true, lastDay: toDay, clockOffset, personSeasonsRebuilt: ps.upserts.length }];
}

// ---------------------------------------------------------------- read-only admin

async function log(env, url) {
  const limit = Math.min(1000, Math.max(1, Number.parseInt(url.searchParams.get('limit') || '100', 10) || 100));
  const { results } = await env.DB.prepare('SELECT * FROM sim_log ORDER BY id DESC LIMIT ?1').bind(limit).all();
  return [200, results.map((r) => ({ ...r, data: (() => { try { return JSON.parse(r.data); } catch { return r.data; } })() }))];
}

async function state(env, url) {
  const key = url.searchParams.get('key');
  if (!key) {
    const { results } = await env.DB.prepare('SELECT key, updated_day, length(json) AS bytes FROM sim_state ORDER BY key').all();
    return [200, results];
  }
  const row = await env.DB.prepare('SELECT key, json, updated_day FROM sim_state WHERE key = ?1').bind(key).first();
  if (!row) return [404, { error: 'No such state key' }];
  return [200, { key: row.key, updatedDay: row.updated_day, value: JSON.parse(row.json) }];
}

/**
 * Admin routes. Returns a Response, or null when the path is not an admin route.
 * @param {{ json:Function, isAuthorized:Function, deps?:object, now?:number }} helpers
 */
export async function handleAdminRoute(request, env, url, helpers) {
  const m = url.pathname.replace(/\/+$/, '').match(/^\/api\/sim\/admin\/(seed|run|dry-run|pause|rollback|log|state)$/);
  if (!m) return null;
  const { json, isAuthorized } = helpers;
  if (!isAuthorized(request, env)) return json({ error: 'Unauthorized' }, 401);
  const route = m[1];
  const now = helpers.now ?? Date.now();
  const getDeps = async () => helpers.deps || loadSimDeps();
  const isGet = route === 'log' || route === 'state';
  if (isGet && request.method !== 'GET') return json({ error: 'Method not allowed' }, 405);
  if (!isGet && request.method !== 'POST') return json({ error: 'Method not allowed' }, 405);

  let res;
  try {
    switch (route) {
      case 'seed': res = await seed(env, await body(request), { deps: await getDeps(), now }); break;
      case 'run': res = await run(env, await body(request), { deps: await getDeps(), now }); break;
      case 'dry-run': res = await dryRun(env, await body(request), { deps: await getDeps(), now }); break;
      case 'pause': res = await pause(env, await body(request), { now }); break;
      case 'rollback': res = await rollback(env, await body(request), { now }); break;
      case 'log': res = await log(env, url); break;
      case 'state': res = await state(env, url); break;
      default: return null;
    }
  } catch (err) {
    await logMessage(env.DB, { level: 'error', message: `admin/${route} failed: ${err && err.message}`, data: { stack: String(err && err.stack).slice(0, 4000) } });
    return json({ error: String(err && err.message) }, 500);
  }
  return json(res[1], res[0]);
}
