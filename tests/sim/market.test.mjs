// T8 acceptance tests: universe-wide transfer market (DESIGN.md §3.11, §7 row T8).
//
// Runs on a synthetic 20-league world built here. The market depends on T6 (model/rating.js,
// model/morale.js) and T7 (people/generate.js). When those files have not landed yet, a resolve
// hook installed below serves spec-faithful fakes (§3.5 / §3.6 formulas) from data: URLs; once the
// real modules exist they are used unchanged.
import test from 'node:test';
import assert from 'node:assert/strict';
import { register } from 'node:module';
import { existsSync } from 'node:fs';

const SIM_ROOT = new URL('../../src/sim/', import.meta.url);
const CONFIG_URL = new URL('config/universe.js', SIM_ROOT).href;

const FAKES = {
  'model/rating.js': `
    import { BASE_YEAR } from ${JSON.stringify(CONFIG_URL)};
    export const SIM = { 'gp|endurance': 0.85, 'gp|touring': 0.75, 'gp|rally': 0.45, 'gp|drift': 0.40,
      'endurance|touring': 0.80, 'endurance|rally': 0.50, 'endurance|drift': 0.45,
      'rally|touring': 0.55, 'rally|drift': 0.65, 'touring|drift': 0.60 };
    export const RATING = { FORM_W: 0.5, MORALE_W: 0.06, ADAPT_MAX: 6, ADAPT_TAU: 8, LEARN_RATE: 0.04, CROSS_START_GAP: 30, CROSS_CEIL_GAP: 15 };
    export function similarity(a, b) { return a === b ? 1 : (SIM[a + '|' + b] ?? SIM[b + '|' + a] ?? 0); }
    export function adaptationPenalty(p, d) { return d === p.primary ? 0 : RATING.ADAPT_MAX * Math.exp(-((p.starts && p.starts[d]) || 0) / RATING.ADAPT_TAU); }
    export function effectiveSkill(p, d) { return p.skills[d] - adaptationPenalty(p, d) + RATING.FORM_W * p.form + RATING.MORALE_W * (p.morale - 50); }
    export function projectedSkill(p, d) { return p.skills[d] - 0.5 * adaptationPenalty(p, d); }
    export function crossSkillInitial(s, d, primary) { return s - RATING.CROSS_START_GAP * (1 - similarity(d, primary)); }
    export function crossSkillCeiling(pot, d, primary) { return pot - RATING.CROSS_CEIL_GAP * (1 - similarity(d, primary)); }
    export function learnFromStart(p, d) {
      if (d !== p.primary) p.skills[d] += RATING.LEARN_RATE * (crossSkillCeiling(p.potential, d, p.primary) - p.skills[d]);
      p.starts[d] = (p.starts[d] || 0) + 1;
    }
    export function age(p, season) { return BASE_YEAR + season - p.birthYear; }
  `,
  'model/morale.js': `
    export const MORALE = { NEUTRAL: 55, REVERT: 0.05, MIN: 5, MAX: 95, WIN: 3, PODIUM: 1.5, RESIDUAL_K: 0.4, BEAT_TEAMMATE: 1,
      LOST_TO_TEAMMATE: -1, DNF_MECH: -2, DNF_CRASH: -4, NEW_CONTRACT: 8, RENEWED: 5, DEMOTED: -15, SACKED: -20,
      PROMOTED_TEAM: 10, RELEGATED_TEAM: -10, BID_REJECTED_BY_CLUB: -6, INJURED: -5 };
    export function roundMoraleDelta() { return 0; }
    export function applyMorale(m, delta) { return Math.min(MORALE.MAX, Math.max(MORALE.MIN, m + delta - MORALE.REVERT * (m - MORALE.NEUTRAL))); }
  `,
  'people/generate.js': `
    import { BASE_YEAR, DISCIPLINES } from ${JSON.stringify(CONFIG_URL)};
    const gauss = (rng, sd) => Math.sqrt(-2 * Math.log(Math.max(rng(), 1e-9))) * Math.cos(2 * Math.PI * rng()) * sd;
    export function generatePerson({ discipline, tier = 4, role = 'driver', nationality, age = 18, skillMean = 34, skillSd = 6, rng, taken }) {
      let n = taken ? taken.size : 0;
      let name;
      do { n++; name = 'Rookie ' + n; } while (taken && taken.has(name));
      if (taken) taken.add(name);
      const skill = Math.round((skillMean + gauss(rng, skillSd)) * 10) / 10;
      const skills = { [discipline]: skill };
      return { name, first: 'Rookie', last: String(n), gender: rng() < 0.7 ? 'm' : 'f', nationality: nationality || 'gb',
        birthYear: BASE_YEAR - age, role, primary: discipline, skills, starts: {}, potential: Math.min(97, skill + 20),
        consistency: 55 + rng() * 20, affinity: {},
        traits: { ambition: rng(), loyalty: rng(), greed: rng(), disciplineLoyalty: rng() },
        form: 0, morale: 55, recentResiduals: [], status: 'free_agent', injury: null, teamId: null, seat: null,
        contractId: null, number: null, note: '', seasonsUnsigned: 0, bannedLeagueThisSeason: null };
    }
    export function generateTeam() { throw new Error('fake generateTeam not implemented'); }
  `,
};

