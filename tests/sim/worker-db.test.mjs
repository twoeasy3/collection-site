// T13 acceptance: Worker layer + D1 (DESIGN.md §1.3, §2, §5, §7 row T13).
// Runs sim_schema.sql against an in-memory node:sqlite DB wrapped in a tiny fake D1
// (prepare/bind/all/run/first/batch; batch runs in a transaction). stepDay/bootstrapUniverse are local
// stubs producing the §3.3 StepOutput shape until T9 lands.

import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';

import {
  LEAGUES, ROSTER, ENDURANCE_CLASSES, CYCLE, DISCIPLINES, ROUNDS_PER_SEASON, cycleDay, seasonOfDay, roundOfCycleDay,
  roundDayIndex, phaseOfCycleDay, seasonLabel,
} from '../../src/sim/config/universe.js';
import { rngFor, gaussian } from '../../src/sim/rng.js';
import { STUB_ENGINES } from '../../src/sim/engines/_stub.js';
import {
  worldToStateRows, stateRowsToWorld, MAX_BLOB_BYTES, UNIVERSE_KEYS, DISCIPLINE_BUNDLE_KEYS, TIER_BUNDLE_KEYS,
  TEAM_DTO_KEYS, PERSON_DTO_KEYS, epochDayOfIso, DAY_MS,
} from '../../src/sim/serialize.js';
import { bulkStatements, commitStep, loadWorld, loadSnapshot, readMeta } from '../../src/simWorker/db.js';
import { runDueDays } from '../../src/simWorker/cron.js';
import { handleSimAPI } from '../../src/simWorker/index.js';

const SCHEMA = readFileSync(new URL('../../sim_schema.sql', import.meta.url), 'utf8');

// ---------------------------------------------------------------- fake D1

function plain(r) { return r ? { ...r } : r; }
class FakeStmt {
  constructor(sqlite, sql, params = []) { this.sqlite = sqlite; this.sql = sql; this.params = params; }
  bind(...params) {
    for (const p of params) if (p === undefined) throw new TypeError(`D1_TYPE_ERROR: undefined bound in ${this.sql.slice(0, 60)}`);
    return new FakeStmt(this.sqlite, this.sql, params.map((p) => (typeof p === 'boolean' ? (p ? 1 : 0) : p)));
  }
  _all() { return this.sqlite.prepare(this.sql).all(...this.params).map(plain); }
  async all() { return { results: this._all(), success: true, meta: {} }; }
  async run() {
    const info = this.sqlite.prepare(this.sql).run(...this.params);
    return { success: true, meta: { changes: Number(info.changes), last_row_id: Number(info.lastInsertRowid) } };
  }
  async first(col) {
    const r = plain(this.sqlite.prepare(this.sql).get(...this.params));
    if (!r) return null;
    return col ? r[col] : r;
  }
}
function fakeD1() {
  const sqlite = new DatabaseSync(':memory:');
  sqlite.exec(SCHEMA);
  return {
    sqlite,
    prepare: (sql) => new FakeStmt(sqlite, sql),
    async batch(stmts) {
      sqlite.exec('BEGIN');
      try {
        const out = stmts.map((s) => ({ results: s._all(), success: true, meta: {} }));
        sqlite.exec('COMMIT');
        return out;
      } catch (err) {
        sqlite.exec('ROLLBACK');
        throw err;
      }
    },
    async exec(sql) { sqlite.exec(sql); return { count: 1 }; },
  };
}
const q = (env, sql, ...args) => env.DB.sqlite.prepare(sql).all(...args).map(plain);
const count = (env, table, where = '') => env.DB.sqlite.prepare(`SELECT COUNT(*) AS n FROM ${table} ${where}`).get().n;
const ALL_TABLES = ['sim_meta', 'sim_runs', 'sim_state', 'sim_state_snapshots', 'sim_cache', 'sim_leagues', 'sim_seasons', 'sim_teams', 'sim_people', 'sim_contracts', 'sim_rounds', 'sim_results', 'sim_person_seasons', 'sim_transfers', 'sim_bids', 'sim_news', 'sim_news_entities', 'sim_events', 'sim_cross_events', 'sim_log'];
const tableCounts = (env) => Object.fromEntries(ALL_TABLES.map((t) => [t, count(env, t)]));

// ---------------------------------------------------------------- stub sim core (StepOutput shape, §3.3)

const pad = (n, w) => String(n).padStart(w, '0');

function stubCalendar(d, season) {
  return Array.from({ length: ROUNDS_PER_SEASON }, (_, i) => ({
    round: i + 1, dayIndex: roundDayIndex(season, i + 1), name: `${d} Venue ${i + 1}`, country: 'xx',
    ...(d === 'rally' ? { surface: ['Gravel', 'Tarmac', 'Snow'][i % 3], stages: 12 } : {}),
    ...(d === 'endurance' ? { hours: i === 7 ? 24 : 6 } : {}),
  }));
}

