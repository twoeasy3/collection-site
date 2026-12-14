// World <-> D1 serialisation and API payload shaping (DESIGN.md §1.2, §2, §5.4).
//
// Pure ES module: no Worker, DOM or Node APIs (TextEncoder is a web standard available in both).
// The Worker layer (src/simWorker/*) does all I/O and calls into this file for every shape:
//
//   worldToStateRows(world)              → [{ key, json }]          (sim_state rows; asserts the 900 KB blob limit)
//   stateRowsToWorld(rows)               → World                    (inverse; tolerant of a split world:leagues:<d>)
//   projectionRows(world, output, opts)  → { [target]: row[] }      (column-named rows for the json_each bulk writes)
//   buildUniversePayload(input)          → UniversePayload          (§5.4; sim_cache['universe'])
//   buildDisciplineBundle / buildStatus / DTO helpers               (shared by routes.js)
//
// Record tolerance: StepOutput.records.* are `any[]` in §3.3, so every projection accepts either
// camelCase keys (`leagueId`, `personId`, …) or the snake_case column names (`league_id`, …).

import {
  BASE_YEAR, DISCIPLINES, DISCIPLINE_META, CROSS_EVENTS, LEAGUES, LEAGUE_BY_ID, POINTS, PROMOTION, CYCLE,
  ROUNDS_PER_SEASON, ENDURANCE_CLASSES, seasonLabel, crossSeasonLabel, cycleDay, seasonOfDay, seasonStartDay,
  roundOfCycleDay, phaseOfCycleDay,
} from './config/universe.js';
import { hash32, compareIds } from './rng.js';

// ---------------------------------------------------------------- state blobs (§1.2)

export const PEOPLE_BUCKETS = 4;
/** Hard per-blob limit (§1.2): "no blob may exceed 900 KB". */
export const MAX_BLOB_BYTES = 900 * 1000;
/** Bulk json_each parameters are chunked under this size (§2). */
export const MAX_CHUNK_BYTES = 800 * 1000;

const BIG_KEYS = ['people', 'teams', 'contracts', 'leagues'];
const encoder = new TextEncoder();
export const byteLength = (s) => encoder.encode(s).length;

const sortedObject = (obj) => {
  const out = {};
  for (const k of Object.keys(obj || {}).sort(compareIds)) out[k] = obj[k];
  return out;
};

export const peopleBucket = (personId) => hash32(personId) % PEOPLE_BUCKETS;

/**
 * Split a World into sim_state rows. Keys: world:meta, world:teams, world:contracts, world:people:0..3, world:leagues
 * (or world:leagues:<discipline> × 5 when the single blob would exceed the limit). Throws if any blob is too large.
 * @returns {{ key:string, json:string }[]}
 */
export function worldToStateRows(world) {
  const meta = {};
  for (const k of Object.keys(world)) if (!BIG_KEYS.includes(k)) meta[k] = world[k];
  const rows = [
    { key: 'world:meta', json: JSON.stringify(meta) },
    { key: 'world:teams', json: JSON.stringify(sortedObject(world.teams)) },
    { key: 'world:contracts', json: JSON.stringify(sortedObject(world.contracts)) },
  ];
  const buckets = Array.from({ length: PEOPLE_BUCKETS }, () => ({}));
  for (const id of Object.keys(world.people || {}).sort(compareIds)) buckets[peopleBucket(id)][id] = world.people[id];
  buckets.forEach((b, i) => rows.push({ key: `world:people:${i}`, json: JSON.stringify(b) }));

  const leaguesJson = JSON.stringify(sortedObject(world.leagues));
  if (byteLength(leaguesJson) <= MAX_BLOB_BYTES) {
    rows.push({ key: 'world:leagues', json: leaguesJson });
  } else {
    for (const d of DISCIPLINES) {
      const part = {};
      for (const id of Object.keys(world.leagues).sort(compareIds)) if (world.leagues[id].discipline === d || id.startsWith(`${d}-`)) part[id] = world.leagues[id];
      rows.push({ key: `world:leagues:${d}`, json: JSON.stringify(part) });
    }
  }
  for (const r of rows) {
    const n = byteLength(r.json);
    if (n > MAX_BLOB_BYTES) throw new Error(`sim_state blob ${r.key} is ${n} bytes (limit ${MAX_BLOB_BYTES})`);
  }
  return rows;
}

/** Inverse of worldToStateRows. Accepts rows as [{ key, json }] (json may already be parsed). */
export function stateRowsToWorld(rows) {
  const byKey = {};
  for (const r of rows) byKey[r.key] = typeof r.json === 'string' ? JSON.parse(r.json) : r.json;
  if (!byKey['world:meta']) throw new Error('stateRowsToWorld: missing world:meta');
  const world = { ...byKey['world:meta'] };
  world.teams = byKey['world:teams'] || {};
  world.contracts = byKey['world:contracts'] || {};
  const people = {};
  const leagues = {};
  for (const key of Object.keys(byKey).sort(compareIds)) {
    if (key.startsWith('world:people:')) Object.assign(people, byKey[key]);
    else if (key === 'world:leagues' || key.startsWith('world:leagues:')) Object.assign(leagues, byKey[key]);
  }
  world.people = sortedObject(people);
  world.leagues = sortedObject(leagues);
  return world;
}

// ---------------------------------------------------------------- projections (§2)

/**
 * Bulk-write targets in commit order. `cols` are the D1 column names; rows produced by projectionRows use them as keys.
 * mode: 'upsert' (ON CONFLICT(pk) DO UPDATE every non-pk col) | 'ignore' (ON CONFLICT DO NOTHING) | 'append' (no conflict clause).
 * `update` optionally overrides the SET expressions for an upsert.
 */