const missing = Object.entries(FAKES).filter(([rel]) => !existsSync(new URL(rel, SIM_ROOT)));
const USING_FAKES = missing.map(([rel]) => rel);
if (missing.length) {
  const map = Object.fromEntries(missing.map(([rel, src]) => [new URL(rel, SIM_ROOT).href, `data:text/javascript,${encodeURIComponent(src)}`]));
  const hook = `
    const MAP = ${JSON.stringify(map)};
    export async function resolve(specifier, context, next) {
      if (context.parentURL && context.parentURL.startsWith('file:') && (specifier.startsWith('.') || specifier.startsWith('/'))) {
        const url = new URL(specifier, context.parentURL).href;
        if (MAP[url]) return { url: MAP[url], shortCircuit: true };
      }
      return next(specifier, context);
    }`;
  register(`data:text/javascript,${encodeURIComponent(hook)}`);
}

const U = await import('../../src/sim/config/universe.js');
const R = await import('../../src/sim/rng.js');
const RATING = await import('../../src/sim/model/rating.js');
const V = await import('../../src/sim/market/valuation.js');
const S = await import('../../src/sim/market/scouting.js');
const O = await import('../../src/sim/market/offers.js');
const D = await import('../../src/sim/market/decide.js');
const W = await import('../../src/sim/market/window.js');

const { LEAGUES, ROSTER, DISCIPLINES, BASE_YEAR, CYCLE } = U;
const { mulberry32, gaussian, uniform, randInt, rngFor, sortedIds, compareIds } = R;

if (USING_FAKES.length) console.log(`# market.test: using local fakes for ${USING_FAKES.join(', ')}`);

// ------------------------------------------------------------------ synthetic world

const TIER_STATS = {
  1: { pace: 80, skill: 80, sd: 7, ages: [21, 36], reserve: 62 },
  2: { pace: 57, skill: 56, sd: 5, ages: [19, 30], reserve: 48 },
  3: { pace: 44, skill: 45, sd: 5, ages: [18, 27], reserve: 38 },
  4: { pace: 32, skill: 35, sd: 6, ages: [16, 22], reserve: 30 },
};
const TIER_PRESTIGE = { 1: 70, 2: 45, 3: 25, 4: 10 };
const TIER_BASE = { 1: 400, 2: 120, 3: 40, 4: 15 };
const pad = (n, w) => String(n).padStart(w, '0');
const r1 = (x) => Math.round(x * 10) / 10;

function makePerson(world, rng, { d, role = 'driver', skill, ageY }) {
  world.counters.person += 1;
  const id = `p${pad(world.counters.person, 5)}`;
  const primary = role === 'codriver' ? 'rally' : d;
  const skills = { [primary]: r1(skill) };
  if (role === 'driver') {
    for (const o of DISCIPLINES) if (o !== primary) skills[o] = r1(skill - 30 * (1 - RATING.similarity(primary, o)) + gaussian(rng, 3));
  }
  const p = {
    id, name: `Driver ${id}`, first: 'Driver', last: id, gender: rng() < 0.7 ? 'm' : 'f', nationality: 'gb',
    birthYear: BASE_YEAR + world.season - ageY, role, primary, skills,
    starts: { [primary]: Math.max(0, (ageY - 17) * 16) },
    potential: Math.min(97, r1(skill + uniform(rng, 0, 12) + (ageY < 24 ? 10 : 0))),
    consistency: r1(60 + gaussian(rng, 8)), affinity: {},
    traits: { ambition: rng(), loyalty: rng(), greed: rng(), disciplineLoyalty: rng() },
    form: 0, morale: r1(55 + gaussian(rng, 8)), recentResiduals: [], status: 'free_agent', injury: null,
    teamId: null, seat: null, contractId: null, number: null, note: '', seasonsUnsigned: 0, bannedLeagueThisSeason: null,
  };
  world.people[id] = p;
  return p;
}

function contractFor(world, rng, p, team, seat, tier) {
  world.counters.contract += 1;
  const id = `k${pad(world.counters.contract, 6)}`;
  const value = V.marketValue(p, team.discipline, { season: world.season });
  const salary = V.fairSalary(value);
  const years = randInt(rng, 1, 3);
  world.contracts[id] = {
    id, personId: p.id, teamId: team.id, seat, salary, startSeason: world.season, endSeason: world.season + years - 1,
    releaseClause: V.releaseClause(salary, years, tier), relegationRelease: false, signedDay: 0,
  };
  p.teamId = team.id; p.seat = seat; p.contractId = id; p.status = 'active';
  if (seat === 'race') team.lineup.race.push(p.id);
  else if (seat === 'codriver') team.lineup.codriver = p.id;
  else team.lineup.reserve = p.id;
}

function payroll(world, teamId) {
  let s = 0;
  for (const id of sortedIds(world.contracts)) if (world.contracts[id].teamId === teamId) s += world.contracts[id].salary;
  return s;
}