function stubBootstrap({ universeSeed }) {
  const rng = rngFor(universeSeed, 0, 'stub:bootstrap');
  const world = {
    universeSeed, engineVersion: 1, dayIndex: 0, season: 1, phase: 'offseason', people: {}, teams: {}, contracts: {},
    leagues: {}, market: { sagas: {} }, cross: {}, newsMemory: { recent: {}, entityRecent: {} },
    counters: { person: 0, team: 0, contract: 0, bid: 0, saga: 0, transfer: 0 }, tierMeans: {},
  };
  const mkPerson = (d, tier, role) => {
    const id = `p${pad(++world.counters.person, 5)}`;
    world.people[id] = {
      id, name: `First${id} Last${id}`, first: `First${id}`, last: `Last${id}`, gender: rng() < 0.3 ? 'f' : 'm', nationality: 'gb',
      birthYear: 2000 + Math.floor(rng() * 12), role, primary: d, skills: { [d]: Math.round(80 - tier * 10 + gaussian(rng, 4)) }, starts: { [d]: 0 },
      potential: 80, consistency: 60, affinity: {}, traits: { ambition: rng(), loyalty: rng(), greed: rng(), disciplineLoyalty: rng() },
      form: 0, morale: 55, recentResiduals: [], status: 'active', injury: null, teamId: null, seat: null, contractId: null,
      number: world.counters.person, note: '', seasonsUnsigned: 0, bannedLeagueThisSeason: null,
    };
    return id;
  };
  const sign = (pid, tid, seat) => {
    const id = `k${pad(++world.counters.contract, 6)}`;
    world.contracts[id] = { id, personId: pid, teamId: tid, seat, salary: 5, startSeason: 0, endSeason: 2, releaseClause: 10, relegationRelease: false, signedDay: 0 };
    Object.assign(world.people[pid], { teamId: tid, seat, contractId: id });
  };
  const output = { world, events: [], news: [], records: { rounds: [], results: [], personSeasons: [], transfers: [], bids: [], contractsEnded: [], seasons: [], cross: [] }, log: [] };
  for (const L of LEAGUES) {
    const d = L.discipline;
    const ids = [];
    for (let k = 0; k < 2; k++) {
      const id = `t${pad(++world.counters.team, 4)}`;
      ids.push(id);
      world.teams[id] = {
        id, discipline: d, leagueId: L.id, name: `${L.short} Team ${k + 1}`, short: `${L.short.slice(0, 2)}${k}`, country: 'gb',
        principal: `Boss ${id}`, colors: ['#112233', '#ddeeff'], carNumber: k + 1, carImageId: null, pace: 70 - L.tier * 8 + k,
        reliability: 85, prestige: 50, budget: 100, budgetUsed: 0, scouting: 50, lineup: { race: [], reserve: null }, titles: [],
        ...(d === 'endurance' ? { class: ENDURANCE_CLASSES[k % 2] } : {}),
      };
      const T = world.teams[id];
      for (let s = 0; s < ROSTER[d].raceSeats; s++) { const p = mkPerson(d, L.tier, 'driver'); T.lineup.race.push(p); sign(p, id, 'race'); }
      if (d === 'rally') { const c = mkPerson(d, L.tier, 'codriver'); T.lineup.codriver = c; sign(c, id, 'codriver'); }
      const r = mkPerson(d, L.tier, 'driver'); T.lineup.reserve = r; sign(r, id, 'reserve');
    }
    world.leagues[L.id] = { id: L.id, discipline: d, tier: L.tier, season: 1, calendar: stubCalendar(d, 1), roundsDone: 0, standings: { drivers: {}, teams: {} }, rounds: [] };
    // Season 0 history: two rounds + a complete season row.
    const drivers = ids.flatMap((t) => world.teams[t].lineup.race);
    for (let r = 1; r <= 2; r++) {
      output.records.rounds.push({ leagueId: L.id, season: 0, round: r, dayIndex: r - 28, venue: { round: r, name: `${d} Old ${r}`, country: 'xx', dayIndex: r - 28 }, result: { round: r, stub: true, order: drivers } });
      drivers.forEach((pid, i) => output.records.results.push({ leagueId: L.id, season: 0, round: r, session: 'race', personId: pid, teamId: world.people[pid].teamId, position: i + 1, status: 'FIN', points: 10 - i, grid: null }));
    }
    drivers.forEach((pid, i) => output.records.personSeasons.push({ personId: pid, season: 0, leagueId: L.id, teamId: world.people[pid].teamId, starts: 2, wins: i === 0 ? 2 : 0, podiums: 2, points: 2 * (10 - i), dnfs: 0, bestFinish: i + 1, finalRank: i + 1, formSeries: [[1, 0], [2, 0.5]], moraleSeries: [[1, 55], [2, 56]] }));
    output.records.seasons.push({
      leagueId: L.id, season: 0, status: 'complete', roundsDone: 2, roundsTotal: 2, championPersonId: drivers[0], championTeamId: ids[0],
      finalStandings: { drivers: drivers.map((id, i) => ({ id, points: 2 * (10 - i), wins: i === 0 ? 2 : 0 })), teams: ids.map((id, i) => ({ id, points: 30 - i, wins: 1 })) },
    });
  }
  output.records.cross.push({ eventId: 'championsLeague', season: 0, status: 'complete', qualifiers: [{ id: 'solaris-p00001', personId: 'p00001', rating: 90, nationality: 'gb' }], result: { BRACKET: { rounds: [[], [], []], champion: 'solaris-p00001' } } });
  return { world, output };
}

function entrantsFor(w, L) {
  const teams = Object.values(w.teams).filter((t) => t.leagueId === L.id).sort((a, b) => (a.id < b.id ? -1 : 1));
  const eff = (pid) => w.people[pid].skills[L.discipline] + 0.5 * w.people[pid].form;
  const out = [];
  for (const t of teams) {
    const base = { teamId: t.id, car: t.pace, reliability: t.reliability };
    if (L.discipline === 'endurance') out.push({ ...base, entrantId: t.id, class: t.class, drivers: t.lineup.race.map((p) => ({ personId: p, eff: eff(p), consistency: 60 })) });
    else if (L.discipline === 'rally') out.push({ ...base, entrantId: t.id, driver: { personId: t.lineup.race[0], eff: eff(t.lineup.race[0]), consistency: 60 }, codriver: { personId: t.lineup.codriver, eff: eff(t.lineup.codriver) } });
    else for (const p of t.lineup.race) out.push({ ...base, entrantId: p, personId: p, eff: eff(p), consistency: 60 });
  }
  return out;
}

function addRow(rows, id, pts, rank) {
  const r = (rows[id] ||= { points: 0, wins: 0, podiums: 0, starts: 0, finishes: [] });
  r.points += pts; r.starts++;
  if (rank) { while (r.finishes.length < rank) r.finishes.push(0); r.finishes[rank - 1] += 1; if (rank === 1) r.wins++; if (rank <= 3) r.podiums++; }
}

