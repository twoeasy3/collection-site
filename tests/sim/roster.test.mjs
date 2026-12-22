import test from 'node:test';
import assert from 'node:assert/strict';

import { BASE_YEAR, ROSTER, DISCIPLINES, ENDURANCE_CLASSES, leagueId as lid } from '../../src/sim/config/universe.js';
import { mulberry32, gaussian, rngFor, sortedIds, randInt, chance } from '../../src/sim/rng.js';
import { STUB_ENGINES } from '../../src/sim/engines/_stub.js';
import { effectiveSkill, projectedSkill, learnFromStart } from '../../src/sim/model/rating.js';
import { applyClassified } from '../../src/sim/model/form.js';
import { MORALE, roundMoraleDelta, applyMorale } from '../../src/sim/model/morale.js';
import { resolveLineup, freeAgentCandidates, teamStandins } from '../../src/sim/roster/lineup.js';
import { INJURY, rollInjuries, tickRecoveries } from '../../src/sim/roster/injury.js';
import { SACK, evaluateSackings, sackRisk } from '../../src/sim/roster/sacking.js';

// ------------------------------------------------------------------ synthetic world

const SEASON = 1;
const pad = (n, w) => String(n).padStart(w, '0');

function makePerson(world, { discipline, skill, role = 'driver', ageY = 26, status = 'active' }, rng) {
  world.counters.person++;
  const id = `p${pad(world.counters.person, 5)}`;
  const d = role === 'codriver' ? 'rally' : discipline;
  const skills = role === 'codriver' ? { rally: skill } : Object.fromEntries(DISCIPLINES.map((x) => [x, x === d ? skill : skill - 12]));
  world.people[id] = {
    id, name: `N ${id}`, first: 'N', last: id, gender: 'm', nationality: 'gb', birthYear: BASE_YEAR + SEASON - ageY,
    role, primary: d, skills, starts: {}, potential: skill + 5, consistency: 60 + gaussian(rng, 5),
    affinity: {}, traits: { ambition: 0.5, loyalty: 0.5, greed: 0.5, disciplineLoyalty: 0.5 },
    form: 0, morale: 55, recentResiduals: [], status, injury: null, teamId: null, seat: null, contractId: null,
    number: null, note: '', seasonsUnsigned: 0, bannedLeagueThisSeason: null,
  };
  return id;
}

function contract(world, pid, tid, seat, endSeason = SEASON + 1) {
  world.counters.contract++;
  const id = `k${pad(world.counters.contract, 6)}`;
  world.contracts[id] = { id, personId: pid, teamId: tid, seat, salary: 10, startSeason: SEASON, endSeason, releaseClause: 0, relegationRelease: false, signedDay: 0 };
  Object.assign(world.people[pid], { teamId: tid, seat, contractId: id, status: 'active' });
  return id;
}

const TIER_SKILL = { 1: [80, 7, 62], 2: [56, 5, 48], 3: [45, 5, 38], 4: [35, 6, 30] };