export const PROJECTION_TARGETS = [
  { name: 'teams', table: 'sim_teams', mode: 'upsert', pk: ['id'],
    cols: ['id', 'legacy_id', 'discipline', 'league_id', 'name', 'short', 'country', 'principal', 'color_primary', 'color_secondary', 'class', 'car_number', 'car_image_id', 'pace', 'reliability', 'prestige', 'budget', 'lineup', 'updated_day'] },
  { name: 'people', table: 'sim_people', mode: 'upsert', pk: ['id'],
    cols: ['id', 'legacy_id', 'name', 'first_name', 'last_name', 'gender', 'nationality', 'birth_year', 'role', 'primary_discipline', 'skills', 'starts', 'form', 'morale', 'status', 'team_id', 'seat', 'number', 'market_value', 'note', 'updated_day'] },
  { name: 'contracts', table: 'sim_contracts', mode: 'upsert', pk: ['id'],
    cols: ['id', 'person_id', 'team_id', 'seat', 'salary', 'start_season', 'end_season', 'release_clause', 'relegation_release', 'status', 'signed_day', 'ended_day', 'end_reason'] },
  { name: 'seasonsLive', table: 'sim_seasons', mode: 'upsert', pk: ['league_id', 'season'],
    cols: ['league_id', 'season', 'label', 'year', 'start_day', 'status', 'rounds_total', 'rounds_done', 'champion_person_id', 'champion_team_id', 'promoted', 'relegated', 'final_standings', 'teams_snapshot'],
    // World-derived row: never downgrades a row the season finaliser already completed; records win on champions.
    update: {
      status: "CASE WHEN sim_seasons.status = 'complete' THEN sim_seasons.status ELSE excluded.status END",
      rounds_done: 'excluded.rounds_done',
      champion_person_id: 'COALESCE(sim_seasons.champion_person_id, excluded.champion_person_id)',
      champion_team_id: 'COALESCE(sim_seasons.champion_team_id, excluded.champion_team_id)',
      final_standings: "CASE WHEN sim_seasons.status = 'complete' THEN COALESCE(sim_seasons.final_standings, excluded.final_standings) ELSE excluded.final_standings END",
      teams_snapshot: "CASE WHEN sim_seasons.status = 'complete' THEN COALESCE(sim_seasons.teams_snapshot, excluded.teams_snapshot) ELSE excluded.teams_snapshot END",
    } },
  { name: 'seasons', table: 'sim_seasons', mode: 'upsert', pk: ['league_id', 'season'],
    cols: ['league_id', 'season', 'label', 'year', 'start_day', 'status', 'rounds_total', 'rounds_done', 'champion_person_id', 'champion_team_id', 'promoted', 'relegated', 'final_standings', 'teams_snapshot'],
    update: {
      champion_person_id: 'COALESCE(excluded.champion_person_id, sim_seasons.champion_person_id)',
      champion_team_id: 'COALESCE(excluded.champion_team_id, sim_seasons.champion_team_id)',
      final_standings: 'COALESCE(excluded.final_standings, sim_seasons.final_standings)',
      teams_snapshot: 'COALESCE(excluded.teams_snapshot, sim_seasons.teams_snapshot)',
    } },
  { name: 'rounds', table: 'sim_rounds', mode: 'upsert', pk: ['league_id', 'season', 'round'],
    cols: ['league_id', 'season', 'round', 'day_index', 'venue', 'result'] },
  { name: 'results', table: 'sim_results', mode: 'ignore', pk: ['league_id', 'season', 'round', 'session', 'person_id'],
    cols: ['league_id', 'season', 'round', 'session', 'person_id', 'team_id', 'position', 'status', 'points', 'grid'] },
  { name: 'personSeasons', table: 'sim_person_seasons', mode: 'upsert', pk: ['person_id', 'season', 'league_id'],
    cols: ['person_id', 'season', 'league_id', 'team_id', 'starts', 'wins', 'podiums', 'points', 'dnfs', 'best_finish', 'final_rank', 'form_series', 'morale_series'] },
  { name: 'transfers', table: 'sim_transfers', mode: 'ignore', pk: ['id'],
    cols: ['id', 'day_index', 'season', 'window', 'type', 'person_id', 'from_team_id', 'to_team_id', 'fee', 'salary', 'years', 'cross_discipline', 'saga_id'] },
  { name: 'bids', table: 'sim_bids', mode: 'upsert', pk: ['id'],
    cols: ['id', 'day_index', 'season', 'team_id', 'person_id', 'seat', 'salary', 'years', 'fee', 'status', 'is_counter', 'saga_id'] },
  { name: 'cross', table: 'sim_cross_events', mode: 'upsert', pk: ['event_id', 'season'],
    cols: ['event_id', 'season', 'edition', 'status', 'qualifiers', 'result'] },
  { name: 'news', table: 'sim_news', mode: 'ignore', pk: ['id'],
    cols: ['id', 'day_index', 'season', 'discipline', 'league_id', 'tier', 'event_type', 'tone', 'outlet_id', 'importance', 'headline', 'body', 'template_ids'] },
  { name: 'newsEntities', table: 'sim_news_entities', mode: 'ignore', pk: ['entity_id', 'news_id'],
    cols: ['news_id', 'entity_id'] },
  { name: 'events', table: 'sim_events', mode: 'ignore', pk: ['id'],
    cols: ['id', 'day_index', 'season', 'league_id', 'type', 'payload'] },
  { name: 'log', table: 'sim_log', mode: 'append', pk: [],
    cols: ['day_index', 'level', 'message', 'data'] },
];
export const PROJECTION_TARGET_BY_NAME = Object.fromEntries(PROJECTION_TARGETS.map((t) => [t.name, t]));

/** First defined (non-undefined) value among keys of obj. */
function g(obj, ...keys) {
  for (const k of keys) if (obj != null && obj[k] !== undefined) return obj[k];
  return undefined;
}
const nn = (v, d = null) => (v === undefined ? d : v);
const num = (v, d = 0) => (typeof v === 'number' && Number.isFinite(v) ? v : d);
const bool01 = (v) => (v ? 1 : 0);
const js = (v, d) => (v === undefined || v === null ? (d === undefined ? null : JSON.stringify(d)) : typeof v === 'string' ? v : JSON.stringify(v));