function buildWorld(seed) {
  const rng = mulberry32(seed);
  const world = {
    universeSeed: seed, engineVersion: 1, dayIndex: 0, season: 1, phase: 'racing',
    people: {}, teams: {}, contracts: {}, leagues: {}, market: {}, cross: {},
    newsMemory: { recent: {}, entityRecent: {} },
    counters: { person: 0, team: 0, contract: 0, bid: 0, saga: 0, transfer: 0 }, tierMeans: {},
  };
  for (const L of LEAGUES) {
    const { discipline: d, tier: t } = L;
    const st = TIER_STATS[t];
    const n = ROSTER[d].teams;
    world.leagues[L.id] = { id: L.id, discipline: d, tier: t, season: 1, calendar: [], roundsDone: 0, standings: { drivers: {}, teams: {} }, rounds: [] };
    for (let i = 0; i < n; i++) {
      world.counters.team += 1;
      const id = `t${pad(world.counters.team, 4)}`;
      const rankPct = n > 1 ? 1 - i / (n - 1) : 1;
      const prestige = Math.round(TIER_PRESTIGE[t] + 20 * rankPct);
      const team = {
        id, discipline: d, leagueId: L.id, name: `Team ${id}`, short: id.slice(-3), country: 'gb', principal: 'X', colors: ['#000', '#fff'],
        carNumber: i + 1, carImageId: null, pace: r1(st.pace + gaussian(rng, 4)), reliability: 80, prestige,
        budget: r1(TIER_BASE[t] * (0.7 + 0.6 * prestige / 100)), budgetUsed: 0, scouting: Math.round(uniform(rng, 20, 80)),
        lineup: d === 'rally' ? { race: [], reserve: null, codriver: null } : { race: [], reserve: null }, titles: [],
      };
      if (d === 'endurance') team.class = i < 4 ? 'Prototype' : 'GT';
      world.teams[id] = team;
      for (let s = 0; s < ROSTER[d].raceSeats; s++) {
        const p = makePerson(world, rng, { d, skill: st.skill + gaussian(rng, st.sd), ageY: randInt(rng, ...st.ages) });
        contractFor(world, rng, p, team, 'race', t);
      }
      if (ROSTER[d].codriverSeats) {
        const p = makePerson(world, rng, { d, role: 'codriver', skill: st.skill - 4 + gaussian(rng, 3), ageY: randInt(rng, ...st.ages) });
        contractFor(world, rng, p, team, 'codriver', t);
      }
      const res = makePerson(world, rng, { d, skill: st.reserve + gaussian(rng, 4), ageY: randInt(rng, st.ages[0], st.ages[0] + 6) });
      contractFor(world, rng, res, team, 'reserve', t);
      // keep payroll within budget (seed sanity): scale salaries down if needed
      const pr = payroll(world, id);
      if (pr > 0.85 * team.budget) {
        const f = (0.85 * team.budget) / pr;
        for (const cid of sortedIds(world.contracts)) {
          const c = world.contracts[cid];
          if (c.teamId === id) c.salary = Math.floor(c.salary * f * 10) / 10;
        }
      }
      team.budgetUsed = r1(payroll(world, id));
    }
  }
  for (const d of DISCIPLINES) {
    for (let i = 0; i < 20; i++) makePerson(world, rng, { d, skill: 38 + gaussian(rng, 7), ageY: randInt(rng, 17, 33) });
  }
  for (let i = 0; i < 10; i++) makePerson(world, rng, { d: 'rally', role: 'codriver', skill: 40 + gaussian(rng, 6), ageY: randInt(rng, 18, 33) });
  return world;
}

// ------------------------------------------------------------------ invariants

function checkInvariants(world, label) {
  const byPerson = new Map();
  for (const cid of sortedIds(world.contracts)) {
    const c = world.contracts[cid];
    assert.ok(!byPerson.has(c.personId), `${label}: ${c.personId} holds 2 active contracts (${byPerson.get(c.personId)}, ${cid})`);
    byPerson.set(c.personId, cid);
    const p = world.people[c.personId];
    assert.equal(p.contractId, cid, `${label}: person/contract link ${c.personId}`);
    assert.equal(p.teamId, c.teamId, `${label}: person/team link ${c.personId}`);
    assert.notEqual(p.status, 'retired', `${label}: retired person ${p.id} holds a contract`);
  }
  const seatOf = new Map();
  for (const tid of sortedIds(world.teams)) {
    const t = world.teams[tid];
    assert.ok(t.lineup.race.length <= ROSTER[t.discipline].raceSeats, `${label}: ${tid} over-full race seats`);
    const seats = [...t.lineup.race.map((p) => [p, 'race']), [t.lineup.reserve, 'reserve'], [t.lineup.codriver, 'codriver']].filter(([p]) => p);
    for (const [pid, seat] of seats) {
      assert.ok(!seatOf.has(pid), `${label}: ${pid} holds two seats (${seatOf.get(pid)} and ${tid}:${seat})`);
      seatOf.set(pid, `${tid}:${seat}`);
      const p = world.people[pid];
      assert.equal(p.teamId, tid, `${label}: ${pid} lineup/team mismatch`);
      assert.ok(p.contractId && world.contracts[p.contractId], `${label}: ${pid} seated without contract`);
      assert.equal(p.seat, seat, `${label}: ${pid} seat mismatch`);
      if (seat === 'codriver') assert.equal(p.role, 'codriver');
      else assert.equal(p.role, 'driver', `${label}: co-driver ${pid} in a driver seat`);
    }
    assert.ok(t.budget >= 0, `${label}: ${tid} negative budget`);
    assert.ok(t.budget - t.budgetUsed >= -1e-6, `${label}: ${tid} overspent ${t.budget} - ${t.budgetUsed}`);
  }
  for (const [pid] of byPerson) assert.ok(seatOf.has(pid), `${label}: contracted ${pid} has no seat`);
}

function checkSeatsFilled(world, label) {
  for (const tid of sortedIds(world.teams)) {
    const t = world.teams[tid];
    const tier = S.teamTier(t);
    assert.equal(t.lineup.race.length, ROSTER[t.discipline].raceSeats, `${label}: ${tid} race seats not filled`);
    if (ROSTER[t.discipline].codriverSeats) assert.ok(t.lineup.codriver, `${label}: ${tid} co-driver seat empty`);
    if (tier <= 2) assert.ok(t.lineup.reserve, `${label}: ${tid} (T${tier}) reserve empty`);
  }
}