function makeWorld({ leagues = [['gp', 1]], faPerDiscipline = 20, faCodrivers = 10, seed = 1, reserves = true } = {}) {
  const rng = mulberry32(seed);
  const world = {
    universeSeed: seed, engineVersion: 1, dayIndex: 0, season: SEASON, phase: 'racing',
    people: {}, teams: {}, contracts: {}, leagues: {}, market: {}, cross: {},
    newsMemory: { recent: {}, entityRecent: {} },
    counters: { person: 0, team: 0, contract: 0, bid: 0, saga: 0, transfer: 0 }, tierMeans: {},
  };
  const discs = new Set();
  for (const [d, tier] of leagues) {
    discs.add(d);
    const id = lid(d, tier);
    const [mu, sdv, resMu] = TIER_SKILL[tier];
    world.leagues[id] = { id, discipline: d, tier, season: SEASON, calendar: [], roundsDone: 0, standings: { drivers: {}, teams: {} }, rounds: [] };
    const R = ROSTER[d];
    for (let i = 0; i < R.teams; i++) {
      world.counters.team++;
      const tid = `t${pad(world.counters.team, 4)}`;
      const team = {
        id: tid, discipline: d, leagueId: id, name: `Team ${tid}`, short: tid.slice(-3), country: 'gb', principal: 'P',
        colors: ['#000', '#fff'], carNumber: i + 1, carImageId: null, pace: mu + gaussian(rng, 6), reliability: 85,
        prestige: 50, budget: 100, budgetUsed: 0, scouting: 50, lineup: { race: [], reserve: null }, titles: [],
      };
      if (d === 'endurance') team.class = ENDURANCE_CLASSES[i < R.classes.Prototype ? 0 : 1];
      world.teams[tid] = team;
      for (let s = 0; s < R.raceSeats; s++) {
        const pid = makePerson(world, { discipline: d, skill: mu + gaussian(rng, sdv) }, rng);
        contract(world, pid, tid, 'race');
        team.lineup.race.push(pid);
      }
      if (R.codriverSeats) {
        const cid = makePerson(world, { discipline: d, skill: mu - 4, role: 'codriver' }, rng);
        contract(world, cid, tid, 'codriver');
        team.lineup.codriver = cid;
      }
      if (reserves) {
        const rid = makePerson(world, { discipline: d, skill: resMu + gaussian(rng, 5) }, rng);
        contract(world, rid, tid, 'reserve');
        team.lineup.reserve = rid;
      }
    }
  }
  for (const d of discs) {
    for (let i = 0; i < faPerDiscipline; i++) {
      const pid = makePerson(world, { discipline: d, skill: 50 + gaussian(rng, 8), status: 'free_agent' }, rng);
      world.people[pid].status = 'free_agent';
    }
    if (d === 'rally') for (let i = 0; i < faCodrivers; i++) makePerson(world, { discipline: d, skill: 50, role: 'codriver', status: 'free_agent' }, rng);
  }
  for (const pid of sortedIds(world.people)) if (!world.people[pid].teamId) world.people[pid].status = 'free_agent';
  return world;
}

const teamsOf = (world, leagueId) => sortedIds(world.teams).filter((t) => world.teams[t].leagueId === leagueId);

/** Minimal race day for one league using the stub engine and the T6 modules (what step.js does). */
function raceDay(world, leagueId, round, { sackP } = {}) {
  const day = round;
  const league = world.leagues[leagueId];
  const d = league.discipline;
  const events = [...tickRecoveries(world)];
  const entrants = [];
  const lineups = {};
  for (const tid of teamsOf(world, leagueId)) {
    const res = resolveLineup(world, world.teams[tid], { round, dayIndex: day }, rngFor(world.universeSeed, day, `lineup:${tid}`));
    lineups[tid] = res;
    entrants.push(...res.entrants);
    events.push(...res.events);
  }
  const result = STUB_ENGINES[d].simulateRound({ leagueId, discipline: d, tier: league.tier, season: world.season, round, venue: {}, dayIndex: day, isFinalRound: round === 16, standingsBefore: { drivers: [], teams: [] }, entrants }, rngFor(world.universeSeed, day, `race:${leagueId}`));
  for (const pid of sortedIds(result.classified)) {
    const c = result.classified[pid];
    const p = world.people[pid];
    const r = applyClassified(p, c);
    const team = world.teams[p.teamId];
    const mate = team && team.lineup.race.find((x) => x !== pid && result.classified[x]);
    let teammate = null;
    if (mate) {
      const a = c.rank ?? 999, b = result.classified[mate].rank ?? 999;
      teammate = a < b ? 'beat' : a > b ? 'lost' : null;
    }
    p.morale = applyMorale(p.morale, roundMoraleDelta({ rank: c.rank, status: c.status, residual: r, teammate }));
    learnFromStart(p, d);
    const row = league.standings.drivers[pid] || (league.standings.drivers[pid] = { points: 0, wins: 0, podiums: 0, starts: 0, finishes: [] });
    row.starts++;
    row.points += result.personPoints[pid] || 0;
  }
  league.roundsDone = round;
  events.push(...rollInjuries(world, leagueId, result, rngFor(world.universeSeed, day, `injury:${leagueId}`)));
  const sack = evaluateSackings(world, leagueId, rngFor(world.universeSeed, day, `sack:${leagueId}`), { day, p: sackP });
  events.push(...sack);
  world.dayIndex = day;
  return { events, result, lineups, sack };
}

