// T9 acceptance (DESIGN.md §7): bootstrap + 3 full seasons with every invariant checked day by day, determinism,
// news coverage / quote suitability, and the 20-season balance run via scripts/sim/simulate.mjs.
//
// Run: node --no-warnings --import ./tests/sim/register.mjs --test tests/sim/integration.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';

import { bootstrapUniverse, stepDay } from '../../src/sim/step.js';
import { ENGINES } from '../../src/sim/engines/index.js';
import { TEMPLATES } from '../../src/sim/news/templates/_index.generated.js';
import { generateNews, quoteSuits } from '../../src/sim/news/engine.js';
import { DISCIPLINES, LEAGUES, ROSTER, PROMOTION, CYCLE, ENDURANCE_CLASSES, cycleDay, parseLeagueId } from '../../src/sim/config/universe.js';
import { rngFor } from '../../src/sim/rng.js';
import { simulate, loadStaticSeed, worldHash } from '../../scripts/sim/simulate.mjs';

const STATIC_SEED = loadStaticSeed();
const DAYS = 3 * CYCLE.length;   // 84
const EPS = 1e-6;

const personsOfEntrant = (e) => (e.personId ? [e.personId]
  : e.drivers ? e.drivers.map((x) => x.personId)
    : [e.driver && e.driver.personId, e.codriver && e.codriver.personId].filter(Boolean));
const sum = (o) => Object.values(o || {}).reduce((a, b) => a + b, 0);

/** Engines wrapped to capture every RoundInput / RoundResult (sums taken immediately). */
function capturingEngines(sink) {
  const out = {};
  for (const d of DISCIPLINES) {
    const eng = ENGINES[d];
    out[d] = {
      ...eng,
      simulateRound(input, rng) {
        const r = eng.simulateRound(input, rng);
        sink.push({
          leagueId: input.leagueId, season: input.season, round: input.round, discipline: d,
          entrants: input.entrants.map((e) => ({ teamId: e.teamId, cls: e.class, persons: personsOfEntrant(e) })),
          personPoints: { ...r.personPoints }, teamPoints: { ...r.teamPoints },
        });
        return r;
      },
    };
  }
  return out;
}

function runDays(seed, days, { inPlace = false, capture = null, onDay = null } = {}) {
  const { world: w0 } = bootstrapUniverse({ universeSeed: seed, staticSeed: STATIC_SEED, templates: TEMPLATES });
  let world = w0;
  const engines = capture ? capturingEngines(capture) : undefined;
  for (let d = 1; d <= days; d++) {
    const before = onDay ? structuredClone(world) : null;
    const out = stepDay(world, d, { templates: TEMPLATES, engines, inPlace });
    if (onDay) onDay(out, d, before);
    world = out.world;
  }
  return world;
}

// ------------------------------------------------------------------ the 84-day run, checked as it goes

const rounds = [];
const failures = [];
const news = [];
const stats = { raceDays: 0, roundsChecked: 0, prChecks: 0, standingsChecks: 0 };
const fail = (msg) => { if (failures.length < 40) failures.push(msg); };

const accum = {};   // `${lid}|${season}` → { drivers, teams, codrivers }
const teamOfInSeason = {};   // `${lid}|${season}|${pid}` → teamId
let consumed = 0;