/** Deterministic stub of stepDay(world, dayIndex) → StepOutput. Never mutates its input. */
function stubStepDay(world, d) {
  const w = structuredClone(world);
  const cd = cycleDay(d);
  const season = w.season;
  w.phase = phaseOfCycleDay(cd);
  const records = { rounds: [], results: [], personSeasons: [], transfers: [], bids: [], contractsEnded: [], seasons: [], cross: [] };
  const news = []; const events = []; let seq = 0;
  w.stubSeries ||= {};
  const round = roundOfCycleDay(cd);
  if (round) {
    for (const L of LEAGUES) {
      const lg = w.leagues[L.id];
      const venue = lg.calendar[round - 1];
      const input = { leagueId: L.id, discipline: L.discipline, tier: L.tier, season, round, venue, dayIndex: d, isFinalRound: round === 16, standingsBefore: { drivers: [], teams: [] }, entrants: entrantsFor(w, L) };
      const res = STUB_ENGINES[L.discipline].simulateRound(input, rngFor(w.universeSeed, d, `race:${L.id}`));
      for (const [pid, c] of Object.entries(res.classified)) {
        const teamId = w.people[pid].teamId;
        addRow(lg.standings.drivers, pid, res.personPoints[pid] || 0, c.rank);
        const p = w.people[pid];
        p.form = Math.round((0.75 * p.form + 0.25 * (c.expectedRank - (c.rank ?? c.fieldSize))) * 1000) / 1000;
        p.starts[L.discipline] = (p.starts[L.discipline] || 0) + 1;
        records.results.push({ leagueId: L.id, season, round, session: 'race', personId: pid, teamId, position: c.rank, status: c.status, points: res.personPoints[pid] || 0, grid: null });
        const key = `${pid}|${L.id}`;
        (w.stubSeries[key] ||= []).push([round, p.form]);
        const st = lg.standings.drivers[pid];
        records.personSeasons.push({ personId: pid, season, leagueId: L.id, teamId, starts: st.starts, wins: st.wins, podiums: st.podiums, points: st.points, dnfs: 0, bestFinish: st.finishes.findIndex((x) => x > 0) + 1 || null, finalRank: null, formSeries: w.stubSeries[key], moraleSeries: w.stubSeries[key].map(([r]) => [r, p.morale]) });
      }
      const teamRank = {};
      for (const [tid, pts] of Object.entries(res.teamPoints)) { addRow(lg.standings.teams, tid, pts, null); teamRank[tid] = pts; }
      lg.rounds.push(res.compact);
      lg.roundsDone = round;
      records.rounds.push({ leagueId: L.id, season, round, dayIndex: d, venue, result: res.compact });
      const winner = res.winners.main;
      seq++;
      const nid = `n${pad(d, 6)}-${pad(seq, 3)}`;
      news.push({ id: nid, dayIndex: d, season, discipline: L.discipline, leagueId: L.id, tier: L.tier, eventType: 'race_win', tone: 'neutral', outletId: 'apex-wire', importance: 80 - L.tier * 10, headline: `${winner} wins round ${round} of ${L.short}`, body: `Para one.\n\nPara two about ${L.name}.`, entities: [winner, ...Object.keys(res.teamPoints)].filter(Boolean), templateIds: ['race_win.h.001'] });
      events.push({ id: `e${pad(d, 6)}-${pad(seq, 3)}`, day: d, type: 'race_win', leagueId: L.id, discipline: L.discipline, tier: L.tier, importance: 50, entities: [winner].filter(Boolean), data: { round } });
    }
  }
  if (cd === 2) {
    // A market move: gp-4's first team swaps its reserve for a brand-new person (contract end + signing + saga bid).
    const t = Object.values(w.teams).find((x) => x.leagueId === 'gp-4');
    const oldP = t.lineup.reserve;
    const oldC = w.contracts[w.people[oldP].contractId];
    delete w.contracts[oldC.id];
    records.contractsEnded.push({ ...oldC, status: 'terminated', endedDay: d, endReason: 'release' });
    Object.assign(w.people[oldP], { status: 'free_agent', teamId: null, seat: null, contractId: null });
    const pid = `p${pad(++w.counters.person, 5)}`;
    w.people[pid] = { ...structuredClone(w.people[oldP]), id: pid, name: `New ${pid}`, status: 'active', teamId: t.id, seat: 'reserve' };
    const kid = `k${pad(++w.counters.contract, 6)}`;
    w.contracts[kid] = { id: kid, personId: pid, teamId: t.id, seat: 'reserve', salary: 3, startSeason: season, endSeason: season + 1, releaseClause: 3, relegationRelease: true, signedDay: d };
    w.people[pid].contractId = kid;
    t.lineup.reserve = pid;
    const sid = `s${pad(++w.counters.saga, 5)}`;
    records.bids.push({ id: `b${pad(++w.counters.bid, 6)}`, dayIndex: d, season, teamId: t.id, personId: pid, seat: 'reserve', salary: 3, years: 2, fee: 0, status: 'accepted', isCounter: false, sagaId: sid });
    records.transfers.push({ id: `x${pad(++w.counters.transfer, 6)}`, dayIndex: d, season, window: 'emergency', type: 'signing', personId: pid, fromTeamId: null, toTeamId: t.id, fee: 0, salary: 3, years: 2, crossDiscipline: false, sagaId: sid });
    news.push({ id: `n${pad(d, 6)}-${pad(++seq, 3)}`, dayIndex: d, season, discipline: null, leagueId: null, tier: null, eventType: 'rumour_linked', tone: 'speculative', outletId: 'paddock-whispers', importance: 30, headline: `${pid} linked with ${t.name}`, body: 'Whispers.', entities: [pid, t.id], templateIds: ['rumour_linked.h.001'] });
  }
  if (cd === CYCLE.finaleDay) {
    for (const L of LEAGUES) {
      const lg = w.leagues[L.id];
      const drivers = Object.entries(lg.standings.drivers).sort((a, b) => b[1].points - a[1].points || (a[0] < b[0] ? -1 : 1));
      const teams = Object.entries(lg.standings.teams).sort((a, b) => b[1].points - a[1].points || (a[0] < b[0] ? -1 : 1));
      records.seasons.push({ leagueId: L.id, season, status: 'complete', roundsDone: 16, championPersonId: drivers[0][0], championTeamId: teams[0][0],
        finalStandings: { drivers: drivers.map(([id, r]) => ({ id, points: r.points, wins: r.wins })), teams: teams.map(([id, r]) => ({ id, points: r.points, wins: r.wins })) } });
    }
    records.cross.push({ eventId: 'championsLeague', season, status: 'qualified', qualifiers: [{ id: 'solaris-p00002', personId: 'p00002', rating: 88, nationality: 'gb' }] });
  }
  if (cd === CYCLE.deadlineDay) {
    w.season = season + 1;
    w.phase = 'racing';
    for (const L of LEAGUES) Object.assign(w.leagues[L.id], { season: season + 1, calendar: stubCalendar(L.discipline, season + 1), roundsDone: 0, standings: { drivers: {}, teams: {} }, rounds: [] });
    w.stubSeries = {};
  }
  w.dayIndex = d;
  return { world: w, events, news, records, log: [{ level: 'info', message: `stub day ${d}`, data: { cd } }] };
}

const deps = {
  stepDay: stubStepDay,
  bootstrapUniverse: stubBootstrap,
  templates: undefined,
  loadStaticSeed: async () => ({}),
};

// ---------------------------------------------------------------- harness