function assertSeatInvariant(world) {
  const seen = new Map();
  for (const tid of sortedIds(world.teams)) {
    const t = world.teams[tid];
    for (const pid of [...t.lineup.race, t.lineup.reserve, t.lineup.codriver].filter(Boolean)) {
      assert.ok(!seen.has(pid), `${pid} in ${seen.get(pid)} and ${tid}`);
      seen.set(pid, tid);
      assert.equal(world.people[pid].teamId, tid);
    }
  }
  const perPerson = {};
  for (const c of Object.values(world.contracts)) {
    assert.ok(!perPerson[c.personId], `${c.personId} has 2 contracts`);
    perPerson[c.personId] = c.id;
    assert.equal(world.people[c.personId].contractId, c.id);
  }
}

// ------------------------------------------------------------------ lineup

test('healthy lineup: race seats as signed, entrants follow §3.7 shapes', () => {
  const world = makeWorld({ leagues: DISCIPLINES.map((d) => [d, 1]) });
  for (const d of DISCIPLINES) {
    const tid = teamsOf(world, lid(d, 1))[0];
    const team = world.teams[tid];
    const res = resolveLineup(world, team, 1, mulberry32(1));
    assert.deepEqual(res.drivers, team.lineup.race);
    assert.equal(res.events.length, 0);
    assert.equal(res.unfilled, 0);
    if (d === 'rally') {
      assert.equal(res.entrants.length, 1);
      const e = res.entrants[0];
      assert.equal(e.entrantId, tid);
      assert.equal(e.driver.personId, team.lineup.race[0]);
      assert.equal(e.codriver.personId, team.lineup.codriver);
      assert.equal(e.driver.eff, effectiveSkill(world.people[team.lineup.race[0]], 'rally'));
    } else if (d === 'endurance') {
      assert.equal(res.entrants.length, 1);
      assert.equal(res.entrants[0].drivers.length, 3);
      assert.equal(res.entrants[0].class, team.class);
    } else {
      assert.equal(res.entrants.length, ROSTER[d].raceSeats);
      for (const e of res.entrants) {
        assert.equal(e.entrantId, e.personId);
        assert.equal(e.car, team.pace);
        assert.equal(e.eff, effectiveSkill(world.people[e.personId], d));
      }
    }
  }
});

test('injured driver: reserve fills (reserve_debut once), then a stand-in FA is signed and reused', () => {
  const world = makeWorld();
  const tid = teamsOf(world, 'gp-1')[0];
  const team = world.teams[tid];
  const [a, b] = team.lineup.race;
  world.people[a].injury = { kind: 'injury', roundsOut: 2 };
  const r1 = resolveLineup(world, team, { round: 3, dayIndex: 3 }, mulberry32(1));
  assert.deepEqual(r1.drivers, [b, team.lineup.reserve]);
  assert.deepEqual(r1.sitOut, [a]);
  assert.deepEqual(r1.events.map((e) => e.type), ['reserve_debut']);
  assert.equal(r1.events[0].data.driver.id, team.lineup.reserve);
  assert.equal(r1.events[0].data.replaced.id, a);
  assert.equal(r1.transfers.length, 0);
  // reserve has now started in this league-season → no repeat debut event
  world.leagues['gp-1'].standings.drivers[team.lineup.reserve] = { starts: 1, points: 0, wins: 0, podiums: 0, finishes: [] };
  assert.equal(resolveLineup(world, team, 4, mulberry32(1)).events.length, 0);

  // both race drivers out → reserve + best FA by projectedSkill
  world.people[b].injury = { kind: 'illness', roundsOut: 1 };
  const expectedFa = freeAgentCandidates(world, team, 'driver')[0];
  const best = sortedIds(world.people).filter((id) => world.people[id].status === 'free_agent' && world.people[id].role === 'driver')
    .sort((x, y) => projectedSkill(world.people[y], 'gp') - projectedSkill(world.people[x], 'gp'))[0];
  assert.equal(expectedFa, best);
  const r2 = resolveLineup(world, team, { round: 5, dayIndex: 5 }, mulberry32(1));
  assert.deepEqual(r2.drivers, [team.lineup.reserve, expectedFa]);
  assert.deepEqual(r2.events.map((e) => e.type), ['standin_debut']);
  const fa = world.people[expectedFa];
  assert.equal(fa.status, 'active');
  assert.equal(fa.seat, 'standin');
  assert.equal(fa.teamId, tid);
  const k = world.contracts[fa.contractId];
  assert.equal(k.seat, 'standin');
  assert.equal(k.endSeason, world.season);
  assert.equal(k.signedDay, 5);
  assert.equal(r2.transfers.length, 1);
  assert.equal(r2.transfers[0].type, 'standin');
  assert.equal(r2.transfers[0].window, 'emergency');
  assert.equal(r2.transfers[0].to_team_id, tid);
  assert.match(r2.transfers[0].id, /^x\d{6}$/);
  assert.match(k.id, /^k\d{6}$/);
  assert.deepEqual(teamStandins(world, tid), [expectedFa]);
  // next round: same stand-in reused, no new contract
  const nContracts = Object.keys(world.contracts).length;
  const r3 = resolveLineup(world, team, 6, mulberry32(1));
  assert.deepEqual(r3.drivers, [team.lineup.reserve, expectedFa]);
  assert.equal(r3.transfers.length, 0);
  assert.equal(Object.keys(world.contracts).length, nContracts);
  assertSeatInvariant(world);
});