function checkRounds() {
  for (; consumed < rounds.length; consumed++) {
    const r = rounds[consumed];
    stats.roundsChecked++;
    const sp = sum(r.personPoints);
    const st = sum(r.teamPoints);
    const R = ROSTER[r.discipline];
    if (r.discipline === 'rally') {
      if (Math.abs(sp - 2 * st) > EPS) fail(`${r.leagueId} s${r.season} r${r.round}: rally personPoints ${sp} != 2 x teamPoints ${st}`);
    } else if (r.discipline === 'endurance') {
      let expect = 0;
      for (const e of r.entrants) {
        expect += (r.teamPoints[e.teamId] || 0) * e.persons.length;
        for (const pid of e.persons) if (Math.abs((r.personPoints[pid] || 0) - (r.teamPoints[e.teamId] || 0)) > EPS) fail(`${r.leagueId} r${r.round}: crew member ${pid} points != car points`);
      }
      if (Math.abs(sp - expect) > EPS) fail(`${r.leagueId} s${r.season} r${r.round}: endurance personPoints ${sp} != crew x car points ${expect}`);
    } else if (Math.abs(sp - st) > EPS) fail(`${r.leagueId} s${r.season} r${r.round}: personPoints ${sp} != teamPoints ${st}`);

    // roster sizes on the grid
    const teamsInRound = new Set();
    for (const e of r.entrants) {
      teamsInRound.add(e.teamId);
      const want = r.discipline === 'rally' ? 2 : r.discipline === 'endurance' ? R.raceSeats : 1;
      if (e.persons.length !== want) fail(`${r.leagueId} r${r.round}: entrant of ${e.teamId} has ${e.persons.length} persons (want ${want})`);
    }
    const perTeam = r.discipline === 'gp' || r.discipline === 'touring' || r.discipline === 'drift' ? R.raceSeats : 1;
    if (r.entrants.length !== R.teams * perTeam) fail(`${r.leagueId} r${r.round}: ${r.entrants.length} entrants (want ${R.teams * perTeam})`);
    if (teamsInRound.size !== R.teams) fail(`${r.leagueId} r${r.round}: ${teamsInRound.size} teams entered`);

    // nobody changes team within a league-season
    const k = `${r.leagueId}|${r.season}`;
    const A = accum[k] || (accum[k] = { drivers: {}, teams: {}, codrivers: {} });
    for (const e of r.entrants) {
      e.persons.forEach((pid, i) => {
        const key = `${k}|${pid}`;
        if (teamOfInSeason[key] && teamOfInSeason[key] !== e.teamId) fail(`${pid} raced for ${teamOfInSeason[key]} and ${e.teamId} in ${k}`);
        teamOfInSeason[key] = e.teamId;
        const bucket = r.discipline === 'rally' && i === 1 ? A.codrivers : A.drivers;
        bucket[pid] = (bucket[pid] || 0) + (r.personPoints[pid] || 0);
      });
    }
    for (const [tid, v] of Object.entries(r.teamPoints)) A.teams[tid] = (A.teams[tid] || 0) + v;
  }
}

function checkStandings(world) {
  for (const L of LEAGUES) {
    const league = world.leagues[L.id];
    const A = accum[`${L.id}|${league.season}`] || { drivers: {}, teams: {}, codrivers: {} };
    for (const part of ['drivers', 'teams', 'codrivers']) {
      const rows = (league.standings && league.standings[part]) || {};
      const ids = new Set([...Object.keys(rows), ...Object.keys(A[part])]);
      for (const id of ids) {
        const got = rows[id] ? rows[id].points : 0;
        const want = A[part][id] || 0;
        if (Math.abs(got - want) > EPS) fail(`${L.id} s${league.season} ${part}.${id}: standings ${got} != sum of rounds ${want}`);
      }
    }
    stats.standingsChecks++;
  }
}

function checkRosters(world, day) {
  const seen = {};
  for (const L of LEAGUES) {
    const R = ROSTER[L.discipline];
    const teams = Object.values(world.teams).filter((t) => t.leagueId === L.id);
    if (teams.length !== R.teams) fail(`day ${day} ${L.id}: ${teams.length} teams (want ${R.teams})`);
    if (R.classes) for (const cls of ENDURANCE_CLASSES) {
      const n = teams.filter((t) => t.class === cls).length;
      if (n !== R.classes[cls]) fail(`day ${day} ${L.id}: ${n} ${cls} teams`);
    }
    for (const t of teams) {
      const lu = t.lineup || {};
      if ((lu.race || []).length !== R.raceSeats) fail(`day ${day} ${t.id}: ${(lu.race || []).length} race seats (want ${R.raceSeats})`);
      if (R.codriverSeats && !lu.codriver) fail(`day ${day} ${t.id}: no co-driver`);
      for (const pid of [...(lu.race || []), lu.reserve, lu.codriver].filter(Boolean)) {
        if (seen[pid]) fail(`day ${day}: ${pid} on ${seen[pid]} and ${t.id}`);
        seen[pid] = t.id;
        const p = world.people[pid];
        if (!p) fail(`day ${day}: ${t.id} lists unknown ${pid}`);
        else if (p.teamId !== t.id) fail(`day ${day}: ${pid} in ${t.id} lineup but teamId ${p.teamId}`);
      }
    }
  }
  // contracts: one per person, consistent with person.teamId
  const contractOf = {};
  for (const c of Object.values(world.contracts)) {
    if (contractOf[c.personId]) fail(`day ${day}: ${c.personId} holds two contracts`);
    contractOf[c.personId] = c;
    const p = world.people[c.personId];
    if (p && p.teamId !== c.teamId) fail(`day ${day}: contract ${c.id} team ${c.teamId} but person on ${p.teamId}`);
  }
}