const START = '2027-01-01';
const ANCHOR = epochDayOfIso(START);
/** "now" such that universe day `day` is the target day (00:30 UTC on that day, clock_offset 0). */
const nowForDay = (day) => (ANCHOR + day - 1) * DAY_MS + 30 * 60_000;
const API_KEY = 'test-key';

function makeEnv() { return { DB: fakeD1(), API_KEY }; }
function isAuthorized(request, env) {
  if (!env.API_KEY) return false;
  return (request.headers.get('Authorization') || '').trim() === `Bearer ${env.API_KEY.trim()}`;
}
function json(data, status = 200) {
  return new Response(JSON.stringify(data), { status, headers: { 'Access-Control-Allow-Origin': '*', 'Content-Type': 'application/json' } });
}
async function call(env, method, path, { body, auth = false, now, headers = {} } = {}) {
  const url = new URL(`https://x.test${path}`);
  const h = new Headers(headers);
  if (auth) h.set('Authorization', `Bearer ${API_KEY}`);
  if (body !== undefined) h.set('Content-Type', 'application/json');
  const request = new Request(url, { method, headers: h, body: body === undefined ? undefined : JSON.stringify(body) });
  const res = await handleSimAPI(request, env, url, { json, isAuthorized, deps, now: now ?? nowForDay(0) });
  return res;
}
async function callJson(env, method, path, opts) {
  const res = await call(env, method, path, opts);
  assert.ok(res, `no response for ${path}`);
  const text = await res.text();
  return { status: res.status, headers: res.headers, data: text ? JSON.parse(text) : null };
}

async function seeded() {
  const env = makeEnv();
  const r = await callJson(env, 'POST', '/api/sim/admin/seed', { auth: true, body: { universeSeed: 42, startDate: START, confirm: 'RESET' } });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  return env;
}
async function seededAndRun3() {
  const env = await seeded();
  const a = await runDueDays(env, { now: nowForDay(3), deps });
  assert.deepEqual(a.processed, [1, 2], 'cron processes maxDays = 2 per tick');
  const b = await runDueDays(env, { now: nowForDay(3) + 3_600_000, deps });
  assert.deepEqual(b.processed, [3], 'next tick catches up the remaining day');
  return env;
}

// ---------------------------------------------------------------- tests

test('sim_schema.sql applies cleanly and creates every sim_ table', () => {
  const env = makeEnv();
  const tables = q(env, "SELECT name FROM sqlite_master WHERE type = 'table' AND name LIKE 'sim_%' ORDER BY name").map((r) => r.name);
  assert.deepEqual(tables, [...ALL_TABLES].sort());
  env.DB.sqlite.exec(SCHEMA); // idempotent (IF NOT EXISTS)
});

test('json_each bulk insert writes 1,000 rows and chunks large payloads under 800 KB', async () => {
  const env = makeEnv();
  const rows = Array.from({ length: 1000 }, (_, i) => ({
    league_id: 'gp-1', season: 1, round: 1 + (i % 16), session: i % 2 ? 'race' : 'sprint', person_id: `p${pad(i, 5)}`, team_id: 't0001',
    position: i % 20 === 19 ? null : (i % 20) + 1, status: i % 20 === 19 ? 'DNF_MECH' : 'FIN', points: i % 7 + 0.5, grid: i % 20 + 1,
  }));
  const stmts = bulkStatements(env.DB, 'results', rows);
  assert.equal(stmts.length, 1);
  await env.DB.batch(stmts);
  assert.equal(count(env, 'sim_results'), 1000);
  const r = q(env, "SELECT * FROM sim_results WHERE person_id = 'p00019' AND round = 4")[0];
  assert.deepEqual(r, { league_id: 'gp-1', season: 1, round: 4, session: 'race', person_id: 'p00019', team_id: 't0001', position: null, status: 'DNF_MECH', points: 5.5, grid: 20 });
  // ON CONFLICT DO NOTHING: re-inserting is a no-op.
  await env.DB.batch(bulkStatements(env.DB, 'results', rows));
  assert.equal(count(env, 'sim_results'), 1000);

  // ~2.4 MB of news bodies → several chunks, each bound parameter < 800 KB, all rows land; JSON columns stay JSON text.
  const news = Array.from({ length: 1000 }, (_, i) => ({ id: `n000001-${pad(i, 3)}`, day_index: 1, season: 1, discipline: null, league_id: null, tier: null, event_type: 'race_win', tone: 'neutral', outlet_id: 'apex-wire', importance: i % 100, headline: `H${i} "quoted" 'single' ünïcødé`, body: 'x'.repeat(2400), template_ids: JSON.stringify(['a', 'b']) }));
  const ns = bulkStatements(env.DB, 'news', news);
  assert.ok(ns.length >= 3, `expected chunking, got ${ns.length} statements`);
  for (const s of ns) assert.ok(Buffer.byteLength(s.params[0]) < 800_000);
  await env.DB.batch(ns);
  assert.equal(count(env, 'sim_news'), 1000);
  const n = q(env, "SELECT headline, template_ids, discipline FROM sim_news WHERE id = 'n000001-007'")[0];
  assert.deepEqual(n, { headline: 'H7 "quoted" \'single\' ünïcødé', template_ids: '["a","b"]', discipline: null });

  // Upsert mode updates non-pk columns.
  await env.DB.batch(bulkStatements(env.DB, 'personSeasons', [{ person_id: 'p1', season: 1, league_id: 'gp-1', team_id: 't1', starts: 1, wins: 0, podiums: 0, points: 2, dnfs: 0, best_finish: 9, final_rank: null, form_series: '[[1,0.5]]', morale_series: '[]' }]));
  await env.DB.batch(bulkStatements(env.DB, 'personSeasons', [{ person_id: 'p1', season: 1, league_id: 'gp-1', team_id: 't1', starts: 2, wins: 1, podiums: 1, points: 27, dnfs: 0, best_finish: 1, final_rank: null, form_series: '[[1,0.5],[2,1]]', morale_series: '[]' }]));
  assert.deepEqual(q(env, 'SELECT starts, points, form_series FROM sim_person_seasons'), [{ starts: 2, points: 27, form_series: '[[1,0.5],[2,1]]' }]);
});