test('a banned league is respected by stand-in signings (and only that league)', () => {
  const world = makeWorld({ leagues: [['gp', 1], ['gp', 2]], reserves: false });
  const t1 = world.teams[teamsOf(world, 'gp-1')[0]];
  const t2 = world.teams[teamsOf(world, 'gp-2')[0]];
  const best = freeAgentCandidates(world, t1, 'driver')[0];
  world.people[best].bannedLeagueThisSeason = 'gp-1';
  assert.ok(!freeAgentCandidates(world, t1, 'driver').includes(best));
  world.people[t1.lineup.race[0]].injury = { kind: 'injury', roundsOut: 3 };
  const r1 = resolveLineup(world, t1, 2, mulberry32(1));
  assert.ok(!r1.drivers.includes(best));
  assert.equal(r1.drivers.length, 2);
  world.people[t2.lineup.race[0]].injury = { kind: 'injury', roundsOut: 3 };
  const r2 = resolveLineup(world, t2, 2, mulberry32(1));
  assert.ok(r2.drivers.includes(best), 'other league may sign the banned driver');
  // someone who already started in gp-1 this season cannot stand in for another gp-1 team
  const raced = freeAgentCandidates(world, t1, 'driver')[0];
  world.leagues['gp-1'].standings.drivers[raced] = { starts: 3, points: 0, wins: 0, podiums: 0, finishes: [] };
  assert.ok(!freeAgentCandidates(world, t1, 'driver').includes(raced));
});

test('endurance runs 2 drivers when no reserve or FA is available; rally co-driver is replaced', () => {
  const world = makeWorld({ leagues: [['endurance', 1], ['rally', 1]], faPerDiscipline: 0, faCodrivers: 1, reserves: false });
  const et = world.teams[teamsOf(world, 'endurance-1')[0]];
  world.people[et.lineup.race[1]].injury = { kind: 'injury', roundsOut: 2 };
  const er = resolveLineup(world, et, 1, mulberry32(1));
  assert.equal(er.drivers.length, 2);
  assert.equal(er.shortCrew, true);
  assert.equal(er.entrants[0].drivers.length, 2);
  const rt = world.teams[teamsOf(world, 'rally-1')[0]];
  const oldCd = rt.lineup.codriver;
  world.people[oldCd].injury = { kind: 'illness', roundsOut: 1 };
  const rr = resolveLineup(world, rt, 1, mulberry32(1));
  assert.notEqual(rr.codriver, oldCd);
  assert.equal(world.people[rr.codriver].role, 'codriver');
  assert.equal(rr.entrants[0].codriver.personId, rr.codriver);
  assert.equal(rr.unfilled, 0);
  // the FA co-driver pool is now empty: a second team falls back to an FA driver… none either → unfilled
  const rt2 = world.teams[teamsOf(world, 'rally-1')[1]];
  world.people[rt2.lineup.codriver].injury = { kind: 'illness', roundsOut: 1 };
  const rr2 = resolveLineup(world, rt2, 1, mulberry32(1));
  assert.equal(rr2.codriver, null);
  assert.equal(rr2.unfilled, 1);
  assert.equal(rr2.entrants.length, 0);
});