export function teamRow(team, day) {
  return {
    id: team.id, legacy_id: nn(team.legacyId), discipline: team.discipline, league_id: team.leagueId,
    name: team.name, short: team.short, country: nn(team.country, ''), principal: nn(team.principal, ''),
    color_primary: (team.colors && team.colors[0]) || '#888888', color_secondary: (team.colors && team.colors[1]) || '#cccccc',
    class: nn(team.class), car_number: nn(team.carNumber), car_image_id: nn(team.carImageId),
    pace: num(team.pace), reliability: num(team.reliability), prestige: num(team.prestige), budget: num(team.budget),
    lineup: JSON.stringify(team.lineup || {}), updated_day: day,
  };
}

/** Projection status: active|free_agent|injured|retired (injured = active with an injury). */
export const personStatus = (p) => (p.status === 'active' && p.injury ? 'injured' : p.status);
const personValue = (p) => num(g(p, 'marketValue', 'value'), Math.round(num(p.skills && p.skills[p.primary], 0)));

export function personRow(p, day) {
  return {
    id: p.id, legacy_id: nn(p.legacyId), name: p.name, first_name: nn(p.first, ''), last_name: nn(p.last, ''),
    gender: nn(p.gender, 'm'), nationality: nn(p.nationality, ''), birth_year: num(p.birthYear), role: nn(p.role, 'driver'),
    primary_discipline: p.primary, skills: JSON.stringify(p.skills || {}), starts: JSON.stringify(p.starts || {}),
    form: num(p.form), morale: num(p.morale, 55), status: personStatus(p), team_id: nn(p.teamId), seat: nn(p.seat),
    number: nn(p.number), market_value: personValue(p), note: nn(p.note, ''), updated_day: day,
  };
}

function contractRow(c, extra) {
  return {
    id: c.id, person_id: g(c, 'personId', 'person_id'), team_id: g(c, 'teamId', 'team_id'), seat: c.seat,
    salary: num(c.salary), start_season: num(g(c, 'startSeason', 'start_season')), end_season: num(g(c, 'endSeason', 'end_season')),
    release_clause: num(g(c, 'releaseClause', 'release_clause')), relegation_release: bool01(g(c, 'relegationRelease', 'relegation_release')),
    signed_day: num(g(c, 'signedDay', 'signed_day')), status: 'active', ended_day: null, end_reason: null, ...extra,
  };
}

/** Compact current-season standings → legacy row shape, sorted (§3.9 tie-break: points, wins, countback, id). */
export function sortStandingRows(rowsById) {
  const ids = Object.keys(rowsById || {});
  const cmp = (a, b) => {
    const A = rowsById[a]; const B = rowsById[b];
    if (num(B.points) !== num(A.points)) return num(B.points) - num(A.points);
    if (num(B.wins) !== num(A.wins)) return num(B.wins) - num(A.wins);
    const fa = A.finishes || []; const fb = B.finishes || [];
    for (let i = 0; i < Math.max(fa.length, fb.length); i++) {
      if (num(fb[i]) !== num(fa[i])) return num(fb[i]) - num(fa[i]);
    }
    return compareIds(a, b);
  };
  return ids.sort(cmp).map((id) => ({ id, points: num(rowsById[id].points), wins: num(rowsById[id].wins) }));
}

/** { drivers:[{id,points,wins}], teams:[...], classes?:{Prototype:[...],GT:[...]} } for a LeagueState. */
export function leagueStandings(league, teamsById) {
  const st = league.standings || { drivers: {}, teams: {} };
  const out = { drivers: sortStandingRows(st.drivers), teams: sortStandingRows(st.teams) };
  if (league.discipline === 'endurance') {
    out.classes = {};
    for (const cls of ENDURANCE_CLASSES) out.classes[cls] = out.teams.filter((r) => teamsById[r.id] && teamsById[r.id].class === cls);
  }
  return out;
}

/**
 * All bulk rows to write for one committed step.
 * @param {object} world   the world AFTER the step
 * @param {object} output  StepOutput (or a bootstrap `output`); may be partial
 * @param {{ dayIndex?:number, prevWorld?:object }} [opts]  prevWorld enables changed-rows-only for teams/people/contracts
 * @returns {Record<string, object[]>} keyed by PROJECTION_TARGETS[].name
 */