test('stateRowsToWorld(worldToStateRows(w)) deep-equals w; blobs are bucketed and size-checked', () => {
  const { world } = stubBootstrap({ universeSeed: 7 });
  let w = world;
  for (let d = 1; d <= 3; d++) w = stubStepDay(w, d).world;
  w.market = { sagas: { s00001: { attempts: 2, bids: ['b1'] } }, nested: { deep: [1, { x: null }] } };
  const rows = worldToStateRows(w);
  assert.deepEqual(rows.map((r) => r.key).sort(), ['world:contracts', 'world:leagues', 'world:meta', 'world:people:0', 'world:people:1', 'world:people:2', 'world:people:3', 'world:teams']);
  assert.deepEqual(stateRowsToWorld(rows), w);
  // Deterministic serialisation (same world → identical strings).
  assert.deepEqual(worldToStateRows(structuredClone(w)), rows);
  const meta = JSON.parse(rows.find((r) => r.key === 'world:meta').json);
  for (const k of ['people', 'teams', 'contracts', 'leagues']) assert.ok(!(k in meta));
  for (const k of ['newsMemory', 'market', 'cross', 'counters', 'universeSeed', 'dayIndex']) assert.ok(k in meta);

  // Oversized leagues blob is split per discipline and still round-trips.
  const big = structuredClone(w);
  for (const id of Object.keys(big.leagues)) big.leagues[id].padding = 'y'.repeat(60_000);
  const split = worldToStateRows(big);
  assert.ok(!split.some((r) => r.key === 'world:leagues'));
  assert.deepEqual(DISCIPLINES.map((d) => split.some((r) => r.key === `world:leagues:${d}`)), [true, true, true, true, true]);
  assert.deepEqual(stateRowsToWorld(split), big);

  // A single blob over the limit throws loudly.
  const huge = structuredClone(w);
  huge.teams.t0001.padding = 'z'.repeat(MAX_BLOB_BYTES + 10);
  assert.throws(() => worldToStateRows(huge), /world:teams.*limit/);
});

test('seed, then run 3 days through the cron path', async () => {
  const env = await seeded();
  assert.deepEqual(q(env, 'SELECT day_index, trigger, season, cycle_day, phase FROM sim_runs'), [{ day_index: 0, trigger: 'seed', season: 0, cycle_day: 28, phase: 'offseason' }]);
  assert.equal(count(env, 'sim_leagues'), 20);
  assert.equal(count(env, 'sim_seasons', 'WHERE season = 0'), 20);
  assert.equal(count(env, 'sim_cache'), 6);
  const idle = await runDueDays(env, { now: nowForDay(0), deps });
  assert.equal(idle.status, 'idle');

  const a = await runDueDays(env, { now: nowForDay(3), deps });
  assert.deepEqual(a.processed, [1, 2]);
  const b = await runDueDays(env, { now: nowForDay(3) + 3_600_000, deps });
  assert.deepEqual(b.processed, [3]);
  assert.equal((await runDueDays(env, { now: nowForDay(3) + 7_200_000, deps })).status, 'idle');

  assert.deepEqual(q(env, 'SELECT day_index, trigger FROM sim_runs ORDER BY day_index').map((r) => [r.day_index, r.trigger]), [[0, 'seed'], [1, 'cron'], [2, 'cron'], [3, 'cron']]);
  assert.equal((await readMeta(env.DB)).lastDay, 3);
  assert.equal(count(env, 'sim_rounds', 'WHERE season = 1'), 60);
  assert.equal(count(env, 'sim_news', 'WHERE day_index BETWEEN 1 AND 3'), 61);
  assert.ok(count(env, 'sim_news_entities') > 60);
  assert.equal(count(env, 'sim_events'), 60);
  assert.equal(count(env, 'sim_transfers'), 1);
  assert.deepEqual(q(env, "SELECT status, end_reason FROM sim_contracts WHERE status != 'active'"), [{ status: 'terminated', end_reason: 'release' }]);
  assert.equal(count(env, 'sim_state_snapshots', 'WHERE day_index = 2'), 8);
  const loaded = await loadWorld(env.DB);
  assert.equal(loaded.world.dayIndex, 3);
  // State equals an in-memory replay of the stub (the commit wrote exactly the stepped world).
  let w = stubBootstrap({ universeSeed: 42 }).world;
  for (let d = 1; d <= 3; d++) w = stubStepDay(w, d).world;
  assert.deepEqual(loaded.world, stateRowsToWorld(worldToStateRows(w)));
  // People projection: only changed rows are rewritten after day 1.
  const updated = q(env, 'SELECT updated_day, COUNT(*) AS n FROM sim_people GROUP BY updated_day ORDER BY updated_day');
  assert.ok(updated.length >= 2, JSON.stringify(updated));
  // Pause stops the cron.
  await callJson(env, 'POST', '/api/sim/admin/pause', { auth: true, body: { paused: true }, now: nowForDay(5) });
  assert.equal((await runDueDays(env, { now: nowForDay(5), deps })).status, 'paused');
  const un = await callJson(env, 'POST', '/api/sim/admin/pause', { auth: true, body: { paused: false }, now: nowForDay(5) });
  assert.equal(un.data.clockOffset, -2, 'unpause absorbs the backlog');
  assert.equal((await runDueDays(env, { now: nowForDay(5), deps })).status, 'idle');
});

test('re-running a processed day raises a PK error and the whole batch rolls back', async () => {
  const env = await seededAndRun3();
  const before = tableCounts(env);
  const stateBefore = q(env, 'SELECT key, json FROM sim_state ORDER BY key');
  const snap = await loadSnapshot(env.DB, 2);
  const out = stubStepDay(snap.world, 3);
  // Make every append unique so a partial commit would be visible.
  out.news = out.news.map((n, i) => ({ ...n, id: `n999999-${pad(i, 3)}` }));
  out.events = out.events.map((e, i) => ({ ...e, id: `e999999-${pad(i, 3)}` }));
  out.records.rounds = out.records.rounds.map((r) => ({ ...r, season: 77 }));
  await assert.rejects(
    commitStep(env.DB, { dayIndex: 3, trigger: 'cron', world: out.world, output: out, prevRows: snap.rows, prevWorld: snap.world }),
    /UNIQUE constraint failed: sim_runs\.day_index/,
  );
  assert.deepEqual(tableCounts(env), before);
  assert.deepEqual(q(env, 'SELECT key, json FROM sim_state ORDER BY key'), stateBefore);

  // A failure late in the batch (NOT NULL violation in the news insert) also rolls back sim_runs, meta and state.
  const loaded = await loadWorld(env.DB);
  const out4 = stubStepDay(loaded.world, 4);
  out4.news[out4.news.length - 1].headline = null;
  await assert.rejects(
    commitStep(env.DB, { dayIndex: 4, trigger: 'cron', world: out4.world, output: out4, prevRows: loaded.rows, prevWorld: loaded.world }),
    /NOT NULL constraint failed: sim_news\.headline/,
  );
  assert.deepEqual(tableCounts(env), before);
  assert.equal(count(env, 'sim_runs', 'WHERE day_index = 4'), 0);
  assert.equal((await readMeta(env.DB)).lastDay, 3);
  assert.deepEqual(q(env, 'SELECT key, json FROM sim_state ORDER BY key'), stateBefore);

  // Through runDueDays, a compute error is logged and nothing is committed; 3 failures ⇒ stalled.
  const bad = { ...deps, stepDay: () => { throw new Error('boom'); } };
  for (let i = 0; i < 3; i++) assert.equal((await runDueDays(env, { now: nowForDay(4), deps: bad })).status, 'error');
  assert.equal(count(env, 'sim_runs', 'WHERE day_index = 4'), 0);
  assert.equal(count(env, 'sim_log', "WHERE level = 'error' AND day_index = 4"), 3);
  const st = await callJson(env, 'GET', '/api/sim/status', { now: nowForDay(4) });
  assert.equal(st.data.stalled, true);
});