// ------------------------------------------------------------------ season driver (stands in for T9)

function fakeRacing(world, rng, { sackings = 2 } = {}) {
  const s = world.season;
  for (const L of LEAGUES) {
    world.leagues[L.id].standings = { drivers: {}, teams: {} };
    world.leagues[L.id].season = s;
  }
  for (const tid of sortedIds(world.teams)) {
    const t = world.teams[tid];
    for (const pid of t.lineup.race) world.leagues[t.leagueId].standings.drivers[pid] = { points: 0, wins: 0, podiums: 0, starts: 0, finishes: [] };
  }
  // mid-season sackings: terminate, FA, banned from the league
  const outRecs = { events: [], transfers: [], bids: [], contractsEnded: [] };
  const raceTeams = sortedIds(world.teams).filter((id) => world.teams[id].lineup.race.length);
  for (let i = 0; i < sackings; i++) {
    const t = world.teams[raceTeams[randInt(rng, 0, raceTeams.length - 1)]];
    const pid = t.lineup.race[randInt(rng, 0, t.lineup.race.length - 1)];
    if (!pid) continue;
    const p = world.people[pid];
    const c = world.contracts[p.contractId];
    delete world.contracts[c.id];
    t.budgetUsed = Math.max(0, t.budgetUsed - c.salary);
    t.lineup.race = t.lineup.race.filter((x) => x !== pid);
    Object.assign(p, { teamId: null, seat: null, contractId: null, status: 'free_agent', bannedLeagueThisSeason: t.leagueId });
  }
  const midDay = (s - 1) * 28 + CYCLE.midseasonDay;
  const mid = W.runMarketDay(world, { kind: 'midseason', dayIndex: midDay }, rngFor(world.universeSeed, midDay, 'market'));
  checkInvariants(world, `s${s} midseason`);
  for (const tr of mid.transfers) {
    if (tr.type === 'promotion_to_race') continue;
    const p = world.people[tr.person_id];
    const lid = world.teams[tr.to_team_id].leagueId;
    assert.notEqual(p.bannedLeagueThisSeason, lid, 'mid-season move into a banned league');
  }
  // results: points by noisy performance; starts and learning
  for (const L of LEAGUES) {
    const rows = [];
    for (const tid of sortedIds(world.teams)) {
      const t = world.teams[tid];
      if (t.leagueId !== L.id) continue;
      for (const pid of t.lineup.race) {
        const p = world.people[pid];
        rows.push({ id: pid, perf: 0.5 * t.pace + 0.5 * p.skills[L.discipline] + gaussian(rng, 8) });
        for (let k = 0; k < 16; k++) RATING.learnFromStart(p, L.discipline);
      }
    }
    rows.sort((a, b) => (b.perf - a.perf) || compareIds(a.id, b.id));
    const st = world.leagues[L.id].standings.drivers;
    rows.forEach((r, i) => { st[r.id] = { points: Math.max(0, 300 - i * 15), wins: i === 0 ? 6 : 0, podiums: i < 3 ? 8 : 0, starts: 16, finishes: [] }; });
  }
  return { mid, outRecs };
}

function announceRetirements(world, rng) {
  for (const pid of sortedIds(world.people)) {
    const p = world.people[pid];
    if (p.status === 'retired') continue;
    const a = RATING.age(p, world.season);
    if (!p.teamId && (p.seasonsUnsigned || 0) >= 3) { p.status = 'retired'; p.retiredSeason = world.season; continue; }
    const prob = a >= 42 ? 1 : a >= 34 ? 0.08 + 0.12 * (a - 34) : 0;
    if (prob > 0 && rng() < prob) {
      if (p.teamId) p.retiring = true;
      else { p.status = 'retired'; p.retiredSeason = world.season; }
    }
  }
}

function fakeRollover(world, rng) {
  for (const pid of sortedIds(world.people)) {
    const p = world.people[pid];
    if (p.retiring) {
      assert.equal(p.teamId, null, `retiring ${pid} still seated after the deadline`);
      p.status = 'retired'; p.retiring = false; p.retiredSeason = world.season;
    }
    if (p.status === 'retired') continue;
    const a = RATING.age(p, world.season);
    const d = p.primary;
    if (a <= 25) p.skills[d] = r1(p.skills[d] + 0.15 * (p.potential - p.skills[d]) + gaussian(rng, 1));
    else if (a > 30) p.skills[d] = r1(p.skills[d] - uniform(rng, 0, 2.5));
    p.bannedLeagueThisSeason = null;
  }
  for (const tid of sortedIds(world.teams)) {
    const t = world.teams[tid];
    t.budgetUsed = r1(payroll(world, tid));
    if (t.budgetUsed > t.budget) t.budget = t.budgetUsed;   // test world: keep the books balanced across seasons
  }
  world.season += 1;
  world.phase = 'racing';
}

