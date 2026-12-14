// Public GET routes under /api/sim/ (DESIGN.md §5.2). No auth; Cache-Control public, max-age=60;
// ETag "sim-<last_day>" with If-None-Match → 304. All shaping comes from src/sim/serialize.js.

import { DISCIPLINES, LEAGUE_BY_ID, CROSS_EVENTS, CYCLE, cycleDay, seasonLabel } from '../sim/config/universe.js';
import {
  buildStatus, newsDTO, transferDTO, bidDTO, personDTO, personFromRow, personLite, teamDTOFromRow, teamLiteFromRow,
  legacyCross, peopleBucket,
} from '../sim/serialize.js';
import { readMeta, loadWorld, errorCountForDay } from './db.js';
import { buildDiscipline } from './payload.js';

const CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET, PUT, POST, DELETE, OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type, Authorization',
};

const etagOf = (day) => `"sim-${day}"`;

function cachedResponse(body, etag, status = 200) {
  return new Response(typeof body === 'string' ? body : JSON.stringify(body), {
    status,
    headers: { ...CORS, 'Content-Type': 'application/json', 'Cache-Control': 'public, max-age=60', ETag: etag },
  });
}

function notModified(request, etag) {
  const inm = request.headers.get('If-None-Match');
  if (!inm) return null;
  const tags = inm.split(',').map((s) => s.trim().replace(/^W\//, ''));
  if (tags.includes(etag) || tags.includes('*')) {
    return new Response(null, { status: 304, headers: { ...CORS, 'Cache-Control': 'public, max-age=60', ETag: etag } });
  }
  return null;
}

const intParam = (url, k, d, lo = -Infinity, hi = Infinity) => {
  const v = url.searchParams.get(k);
  if (v === null || v === '') return d;
  const n = Number.parseInt(v, 10);
  return Number.isFinite(n) ? Math.min(hi, Math.max(lo, n)) : d;
};
const parse = (s, d) => { try { return s == null ? d : JSON.parse(s); } catch { return d; } };

// ---------------------------------------------------------------- lookups

async function peopleByIds(db, ids) {
  const uniq = [...new Set(ids.filter(Boolean))];
  if (!uniq.length) return {};
  const { results } = await db.prepare('SELECT * FROM sim_people WHERE id IN (SELECT value FROM json_each(?1))').bind(JSON.stringify(uniq)).all();
  return Object.fromEntries((results || []).map((r) => [r.id, r]));
}
async function teamsByIds(db, ids) {
  const uniq = [...new Set(ids.filter(Boolean))];
  if (!uniq.length) return {};
  const { results } = await db.prepare('SELECT * FROM sim_teams WHERE id IN (SELECT value FROM json_each(?1))').bind(JSON.stringify(uniq)).all();
  return Object.fromEntries((results || []).map((r) => [r.id, r]));
}
const liteP = (row) => (row ? personLite(personFromRow(row)) : null);

const NEWS_SELECT = 'SELECT n.*, (SELECT json_group_array(entity_id) FROM sim_news_entities e WHERE e.news_id = n.id) AS entities FROM sim_news n';

async function newsQuery(db, meta, { discipline, league, entity, type, types, before, limit = 30 }) {
  const where = [];
  const binds = [];
  const p = (v) => { binds.push(v); return `?${binds.length}`; };
  if (discipline) where.push(`n.discipline = ${p(discipline)}`);
  if (league) where.push(`n.league_id = ${p(league)}`);
  if (type) where.push(`n.event_type = ${p(type)}`);
  if (types) where.push(`n.event_type IN (SELECT value FROM json_each(${p(JSON.stringify(types))}))`);
  if (entity) where.push(`n.id IN (SELECT news_id FROM sim_news_entities WHERE entity_id = ${p(entity)})`);
  if (before) {
    const c = await db.prepare('SELECT day_index, importance, id FROM sim_news WHERE id = ?1').bind(before).first();
    if (c) {
      const d = p(c.day_index); const i = p(c.importance); const id = p(c.id);
      where.push(`(n.day_index < ${d} OR (n.day_index = ${d} AND (n.importance < ${i} OR (n.importance = ${i} AND n.id > ${id}))))`);
    }
  }
  const sql = `${NEWS_SELECT}${where.length ? ` WHERE ${where.join(' AND ')}` : ''} ORDER BY n.day_index DESC, n.importance DESC, n.id LIMIT ${p(limit)}`;
  const { results } = await db.prepare(sql).bind(...binds).all();
  const items = (results || []).map((r) => newsDTO(r, meta));
  return { items, next: items.length === limit ? items[items.length - 1].id : null };
}

async function transferDTOs(db, meta, rows) {
  const people = await peopleByIds(db, rows.map((r) => r.person_id));
  const teams = await teamsByIds(db, rows.flatMap((r) => [r.from_team_id, r.to_team_id]));
  return rows.map((r) => transferDTO(r, meta, {
    person: liteP(people[r.person_id]), from: teamLiteFromRow(teams[r.from_team_id]), to: teamLiteFromRow(teams[r.to_team_id]),
  }));
}
async function bidDTOs(db, meta, rows) {
  const people = await peopleByIds(db, rows.map((r) => r.person_id));
  const teams = await teamsByIds(db, rows.map((r) => r.team_id));
  return rows.map((r) => bidDTO(r, meta, { person: liteP(people[r.person_id]), team: teamLiteFromRow(teams[r.team_id]) }));
}

const levelOf = (x) => (x >= 0.67 ? 'high' : x >= 0.34 ? 'mid' : 'low');

// ---------------------------------------------------------------- handlers

async function status(db, meta, now) {
  const errors = await errorCountForDay(db, meta.lastDay + 1);
  return buildStatus({ meta, now, stalled: errors >= 3 });
}

async function universe(db, request) {
  const row = await db.prepare("SELECT day_index, json FROM sim_cache WHERE key = 'universe'").first();
  if (!row) return null;
  const etag = etagOf(row.day_index);
  return notModified(request, etag) || cachedResponse(row.json, etag);
}

async function discipline(db, meta, d, url) {
  const season = url.searchParams.get('season');
  if (season === null || season === '') {
    const row = await db.prepare('SELECT json FROM sim_cache WHERE key = ?1').bind(`discipline:${d}`).first();
    if (row) return row.json;
  }
  const loaded = await loadWorld(db);
  if (!loaded) return null;
  return buildDiscipline(db, { world: loaded.world, meta, d, season: season === null || season === '' ? undefined : intParam(url, 'season', 0, 0) });
}

async function leagueHistory(db, leagueId) {
  const { results } = await db.prepare('SELECT * FROM sim_seasons WHERE league_id = ?1 ORDER BY season DESC').bind(leagueId).all();
  const people = await peopleByIds(db, results.map((r) => r.champion_person_id));
  const teams = await teamsByIds(db, results.map((r) => r.champion_team_id));
  return results.map((r) => ({
    season: r.season, label: r.label, year: r.year, status: r.status, roundsDone: r.rounds_done,
    championPerson: liteP(people[r.champion_person_id]), championTeam: teamLiteFromRow(teams[r.champion_team_id]),
    promoted: parse(r.promoted, []), relegated: parse(r.relegated, []),
  }));
}

async function personProfile(db, meta, id) {
  const row = await db.prepare('SELECT * FROM sim_people WHERE id = ?1').bind(id).first();
  if (!row) return null;
  // Full Person (traits etc.) from its state bucket; falls back to the projection row.
  const bucket = await db.prepare('SELECT json FROM sim_state WHERE key = ?1').bind(`world:people:${peopleBucket(id)}`).first();
  const full = bucket ? parse(bucket.json, {})[id] : null;
  const person = full || personFromRow(row);
  const season = Math.max(0, Math.floor((meta.lastDay - 1) / CYCLE.length) + 1);
  const traits = (full && full.traits) || {};

  const [contractRow, seasonRows, transferRows, bidRows, titleRows, news] = await Promise.all([
    db.prepare("SELECT * FROM sim_contracts WHERE person_id = ?1 AND status = 'active' ORDER BY signed_day DESC LIMIT 1").bind(id).first(),
    db.prepare('SELECT * FROM sim_person_seasons WHERE person_id = ?1 ORDER BY season, league_id').bind(id).all(),
    db.prepare('SELECT * FROM sim_transfers WHERE person_id = ?1 ORDER BY day_index DESC, id DESC LIMIT 100').bind(id).all(),
    db.prepare('SELECT * FROM sim_bids WHERE person_id = ?1 ORDER BY day_index DESC, id DESC LIMIT 100').bind(id).all(),
    db.prepare("SELECT season, league_id FROM sim_seasons WHERE champion_person_id = ?1 AND status = 'complete' ORDER BY season").bind(id).all(),
    newsQuery(db, meta, { entity: id, limit: 20 }),
  ]);
  const teams = await teamsByIds(db, [contractRow && contractRow.team_id, ...seasonRows.results.map((r) => r.team_id)]);
  return {
    person: {
      ...personDTO(person, { season }),
      skills: person.skills || {}, starts: person.starts || {}, birthYear: person.birthYear,
      traitsPublic: { ambition: levelOf(traits.ambition ?? 0.5), loyalty: levelOf(traits.loyalty ?? 0.5) },
    },
    contract: contractRow ? {
      team: teamLiteFromRow(teams[contractRow.team_id]), seat: contractRow.seat, salary: contractRow.salary,
      startSeason: contractRow.start_season, endSeason: contractRow.end_season, releaseClause: contractRow.release_clause,
    } : null,
    seasons: seasonRows.results.map((r) => {
      const L = LEAGUE_BY_ID[r.league_id];
      return {
        season: r.season, label: L ? seasonLabel(L.discipline, r.season) : String(r.season), leagueId: r.league_id,
        leagueShort: L ? L.short : r.league_id, team: teamLiteFromRow(teams[r.team_id]), starts: r.starts, wins: r.wins,
        podiums: r.podiums, points: r.points, dnfs: r.dnfs, bestFinish: r.best_finish, finalRank: r.final_rank,
        formSeries: parse(r.form_series, []), moraleSeries: parse(r.morale_series, []),
      };
    }),
    transfers: await transferDTOs(db, meta, transferRows.results),
    bids: await bidDTOs(db, meta, bidRows.results),
    news: news.items,
    titles: titleRows.results.map((r) => ({ season: r.season, leagueId: r.league_id })),
  };
}

async function teamPage(db, meta, id) {
  const row = await db.prepare('SELECT * FROM sim_teams WHERE id = ?1').bind(id).first();
  if (!row) return null;
  const team = teamDTOFromRow(row);
  const season = Math.max(0, Math.floor((meta.lastDay - 1) / CYCLE.length) + 1);
  const lineupIds = [...team.lineup.race, team.lineup.reserve, team.lineup.codriver].filter(Boolean);
  const [people, contracts, seasonRows, transferRows, news] = await Promise.all([
    peopleByIds(db, lineupIds),
    db.prepare("SELECT * FROM sim_contracts WHERE team_id = ?1 AND status = 'active' ORDER BY seat, person_id").bind(id).all(),
    db.prepare("SELECT s.league_id, s.season, s.label, s.status, s.champion_team_id, (SELECT json_extract(j.value, '$.points') FROM json_each(s.final_standings, '$.teams') j WHERE json_extract(j.value, '$.id') = ?1) AS points, (SELECT j.key + 1 FROM json_each(s.final_standings, '$.teams') j WHERE json_extract(j.value, '$.id') = ?1) AS rank FROM sim_seasons s WHERE s.final_standings IS NOT NULL AND EXISTS (SELECT 1 FROM json_each(s.final_standings, '$.teams') j WHERE json_extract(j.value, '$.id') = ?1) ORDER BY s.season DESC").bind(id).all(),
    db.prepare('SELECT * FROM sim_transfers WHERE from_team_id = ?1 OR to_team_id = ?1 ORDER BY day_index DESC, id DESC LIMIT 100').bind(id).all(),
    newsQuery(db, meta, { entity: id, limit: 20 }),
  ]);
  const dto = (pid) => (people[pid] ? personDTO(personFromRow(people[pid]), { season, discipline: team.discipline }) : null);
  return {
    team,
    lineup: { race: team.lineup.race.map(dto).filter(Boolean), reserve: dto(team.lineup.reserve), ...(team.lineup.codriver !== undefined ? { codriver: dto(team.lineup.codriver) } : {}) },
    contracts: contracts.results.map((c) => ({
      id: c.id, personId: c.person_id, seat: c.seat, salary: c.salary, startSeason: c.start_season, endSeason: c.end_season,
      releaseClause: c.release_clause, relegationRelease: !!c.relegation_release,
    })),
    seasons: seasonRows.results.map((r) => ({ season: r.season, leagueId: r.league_id, label: r.label, status: r.status, rank: r.rank, points: r.points, champion: r.champion_team_id === id })),
    transfers: await transferDTOs(db, meta, transferRows.results),
    news: news.items,
  };
}

async function transfers(db, meta, url) {
  const where = [];
  const binds = [];
  const p = (v) => { binds.push(v); return `?${binds.length}`; };
  const season = url.searchParams.get('season');
  if (season) where.push(`t.season = ${p(intParam(url, 'season', 0))}`);
  const d = url.searchParams.get('discipline');
  if (d) where.push(`(EXISTS (SELECT 1 FROM sim_teams x WHERE x.id = t.to_team_id AND x.discipline = ${p(d)}) OR EXISTS (SELECT 1 FROM sim_teams x WHERE x.id = t.from_team_id AND x.discipline = ?${binds.length}))`);
  const type = url.searchParams.get('type');
  if (type) where.push(`t.type = ${p(type)}`);
  const limit = intParam(url, 'limit', 50, 1, 200);
  const sql = `SELECT t.* FROM sim_transfers t${where.length ? ` WHERE ${where.join(' AND ')}` : ''} ORDER BY t.day_index DESC, t.id DESC LIMIT ${p(limit)}`;
  const { results } = await db.prepare(sql).bind(...binds).all();
  return { items: await transferDTOs(db, meta, results) };
}

async function market(db, meta) {
  const cd = cycleDay(meta.lastDay);
  const open = meta.lastDay >= 1 && (CYCLE.marketDays.includes(cd) || cd === CYCLE.deadlineDay);
  const { results } = await db.prepare('SELECT * FROM sim_bids WHERE saga_id IS NOT NULL AND day_index > ?1 ORDER BY saga_id, day_index, id').bind(meta.lastDay - CYCLE.length).all();
  const bids = await bidDTOs(db, meta, results);
  const sagas = new Map();
  for (const b of bids) {
    if (!sagas.has(b.sagaId)) sagas.set(b.sagaId, { sagaId: b.sagaId, person: b.person, bidders: [], status: 'open', history: [] });
    const s = sagas.get(b.sagaId);
    s.history.push(b);
    if (b.team && b.team.id && !s.bidders.some((t) => t.id === b.team.id)) s.bidders.push(b.team);
  }
  for (const s of sagas.values()) {
    if (s.history.some((b) => b.status === 'accepted')) s.status = 'moved';
    else if (s.history.filter((b) => b.status === 'rejected').length >= 3 || (!open && s.history.length)) s.status = 'stays';
  }
  const rumours = await newsQuery(db, meta, { types: ['rumour_linked', 'bid_made', 'saga_update'], limit: 20 });
  return { open, day: meta.lastDay, cycleDay: cd, sagas: [...sagas.values()], rumours: rumours.items };
}

async function people(db, url) {
  const where = [];
  const binds = [];
  const p = (v) => { binds.push(v); return `?${binds.length}`; };
  const q = (url.searchParams.get('q') || '').trim();
  if (q) where.push(`name LIKE ${p(`%${q.replace(/[%_]/g, '')}%`)}`);
  const d = url.searchParams.get('discipline');
  if (d) where.push(`primary_discipline = ${p(d)}`);
  const st = url.searchParams.get('status');
  if (st) where.push(`status = ${p(st)}`);
  const sql = `SELECT * FROM sim_people${where.length ? ` WHERE ${where.join(' AND ')}` : ''} ORDER BY market_value DESC, id LIMIT 200`;
  const { results } = await db.prepare(sql).bind(...binds).all();
  return results.map((r) => ({ ...personLite(personFromRow(r)), legacyId: r.legacy_id, value: r.market_value, seat: r.seat }));
}

async function cross(db, eventId, url) {
  const season = url.searchParams.get('season');
  const row = season
    ? await db.prepare('SELECT * FROM sim_cross_events WHERE event_id = ?1 AND season = ?2').bind(eventId, intParam(url, 'season', 0)).first()
    : await db.prepare('SELECT * FROM sim_cross_events WHERE event_id = ?1 ORDER BY season DESC LIMIT 1').bind(eventId).first();
  return row ? legacyCross(eventId, row) : null;
}

/**
 * Public routes. Returns a Response, or null when the path/method is not a public sim route.
 * @param {Request} request
 * @param {{ DB:any }} env
 * @param {URL} url
 * @param {{ json:Function, now?:number }} helpers
 */
export async function handlePublicRoute(request, env, url, helpers) {
  if (request.method !== 'GET' && request.method !== 'HEAD') return null;
  const path = url.pathname.replace(/\/+$/, '');
  const m = path.match(/^\/api\/sim\/(status|universe|discipline|league|news|person|team|transfers|market|people|cross)(?:\/([^/]+))?(?:\/(history))?$/);
  if (!m) return null;
  const { json } = helpers;
  const now = helpers.now ?? Date.now();
  const db = env.DB;
  const [, route, arg, sub] = m;
  if (sub && route !== 'league') return null;

  const meta = await readMeta(db);
  if (!meta) return json({ error: 'Simulation not seeded' }, 503);
  const etag = etagOf(meta.lastDay);
  const nm = route === 'status' || route === 'universe' ? null : notModified(request, etag);
  if (nm) return nm;
  const ok = (data) => cachedResponse(data, etag);
  const notFound = (what) => json({ error: `${what} not found` }, 404);
  const id = arg ? decodeURIComponent(arg) : null;

  switch (route) {
    case 'status': {
      if (arg) return null;
      // Status also depends on pause/stall; fold paused into the tag.
      const tag = `"sim-${meta.lastDay}${meta.paused ? '-p' : ''}"`;
      return notModified(request, tag) || cachedResponse(await status(db, meta, now), tag);
    }
    case 'universe':
      if (arg) return null;
      return (await universe(db, request)) || json({ error: 'Universe payload not built yet' }, 503);
    case 'discipline': {
      if (!DISCIPLINES.includes(id)) return notFound('Discipline');
      const b = await discipline(db, meta, id, url);
      return b ? ok(b) : notFound('Discipline bundle');
    }
    case 'league':
      if (sub !== 'history' || !LEAGUE_BY_ID[id]) return notFound('League');
      return ok(await leagueHistory(db, id));
    case 'news': {
      if (arg) return null;
      const s = url.searchParams;
      return ok(await newsQuery(db, meta, {
        discipline: s.get('discipline') || null, league: s.get('league') || null, entity: s.get('entity') || null,
        type: s.get('type') || null, before: s.get('before') || null, limit: intParam(url, 'limit', 30, 1, 100),
      }));
    }
    case 'person': {
      const p = id && await personProfile(db, meta, id);
      return p ? ok(p) : notFound('Person');
    }
    case 'team': {
      const t = id && await teamPage(db, meta, id);
      return t ? ok(t) : notFound('Team');
    }
    case 'transfers':
      if (arg) return null;
      return ok(await transfers(db, meta, url));
    case 'market':
      if (arg) return null;
      return ok(await market(db, meta));
    case 'people':
      if (arg) return null;
      return ok(await people(db, url));
    case 'cross': {
      if (!CROSS_EVENTS[id]) return notFound('Cross event');
      const c = await cross(db, id, url);
      return c ? ok(c) : notFound('Cross event edition');
    }
    default:
      return null;
  }
}