test('a backlog of 10 days re-anchors so only one day is processed', async () => {
  const env = await seededAndRun3();
  const r = await runDueDays(env, { now: nowForDay(13), deps });
  assert.equal(r.status, 'ok');
  assert.deepEqual(r.processed, [4]);
  assert.equal(r.reanchored, 9);
  const meta = await readMeta(env.DB);
  assert.equal(meta.clockOffset, -9);
  assert.equal(meta.lastDay, 4);
  assert.equal(count(env, 'sim_log', "WHERE level = 'warn' AND message LIKE 'Backlog of 10 days%'"), 1);
  assert.equal((await runDueDays(env, { now: nowForDay(13) + 3_600_000, deps })).status, 'idle');
  const next = await runDueDays(env, { now: nowForDay(14), deps });
  assert.deepEqual(next.processed, [5]);
});

test('rollback to day 1 restores state and history; replay is deterministic', async () => {
  const env = await seededAndRun3();
  const day3State = q(env, 'SELECT key, json FROM sim_state ORDER BY key');
  const day1Snap = q(env, 'SELECT key, json FROM sim_state_snapshots WHERE day_index = 1 ORDER BY key');
  const unauth = await callJson(env, 'POST', '/api/sim/admin/rollback', { body: { toDay: 1 } });
  assert.equal(unauth.status, 401);
  const r = await callJson(env, 'POST', '/api/sim/admin/rollback', { auth: true, body: { toDay: 1 }, now: nowForDay(3) });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  assert.deepEqual(q(env, 'SELECT key, json FROM sim_state ORDER BY key'), day1Snap);
  assert.equal((await loadWorld(env.DB)).world.dayIndex, 1);
  const meta = await readMeta(env.DB);
  assert.equal(meta.lastDay, 1);
  assert.equal(meta.clockOffset, -2);
  assert.deepEqual(q(env, 'SELECT day_index FROM sim_runs ORDER BY day_index').map((x) => x.day_index), [0, 1]);
  for (const t of ['sim_rounds', 'sim_news', 'sim_events', 'sim_transfers', 'sim_bids', 'sim_state_snapshots']) assert.equal(count(env, t, 'WHERE day_index > 1'), 0, t);
  assert.equal(count(env, 'sim_results', 'WHERE season = 1 AND round > 1'), 0);
  assert.equal(count(env, 'sim_contracts', 'WHERE signed_day > 1'), 0);
  assert.equal(count(env, 'sim_contracts', "WHERE status != 'active'"), 0, 'contract ended on day 2 is active again');
  const ps = q(env, 'SELECT starts, form_series FROM sim_person_seasons WHERE season = 1');
  assert.ok(ps.length > 0);
  for (const row of ps) { assert.equal(row.starts, 1); assert.equal(JSON.parse(row.form_series).length, 1); }
  // Re-running days 2–3 reproduces the exact pre-rollback state.
  const run = await callJson(env, 'POST', '/api/sim/admin/run', { auth: true, body: { days: 2 }, now: nowForDay(3) });
  assert.deepEqual(run.data.processed, [2, 3], JSON.stringify(run.data));
  assert.deepEqual(q(env, 'SELECT key, json FROM sim_state ORDER BY key'), day3State);
  assert.equal(count(env, 'sim_person_seasons', 'WHERE season = 1 AND starts = 3') > 0, true);
});

