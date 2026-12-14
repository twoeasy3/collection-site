// D1 access for the sim (DESIGN.md §1.3, §2). No sim logic here: every shape comes from src/sim/serialize.js.
//
//   readMeta(db)                → { anchorEpochDay, clockOffset, lastDay, paused, universeSeed, engineVersion } | null
//   loadWorld(db)               → { world, rows: { [key]: json } } | null
//   commitStatements(db, input) → D1PreparedStatement[]   (statement 1 = INSERT INTO sim_runs …; the batch is atomic)
//   commitStep(db, input)       → runs the batch; a duplicate day violates sim_runs' PK and the whole batch rolls back
//   bulkStatements(db, target, rows) → INSERT … SELECT … FROM json_each(?1) statements chunked under 800 KB

import { ENGINE_VERSION, cycleDay, seasonOfDay, phaseOfCycleDay } from '../sim/config/universe.js';
import {
  worldToStateRows, stateRowsToWorld, projectionRows, PROJECTION_TARGETS, PROJECTION_TARGET_BY_NAME,
  MAX_CHUNK_BYTES, byteLength,
} from '../sim/serialize.js';

/** Every sim table, children before parents where it matters (used by admin seed / reset). */
export const SIM_TABLES = [
  'sim_meta', 'sim_runs', 'sim_state', 'sim_state_snapshots', 'sim_cache', 'sim_leagues', 'sim_seasons', 'sim_teams',
  'sim_people', 'sim_contracts', 'sim_rounds', 'sim_results', 'sim_person_seasons', 'sim_transfers', 'sim_bids',
  'sim_news', 'sim_news_entities', 'sim_events', 'sim_cross_events', 'sim_log',
];

const META_KEYS = {
  anchor_epoch_day: 'anchorEpochDay', clock_offset: 'clockOffset', last_day: 'lastDay', paused: 'paused',
  universe_seed: 'universeSeed', engine_version: 'engineVersion',
};

/** True for "no such table" errors (schema not applied yet). */
export const isMissingTable = (err) => /no such table/i.test(String(err && err.message));

export async function readMeta(db) {
  let results;
  try {
    ({ results } = await db.prepare('SELECT key, value FROM sim_meta').all());
  } catch (err) {
    if (isMissingTable(err)) return null;
    throw err;
  }
  if (!results || !results.length) return null;
  const meta = { anchorEpochDay: null, clockOffset: 0, lastDay: null, paused: 0, universeSeed: 0, engineVersion: ENGINE_VERSION };
  for (const r of results) if (META_KEYS[r.key]) meta[META_KEYS[r.key]] = Number(r.value);
  if (!Number.isFinite(meta.anchorEpochDay) || !Number.isFinite(meta.lastDay)) return null;
  return meta;
}

export const setMetaStmt = (db, key, value) =>
  db.prepare('INSERT INTO sim_meta (key, value) VALUES (?1, ?2) ON CONFLICT(key) DO UPDATE SET value = excluded.value').bind(key, String(value));

export async function setMeta(db, entries) {
  await db.batch(Object.entries(entries).map(([k, v]) => setMetaStmt(db, k, v)));
}

export async function logMessage(db, { dayIndex = null, level = 'info', message, data = {} }) {
  try {
    await db.prepare('INSERT INTO sim_log (day_index, level, message, data) VALUES (?1, ?2, ?3, ?4)')
      .bind(dayIndex, level, String(message).slice(0, 2000), JSON.stringify(data).slice(0, 20000)).run();
  } catch { /* logging must never throw */ }
}

export async function loadWorld(db) {
  const { results } = await db.prepare('SELECT key, json FROM sim_state').all();
  if (!results || !results.length) return null;
  const rows = {};
  for (const r of results) rows[r.key] = r.json;
  return { world: stateRowsToWorld(results), rows };
}

/** Load a snapshot of the state at dayIndex as { world, rows } (null if none). */
export async function loadSnapshot(db, dayIndex) {
  const { results } = await db.prepare('SELECT key, json FROM sim_state_snapshots WHERE day_index = ?1').bind(dayIndex).all();
  if (!results || !results.length) return null;
  const rows = {};
  for (const r of results) rows[r.key] = r.json;
  return { world: stateRowsToWorld(results), rows };
}

/**
 * Bulk-write statements for one projection target (§2 bulk pattern), chunked so no bound JSON exceeds 800 KB.
 * @param {object} db  D1Database
 * @param {string|object} target  name or PROJECTION_TARGETS entry
 * @param {object[]} rows  column-named rows
 */