test('lineups always fill race seats (fuzz: random injuries in all 20 leagues)', () => {
  const leagues = DISCIPLINES.flatMap((d) => [1, 2, 3, 4].map((t) => [d, t]));
  for (let trial = 0; trial < 30; trial++) {
    const world = makeWorld({ leagues, seed: 100 + trial, faPerDiscipline: 40, faCodrivers: 15 });
    const rng = mulberry32(trial);
    for (const pid of sortedIds(world.people)) {
      if (world.people[pid].teamId && chance(rng, 0.15)) world.people[pid].injury = { kind: 'injury', roundsOut: randInt(rng, 1, 5) };
    }
    for (const [d, t] of leagues) {
      for (const tid of teamsOf(world, lid(d, t))) {
        const team = world.teams[tid];
        const res = resolveLineup(world, team, { round: 4, dayIndex: 4 }, rng);
        assert.equal(res.unfilled, 0, `${tid} ${d}`);
        assert.equal(res.drivers.length, ROSTER[d].raceSeats);
        assert.equal(new Set(res.drivers).size, res.drivers.length);
        for (const pid of res.drivers) assert.ok(!world.people[pid].injury);
        if (d === 'rally') assert.ok(res.codriver && !world.people[res.codriver].injury);
        if (d === 'endurance' || d === 'rally') assert.equal(res.entrants.length, 1);
        else assert.equal(res.entrants.length, ROSTER[d].raceSeats);
      }
    }
    assertSeatInvariant(world);
  }
});

// ------------------------------------------------------------------ injury

test('rollInjuries: crash injury and illness rates, duration 1–5 mostly 1–2', () => {
  let crashInj = 0, crashN = 0, ill = 0, finN = 0;
  const durations = [];
  for (let i = 0; i < 50; i++) {
    const world = makeWorld({ faPerDiscipline: 0 });
    const ids = sortedIds(world.people).filter((id) => world.people[id].seat === 'race');
    const classified = {};
    ids.forEach((id, k) => { classified[id] = { rank: k < 4 ? null : k, expectedRank: k + 1, fieldSize: ids.length, status: k < 4 ? 'DNF_CRASH' : 'FIN' }; });
    const ev = rollInjuries(world, 'gp-1', { classified }, rngFor(i, 1, 'injury:gp-1'));
    crashN += 4; finN += ids.length - 4;
    for (const e of ev) {
      const id = e.entities[0];
      const p = world.people[id];
      assert.equal(p.injury.kind, e.type);
      assert.equal(p.morale, MORALE.NEUTRAL + MORALE.INJURED);
      durations.push(p.injury.roundsOut);
      if (e.type === 'injury') { crashInj++; assert.equal(classified[id].status, 'DNF_CRASH'); } else ill++;
    }
  }
  // rate loop on one world, resetting injuries between rolls
  const world = makeWorld({ faPerDiscipline: 0 });
  const ids = sortedIds(world.people).filter((id) => world.people[id].seat === 'race');
  crashInj = 0; crashN = 0; ill = 0; finN = 0;
  for (let i = 0; i < 6000; i++) {
    for (const id of ids) world.people[id].injury = null;
    const classified = {};
    ids.forEach((id, k) => { classified[id] = { rank: k, expectedRank: k + 1, fieldSize: ids.length, status: k < 4 ? 'DNF_CRASH' : 'FIN' }; });
    for (const e of rollInjuries(world, 'gp-1', { classified }, rngFor(i, 1, 'injury:gp-1'))) {
      durations.push(world.people[e.entities[0]].injury.roundsOut);
      if (e.type === 'injury') crashInj++; else ill++;
    }
    crashN += 4; finN += ids.length - 4;
  }
  assert.ok(Math.abs(crashInj / crashN - INJURY.CRASH_INJURY_P.gp) < 0.02, `crash injury ${crashInj / crashN}`);
  assert.ok(ill / finN > 0.0008 && ill / finN < 0.0035, `illness ${ill / finN}`);
  assert.ok(durations.every((x) => x >= 1 && x <= 5));
  const short = durations.filter((x) => x <= 2).length / durations.length;
  assert.ok(short > 0.5, `share 1–2 rounds ${short}`);
});

