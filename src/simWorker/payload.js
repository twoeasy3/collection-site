// API cache (sim_cache) building: loads the few DB-side inputs the pure builders in src/sim/serialize.js need
// (previous-season history for the display-season rule, who-raced-for-whom, cross rows) and writes the cache rows.

import { DISCIPLINES, LEAGUES } from '../sim/config/universe.js';
import {
  buildUniversePayload, buildDisciplineBundle, displaySeasonOf, personFromRow,
} from '../sim/serialize.js';
import { errorCountForDay } from './db.js';

/**
 * DB inputs for one or more discipline bundles.
 * @param {object} db
 * @param {object} world
 * @param {Record<string, number>} [forceSeason]  { [discipline]: season } to build a past season instead of the display season
 */
export async function loadBundleInputs(db, world, forceSeason = {}) {
  const wanted = []; // [{ leagueId, season, needHistory }]
  for (const L of LEAGUES) {
    const t1 = world.leagues[`${L.discipline}-1`];
    const league = world.leagues[L.id];
    if (!t1 || !league) continue;
    const season = forceSeason[L.discipline] !== undefined ? forceSeason[L.discipline] : displaySeasonOf(t1);
    wanted.push({ leagueId: L.id, season, needHistory: season !== t1.season });
  }
  const seasons = [...new Set(wanted.map((w) => w.season))];
  const history = {};
  const raced = {};
  const histKeys = wanted.filter((w) => w.needHistory);
  if (histKeys.length) {
    const keyJson = JSON.stringify(histKeys.map((w) => [w.leagueId, w.season]));
    const [{ results: seasonRows }, { results: roundRows }] = await Promise.all([
      db.prepare("SELECT * FROM sim_seasons WHERE (league_id || '|' || season) IN (SELECT json_extract(value, '$[0]') || '|' || json_extract(value, '$[1]') FROM json_each(?1))").bind(keyJson).all(),
      db.prepare("SELECT league_id, season, round, day_index, venue, result FROM sim_rounds WHERE (league_id || '|' || season) IN (SELECT json_extract(value, '$[0]') || '|' || json_extract(value, '$[1]') FROM json_each(?1)) ORDER BY league_id, round").bind(keyJson).all(),
    ]);
    for (const w of histKeys) history[w.leagueId] = { season: w.season, rounds: [], seasonRow: null };
    for (const r of seasonRows || []) if (history[r.league_id] && history[r.league_id].season === r.season) history[r.league_id].seasonRow = r;
    for (const r of roundRows || []) if (history[r.league_id] && history[r.league_id].season === r.season) history[r.league_id].rounds.push(r);
  }
  if (seasons.length) {
    const { results } = await db.prepare('SELECT person_id, league_id, team_id, season FROM sim_person_seasons WHERE season IN (SELECT value FROM json_each(?1))')
      .bind(JSON.stringify(seasons)).all();
    for (const r of results || []) (raced[`${r.league_id}|${r.season}`] ||= {})[r.person_id] = r.team_id;
  }
  // People who raced but are no longer in the world (should be rare): fall back to their projection row.
  const missing = new Set();
  for (const m of Object.values(raced)) for (const pid of Object.keys(m)) if (!world.people[pid]) missing.add(pid);
  const extraPeople = {};
  if (missing.size) {
    const { results } = await db.prepare('SELECT * FROM sim_people WHERE id IN (SELECT value FROM json_each(?1))').bind(JSON.stringify([...missing])).all();
    for (const r of results || []) extraPeople[r.id] = personFromRow(r);
  }
  return { history, raced, extraPeople };
}

export async function latestCrossRows(db) {
  const out = {};
  for (const eventId of ['championsLeague', 'worldCup']) {
    out[eventId] = await db.prepare('SELECT * FROM sim_cross_events WHERE event_id = ?1 ORDER BY season DESC LIMIT 1').bind(eventId).first();
  }
  return out;
}

/** Build the UniversePayload for the given world (no writes). */
export async function buildUniverse(db, { world, meta, now = Date.now() }) {
  const [inputs, crossRows, errors] = await Promise.all([
    loadBundleInputs(db, world), latestCrossRows(db), errorCountForDay(db, meta.lastDay + 1),
  ]);
  return buildUniversePayload({ world, meta, now, stalled: errors >= 3, crossRows, ...inputs });
}

/** Build a DisciplineBundle for a (possibly past) season. */
export async function buildDiscipline(db, { world, meta, d, season }) {
  const force = season === undefined ? {} : { [d]: season };
  const inputs = await loadBundleInputs(db, world, force);
  return buildDisciplineBundle({ world, meta, d, season, ...inputs });
}

/**
 * Rebuild sim_cache: 'universe' plus 'discipline:<d>' rows. Called after every commit (and by admin actions).
 * @returns {Promise<object>} the universe payload
 */
export async function rebuildCache(db, { world, meta, now = Date.now() }) {
  const payload = await buildUniverse(db, { world, meta, now });
  const upsert = 'INSERT INTO sim_cache (key, day_index, json) VALUES (?1, ?2, ?3) ON CONFLICT(key) DO UPDATE SET day_index = excluded.day_index, json = excluded.json';
  const stmts = [db.prepare(upsert).bind('universe', meta.lastDay, JSON.stringify(payload))];
  for (const d of DISCIPLINES) stmts.push(db.prepare(upsert).bind(`discipline:${d}`, meta.lastDay, JSON.stringify(payload.disciplines[d])));
  await db.batch(stmts);
  return payload;
}