export function bulkStatements(db, target, rows) {
  const t = typeof target === 'string' ? PROJECTION_TARGET_BY_NAME[target] : target;
  if (!t) throw new Error(`bulkStatements: unknown target ${target}`);
  if (!rows || !rows.length) return [];
  const select = t.cols.map((c) => `json_extract(value, '$.${c}')`).join(', ');
  let conflict = '';
  if (t.mode === 'ignore') conflict = ' ON CONFLICT DO NOTHING';
  else if (t.mode === 'upsert') {
    const set = t.cols.filter((c) => !t.pk.includes(c)).map((c) => `${c} = ${(t.update && t.update[c]) || `excluded.${c}`}`).join(', ');
    conflict = ` ON CONFLICT(${t.pk.join(', ')}) DO UPDATE SET ${set}`;
  }
  const sql = `INSERT INTO ${t.table} (${t.cols.join(', ')}) SELECT ${select} FROM json_each(?1) WHERE true${conflict}`;

  const stmts = [];
  let chunk = [];
  let size = 2;
  for (const row of rows) {
    const s = JSON.stringify(row);
    const n = byteLength(s) + 1;
    if (n + 2 > MAX_CHUNK_BYTES) throw new Error(`bulkStatements: single ${t.table} row is ${n} bytes`);
    if (chunk.length && size + n > MAX_CHUNK_BYTES) {
      stmts.push(db.prepare(sql).bind(`[${chunk.join(',')}]`));
      chunk = []; size = 2;
    }
    chunk.push(s); size += n;
  }
  if (chunk.length) stmts.push(db.prepare(sql).bind(`[${chunk.join(',')}]`));
  return stmts;
}

/** All projection statements, in PROJECTION_TARGETS order. */
export function projectionStatements(db, proj) {
  const out = [];
  for (const t of PROJECTION_TARGETS) out.push(...bulkStatements(db, t, proj[t.name] || []));
  return out;
}

/**
 * State upserts for changed keys + deletes for keys no longer produced (e.g. world:leagues after a split).
 * @param {Record<string,string>|null} prevRows  { key: json } as loaded, or null to write everything
 */
export function stateStatements(db, world, dayIndex, prevRows) {
  const rows = worldToStateRows(world);
  const stmts = [];
  const keys = new Set();
  for (const r of rows) {
    keys.add(r.key);
    if (prevRows && prevRows[r.key] === r.json) continue;
    stmts.push(db.prepare('INSERT INTO sim_state (key, json, updated_day) VALUES (?1, ?2, ?3) ON CONFLICT(key) DO UPDATE SET json = excluded.json, updated_day = excluded.updated_day')
      .bind(r.key, r.json, dayIndex));
  }
  for (const k of Object.keys(prevRows || {})) if (!keys.has(k)) stmts.push(db.prepare('DELETE FROM sim_state WHERE key = ?1').bind(k));
  return stmts;
}

export function runSummary(output) {
  const rec = (output && output.records) || {};
  const len = (a) => (Array.isArray(a) ? a.length : 0);
  return {
    rounds: len(rec.rounds), results: len(rec.results), news: len(output && output.news), events: len(output && output.events),
    transfers: len(rec.transfers), bids: len(rec.bids), seasons: len(rec.seasons), cross: len(rec.cross),
  };
}

/**
 * The full commit batch for one processed day (§1.3), in order:
 *   1. INSERT INTO sim_runs  (PK ⇒ duplicate/concurrent runs roll the whole batch back)
 *   2. sim_meta last_day (+ any extra meta)
 *   3. sim_state upserts (dirty keys only)
 *   4. sim_state_snapshots ← copy of sim_state at dayIndex
 *   5. projection upserts / appends
 *   6. pruning
 * @param {object} db
 * @param {{ dayIndex:number, trigger:'cron'|'admin'|'seed', world:object, output:object, prevRows?:object|null,
 *           prevWorld?:object|null, computeMs?:number, engineVersion?:number, extraMeta?:Record<string,any>,
 *           extraStatements?:any[] }} input
 */
export function commitStatements(db, input) {
  const { dayIndex: d, trigger, world, output } = input;
  const cd = cycleDay(d);
  const season = seasonOfDay(d);
  const stmts = [];
  stmts.push(db.prepare('INSERT INTO sim_runs (day_index, season, cycle_day, phase, trigger, engine_version, compute_ms, summary) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8)')
    .bind(d, season, cd, phaseOfCycleDay(cd), trigger, input.engineVersion ?? world.engineVersion ?? ENGINE_VERSION,
      Math.round(input.computeMs || 0), JSON.stringify(runSummary(output))));
  stmts.push(setMetaStmt(db, 'last_day', d));
  for (const [k, v] of Object.entries(input.extraMeta || {})) stmts.push(setMetaStmt(db, k, v));
  stmts.push(...stateStatements(db, world, d, input.prevRows || null));
  stmts.push(db.prepare('INSERT INTO sim_state_snapshots (day_index, key, json) SELECT ?1, key, json FROM sim_state WHERE true ON CONFLICT(day_index, key) DO UPDATE SET json = excluded.json').bind(d));
  stmts.push(...projectionStatements(db, projectionRows(world, output, { dayIndex: d, prevWorld: input.prevWorld || null })));
  stmts.push(...(input.extraStatements || []));
  stmts.push(db.prepare('DELETE FROM sim_state_snapshots WHERE day_index < ?1').bind(d - 14));
  stmts.push(db.prepare('DELETE FROM sim_events WHERE season < ?1').bind(season - 2));
  return stmts;
}

export async function commitStep(db, input) {
  return db.batch(commitStatements(db, input));
}

/** Statements that empty every sim table (admin seed). */
export const resetStatements = (db) => SIM_TABLES.map((t) => db.prepare(`DELETE FROM ${t}`));

/** Count of error rows logged for a given day (stall detection). */
export async function errorCountForDay(db, dayIndex) {
  try {
    const row = await db.prepare("SELECT COUNT(*) AS n FROM sim_log WHERE level = 'error' AND day_index = ?1").bind(dayIndex).first();
    return Number((row && row.n) || 0);
  } catch {
    return 0;
  }
}