/** Runs `seasons` full market cycles; returns per-window stats and the concatenated outputs. */
function runUniverse(seed, seasons) {
  const world = buildWorld(seed);
  const rng = mulberry32(seed ^ 0x5eed);
  checkInvariants(world, 'seed');
  const windows = [];
  const all = { events: [], transfers: [], bids: [], contractsEnded: [] };
  const push = (o) => { for (const k of Object.keys(all)) all[k].push(...o[k]); };
  for (let s = 1; s <= seasons; s++) {
    assert.equal(world.season, s);
    const { mid } = fakeRacing(world, rng);
    push(mid);
    announceRetirements(world, rng);
    world.phase = 'offseason';
    const win = { season: s, transfers: [], bids: [], events: [] };
    for (const cd of [...CYCLE.marketDays, CYCLE.deadlineDay]) {
      const day = (s - 1) * 28 + cd;
      const kind = cd === CYCLE.deadlineDay ? 'deadline' : 'offseason';
      const out = W.runMarketDay(world, { kind, marketDay: cd, dayIndex: day }, rngFor(world.universeSeed, day, 'market'));
      world.dayIndex = day;
      checkInvariants(world, `s${s} d${cd}`);
      push(out);
      win.transfers.push(...out.transfers);
      win.bids.push(...out.bids);
      win.events.push(...out.events);
    }
    checkSeatsFilled(world, `s${s} after deadline`);
    windows.push(win);
    fakeRollover(world, rng);
  }
  return { world, windows, all };
}

// ------------------------------------------------------------------ tests

test('valuation: fairSalary and releaseClause match the spec anchors', () => {
  assert.equal(V.fairSalary(40), 2);
  assert.equal(V.fairSalary(60), 7.7);
  assert.equal(V.fairSalary(80), 29.9);
  assert.equal(V.fairSalary(95), 82.6);
  assert.equal(V.releaseClause(10, 2, 1), 30);
  assert.equal(V.releaseClause(10, 2, 2), 20);
  assert.equal(V.ageAdjust(19), 3);
  assert.equal(V.ageAdjust(24), 2);
  assert.equal(V.ageAdjust(30), 0);
  assert.equal(V.ageAdjust(33), -3);
  assert.equal(V.ageAdjust(40), -7);
});

test('valuation: marketValue = projected skill + age + potential + results; cross-discipline worth less', () => {
  const p = {
    id: 'p1', primary: 'rally', role: 'driver', birthYear: BASE_YEAR + 1 - 23, potential: 90,
    skills: { rally: 80, touring: 66.5, gp: 63.5 }, starts: { rally: 100 },
  };
  const ctx = { season: 1, rankPct: { p1: 1 } };
  // rally: 80 + 2 (age 23) + 0.1*(90-80) + 4*1
  assert.equal(V.marketValue(p, 'rally', ctx), 87);
  // touring: 66.5 − 0.5*6 (no starts) + 2 + 1 + 4
  assert.ok(Math.abs(V.marketValue(p, 'touring', ctx) - 70.5) < 1e-9);
  assert.equal(V.marketValue({ ...p, role: 'codriver', skills: { rally: 70 } }, 'gp', ctx), -Infinity);
});

test('decide: utility follows the PREF formula; stay margin; FA accepts any offer', () => {
  const world = {
    season: 1, phase: 'offseason',
    teams: { tA: { id: 'tA', discipline: 'gp', prestige: 80 }, tB: { id: 'tB', discipline: 'gp', prestige: 60 }, tC: { id: 'tC', discipline: 'drift', prestige: 90 } },
    contracts: { k1: { id: 'k1', personId: 'p1', teamId: 'tB', seat: 'race', salary: 10, endSeason: 3 } },
    people: {},
  };
  const p = {
    id: 'p1', primary: 'gp', role: 'driver', birthYear: BASE_YEAR + 1 - 28, potential: 70, skills: { gp: 70 }, starts: { gp: 50 },
    traits: { ambition: 0.5, loyalty: 0.5, greed: 0.5, disciplineLoyalty: 1 }, morale: 50, teamId: 'tB', contractId: 'k1',
  };
  world.people.p1 = p;
  const ctx = { offseason: true, season: 1, value: () => 60 };   // ref salary = fairSalary(60) = 7.7
  const u = D.utility(p, { teamId: 'tA', salary: 7.7, seat: 'race' }, world, ctx);
  assert.ok(Math.abs(u - (0.35 * 0.8 * 1 + 0 + 0.30)) < 1e-9);
  const uCross = D.utility(p, { teamId: 'tC', salary: 7.7, seat: 'race' }, world, ctx);
  assert.ok(Math.abs(uCross - (0.35 * 0.9 + 0.30 - 0.20)) < 1e-9);
  const uRes = D.utility(p, { teamId: 'tA', salary: 7.7, seat: 'reserve' }, world, ctx);
  assert.ok(Math.abs(u - uRes - 0.30 * 0.8) < 1e-9);
  const stay = D.stayUtility(p, world, ctx);
  assert.ok(Number.isFinite(stay));
  const r = D.decide(p, [{ id: 'b2', teamId: 'tA', salary: 7.7, seat: 'race' }, { id: 'b1', teamId: 'tC', salary: 7.7, seat: 'race' }], world, ctx);
  assert.equal(r.best.teamId, 'tA');
  assert.equal(!!r.accepted, r.uBest > r.uStay + D.PREF.STAY_MARGIN);
  const fa = { ...p, teamId: null, contractId: null };
  const r2 = D.decide(fa, [{ id: 'b3', teamId: 'tB', salary: 0.5, seat: 'reserve' }], world, ctx);
  assert.equal(r2.uStay, -Infinity);
  assert.equal(r2.accepted.teamId, 'tB');
  // tie → lower teamId
  const r3 = D.decide(fa, [{ id: 'b5', teamId: 'tB', salary: 5, seat: 'race' }, { id: 'b4', teamId: 'tA', salary: 5, seat: 'race' }],
    { ...world, teams: { ...world.teams, tA: { ...world.teams.tA, prestige: 60 } } }, ctx);
  assert.equal(r3.best.teamId, 'tA');
});