export function projectionRows(world, output = {}, opts = {}) {
  const day = opts.dayIndex ?? world.dayIndex;
  const prev = opts.prevWorld || null;
  const rec = (output && output.records) || {};
  const out = Object.fromEntries(PROJECTION_TARGETS.map((t) => [t.name, []]));
  const same = (a, b) => JSON.stringify({ ...a, updated_day: 0 }) === JSON.stringify({ ...b, updated_day: 0 });

  for (const id of Object.keys(world.teams || {}).sort(compareIds)) {
    const row = teamRow(world.teams[id], day);
    if (prev && prev.teams && prev.teams[id] && same(row, teamRow(prev.teams[id], day))) continue;
    out.teams.push(row);
  }
  for (const id of Object.keys(world.people || {}).sort(compareIds)) {
    const row = personRow(world.people[id], day);
    if (prev && prev.people && prev.people[id] && same(row, personRow(prev.people[id], day))) continue;
    out.people.push(row);
  }

  const ended = new Set();
  for (const c of rec.contractsEnded || []) {
    ended.add(c.id);
    out.contracts.push(contractRow(c, {
      status: nn(g(c, 'status'), 'expired') === 'active' ? 'expired' : nn(g(c, 'status'), 'expired'),
      ended_day: num(g(c, 'endedDay', 'ended_day'), day), end_reason: nn(g(c, 'endReason', 'end_reason', 'reason')),
    }));
  }
  for (const id of Object.keys(world.contracts || {}).sort(compareIds)) {
    if (ended.has(id)) continue;
    const row = contractRow(world.contracts[id]);
    if (prev && prev.contracts && prev.contracts[id] && JSON.stringify(row) === JSON.stringify(contractRow(prev.contracts[id]))) continue;
    out.contracts.push(row);
  }
  if (prev && prev.contracts) {
    for (const id of Object.keys(prev.contracts).sort(compareIds)) {
      if (world.contracts && world.contracts[id]) continue;
      if (ended.has(id)) continue;
      out.contracts.push(contractRow(prev.contracts[id], { status: 'expired', ended_day: day, end_reason: 'unrecorded' }));
    }
  }

  // World-derived season rows (one per league for its current season).
  for (const lid of Object.keys(world.leagues || {}).sort(compareIds)) {
    const L = world.leagues[lid];
    const meta = LEAGUE_BY_ID[lid];
    if (!meta) continue;
    const done = num(L.roundsDone);
    const total = (L.calendar && L.calendar.length) || ROUNDS_PER_SEASON;
    const complete = done >= total;
    const standings = leagueStandings(L, world.teams || {});
    const teams = Object.values(world.teams || {}).filter((t) => t.leagueId === lid).sort((a, b) => compareIds(a.id, b.id)).map(teamDTO);
    out.seasonsLive.push({
      league_id: lid, season: L.season, label: seasonLabel(meta.discipline, L.season), year: BASE_YEAR + L.season,
      start_day: seasonStartDay(L.season), status: done === 0 ? 'scheduled' : complete ? 'complete' : 'live',
      rounds_total: total, rounds_done: done,
      champion_person_id: complete && standings.drivers[0] ? standings.drivers[0].id : null,
      champion_team_id: complete && standings.teams[0] ? standings.teams[0].id : null,
      promoted: '[]', relegated: '[]',
      final_standings: complete ? JSON.stringify(standings) : null,
      teams_snapshot: JSON.stringify(teams),
    });
  }

  for (const s of rec.seasons || []) {
    const lid = g(s, 'leagueId', 'league_id');
    const season = num(g(s, 'season'));
    const meta = LEAGUE_BY_ID[lid];
    out.seasons.push({
      league_id: lid, season,
      label: nn(g(s, 'label'), meta ? seasonLabel(meta.discipline, season) : `Season ${season}`),
      year: num(g(s, 'year'), BASE_YEAR + season), start_day: num(g(s, 'startDay', 'start_day'), seasonStartDay(season)),
      status: nn(g(s, 'status'), 'complete'), rounds_total: num(g(s, 'roundsTotal', 'rounds_total'), ROUNDS_PER_SEASON),
      rounds_done: num(g(s, 'roundsDone', 'rounds_done'), ROUNDS_PER_SEASON),
      champion_person_id: nn(g(s, 'championPersonId', 'champion_person_id')), champion_team_id: nn(g(s, 'championTeamId', 'champion_team_id')),
      promoted: js(g(s, 'promoted'), []), relegated: js(g(s, 'relegated'), []),
      final_standings: js(g(s, 'finalStandings', 'final_standings')), teams_snapshot: js(g(s, 'teamsSnapshot', 'teams_snapshot')),
    });
  }

  for (const r of rec.rounds || []) {
    out.rounds.push({
      league_id: g(r, 'leagueId', 'league_id'), season: num(g(r, 'season')), round: num(g(r, 'round')),
      day_index: num(g(r, 'dayIndex', 'day_index'), day), venue: js(g(r, 'venue'), {}), result: js(g(r, 'result', 'compact'), {}),
    });
  }
  for (const r of rec.results || []) {
    out.results.push({
      league_id: g(r, 'leagueId', 'league_id'), season: num(g(r, 'season')), round: num(g(r, 'round')), session: nn(g(r, 'session'), 'race'),
      person_id: g(r, 'personId', 'person_id'), team_id: g(r, 'teamId', 'team_id'), position: nn(g(r, 'position')),
      status: nn(g(r, 'status'), 'FIN'), points: num(g(r, 'points')), grid: nn(g(r, 'grid')),
    });
  }
  for (const r of rec.personSeasons || []) {
    out.personSeasons.push({
      person_id: g(r, 'personId', 'person_id'), season: num(g(r, 'season')), league_id: g(r, 'leagueId', 'league_id'),
      team_id: g(r, 'teamId', 'team_id'), starts: num(g(r, 'starts')), wins: num(g(r, 'wins')), podiums: num(g(r, 'podiums')),
      points: num(g(r, 'points')), dnfs: num(g(r, 'dnfs')), best_finish: nn(g(r, 'bestFinish', 'best_finish')),
      final_rank: nn(g(r, 'finalRank', 'final_rank')),
      form_series: js(g(r, 'formSeries', 'form_series'), []), morale_series: js(g(r, 'moraleSeries', 'morale_series'), []),
    });
  }
  for (const t of rec.transfers || []) {
    out.transfers.push({
      id: t.id, day_index: num(g(t, 'dayIndex', 'day_index', 'day'), day), season: num(g(t, 'season'), world.season),
      window: nn(g(t, 'window'), 'offseason'), type: t.type, person_id: g(t, 'personId', 'person_id'),
      from_team_id: nn(g(t, 'fromTeamId', 'from_team_id', 'from')), to_team_id: nn(g(t, 'toTeamId', 'to_team_id', 'to')),
      fee: num(g(t, 'fee')), salary: num(g(t, 'salary')), years: num(g(t, 'years')),
      cross_discipline: bool01(g(t, 'crossDiscipline', 'cross_discipline')), saga_id: nn(g(t, 'sagaId', 'saga_id')),
    });
  }
  for (const b of rec.bids || []) {
    out.bids.push({
      id: b.id, day_index: num(g(b, 'dayIndex', 'day_index', 'day'), day), season: num(g(b, 'season'), world.season),
      team_id: g(b, 'teamId', 'team_id'), person_id: g(b, 'personId', 'person_id'), seat: nn(g(b, 'seat'), 'race'),
      salary: num(g(b, 'salary')), years: num(g(b, 'years')), fee: num(g(b, 'fee')), status: nn(g(b, 'status'), 'rejected'),
      is_counter: bool01(g(b, 'isCounter', 'is_counter')), saga_id: nn(g(b, 'sagaId', 'saga_id')),
    });
  }
  for (const c of rec.cross || []) {
    const eventId = g(c, 'eventId', 'event_id');
    const season = num(g(c, 'season'), world.season);
    out.cross.push({
      event_id: eventId, season, edition: num(g(c, 'edition'), season + num(CROSS_EVENTS[eventId] && CROSS_EVENTS[eventId].editionOffset)),
      status: nn(g(c, 'status'), 'live'), qualifiers: js(g(c, 'qualifiers'), []), result: js(g(c, 'result'), {}),
    });
  }
  for (const n of output.news || []) {
    const nd = num(g(n, 'dayIndex', 'day_index', 'day'), day);
    out.news.push({
      id: n.id, day_index: nd, season: num(g(n, 'season'), seasonOfDay(nd)), discipline: nn(g(n, 'discipline')),
      league_id: nn(g(n, 'leagueId', 'league_id')), tier: nn(g(n, 'tier')), event_type: g(n, 'eventType', 'event_type'),
      tone: nn(g(n, 'tone'), 'neutral'), outlet_id: nn(g(n, 'outletId', 'outlet_id'), 'apex-wire'), importance: num(g(n, 'importance')),
      headline: g(n, 'headline'), body: nn(g(n, 'body'), ''), template_ids: js(g(n, 'templateIds', 'template_ids'), []),
    });
    for (const e of [...new Set(n.entities || [])].sort(compareIds)) out.newsEntities.push({ news_id: n.id, entity_id: e });
  }
  for (const e of output.events || []) {
    const ed = num(g(e, 'day', 'dayIndex'), day);
    out.events.push({
      id: e.id, day_index: ed, season: num(g(e, 'season'), seasonOfDay(ed)), league_id: nn(g(e, 'leagueId', 'league_id')),
      type: e.type, payload: JSON.stringify(e),
    });
  }
  for (const l of output.log || []) {
    out.log.push({
      day_index: num(g(l, 'dayIndex', 'day_index', 'day'), day), level: nn(g(l, 'level'), 'info'),
      message: String(nn(g(l, 'message', 'msg'), typeof l === 'string' ? l : 'log')),
      data: js(g(l, 'data'), typeof l === 'object' && l ? l : {}),
    });
  }
  return out;
}