function checkPromotion(before, after) {
  for (const d of DISCIPLINES) {
    const moves = {};
    for (const id of Object.keys(before.teams)) {
      const a = before.teams[id];
      const b = after.teams[id];
      if (!b || a.discipline !== d || a.leagueId === b.leagueId) continue;
      const from = parseLeagueId(a.leagueId).tier;
      const to = parseLeagueId(b.leagueId).tier;
      if (Math.abs(from - to) !== 1) fail(`${id} moved ${from} -> ${to}`);
      const key = `${Math.min(from, to)}-${from < to ? 'down' : 'up'}`;
      (moves[key] ||= []).push(b);
    }
    const want = PROMOTION[d].count ?? PROMOTION[d].countPerClass * ENDURANCE_CLASSES.length;
    for (const pair of [1, 2, 3]) for (const dir of ['down', 'up']) {
      const list = moves[`${pair}-${dir}`] || [];
      if (list.length !== want) fail(`${d} tiers ${pair}/${pair + 1} ${dir}: ${list.length} moves (want ${want})`);
      if (PROMOTION[d].countPerClass) for (const cls of ENDURANCE_CLASSES) {
        const n = list.filter((t) => t.class === cls).length;
        if (n !== PROMOTION[d].countPerClass) fail(`${d} ${pair}/${pair + 1} ${dir} ${cls}: ${n}`);
      }
    }
    stats.prChecks++;
  }
}

const t0 = Date.now();
const worldA = runDays(1, DAYS, {
  capture: rounds,
  onDay: (out, d, before) => {
    news.push(...out.news.map((n) => ({ ...n, day: d })));
    const cd = cycleDay(d);
    if (CYCLE.roundDays.includes(cd)) {
      stats.raceDays++;
      checkRounds();
      checkStandings(out.world);
      checkRosters(out.world, d);
    }
    if (cd === CYCLE.deadlineDay) checkPromotion(before, out.world);
  },
});
const runMs = Date.now() - t0;

test('bootstrap + 3 seasons (84 days): points, standings, rosters, transfers and P/R invariants', (t) => {
  t.diagnostic(`84 days in ${runMs} ms; ${stats.raceDays} race days, ${stats.roundsChecked} rounds, ${stats.prChecks} P/R checks`);
  assert.equal(worldA.dayIndex, DAYS);
  assert.equal(worldA.season, 4);
  assert.equal(stats.raceDays, 48);
  assert.equal(stats.roundsChecked, 48 * LEAGUES.length);
  assert.equal(stats.prChecks, 3 * DISCIPLINES.length);
  assert.deepEqual(failures, []);
});

test('determinism: same seed gives the same world hash (clone and in-place paths); seeds 1 and 2 differ', () => {
  const again = runDays(1, DAYS, { inPlace: true });
  assert.equal(worldHash(again), worldHash(worldA));
  const other = runDays(2, DAYS, { inPlace: true });
  assert.notEqual(worldHash(other), worldHash(worldA));
});

test('news coverage: >= 90% of news items over 2 seasons render from real templates (per type reported)', (t) => {
  const byType = {};
  let real = 0;
  let total = 0;
  for (const n of news.filter((x) => x.day <= 2 * CYCLE.length)) {
    const fb = n.templateIds.some((id) => id.startsWith('_fallback')) || !n.templateIds.length;
    const row = byType[n.eventType] || (byType[n.eventType] = { real: 0, fallback: 0 });
    if (fb) row.fallback++; else { row.real++; real++; }
    total++;
  }
  const lines = Object.entries(byType).sort().map(([k, v]) => `${k} ${v.real}/${v.real + v.fallback}`);
  t.diagnostic(`news items ${total}, real ${real} (${((100 * real) / total).toFixed(1)}%)`);
  t.diagnostic(lines.join(' · '));
  assert.ok(total > 1000);
  assert.ok(real / total >= 0.9, `real-template share ${real}/${total}`);
});