test('universe payload and public routes match the §5.4 shapes', async () => {
  const env = await seededAndRun3();
  const now = nowForDay(3) + 3_600_000;
  const u = await callJson(env, 'GET', '/api/sim/universe', { now });
  assert.equal(u.status, 200);
  assert.equal(u.headers.get('ETag'), '"sim-3"');
  assert.equal(u.headers.get('Cache-Control'), 'public, max-age=60');
  const P = u.data;
  assert.deepEqual(Object.keys(P).sort(), [...UNIVERSE_KEYS].sort());
  assert.deepEqual(Object.keys(P.status).sort(), ['crossToday', 'cycleDay', 'dayIndex', 'engineVersion', 'nextRound', 'nextRunAt', 'paused', 'phase', 'season', 'stalled']);
  assert.deepEqual(Object.keys(P.config).sort(), ['cross', 'disciplines']);
  assert.deepEqual(Object.keys(P.disciplines), DISCIPLINES);
  assert.deepEqual(Object.keys(P.cross).sort(), ['championsLeague', 'worldCup']);
  for (const d of DISCIPLINES) {
    const B = P.disciplines[d];
    assert.deepEqual(Object.keys(B).sort(), [...DISCIPLINE_BUNDLE_KEYS].sort(), d);
    assert.equal(B.displaySeason, 1);
    assert.equal(B.seasonLabel, seasonLabel(d, 1));
    assert.equal(B.roundsDone, 3);
    assert.equal(B.roundsTotal, 16);
    assert.equal(B.isLive, true);
    assert.equal(B.calendar.length, 16);
    assert.deepEqual(B.calendar.slice(0, 5).map((c) => c.status), ['done', 'done', 'done', 'next', 'upcoming']);
    assert.equal(B.calendar[0].isoDate, '2027-01-01');
    assert.equal(B.calendar[0].date, 'Jan 1');
    assert.deepEqual(Object.keys(B.tiers), ['tier1', 'tier2', 'tier3', 'tier4']);
    for (const [k, T] of Object.entries(B.tiers)) {
      const keys = [...TIER_BUNDLE_KEYS, ...(d === 'rally' ? ['codrivers'] : [])].sort();
      assert.deepEqual(Object.keys(T).sort(), keys, `${d} ${k}`);
      assert.equal(T.rounds.length, 3);
      assert.equal(T.teams.length, 2);
      for (const t of T.teams) for (const key of TEAM_DTO_KEYS) assert.ok(key in t, `TeamDTO.${key}`);
      assert.ok(T.drivers.length >= 2);
      for (const p of [...T.drivers, ...T.reserves]) {
        for (const key of PERSON_DTO_KEYS) assert.ok(key in p, `PersonDTO.${key}`);
        assert.ok(T.teams.some((t) => t.id === p.teamId), 'teamId resolves within the tier');
      }
      assert.ok(T.reserves.length >= 1);
      assert.ok(T.standings.drivers.length >= 2 && 'points' in T.standings.drivers[0] && 'wins' in T.standings.drivers[0]);
      for (let i = 1; i < T.standings.drivers.length; i++) assert.ok(T.standings.drivers[i - 1].points >= T.standings.drivers[i].points);
      if (d === 'endurance') assert.deepEqual(Object.keys(T.standings.classes), ['Prototype', 'GT']);
      if (d === 'rally') assert.equal(T.codrivers.length, 2);
    }
  }
  assert.equal(P.cross.championsLeague.season, 0);
  assert.equal(P.cross.championsLeague.label, 'Edition IV · 2031');
  assert.equal(P.cross.worldCup.status, 'none');

  // 304 on matching ETag.
  const nm = await call(env, 'GET', '/api/sim/universe', { now, headers: { 'If-None-Match': '"sim-3"' } });
  assert.equal(nm.status, 304);
  const nm2 = await call(env, 'GET', '/api/sim/news', { now, headers: { 'If-None-Match': '"sim-3"' } });
  assert.equal(nm2.status, 304);

  const st = await callJson(env, 'GET', '/api/sim/status', { now });
  assert.equal(st.data.dayIndex, 3);
  assert.equal(st.data.phase, 'racing');
  assert.deepEqual(st.data.nextRound, { round: 4, season: 1, dayIndex: 4, isoDate: '2027-01-04' });
  assert.equal(st.data.nextRunAt, '2027-01-04T00:07:00.000Z');

  // News paging.
  const n1 = await callJson(env, 'GET', '/api/sim/news?limit=25', { now });
  assert.equal(n1.data.items.length, 25);
  assert.equal(n1.data.items[0].dayIndex, 3);
  assert.deepEqual(Object.keys(n1.data.items[0]).sort(), ['body', 'dayIndex', 'discipline', 'entities', 'eventType', 'headline', 'id', 'importance', 'isoDate', 'leagueId', 'outlet', 'tier', 'tone'].sort());
  assert.equal(n1.data.items[0].outlet.name, 'The Apex Wire');
  const seen = new Set(n1.data.items.map((x) => x.id));
  let cursor = n1.data.next; let pages = 1;
  while (cursor) {
    const p = await callJson(env, 'GET', `/api/sim/news?limit=25&before=${cursor}`, { now });
    for (const it of p.data.items) { assert.ok(!seen.has(it.id), 'no duplicates across pages'); seen.add(it.id); }
    cursor = p.data.next; pages++;
  }
  assert.equal(seen.size, 61);
  assert.ok(pages >= 3);
  const gpNews = await callJson(env, 'GET', '/api/sim/news?discipline=gp&limit=100', { now });
  assert.equal(gpNews.data.items.length, 12);
  const someone = n1.data.items[0].entities[0];
  const byEntity = await callJson(env, 'GET', `/api/sim/news?entity=${someone}`, { now });
  assert.ok(byEntity.data.items.every((x) => x.entities.includes(someone)));

  // Person profile, team page, transfers, market, people, league history, cross, discipline past season.
  const prof = await callJson(env, 'GET', `/api/sim/person/${someone}`, { now });
  assert.equal(prof.status, 200);
  assert.deepEqual(Object.keys(prof.data).sort(), ['bids', 'contract', 'news', 'person', 'seasons', 'titles', 'transfers']);
  for (const key of [...PERSON_DTO_KEYS, 'skills', 'starts', 'birthYear', 'traitsPublic']) assert.ok(key in prof.data.person, key);
  assert.ok(prof.data.contract && prof.data.contract.team);
  assert.ok(prof.data.seasons.length >= 1);
  assert.equal((await callJson(env, 'GET', '/api/sim/person/nobody', { now })).status, 404);

  const team = await callJson(env, 'GET', '/api/sim/team/t0001', { now });
  assert.deepEqual(Object.keys(team.data).sort(), ['contracts', 'lineup', 'news', 'seasons', 'team', 'transfers']);
  assert.equal(team.data.lineup.race.length, 2);
  assert.ok(team.data.seasons.some((s) => s.season === 0 && s.rank === 1 && s.champion));

  const tr = await callJson(env, 'GET', '/api/sim/transfers?discipline=gp', { now });
  assert.equal(tr.data.items.length, 1);
  const T0 = tr.data.items[0];
  assert.deepEqual(Object.keys(T0).sort(), ['crossDiscipline', 'dayIndex', 'fee', 'from', 'id', 'isoDate', 'person', 'saga' + 'Id', 'salary', 'season', 'to', 'type', 'window', 'years'].sort());
  assert.equal(T0.to.id, Object.values((await loadWorld(env.DB)).world.teams).find((t) => t.leagueId === 'gp-4').id);
  assert.equal((await callJson(env, 'GET', '/api/sim/transfers?discipline=rally', { now })).data.items.length, 0);

  const mk = await callJson(env, 'GET', '/api/sim/market', { now });
  assert.equal(mk.data.open, false);
  assert.equal(mk.data.sagas.length, 1);
  assert.equal(mk.data.sagas[0].status, 'moved');
  assert.equal(mk.data.rumours.length, 1);

  const ppl = await callJson(env, 'GET', '/api/sim/people?discipline=drift&status=active', { now });
  assert.ok(ppl.data.length > 0 && ppl.data.length <= 200 && ppl.data.every((p) => p.primary === 'drift'));

  const hist = await callJson(env, 'GET', '/api/sim/league/gp-1/history', { now });
  assert.deepEqual(hist.data.map((h) => [h.season, h.status]), [[1, 'live'], [0, 'complete']]);
  assert.ok(hist.data[1].championPerson && hist.data[1].championTeam);
  assert.equal((await callJson(env, 'GET', '/api/sim/league/zz-9/history', { now })).status, 404);

  const cl = await callJson(env, 'GET', '/api/sim/cross/championsLeague', { now });
  assert.deepEqual(['BRACKET', 'QUALIFIERS', 'SEEDED'].every((k) => k in cl.data), true);
  assert.equal(cl.data.BRACKET.champion, 'solaris-p00001');
  assert.equal((await callJson(env, 'GET', '/api/sim/cross/worldCup', { now })).status, 404);

  const past = await callJson(env, 'GET', '/api/sim/discipline/gp?season=0', { now });
  assert.equal(past.data.displaySeason, 0);
  assert.equal(past.data.tiers.tier1.rounds.length, 2);
  assert.equal(past.data.calendar.length, 2);
  const cur = await callJson(env, 'GET', '/api/sim/discipline/gp', { now });
  assert.deepEqual(cur.data, P.disciplines.gp);

  assert.equal((await callJson(env, 'GET', '/api/sim/nope', { now })).status, 404);
  assert.equal(await call(env, 'GET', '/api/makes', { now }), null, 'non-sim paths fall through');
  // Admin read routes require auth.
  assert.equal((await callJson(env, 'GET', '/api/sim/admin/log')).status, 401);
  const logs = await callJson(env, 'GET', '/api/sim/admin/log?limit=3', { auth: true });
  assert.equal(logs.data.length, 3);
  assert.equal(logs.data[0].message, 'stub day 3', 'newest first');
  const keys = await callJson(env, 'GET', '/api/sim/admin/state', { auth: true });
  assert.equal(keys.data.length, 8);
  const blob = await callJson(env, 'GET', '/api/sim/admin/state?key=world:meta', { auth: true });
  assert.equal(blob.data.value.dayIndex, 3);
});