// ---------------------------------------------------------------- clock (§1.3)

export const DAY_MS = 86_400_000;
export const epochDayOf = (ms) => Math.floor(ms / DAY_MS);
/** 'YYYY-MM-DD' → UTC epoch day. */
export function epochDayOfIso(iso) {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(iso));
  if (!m) return null;
  const ms = Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
  return Number.isFinite(ms) ? epochDayOf(ms) : null;
}
/** targetDay = floor(now/86_400_000) − anchor_epoch_day + 1 + clock_offset */
export const targetDayOf = (meta, nowMs) => epochDayOf(nowMs) - meta.anchorEpochDay + 1 + meta.clockOffset;
/** Real UTC epoch day on which universe day d is (or was) due, under the current clock. */
export const epochDayOfUniverseDay = (meta, d) => meta.anchorEpochDay + d - 1 - meta.clockOffset;
export const isoDateOfEpochDay = (ed) => new Date(ed * DAY_MS).toISOString().slice(0, 10);
export const isoDateForDay = (meta, d) => (meta && Number.isFinite(meta.anchorEpochDay) ? isoDateOfEpochDay(epochDayOfUniverseDay(meta, d)) : null);
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
export function shortDateForDay(meta, d) {
  if (!meta || !Number.isFinite(meta.anchorEpochDay)) return null;
  const dt = new Date(epochDayOfUniverseDay(meta, d) * DAY_MS);
  return `${MONTHS[dt.getUTCMonth()]} ${dt.getUTCDate()}`;
}
/** First cron tick (minute 7 of an hour) at or after ms. */
export function nextCronTickAt(ms) {
  const hour = 3_600_000;
  let t = Math.floor(ms / hour) * hour + 7 * 60_000;
  if (t < ms) t += hour;
  return t;
}

const CL_STAGES = ['Quarter-finals', 'Semi-finals', 'Final'];
const WC_STAGES = ['Grand Prix Trial', 'Endurance Trial', 'Rally Trial', 'Touring Trial', 'Drift Trial', 'Grand Final'];

/** Cross-league events on a universe day: [{ eventId, name, stage }]. */
export function crossEventsOnDay(d) {
  if (d < 1) return [];
  const cd = cycleDay(d);
  const out = [];
  const ci = CYCLE.championsLeagueDays.indexOf(cd);
  if (ci !== -1) out.push({ eventId: 'championsLeague', name: CROSS_EVENTS.championsLeague.name, stage: CL_STAGES[ci] });
  const wi = CYCLE.worldCupDays.indexOf(cd);
  if (wi !== -1) out.push({ eventId: 'worldCup', name: CROSS_EVENTS.worldCup.name, stage: WC_STAGES[wi] });
  return out;
}

/**
 * GET /api/sim/status shape (§5.2).
 * @param {{ meta:{ anchorEpochDay, clockOffset, lastDay, paused, engineVersion }, now:number, stalled?:boolean }} input
 */