test('offers: bid terms (years by age, saga escalation, fee = clause if contracted)', () => {
  assert.equal(O.contractYears(22), 3);
  assert.equal(O.contractYears(27), 2);
  assert.equal(O.contractYears(31), 1);
  const world = buildWorld(7);
  world.phase = 'offseason';
  W.ensureMarketState(world);
  const ctx = S.createMarketContext(world, { kind: 'offseason', day: 19 });
  const team = world.teams[W.priorityOrder(world)[0]];
  const p = Object.values(world.people).find((x) => !x.teamId && x.role === 'driver');
  const base = O.makeBid(world, team, { personId: p.id, value: 60, fee: 0, attempt: 0 }, { seat: 'race', reason: 'vacancy' }, ctx);
  const third = O.makeBid(world, team, { personId: p.id, value: 60, fee: 10, attempt: 2 }, { seat: 'race', reason: 'vacancy' }, ctx);
  assert.equal(base.salary, 7.7);
  assert.equal(base.fee, 0);
  assert.equal(third.salary, V.round1(7.7 * 1.2));
  assert.equal(third.fee, 13);
  assert.equal(base.years, O.contractYears(RATING.age(p, world.season + 1)));
  assert.match(base.id, /^b\d{6}$/);
  assert.ok(third.id > base.id);
});

test('scouting: shortlist respects role, availability and budget', () => {
  const world = buildWorld(11);
  world.phase = 'offseason';
  W.ensureMarketState(world);
  const ctx = S.createMarketContext(world, { kind: 'offseason', day: 19 });
  const rng = mulberry32(3);
  for (const tid of W.priorityOrder(world)) {
    const team = world.teams[tid];
    const needs = S.teamNeeds(world, team, ctx);
    for (const need of needs) {
      const sl = S.shortlist(world, team, need, rng, 5, ctx);
      assert.ok(sl.length <= 5);
      for (const c of sl) {
        const p = world.people[c.personId];
        assert.equal(p.role, need.seat === 'codriver' ? 'codriver' : 'driver');
        assert.notEqual(p.status, 'retired');
        assert.notEqual(p.teamId, team.id);
        const a = S.availability(world, team, p, ctx);
        assert.ok(a.ok);
        if (a.kind === 'contracted') {
          const cur = world.teams[p.teamId];
          assert.ok(team.prestige >= cur.prestige + 10);
          assert.ok(p.morale < 45 || p.traits.ambition > 0.6);
          assert.ok(world.contracts[p.contractId].releaseClause <= S.available(team));
        }
        if (need.reason === 'upgrade') assert.ok(c.perceived >= need.threshold);
      }
      for (let i = 1; i < sl.length; i++) assert.ok(sl[i - 1].perceived >= sl[i].perceived);
    }
  }
  // mid-season: free agents only
  const mctx = S.createMarketContext(world, { kind: 'midseason', day: 9 });
  for (const tid of W.priorityOrder(world).slice(0, 30)) {
    for (const c of S.shortlist(world, world.teams[tid], { seat: 'race', reason: 'vacancy' }, rng, 5, mctx)) {
      assert.equal(world.people[c.personId].teamId, null);
    }
  }
});

test('window: priority order is tier asc, prestige desc, id asc across all disciplines', () => {
  const world = buildWorld(5);
  const order = W.priorityOrder(world);
  assert.equal(order.length, Object.keys(world.teams).length);
  for (let i = 1; i < order.length; i++) {
    const a = world.teams[order[i - 1]];
    const b = world.teams[order[i]];
    const k = (S.teamTier(a) - S.teamTier(b)) || (b.prestige - a.prestige) || compareIds(a.id, b.id);
    assert.ok(k < 0, `${a.id} before ${b.id}`);
  }
  assert.ok(new Set(order.slice(0, 46).map((id) => world.teams[id].discipline)).size === 5, 'tier 1 of every discipline acts first');
});