test('display-season rule across rollover and a whole season via admin/run; dry-run writes nothing', async () => {
  const env = await seeded();
  // Day-0 payload shows season 0 from history (bootstrap guarantees every league has one).
  let u = JSON.parse(q(env, "SELECT json FROM sim_cache WHERE key = 'universe'")[0].json);
  assert.equal(u.disciplines.gp.displaySeason, 0);
  assert.equal(u.disciplines.gp.tiers.tier1.rounds.length, 2);
  assert.equal(u.disciplines.gp.tiers.tier1.standings.drivers.length, 4);
  assert.equal(u.disciplines.rally.tiers.tier2.drivers.length, 2);
  assert.equal(u.disciplines.rally.tiers.tier2.codrivers.length, 2, 'codrivers from the season snapshot lineups');

  const before = tableCounts(env);
  const dry = await callJson(env, 'POST', '/api/sim/admin/dry-run', { auth: true, body: { days: 3 } });
  assert.equal(dry.status, 200);
  assert.equal(dry.data.summaries.length, 3);
  assert.equal(dry.data.news.length, 61);
  assert.deepEqual(tableCounts(env), before);
  assert.equal((await callJson(env, 'POST', '/api/sim/admin/dry-run', { auth: true, body: { days: 29 } })).status, 400);
  assert.equal((await callJson(env, 'POST', '/api/sim/admin/run', { auth: true, body: { days: 8 } })).status, 400);

  let day = 0;
  while (day < 28) {
    const n = Math.min(7, 28 - day);
    const r = await callJson(env, 'POST', '/api/sim/admin/run', { auth: true, body: { days: n }, now: nowForDay(1) });
    assert.equal(r.status, 200, JSON.stringify(r.data));
    day += n;
    assert.equal(r.data.processed.at(-1), day);
  }
  assert.equal(count(env, 'sim_rounds', 'WHERE season = 1'), 320);
  assert.equal(count(env, 'sim_seasons', "WHERE season = 1 AND status = 'complete'"), 20);
  assert.equal(count(env, 'sim_seasons', "WHERE season = 2 AND status = 'scheduled'"), 20);
  assert.equal(count(env, 'sim_state_snapshots', 'WHERE day_index < 14'), 0, 'snapshots pruned to 14 days');
  // Day 28 (after rollover): roundsDone = 0 ⇒ the UI shows the completed season 1 from history.
  u = JSON.parse(q(env, "SELECT json FROM sim_cache WHERE key = 'universe'")[0].json);
  for (const d of DISCIPLINES) {
    const B = u.disciplines[d];
    assert.equal(B.displaySeason, 1, d);
    assert.equal(B.isLive, false);
    assert.equal(B.roundsDone, 16);
    assert.equal(B.calendar.length, 16);
    assert.ok(B.calendar.every((c) => c.status === 'done'));
    for (const T of Object.values(B.tiers)) {
      assert.equal(T.rounds.length, 16);
      assert.ok(T.standings.drivers.length >= 2);
      assert.ok(T.drivers.every((p) => T.teams.some((t) => t.id === p.teamId)));
    }
  }
  assert.equal(u.status.phase, 'offseason');
  assert.equal(u.cross.championsLeague.season, 1);
  const r = await callJson(env, 'POST', '/api/sim/admin/run', { auth: true, body: { days: 1 }, now: nowForDay(1) });
  assert.deepEqual(r.data.processed, [29]);
  u = JSON.parse(q(env, "SELECT json FROM sim_cache WHERE key = 'universe'")[0].json);
  assert.equal(u.disciplines.gp.displaySeason, 2);
  assert.equal(u.disciplines.gp.roundsDone, 1);
  assert.equal(u.disciplines.gp.tiers.tier1.rounds.length, 1);
  assert.equal(u.status.season, seasonOfDay(29));
});

test('routes and cron are safe before the schema or seed exist', async () => {
  const env = { DB: { prepare: () => ({ all: async () => { throw new Error('D1_ERROR: no such table: sim_meta'); }, bind() { return this; }, first: async () => { throw new Error('no such table: sim_meta'); } }), batch: async () => [] }, API_KEY };
  assert.equal((await runDueDays(env, { deps })).status, 'unseeded');
  const r = await callJson(env, 'GET', '/api/sim/status');
  assert.equal(r.status, 503);
  const fresh = makeEnv();
  assert.equal((await runDueDays(fresh, { deps })).status, 'unseeded');
  assert.equal((await callJson(fresh, 'GET', '/api/sim/universe')).status, 503);
  const bad = await callJson(fresh, 'POST', '/api/sim/admin/seed', { auth: true, body: { universeSeed: 1, startDate: START } });
  assert.equal(bad.status, 400);
});