export function buildStatus({ meta, now, stalled = false }) {
  const d = meta.lastDay;
  const cd = cycleDay(d);
  let nextRound = null;
  for (let x = d + 1; x <= d + CYCLE.length; x++) {
    const r = roundOfCycleDay(cycleDay(x));
    if (r) { nextRound = { round: r, season: seasonOfDay(x), dayIndex: x, isoDate: isoDateForDay(meta, x) }; break; }
  }
  const dueMs = epochDayOfUniverseDay(meta, d + 1) * DAY_MS;
  return {
    dayIndex: d, season: seasonOfDay(d), cycleDay: cd, phase: phaseOfCycleDay(cd),
    paused: !!meta.paused, stalled: !!stalled,
    nextRunAt: meta.paused ? null : new Date(nextCronTickAt(Math.max(dueMs, now))).toISOString(),
    nextRound, crossToday: crossEventsOnDay(d), engineVersion: meta.engineVersion,
  };
}

// ---------------------------------------------------------------- DTOs (§5.4)

export const OUTLET_NAMES = {
  'apex-wire': 'The Apex Wire', 'taf-bulletin': 'TAF Official Bulletin', 'pit-lane-gazette': 'Pit Lane Gazette',
  'night-stint': 'Night Stint Journal', 'pace-notes': 'Pace Notes Weekly', 'door-to-door': 'Door to Door',
  'tyre-smoke': 'Tyre Smoke Daily', 'paddock-whispers': 'Paddock Whispers', 'transfer-desk': 'The Transfer Desk',
  'red-flag-review': 'Red Flag Review', 'chequered-times': 'The Chequered Times', 'grassroots-grid': 'Grassroots Grid',
  'academy-report': 'The Academy Report', crosswind: 'Crosswind',
};
const outletName = (id) => OUTLET_NAMES[id] || String(id || '').split('-').map((w) => w.charAt(0).toUpperCase() + w.slice(1)).join(' ');
const parseJson = (s, d) => {
  if (s === null || s === undefined) return d;
  if (typeof s !== 'string') return s;
  try { return JSON.parse(s); } catch { return d; }
};
const round1 = (x) => Math.round(num(x) * 10) / 10;

export const TEAM_DTO_KEYS = ['id', 'legacyId', 'name', 'short', 'country', 'principal', 'colorPrimary', 'colorSecondary', 'pace', 'carImageId', 'prestige', 'reliability', 'lineup'];
export const PERSON_DTO_KEYS = ['id', 'legacyId', 'name', 'number', 'nationality', 'teamId', 'age', 'skill', 'note', 'role', 'seat', 'status', 'form', 'morale', 'value', 'primary', 'injured'];

/** TeamDTO from a world Team. */
export function teamDTO(t) {
  const dto = {
    id: t.id, legacyId: nn(t.legacyId), name: t.name, short: t.short, country: nn(t.country, ''), principal: nn(t.principal, ''),
    colorPrimary: (t.colors && t.colors[0]) || '#888888', colorSecondary: (t.colors && t.colors[1]) || '#cccccc',
    pace: round1(t.pace), carImageId: nn(t.carImageId), prestige: round1(t.prestige), reliability: round1(t.reliability),
    lineup: { race: [...((t.lineup && t.lineup.race) || [])], reserve: nn(t.lineup && t.lineup.reserve) },
    discipline: t.discipline, leagueId: t.leagueId,
  };
  if (t.lineup && t.lineup.codriver !== undefined) dto.lineup.codriver = t.lineup.codriver;
  if (t.class) dto.class = t.class;
  if (t.carNumber !== undefined && t.carNumber !== null) dto.car = t.carNumber;
  return dto;
}
/** TeamDTO from a sim_teams row. */
export function teamDTOFromRow(r) {
  return teamDTO({
    id: r.id, legacyId: r.legacy_id, name: r.name, short: r.short, country: r.country, principal: r.principal,
    colors: [r.color_primary, r.color_secondary], pace: r.pace, carImageId: r.car_image_id, prestige: r.prestige,
    reliability: r.reliability, lineup: parseJson(r.lineup, {}), class: r.class, carNumber: r.car_number,
    discipline: r.discipline, leagueId: r.league_id,
  });
}
export const teamLite = (t) => (t ? { id: t.id, name: t.name, short: t.short, colorPrimary: t.colorPrimary, colorSecondary: t.colorSecondary, discipline: t.discipline, leagueId: t.leagueId } : null);
export const teamLiteFromRow = (r) => (r ? teamLite(teamDTOFromRow(r)) : null);

/**
 * PersonDTO from a world Person.
 * @param {object} p
 * @param {{ season:number, discipline?:string, teamId?:string|null }} ctx  teamId = team raced for in this league-season
 */
export function personDTO(p, ctx = {}) {
  const d = ctx.discipline || p.primary;
  const skill = p.skills && (p.skills[d] ?? p.skills[p.primary]);
  return {
    id: p.id, legacyId: nn(p.legacyId), name: p.name, number: nn(p.number), nationality: nn(p.nationality, ''),
    teamId: ctx.teamId !== undefined ? ctx.teamId : nn(p.teamId), age: BASE_YEAR + num(ctx.season) - num(p.birthYear),
    skill: Math.round(num(skill)), note: nn(p.note, ''), role: nn(p.role, 'driver'), seat: nn(p.seat), status: personStatus(p),
    form: round1(p.form), morale: Math.round(num(p.morale, 55)), value: Math.round(personValue(p)), primary: p.primary,
    injured: !!p.injury,
  };
}
/** Minimal Person-like object from a sim_people row (for personDTO). */
export function personFromRow(r) {
  return {
    id: r.id, legacyId: r.legacy_id, name: r.name, first: r.first_name, last: r.last_name, gender: r.gender,
    number: r.number, nationality: r.nationality, teamId: r.team_id, birthYear: r.birth_year, skills: parseJson(r.skills, {}),
    starts: parseJson(r.starts, {}), note: r.note, role: r.role, seat: r.seat, status: r.status === 'injured' ? 'active' : r.status,
    injury: r.status === 'injured' ? { kind: 'injury', roundsOut: 1 } : null, form: r.form, morale: r.morale, marketValue: r.market_value,
    primary: r.primary_discipline,
  };
}
export const personLite = (p) => (p ? { id: p.id, name: p.name, nationality: nn(p.nationality, ''), primary: p.primary, role: nn(p.role, 'driver'), teamId: nn(p.teamId), status: personStatus(p) } : null);