// --- small handcrafted world for the processing-order snapshot
function tinyWorld() {
  const world = {
    universeSeed: 99, engineVersion: 1, dayIndex: 18, season: 1, phase: 'offseason',
    people: {}, teams: {}, contracts: {}, leagues: {}, market: {}, cross: {},
    newsMemory: { recent: {}, entityRecent: {} },
    counters: { person: 0, team: 0, contract: 0, bid: 0, saga: 0, transfer: 0 }, tierMeans: {},
  };
  const T = (id, leagueId, prestige, budget, scouting) => {
    const [d] = leagueId.split('-');
    world.teams[id] = { id, discipline: d, leagueId, name: id, short: id, prestige, budget, budgetUsed: 0, scouting,
      lineup: d === 'rally' ? { race: [], reserve: null, codriver: null } : { race: [], reserve: null } };
  };
  T('t0001', 'gp-2', 50, 120, 60);
  T('t0002', 'touring-1', 75, 400, 40);
  T('t0003', 'gp-1', 80, 450, 80);
  T('t0004', 'drift-2', 50, 120, 50);
  const P = (id, primary, skill, ageY, extra = {}) => {
    const skills = { [primary]: skill };
    for (const d of DISCIPLINES) if (d !== primary) skills[d] = V.round1(skill - 30 * (1 - RATING.similarity(primary, d)));
    world.people[id] = {
      id, name: id, first: id, last: id, gender: 'm', nationality: 'gb', birthYear: BASE_YEAR + 1 - ageY, role: 'driver', primary,
      skills, starts: { [primary]: 64 }, potential: skill + 5, consistency: 60, affinity: {},
      traits: { ambition: 0.5, loyalty: 0.5, greed: 0.5, disciplineLoyalty: 0.5 }, form: 0, morale: 55, recentResiduals: [],
      status: 'free_agent', injury: null, teamId: null, seat: null, contractId: null, number: null, note: '', seasonsUnsigned: 0,
      bannedLeagueThisSeason: null, ...extra,
    };
  };
  const C = (cid, pid, tid, seat, salary, endSeason, clause) => {
    world.contracts[cid] = { id: cid, personId: pid, teamId: tid, seat, salary, startSeason: 1, endSeason, releaseClause: clause, relegationRelease: false, signedDay: 0 };
    Object.assign(world.people[pid], { teamId: tid, seat, contractId: cid, status: 'active' });
    const l = world.teams[tid].lineup;
    if (seat === 'race') l.race.push(pid); else l.reserve = pid;
    world.teams[tid].budgetUsed += salary;
  };
  P('p00001', 'gp', 84, 27);
  P('p00002', 'gp', 78, 31);
  P('p00003', 'touring', 80, 26);
  P('p00004', 'gp', 60, 24, { traits: { ambition: 0.9, loyalty: 0.1, greed: 0.5, disciplineLoyalty: 0.5 } });
  P('p00005', 'drift', 58, 22);
  P('p00006', 'gp', 55, 20);
  P('p00007', 'touring', 74, 29);
  P('p00008', 'drift', 50, 25);
  P('p00009', 'gp', 70, 34);
  P('p00010', 'touring', 52, 21);
  world.counters.person = 10;
  C('k000001', 'p00001', 't0003', 'race', 40, 1, 120);    // expiring at gp-1
  C('k000002', 'p00002', 't0003', 'race', 25, 2, 75);
  C('k000003', 'p00004', 't0001', 'race', 6, 3, 18);      // ambitious, buyable by gp-1
  C('k000004', 'p00007', 't0002', 'race', 20, 2, 60);
  world.counters.contract = 4;
  world.market = { rookiesSeason: 1 };   // intake already done: keeps the snapshot independent of people/generate.js
  return world;
}

test('window: bids are processed in the documented order (snapshot)', () => {
  const world = tinyWorld();
  const out = W.runMarketDay(world, { kind: 'offseason', marketDay: 19, dayIndex: 19, retirements: { gp: 0, endurance: 0, rally: 0, touring: 0, drift: 0 } }, rngFor(99, 19, 'market'));
  const order = W.priorityOrder(tinyWorld());
  assert.deepEqual(order, ['t0003', 't0002', 't0001', 't0004']);
  // bid ids are issued in processing order: renewals, then team bids by priority, then counters
  const ids = out.bids.map((b) => b.id);
  assert.deepEqual(ids, [...ids].sort());
  const renewals = out.bids.filter((b) => b.person_id === 'p00001' && b.team_id === 't0003');
  assert.ok(renewals.length >= 1 && renewals[0].id === 'b000001', 'day-19 renewal bid comes first');
  const teamBids = out.bids.filter((b) => !b.is_counter && b.id !== 'b000001');
  const ranks = teamBids.map((b) => order.indexOf(b.team_id));
  assert.deepEqual(ranks, [...ranks].sort((a, b) => a - b), 'team bids follow the priority order');
  // decisions execute in person-id order
  const decided = out.transfers.filter((t) => t.type !== 'release').map((t) => t.person_id);
  assert.deepEqual(decided, [...decided].sort(compareIds));
  // snapshot of the full bid book for this seed
  const book = out.bids.map((b) => `${b.id} ${b.team_id}->${b.person_id} ${b.seat} ${b.salary}/${b.years}y fee ${b.fee} ${b.status}${b.is_counter ? ' (counter)' : ''}`);
  assert.deepEqual(book, SNAPSHOT_BOOK, `snapshot changed:\n${JSON.stringify(book, null, 2)}`);
  checkInvariants(world, 'tiny');
});

const SNAPSHOT_BOOK = [
  'b000001 t0003->p00001 race 39.3/2y fee 0 withdrawn',          // day-19 renewal (superseded by the counter)
  'b000002 t0003->p00003 reserve 13.2/2y fee 0 outbid',          // gp-1 (tier 1, prestige 80) acts first
  'b000003 t0002->p00003 race 37.6/2y fee 0 accepted',           // touring-1 (tier 1, prestige 75)
  'b000004 t0001->p00001 race 36.4/2y fee 0 countered',          // gp-2 (tier 2, prestige 50, lower id)
  'b000005 t0004->p00005 race 13.7/3y fee 0 accepted',           // drift-2 (tier 2, prestige 50)
  'b000006 t0003->p00001 race 48/3y fee 0 accepted (counter)',   // counter from the current team
];