test('tickRecoveries: an injury with roundsOut = N misses exactly the next N rounds', () => {
  for (const N of [1, 2, 5]) {
    const world = makeWorld();
    const team = world.teams[teamsOf(world, 'gp-1')[0]];
    const pid = team.lineup.race[0];
    world.people[pid].injury = { kind: 'injury', roundsOut: N };
    let missed = 0;
    let returned = null;
    for (let round = 2; round <= 10; round++) {
      const ev = tickRecoveries(world);
      if (ev.length) { assert.equal(ev[0].type, 'return_from_injury'); assert.deepEqual(ev[0].entities, [pid, team.id]); returned = round; }
      const res = resolveLineup(world, team, round, mulberry32(round));
      if (!res.drivers.includes(pid)) missed++;
    }
    assert.equal(missed, N);
    assert.equal(returned, N + 2);
  }
});

// ------------------------------------------------------------------ sacking

function primeAtRisk(world, pid, { starts = 6, residuals = [-6, -5, -7, -4, -6, -5], morale = 20 } = {}) {
  const p = world.people[pid];
  p.recentResiduals = residuals;
  p.morale = morale;
  world.leagues[world.teams[p.teamId].leagueId].standings.drivers[pid] = { starts, points: 0, wins: 0, podiums: 0, finishes: [] };
}

test('sacking: terminated, severance, FA + banned, morale −20, reserve promoted', () => {
  const world = makeWorld();
  const tid = teamsOf(world, 'gp-1')[0];
  const team = world.teams[tid];
  const victim = team.lineup.race[0];
  const reserve = team.lineup.reserve;
  world.people[victim].skills.gp = 50;                                   // reserve (≈62) is clearly better
  world.contracts[world.people[victim].contractId].endSeason = SEASON;   // 0 seasons left → sack
  world.leagues['gp-1'].roundsDone = 8;
  primeAtRisk(world, victim);
  assert.equal(sackRisk(world, team, victim).atRisk, true);
  const records = { transfers: [], contractsEnded: [] };
  const cid = world.people[victim].contractId;
  const ev = evaluateSackings(world, 'gp-1', mulberry32(1), { p: 1, day: 8, records });
  assert.deepEqual(ev.map((e) => e.type).sort(), ['promotion_to_race', 'sacking']);
  const p = world.people[victim];
  assert.equal(p.status, 'free_agent');
  assert.equal(p.teamId, null);
  assert.equal(p.contractId, null);
  assert.equal(p.bannedLeagueThisSeason, 'gp-1');
  assert.equal(p.morale, MORALE.MIN);           // 20 − 20 clamps at 5
  assert.equal(world.contracts[cid], undefined);
  assert.equal(records.contractsEnded.length, 1);
  assert.equal(records.contractsEnded[0].status, 'terminated');
  assert.equal(records.contractsEnded[0].ended_day, 8);
  assert.equal(team.budgetUsed, 0.5 * 10 * (8 / 16));   // 50% of the remaining half-season salary
  assert.equal(team.lineup.race[0], reserve);
  assert.equal(team.lineup.reserve, null);      // reserve slot vacated by the promotion
  assert.equal(world.people[reserve].seat, 'race');
  assert.deepEqual(records.transfers.map((t) => t.type).sort(), ['promotion_to_race', 'sacking']);
  assertBanAndRefill(world, team, victim);
});

function assertBanAndRefill(world, team, victim) {
  assertSeatInvariant(world);
  // banned from gp-1: no gp-1 team can sign the sacked driver even if they are the best FA
  world.people[victim].skills.gp = 99;
  for (const tid of teamsOf(world, 'gp-1')) assert.ok(!freeAgentCandidates(world, world.teams[tid], 'driver').includes(victim));
}