export function newsDTO(r, meta) {
  return {
    id: r.id, dayIndex: r.day_index, isoDate: isoDateForDay(meta, r.day_index), discipline: nn(r.discipline), leagueId: nn(r.league_id),
    tier: nn(r.tier), eventType: r.event_type, tone: r.tone, outlet: { id: r.outlet_id, name: outletName(r.outlet_id) },
    importance: r.importance, headline: r.headline, body: r.body,
    entities: Array.isArray(r.entities) ? r.entities : parseJson(r.entities, []) || [],
  };
}
export function transferDTO(r, meta, { person, from, to }) {
  return {
    id: r.id, dayIndex: r.day_index, isoDate: isoDateForDay(meta, r.day_index), type: r.type, window: r.window, season: r.season,
    person: person || { id: r.person_id }, from: from || null, to: to || null, fee: r.fee, salary: r.salary, years: r.years,
    crossDiscipline: !!r.cross_discipline, sagaId: nn(r.saga_id),
  };
}
export function bidDTO(r, meta, { team, person } = {}) {
  return {
    id: r.id, dayIndex: r.day_index, isoDate: isoDateForDay(meta, r.day_index), season: r.season, team: team || { id: r.team_id },
    person: person || { id: r.person_id }, seat: r.seat, salary: r.salary, years: r.years, fee: r.fee, status: r.status,
    isCounter: !!r.is_counter, sagaId: nn(r.saga_id),
  };
}

// ---------------------------------------------------------------- bundles (§5.4)

export const UNIVERSE_KEYS = ['status', 'config', 'disciplines', 'cross'];
export const DISCIPLINE_BUNDLE_KEYS = ['discipline', 'displaySeason', 'seasonLabel', 'isLive', 'roundsDone', 'roundsTotal', 'points', 'promotion', 'calendar', 'tiers'];
export const TIER_BUNDLE_KEYS = ['id', 'tier', 'label', 'leagueId', 'leagueName', 'leagueShort', 'teams', 'drivers', 'reserves', 'rounds', 'standings'];

/** Display-season rule (§5.4): current season if roundsDone ≥ 1, else the previous season. */
export const displaySeasonOf = (league) => (num(league.roundsDone) >= 1 ? league.season : league.season - 1);

/**
 * One TierBundle.
 * @param {object} src
 *   { leagueId, season, isCurrent, league?:LeagueState (current), teams: TeamDTO[], rounds: CompactRound[],
 *     standings, raced: {pid: teamId}, personById: (pid) => Person|null, worldSeason }
 */
export function buildTierBundle(src) {
  const meta = LEAGUE_BY_ID[src.leagueId];
  const d = meta.discipline;
  const ctxSeason = src.worldSeason ?? src.season;
  const raced = { ...(src.raced || {}) };
  const codriverSet = new Set();
  // Current race seats count as "drivers" even before their first start.
  for (const t of src.teams) {
    for (const pid of (t.lineup && t.lineup.race) || []) if (pid && raced[pid] === undefined) raced[pid] = t.id;
    if (t.lineup && t.lineup.codriver) { codriverSet.add(t.lineup.codriver); if (raced[t.lineup.codriver] === undefined) raced[t.lineup.codriver] = t.id; }
  }
  const drivers = [];
  const codrivers = [];
  for (const pid of Object.keys(raced).sort(compareIds)) {
    const p = src.personById(pid);
    if (!p) continue;
    const dto = personDTO(p, { season: ctxSeason, discipline: d, teamId: raced[pid] });
    if (p.role === 'codriver' || codriverSet.has(pid)) codrivers.push(dto); else drivers.push(dto);
  }
  const reserves = [];
  for (const t of src.teams) {
    const pid = t.lineup && t.lineup.reserve;
    if (!pid || raced[pid] !== undefined) continue;
    const p = src.personById(pid);
    if (p) reserves.push(personDTO(p, { season: ctxSeason, discipline: d, teamId: t.id }));
  }
  const bundle = {
    id: `tier${meta.tier}`, tier: meta.tier, label: `Tier ${meta.tier}`, leagueId: meta.id, leagueName: meta.name, leagueShort: meta.short,
    teams: src.teams, drivers, reserves, rounds: src.rounds, standings: src.standings,
  };
  if (d === 'rally') bundle.codrivers = codrivers;
  return bundle;
}

function calendarEntries(venues, meta, roundsDone, allDone) {
  return venues.slice().sort((a, b) => num(a.round) - num(b.round)).map((v) => ({
    ...v,
    isoDate: isoDateForDay(meta, v.dayIndex), date: shortDateForDay(meta, v.dayIndex),
    status: allDone || v.round <= roundsDone ? 'done' : v.round === roundsDone + 1 ? 'next' : 'upcoming',
  }));
}

/**
 * DisciplineBundle for discipline d.
 * @param {object} input
 *   { world, meta, d, history?: { [leagueId]: { season, rounds:[{round, dayIndex, venue, result}], seasonRow } },
 *     raced?: { [`${leagueId}|${season}`]: {pid: teamId} }, extraPeople?: {pid: Person}, season?: number (force a past season) }
 */