test('universe: 10 offseasons on a synthetic 20-league world', () => {
  const t0 = Date.now();
  const { world, windows, all } = runUniverse(2024, 10);
  const ms = Date.now() - t0;
  // one seat per person, seats filled, budgets ≥ 0: asserted inside runUniverse after every market day.
  const moves = all.transfers.filter((t) => t.type === 'signing' || t.type === 'buyout' || t.type === 'rookie');
  const cross = moves.filter((t) => t.cross_discipline === 1);
  const share = cross.length / moves.length;
  const sagasPerWindow = windows.map((w) => new Set(w.bids.map((b) => b.saga_id).filter(Boolean)).size);
  const byType = {};
  for (const t of all.transfers) byType[t.type] = (byType[t.type] || 0) + 1;
  const evTypes = {};
  for (const e of all.events) evTypes[e.type] = (evTypes[e.type] || 0) + 1;
  const fa = Object.values(world.people).filter((p) => p.status !== 'retired' && !p.teamId).length;
  console.log(`# 10 seasons in ${ms} ms; moves ${moves.length}, cross ${cross.length} (${(100 * share).toFixed(1)}%), sagas/window ${sagasPerWindow.join(',')}, FA pool ${fa}`);
  console.log(`# transfers ${JSON.stringify(byType)}`);
  console.log(`# events ${JSON.stringify(evTypes)}`);
  assert.ok(share >= 0.01 && share <= 0.15, `cross-discipline share ${share}`);
  for (const [i, n] of sagasPerWindow.entries()) assert.ok(n >= 1, `window ${i + 1} had no saga`);
  assert.ok((byType.buyout || 0) > 0, 'some release clauses are paid');
  assert.ok((byType.renewal || 0) > 0, 'some renewals happen');
  assert.ok(evTypes.counter_offer > 0, 'some counter-offers happen');
  assert.ok(evTypes.rumour_linked > 0, 'some rumours');
  for (const b of all.bids) assert.ok(['accepted', 'rejected', 'countered', 'withdrawn', 'outbid'].includes(b.status), `bid status ${b.status}`);
  // contract-ended rows carry the sim_contracts columns
  for (const c of all.contractsEnded) assert.ok(['expired', 'terminated', 'bought_out', 'retired'].includes(c.status));
  // ids are unique and well-formed
  assert.equal(new Set(all.transfers.map((t) => t.id)).size, all.transfers.length);
  assert.equal(new Set(all.bids.map((b) => b.id)).size, all.bids.length);
  for (const t of all.transfers) assert.match(t.id, /^x\d{6}$/);
  for (const id of Object.keys(world.contracts)) assert.match(id, /^k\d{6}$/);
  for (const e of all.events) {
    assert.ok(Number.isInteger(e.importance) && e.importance >= 0 && e.importance <= 100);
    assert.ok(Array.isArray(e.entities));
  }
});

test('universe: identical output for the same seed, different for another seed', () => {
  const a = runUniverse(77, 3);
  const b = runUniverse(77, 3);
  assert.deepEqual(a.all, b.all);
  assert.deepEqual(a.world, b.world);
  const c = runUniverse(78, 3);
  assert.notDeepEqual(a.all.transfers, c.all.transfers);
});

test('market does not depend on Object key insertion order', () => {
  const w1 = buildWorld(31);
  const w2 = buildWorld(31);
  const rev = (o) => Object.fromEntries(Object.entries(o).reverse());
  w2.people = rev(w2.people); w2.teams = rev(w2.teams); w2.contracts = rev(w2.contracts);
  for (const w of [w1, w2]) { fakeRacing(w, mulberry32(1), { sackings: 0 }); w.phase = 'offseason'; }
  const o1 = W.runMarketDay(w1, { kind: 'offseason', marketDay: 19, dayIndex: 19 }, rngFor(31, 19, 'market'));
  const o2 = W.runMarketDay(w2, { kind: 'offseason', marketDay: 19, dayIndex: 19 }, rngFor(31, 19, 'market'));
  assert.deepEqual(o1, o2);
});

test('deadline: retiring people leave, stand-ins expire, every race and co-driver seat is filled', () => {
  const world = tinyWorld();
  // a stand-in (lineup.js emergency contract: not in the lineup, runs to season end)
  world.people.p00010 = { ...world.people.p00010 };
  world.contracts.k000005 = { id: 'k000005', personId: 'p00010', teamId: 't0002', seat: 'standin', salary: 1, startSeason: 1, endSeason: 1, releaseClause: 0, relegationRelease: false, signedDay: 5 };
  Object.assign(world.people.p00010, { teamId: 't0002', seat: 'standin', contractId: 'k000005', status: 'active' });
  world.people.p00002.retiring = true;
  world.counters.contract = 5;
  world.teams.t0005 = { id: 't0005', discipline: 'rally', leagueId: 'rally-3', name: 't0005', short: 't5', prestige: 30, budget: 40, budgetUsed: 0, scouting: 50,
    lineup: { race: [], reserve: null, codriver: null } };
  const ctx = S.createMarketContext(world, { kind: 'offseason', day: 20 });
  assert.equal(S.availability(world, world.teams.t0003, world.people.p00010, ctx).kind, 'expiring');
  assert.equal(O.counterOffer(world, world.teams.t0002, world.people.p00010, { salary: 5, years: 2 }, ctx, mulberry32(1)), null);
  const out = W.runMarketDay(world, { kind: 'deadline', marketDay: 28, dayIndex: 28 }, rngFor(99, 28, 'market'));
  const ended = Object.fromEntries(out.contractsEnded.map((c) => [c.id, c]));
  assert.equal(ended.k000002.status, 'retired');
  assert.ok(ended.k000005, 'stand-in contract ended');
  assert.equal(world.people.p00002.teamId, null);
  assert.ok(!Object.values(world.contracts).some((c) => c.endSeason <= 1), 'no contract survives its end season past the deadline');
  for (const t of Object.values(world.teams)) {
    assert.equal(t.lineup.race.length, ROSTER[t.discipline].raceSeats, `${t.id} race seats`);
    if (t.discipline === 'rally') assert.ok(world.people[t.lineup.codriver].role === 'codriver');
  }
  checkInvariants(world, 'deadline');
  assert.ok(out.events.some((e) => e.type === 'deadline_day') && out.events.some((e) => e.type === 'window_close'));
  assert.equal(world.market.open, false);
});