test('news quality: every quote used suits its story (no contract talk under race stories)', () => {
  const quoteById = {};
  for (const f of Object.values(TEMPLATES.quotes)) for (const q of f.quotes || []) quoteById[q.id] = q;
  let quotes = 0;
  for (const n of news) {
    for (const id of n.templateIds) {
      const q = quoteById[id];
      if (!q) continue;
      quotes++;
      assert.ok(quoteSuits(q, n.eventType), `${id} ("${q.t}") on ${n.eventType}`);
    }
  }
  assert.ok(quotes > 100);

  // Targeted: a tier-1 team one-two whose slots happen to carry contract data never quotes contract talk.
  assert.equal(quoteSuits({ t: 'Signing on for another chapter here was an easy decision.' }, 'team_one_two'), false);
  assert.equal(quoteSuits({ t: 'Signing on for another chapter here was an easy decision.' }, 'renewal'), true);
  assert.equal(quoteSuits({ t: 'Our medical team responded quickly' }, 'race_win'), false);
  assert.equal(quoteSuits({ t: 'Our medical team responded quickly' }, 'dnf_crash'), true);
  const world = { season: 1, dayIndex: 5, universeSeed: 1, people: {}, teams: {} };
  const events = [];
  for (let i = 0; i < 120; i++) {
    events.push({
      id: `e000005-${String(i).padStart(3, '0')}`, day: 5, type: 'team_one_two', leagueId: 'gp-1', discipline: 'gp', tier: 1, importance: 90,
      entities: [`p${i}`, `t${i}`],
      data: {
        driver: { id: `p${i}`, name: `Driver ${i}`, first: 'Driver', last: `${i}`, gender: 'm' },
        teammate: { id: `q${i}`, name: `Mate ${i}`, first: 'Mate', last: `${i}`, gender: 'f' },
        team: { id: `t${i}`, name: `Team ${i}`, short: `T${i}`, principal: `Boss ${i}` },
        venue: { name: 'Bahrain Grand Prix', short: 'Bahrain' }, round: 3, years: 3, salary: '1.2m Cr',
      },
    });
  }
  const { items } = generateNews(events, world, rngFor(1, 5, 'news'), TEMPLATES, { dayIndex: 5, season: 1 });
  let quoted = 0;
  for (const n of items) for (const id of n.templateIds) if (quoteById[id]) {
    quoted++;
    assert.ok(quoteSuits(quoteById[id], 'team_one_two'), `${id} on team_one_two`);
  }
  assert.ok(quoted > 0, 'some team one-two stories carry a quote');
});

test('20 seasons via simulate.mjs: champions spread, population, FA pool, state size, step time', { timeout: 60_000 }, (t) => {
  const { report } = simulate({ seed: 1, seasons: 20 });
  t.diagnostic(`mean step ${report.stepMs.mean.toFixed(1)} ms (max ${report.stepMs.max.toFixed(0)}), FA ${report.freeAgents.min}-${report.freeAgents.max}, `
    + `state ${report.state.maxTotal} B (max blob ${report.state.maxBlobKey} ${report.state.maxBlob} B), news real ${(report.news.realShare * 100).toFixed(1)}%`);
  t.diagnostic(Object.entries(report.tier1).map(([k, v]) => `${k}: ${v.distinctDriverChampions} champions, top team ${(v.maxTeamTitleShare * 100).toFixed(0)}%`).join(' · '));
  for (const [lid, r] of Object.entries(report.tier1)) {
    assert.equal(r.seasons, 20, lid);
    assert.ok(r.distinctDriverChampions >= 3, `${lid}: ${r.distinctDriverChampions} distinct champions`);
    assert.ok(r.maxTeamTitleShare <= 0.6, `${lid}: one team has ${r.maxTeamTitleShare * 100}% of titles`);
  }
  for (const d of DISCIPLINES) {
    const seed = report.population.seed[d];
    assert.ok(report.population.min[d] >= 0.85 * seed && report.population.max[d] <= 1.15 * seed,
      `${d} active population ${report.population.min[d]}-${report.population.max[d]} vs seed ${seed}`);
  }
  assert.ok(report.freeAgents.min >= 20 && report.freeAgents.max <= 250, `FA pool ${report.freeAgents.min}-${report.freeAgents.max}`);
  assert.ok(report.state.maxTotal < 2.5e6, `state ${report.state.maxTotal} B`);
  assert.ok(report.state.maxBlob < 900_000, `blob ${report.state.maxBlobKey} ${report.state.maxBlob} B`);
  assert.ok(report.stepMs.mean < 150, `mean step ${report.stepMs.mean} ms`);
  assert.ok((report.events.drift_perfect_run || 0) > 0, 'drift_perfect_run fires occasionally');
  assert.ok(report.news.realShare >= 0.9);
});