export function buildDisciplineBundle(input) {
  const { world, meta, d } = input;
  const history = input.history || {};
  const racedAll = input.raced || {};
  const personById = (pid) => (world.people && world.people[pid]) || (input.extraPeople && input.extraPeople[pid]) || null;
  const teamsById = world.teams || {};
  const t1 = world.leagues[`${d}-1`];
  const display = input.season !== undefined ? input.season : displaySeasonOf(t1);
  const isCurrent = display === t1.season;
  const tiers = {};
  let calendar = [];
  let roundsDone = 0;
  for (const L of LEAGUES.filter((l) => l.discipline === d)) {
    const league = world.leagues[L.id];
    let src;
    if (isCurrent) {
      const teams = Object.values(teamsById).filter((t) => t.leagueId === L.id).sort((a, b) => compareIds(a.id, b.id)).map(teamDTO);
      src = { leagueId: L.id, season: display, teams, rounds: league.rounds || [], standings: leagueStandings(league, teamsById), raced: racedAll[`${L.id}|${display}`] };
      if (L.tier === 1) { roundsDone = num(league.roundsDone); calendar = calendarEntries(league.calendar || [], meta, roundsDone, false); }
    } else {
      const h = history[L.id] || { rounds: [], seasonRow: null };
      const row = h.seasonRow || {};
      const snap = parseJson(row.teams_snapshot, null);
      const teams = Array.isArray(snap) && snap.length ? snap
        : Object.values(teamsById).filter((t) => t.leagueId === L.id).sort((a, b) => compareIds(a.id, b.id)).map(teamDTO);
      const rounds = (h.rounds || []).slice().sort((a, b) => a.round - b.round);
      const standings = parseJson(row.final_standings, null) || { drivers: [], teams: [] };
      if (d === 'endurance' && !standings.classes) {
        const cls = Object.fromEntries(teams.map((t) => [t.id, t.class]));
        standings.classes = Object.fromEntries(ENDURANCE_CLASSES.map((c) => [c, (standings.teams || []).filter((r) => cls[r.id] === c)]));
      }
      src = { leagueId: L.id, season: display, teams, rounds: rounds.map((r) => parseJson(r.result, {})), standings, raced: racedAll[`${L.id}|${display}`] };
      if (L.tier === 1) {
        roundsDone = num(row.rounds_done, rounds.length);
        calendar = calendarEntries(rounds.map((r) => ({ ...parseJson(r.venue, {}), round: r.round, dayIndex: r.day_index ?? r.dayIndex })), meta, roundsDone, true);
      }
    }
    tiers[`tier${L.tier}`] = buildTierBundle({ ...src, isCurrent, personById, worldSeason: world.season });
  }
  return {
    discipline: d, displaySeason: display, seasonLabel: seasonLabel(d, display),
    isLive: isCurrent && roundsDone >= 1 && roundsDone < ROUNDS_PER_SEASON,
    roundsDone, roundsTotal: ROUNDS_PER_SEASON, points: POINTS[d], promotion: PROMOTION[d], calendar, tiers,
  };
}

/** CrossBundle from the latest sim_cross_events row of an event (or null). */
export function buildCrossBundle(eventId, row) {
  const ev = CROSS_EVENTS[eventId];
  if (!row) return { eventId, name: ev.name, short: ev.short, season: null, edition: null, label: null, status: 'none', qualifiers: [], result: {} };
  return {
    eventId, name: ev.name, short: ev.short, season: row.season, edition: row.edition, label: crossSeasonLabel(eventId, row.season),
    status: row.status, qualifiers: parseJson(row.qualifiers, []), result: parseJson(row.result, {}),
  };
}

/** Legacy-shaped cross payload: CL → { QUALIFIERS, SEEDED, BRACKET }, WC → { QUALIFIERS, SQUADS, RESULT } (+ meta). */
export function legacyCross(eventId, row) {
  const b = buildCrossBundle(eventId, row);
  const res = b.result || {};
  const base = { EVENT_NAME: b.name, EVENT_SHORT: b.short, SEASON_LABEL: b.label, season: b.season, status: b.status, QUALIFIERS: b.qualifiers };
  if (eventId === 'championsLeague') {
    const seeded = res.SEEDED || res.seeded || b.qualifiers.slice().sort((x, y) => num(y.rating) - num(x.rating) || compareIds(String(x.id), String(y.id)));
    return { ...base, SEEDED: seeded, BRACKET: res.BRACKET || res.bracket || (res.rounds ? res : null) };
  }
  let squads = res.SQUADS || res.squads;
  if (!squads) {
    squads = {};
    for (const q of b.qualifiers) (squads[q.nationality] ||= []).push(q);
  }
  return { ...base, SQUADS: squads, RESULT: res.RESULT || (res.rounds ? res : null) };
}

/** config.disciplines: DISCIPLINE_META-lite. */
export function configLite() {
  const disciplines = {};
  for (const d of DISCIPLINES) {
    const m = DISCIPLINE_META[d];
    disciplines[d] = {
      noun: m.noun, legacyKey: m.legacyKey, urlSlug: m.urlSlug, trophy: m.trophy, founded: m.founded, accent: [...m.accent],
      tiers: Object.fromEntries(Object.entries(m.tiers).map(([t, [name, short]]) => [t, { name, short, leagueId: `${d}-${t}` }])),
    };
  }
  return { disciplines, cross: JSON.parse(JSON.stringify(CROSS_EVENTS)) };
}

/**
 * UniversePayload (§5.4) — the hydration payload stored in sim_cache['universe'].
 * @param {{ world, meta, now:number, stalled?:boolean, history?, raced?, extraPeople?, crossRows?:{ championsLeague?:row, worldCup?:row } }} input
 */
export function buildUniversePayload(input) {
  const disciplines = {};
  for (const d of DISCIPLINES) disciplines[d] = buildDisciplineBundle({ ...input, d });
  const crossRows = input.crossRows || {};
  return {
    status: buildStatus({ meta: input.meta, now: input.now, stalled: input.stalled }),
    config: configLite(),
    disciplines,
    cross: { championsLeague: buildCrossBundle('championsLeague', crossRows.championsLeague), worldCup: buildCrossBundle('worldCup', crossRows.worldCup) },
  };
}