test('demotion when ≥ 2 seasons are left: swap with the reserve', () => {
  const world = makeWorld();
  const team = world.teams[teamsOf(world, 'gp-1')[1]];
  const victim = team.lineup.race[1];
  const reserve = team.lineup.reserve;
  world.people[victim].skills.gp = 50;
  world.contracts[world.people[victim].contractId].endSeason = SEASON + 2;
  primeAtRisk(world, victim);
  const records = { transfers: [], contractsEnded: [] };
  const ev = evaluateSackings(world, 'gp-1', mulberry32(1), { p: 1, records });
  assert.deepEqual(ev.map((e) => e.type).sort(), ['demotion_to_reserve', 'promotion_to_race']);
  assert.equal(team.lineup.race[1], reserve);
  assert.equal(team.lineup.reserve, victim);
  assert.equal(world.people[victim].seat, 'reserve');
  assert.equal(world.contracts[world.people[victim].contractId].seat, 'reserve');
  assert.equal(world.people[victim].teamId, team.id);
  assert.equal(world.people[victim].morale, MORALE.MIN);   // 20 − 15 = 5
  assert.equal(records.contractsEnded.length, 0);
  assertSeatInvariant(world);
});

test('not at risk unless every condition holds', () => {
  const base = () => {
    const world = makeWorld();
    const team = world.teams[teamsOf(world, 'gp-1')[0]];
    const pid = team.lineup.race[0];
    world.people[pid].skills.gp = 50;
    primeAtRisk(world, pid);
    return { world, team, pid };
  };
  let c = base(); assert.equal(sackRisk(c.world, c.team, c.pid).atRisk, true);
  c = base(); primeAtRisk(c.world, c.pid, { starts: 5 }); assert.equal(sackRisk(c.world, c.team, c.pid).atRisk, false);
  c = base(); primeAtRisk(c.world, c.pid, { morale: 30 }); assert.equal(sackRisk(c.world, c.team, c.pid).atRisk, false);
  c = base(); primeAtRisk(c.world, c.pid, { residuals: [-4, -4, -4, -4, -4, -4] }); assert.equal(sackRisk(c.world, c.team, c.pid).atRisk, false);
  c = base(); c.world.people[c.pid].skills.gp = 95;  // nobody better available
  assert.equal(sackRisk(c.world, c.team, c.pid).atRisk, false);
  assert.deepEqual(evaluateSackings(c.world, 'gp-1', mulberry32(1), { p: 1 }), []);
  // P = 0 → never acts even when at risk
  c = base(); assert.deepEqual(evaluateSackings(c.world, 'gp-1', mulberry32(1), { p: 0 }), []);
  assert.equal(SACK.P_ROUND, 0.15); assert.equal(SACK.P_MIDSEASON, 0.5);
});

test('synthetic league over 16 rounds: 0–2 sackings/demotions, lineups full, invariants hold, deterministic', () => {
  const summary = (seed) => {
    const world = makeWorld({ leagues: [['gp', 1], ['gp', 3]], seed, faPerDiscipline: 30 });
    let acted = { 'gp-1': 0, 'gp-3': 0 };
    const types = [];
    const teamOf = {};   // league-season: person → team they drove for
    for (let round = 1; round <= 16; round++) {
      for (const L of ['gp-1', 'gp-3']) {
        const { events, lineups, sack } = raceDay(world, L, round);
        acted[L] += sack.filter((e) => e.type === 'sacking' || e.type === 'demotion_to_reserve').length;
        types.push(...events.map((e) => e.type));
        for (const tid of Object.keys(lineups)) {
          const res = lineups[tid];
          assert.equal(res.drivers.length, 2, `${tid} round ${round}`);
          for (const pid of res.drivers) {
            const key = `${L}|${pid}`;
            assert.ok(!teamOf[key] || teamOf[key] === tid, `${pid} drove for 2 teams in ${L}`);
            teamOf[key] = tid;
          }
        }
        assertSeatInvariant(world);
      }
    }
    return { acted, types, hash: JSON.stringify(world) };
  };
  let total = 0;
  for (let seed = 1; seed <= 24; seed++) {
    const s = summary(seed);
    for (const [L, n] of Object.entries(s.acted)) {
      assert.ok(n >= 0 && n <= 2, `seed ${seed} ${L}: ${n} sackings/demotions`);
      total += n;
    }
  }
  assert.ok(total >= 1, 'the sacking mechanism fires at least once across 24 synthetic seasons');
  assert.equal(summary(3).hash, summary(3).hash);
  assert.notEqual(summary(3).hash, summary(4).hash);
});
