// T7 acceptance: seed generator, name pools, venues, people/team generation (DESIGN.md §3.12, §7 row T7).
// Run: node --no-warnings --import ./tests/sim/register.mjs --test tests/sim/seed.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import staticSeed from '../../src/sim/seed/static-seed.json' with { type: 'json' };
import * as solaris from '../../src/racingLeague/solaris/data.js';
import * as horizon from '../../src/racingLeague/horizon/data.js';
import * as ridgeline from '../../src/racingLeague/ridgeline/data.js';
// Country codes the sim must have name pools for (kept inline so this test does not depend on UI files).
const COUNTRY_NAMES = Object.fromEntries(
  ['ar','at','au','be','br','ca','ch','cz','de','dk','eg','es','fi','fr','gb','ie','in','is','it','jp','ke','kr','mx','nl','no','nz','pl','pt','se','us','za','cn','pe','cl','co','hu'].map((c) => [c, c]),
);

import { DISCIPLINES, TIERS, ROSTER, LEAGUES, BASE_YEAR, BANNED_SHORT_CODES, leagueId } from '../../src/sim/config/universe.js';
import { mulberry32 } from '../../src/sim/rng.js';
import { VENUES, STATIC_ROUND_MAP, VENUE_AFFINITY } from '../../src/sim/config/venues.js';
import {
  NAME_POOLS, POOL_CODES, NATIONALITY_WEIGHTS, BANNED_SURNAMES, GENDER_OVERRIDES, genderOfFirstName, splitName, drawName,
} from '../../src/sim/names/pools.js';
import { TEAM_WORDS, shortCode, generateTeamName } from '../../src/sim/names/teamNames.js';
import { LIVERIES, CAR_IMAGE_POOL, contrastRatio } from '../../src/sim/names/liveries.js';
import { generatePerson, generateTeam, makeTaken, SEED_SIM, PYRAMID } from '../../src/sim/people/generate.js';
import { fromStatic } from '../../src/sim/seed/fromStatic.js';
import { seedUniverse, generateLeagueRoster, FA_POOL } from '../../src/sim/seed/generate.js';
import { buildStaticSeed, serializeSeed } from '../../scripts/sim/export-static-seed.mjs';

const SEEDS = [1, 7, 42, 2031, 99991];
const universes = new Map(SEEDS.map((s) => [s, seedUniverse({ staticSeed, rng: mulberry32(s) })]));
const U = universes.get(42);
const teamsIn = (u, lid) => Object.values(u.teams).filter((t) => t.leagueId === lid);
const mean = (xs) => xs.reduce((a, b) => a + b, 0) / xs.length;
const byLegacy = (u) => Object.fromEntries(Object.values(u.people).filter((p) => p.legacyId).map((p) => [p.legacyId, p]));
const teamByLegacy = (u) => Object.fromEntries(Object.values(u.teams).filter((t) => t.legacyId).map((t) => [t.legacyId, t]));

// ---------------------------------------------------------------- static seed export

test('static-seed.json is the current export of the static data.js modules', async () => {
  const fresh = serializeSeed(await buildStaticSeed());
  const file = fileURLToPath(new URL('../../src/sim/seed/static-seed.json', import.meta.url));
  assert.equal(readFileSync(file, 'utf8'), fresh, 're-run scripts/sim/export-static-seed.mjs');
  assert.equal(staticSeed.gp.tier1.teams.length, 10);
  assert.equal(staticSeed.gp.tier2.teams.length, 6);
  assert.equal(staticSeed.endurance.tier1.teams.length, 8);
  assert.equal(staticSeed.rally.tier2.crews.length, 6);
  assert.equal(staticSeed.gp.tier1.season.races.length, 16);
  assert.equal(staticSeed.championsLeague.seeded.length, 8);
  assert.equal(staticSeed.worldCup.qualifiers.length, 15);
});

// ---------------------------------------------------------------- roster sizes

test('exactly the §3.1 roster sizes for all 20 leagues (every seed)', () => {
  for (const [seed, u] of universes) {
    assert.equal(LEAGUES.length, 20);
    for (const l of LEAGUES) {
      const ts = teamsIn(u, l.id);
      const r = ROSTER[l.discipline];
      assert.equal(ts.length, r.teams, `${seed} ${l.id} team count`);
      for (const t of ts) {
        assert.equal(t.lineup.race.length, r.raceSeats, `${l.id} ${t.id} race seats`);
        assert.ok(t.lineup.reserve, `${l.id} ${t.id} has a reserve`);
        if (l.discipline === 'rally') assert.ok(t.lineup.codriver, `${t.id} has a co-driver`);
        else assert.equal(t.lineup.codriver, undefined);
        for (const pid of t.lineup.race) {
          const p = u.people[pid];
          assert.equal(p.teamId, t.id); assert.equal(p.seat, 'race'); assert.equal(p.role, 'driver'); assert.equal(p.status, 'active');
        }
        const res = u.people[t.lineup.reserve];
        assert.equal(res.seat, 'reserve'); assert.equal(res.teamId, t.id); assert.equal(res.role, 'driver');
        if (t.lineup.codriver) {
          const c = u.people[t.lineup.codriver];
          assert.equal(c.role, 'codriver'); assert.equal(c.seat, 'codriver'); assert.deepEqual(Object.keys(c.skills), ['rally']);
        }
      }
      if (l.discipline === 'endurance') {
        assert.equal(ts.filter((t) => t.class === 'Prototype').length, 4, `${l.id} prototypes`);
        assert.equal(ts.filter((t) => t.class === 'GT').length, 4, `${l.id} GT`);
      }
      const shorts = ts.map((t) => t.short);
      assert.equal(new Set(shorts).size, shorts.length, `${l.id} shorts unique`);
      for (const s of shorts) { assert.match(s, /^[A-Z]{3}$/); assert.ok(!BANNED_SHORT_CODES.includes(s)); }
      const cars = ts.map((t) => t.carNumber);
      assert.ok(cars.every(Number.isInteger)); assert.equal(new Set(cars).size, cars.length, `${l.id} car numbers unique`);
      const liveries = ts.map((t) => t.colors.join('|').toLowerCase());
      assert.equal(new Set(liveries).size, liveries.length, `${l.id} liveries unique`);
      if (['gp', 'touring', 'drift'].includes(l.discipline)) {
        const nums = ts.flatMap((t) => [...t.lineup.race, t.lineup.reserve]).map((pid) => u.people[pid].number);
        assert.ok(nums.every(Number.isInteger)); assert.equal(new Set(nums).size, nums.length, `${l.id} driver numbers unique`);
      }
    }
  }
});

test('ids, contracts, FA pool and budgets are consistent', () => {
  for (const u of universes.values()) {
    const people = Object.values(u.people);
    for (const p of people) assert.match(p.id, /^p\d{5}$/);
    for (const t of Object.values(u.teams)) assert.match(t.id, /^t\d{4}$/);
    assert.equal(u.counters.person, people.length);
    assert.equal(u.counters.team, 184);
    const seated = people.filter((p) => p.teamId);
    assert.equal(Object.keys(u.contracts).length, seated.length);
    const perPerson = new Map();
    for (const k of Object.values(u.contracts)) {
      assert.match(k.id, /^k\d{6}$/);
      perPerson.set(k.personId, (perPerson.get(k.personId) ?? 0) + 1);
      const p = u.people[k.personId];
      assert.equal(p.contractId, k.id); assert.equal(p.teamId, k.teamId); assert.equal(k.seat, p.seat);
      assert.ok(k.endSeason >= 1 && k.endSeason <= 3 && k.startSeason === 0);
      assert.ok(k.salary > 0 && k.releaseClause > 0);
    }
    assert.ok([...perPerson.values()].every((n) => n === 1), 'one contract per person');
    for (const t of Object.values(u.teams)) {
      assert.ok(t.budget > 0 && t.budgetUsed > 0 && t.budgetUsed <= t.budget, `${t.id} ${t.leagueId} budget ${t.budgetUsed}/${t.budget}`);
      assert.ok(t.prestige >= 0 && t.prestige <= 100);
      assert.ok(t.scouting >= 20 && t.scouting <= 80);
      assert.ok(t.reliability >= 40 && t.reliability <= 99);
    }
    const fa = people.filter((p) => p.status === 'free_agent');
    assert.ok(fa.every((p) => p.teamId === null && p.seat === null && p.contractId === null));
    for (const d of DISCIPLINES) {
      assert.equal(fa.filter((p) => p.primary === d && p.role === 'driver').length, FA_POOL.drivers, `${d} FA drivers`);
    }
    assert.equal(fa.filter((p) => p.role === 'codriver').length, FA_POOL.codrivers);
  }
});

// ---------------------------------------------------------------- static preservation

test('static ids, names and ratings are preserved via legacyId', () => {
  for (const u of universes.values()) {
    const P = byLegacy(u);
    const T = teamByLegacy(u);
    const checkTeams = (list, discipline, tier) => {
      for (const st of list) {
        const t = T[st.id];
        assert.ok(t, `team ${st.id}`);
        assert.equal(t.leagueId, leagueId(discipline, tier));
        assert.equal(t.name, st.name); assert.equal(t.short, st.short); assert.equal(t.country, st.country);
        assert.equal(t.principal, st.principal); assert.equal(t.pace, st.pace); assert.equal(t.carImageId, st.carImageId);
        assert.deepEqual(t.colors, [st.colorPrimary, st.colorSecondary]);
        if (discipline === 'endurance') { assert.equal(t.class, st.class); assert.equal(t.carNumber, st.car); }
      }
    };
    const checkDrivers = (list, discipline) => {
      for (const sd of list) {
        const p = P[sd.id];
        assert.ok(p, `driver ${sd.id}`);
        assert.equal(p.name, sd.name); assert.equal(`${p.first} ${p.last}`, sd.name);
        assert.equal(p.nationality, sd.nationality); assert.equal(p.skills[discipline], sd.skill);
        assert.equal(p.primary, discipline); assert.equal(p.birthYear, BASE_YEAR - sd.age);
        assert.equal(p.teamId, T[sd.teamId].id); assert.equal(p.seat, 'race');
        assert.equal(p.number, sd.number ?? null); assert.equal(p.note, sd.note ?? '');
        assert.equal(p.gender, GENDER_OVERRIDES[p.first]);
      }
    };
    checkTeams(solaris.TEAMS, 'gp', 1); checkTeams(solaris.TIER2_TEAMS, 'gp', 2);
    checkDrivers(solaris.DRIVERS, 'gp'); checkDrivers(solaris.TIER2_DRIVERS, 'gp');
    checkTeams(horizon.TEAMS, 'endurance', 1); checkTeams(horizon.TIER2_TEAMS, 'endurance', 2);
    checkDrivers(horizon.DRIVERS, 'endurance'); checkDrivers(horizon.TIER2_DRIVERS, 'endurance');
    for (const [crews, tier] of [[ridgeline.CREWS, 1], [ridgeline.TIER2_CREWS, 2]]) {
      for (const c of crews) {
        const t = T[c.id];
        assert.equal(t.leagueId, leagueId('rally', tier)); assert.equal(t.name, c.team); assert.equal(t.pace, c.pace);
        assert.equal(t.country, c.country); assert.equal(t.carImageId, c.carImageId);
        assert.deepEqual(t.colors, [c.colorPrimary, c.colorSecondary]);
        const d = P[`${c.id}:driver`];
        const co = P[`${c.id}:codriver`];
        assert.equal(d.name, c.driver); assert.equal(d.nationality, c.driverNat); assert.equal(d.skills.rally, c.pace);
        assert.equal(d.affinity.rally, c.strongSurface); assert.equal(d.role, 'driver');
        assert.equal(co.name, c.coDriver); assert.equal(co.nationality, c.coDriverNat); assert.equal(co.role, 'codriver');
        assert.ok(Math.abs(co.skills.rally - (c.pace - 4)) < 10);
        assert.deepEqual(t.lineup.race, [d.id]); assert.equal(t.lineup.codriver, co.id);
        assert.equal(d.gender, GENDER_OVERRIDES[d.first]); assert.equal(co.gender, GENDER_OVERRIDES[co.first]);
      }
    }
    // Consistency rule: "Steady points scorer" / "Consistency specialist" get the +15 bonus on average.
    assert.ok(P.d16.consistency > 60 + 0.5 * (73 - 70)); // steady
    assert.ok(P.d11.consistency > 60 + 0.5 * (80 - 70)); // consistency specialist
  }
  // GENDER_OVERRIDES covers every static first name.
  const firsts = [
    ...[solaris.DRIVERS, solaris.TIER2_DRIVERS, horizon.DRIVERS, horizon.TIER2_DRIVERS].flat().map((d) => splitName(d.name).first),
    ...[ridgeline.CREWS, ridgeline.TIER2_CREWS].flat().flatMap((c) => [splitName(c.driver).first, splitName(c.coDriver).first]),
  ];
  for (const f of firsts) assert.ok(GENDER_OVERRIDES[f], `GENDER_OVERRIDES lacks ${f}`);
  assert.deepEqual(splitName('Pieter van Dam'), { first: 'Pieter', last: 'van Dam' });
  assert.deepEqual(splitName('Ana Beatriz Souza'), { first: 'Ana Beatriz', last: 'Souza' });
  assert.deepEqual(splitName("Finn O'Sullivan"), { first: 'Finn', last: "O'Sullivan" });
});

test('season-0 history maps every static round to sim ids', () => {
  const { history, people, teams } = U;
  assert.deepEqual(Object.keys(history.seasons).sort(), ['endurance-1', 'endurance-2', 'gp-1', 'gp-2', 'rally-1', 'rally-2']);
  const gp1 = history.seasons['gp-1'];
  assert.equal(gp1.rounds.length, 16); assert.equal(gp1.label, 'Season VIII · 2031');
  for (const r of gp1.rounds) {
    assert.ok(r.compact.raceOrder.every((pid) => people[pid]?.teamId && teams[people[pid].teamId].leagueId === 'gp-1'));
    assert.ok(people[r.compact.fastestLapDriver]);
    assert.ok(Object.keys(r.compact.racePoints).every((pid) => people[pid]));
    assert.equal(r.compact.round, r.round);
  }
  assert.equal(people[gp1.final.drivers[0].id].legacyId, solaris.SEASON.finalDriverStandings[0].id);
  assert.equal(gp1.final.drivers[0].points, solaris.SEASON.finalDriverStandings[0].points);
  const en1 = history.seasons['endurance-1'];
  assert.equal(en1.rounds.length, 8);
  for (const r of en1.rounds) {
    for (const cls of ['Prototype', 'GT']) assert.ok(r.compact.classOrders[cls].every((tid) => teams[tid].class === cls));
    assert.equal(r.calendarRound, STATIC_ROUND_MAP.endurance[r.round]);
  }
  const rl2 = history.seasons['rally-2'];
  for (const r of rl2.rounds) for (const tid of r.compact.overallOrder) assert.equal(people[r.compact.lineups[tid].codriver].role, 'codriver');
  const cl = history.cross.championsLeague;
  assert.equal(cl.qualifiers.length, 8);
  for (const q of cl.qualifiers) assert.equal(people[q.personId].name, q.name);
  for (const q of history.cross.worldCup.qualifiers) assert.equal(people[q.personId].name, q.name);
});

// ---------------------------------------------------------------- pyramid

test('tier means strictly decrease (pace and race-seat skill) and T4 is younger than T1', () => {
  const ageOf = (u, pid) => BASE_YEAR - u.people[pid].birthYear;
  for (let s = 1; s <= 40; s++) {
    const u = universes.get(s) ?? seedUniverse({ staticSeed, rng: mulberry32(s) });
    for (const d of DISCIPLINES) {
      const stats = TIERS.map((t) => {
        const ts = teamsIn(u, leagueId(d, t));
        const pids = ts.flatMap((x) => x.lineup.race);
        return { pace: mean(ts.map((x) => x.pace)), skill: mean(pids.map((pid) => u.people[pid].skills[d])), age: mean(pids.map((pid) => ageOf(u, pid))) };
      });
      for (let t = 0; t < 3; t++) {
        assert.ok(stats[t].pace > stats[t + 1].pace, `seed ${s} ${d} pace T${t + 1} ${stats[t].pace} > T${t + 2} ${stats[t + 1].pace}`);
        assert.ok(stats[t].skill > stats[t + 1].skill, `seed ${s} ${d} skill T${t + 1} > T${t + 2}`);
      }
      assert.ok(stats[3].age < stats[0].age, `seed ${s} ${d} T4 age ${stats[3].age} < T1 ${stats[0].age}`);
      // tierMeans matches the recomputation
      TIERS.forEach((t, i) => {
        assert.ok(Math.abs(u.tierMeans[leagueId(d, t)].pace - stats[i].pace) < 0.06);
        assert.ok(Math.abs(u.tierMeans[leagueId(d, t)].skill - stats[i].skill) < 0.06);
      });
    }
  }
  // Generated leagues land near the §3.12 targets.
  for (const d of ['touring', 'drift']) {
    for (const t of TIERS) {
      const m = U.tierMeans[leagueId(d, t)];
      assert.ok(Math.abs(m.skill - PYRAMID[t].skill[0]) < 1.5, `${d}-${t} skill ${m.skill}`);
      assert.ok(Math.abs(m.pace - PYRAMID[t].pace[0]) < 2.5, `${d}-${t} pace ${m.pace}`);
    }
  }
  // Generated teams inside a league are created in pace order.
  for (const l of LEAGUES) {
    const gen = teamsIn(U, l.id).filter((t) => !t.legacyId).sort((a, b) => (a.id < b.id ? -1 : 1));
    for (let i = 1; i < gen.length; i++) assert.ok(gen[i - 1].pace >= gen[i].pace, `${l.id} pace order`);
  }
});

// ---------------------------------------------------------------- names

test('all person names are universe-unique; generated names avoid banned surnames', () => {
  for (const u of universes.values()) {
    const names = Object.values(u.people).map((p) => p.name);
    assert.equal(new Set(names).size, names.length, 'person names unique');
    const principals = Object.values(u.teams).map((t) => t.principal);
    const nameSet = new Set(names);
    assert.ok(principals.every((n) => !nameSet.has(n)), 'principals never share a person name');
    const teamNames = Object.values(u.teams).map((t) => t.name);
    assert.equal(new Set(teamNames).size, teamNames.length, 'team names unique');
    for (const p of Object.values(u.people)) {
      if (p.legacyId) continue;
      assert.ok(!BANNED_SURNAMES.includes(p.last), `${p.name}`);
      assert.ok(['m', 'f'].includes(p.gender));
      assert.ok(NAME_POOLS[p.nationality], p.nationality);
    }
  }
  const fem = Object.values(U.people).filter((p) => !p.legacyId && p.gender === 'f').length;
  const gen = Object.values(U.people).filter((p) => !p.legacyId).length;
  assert.ok(fem / gen > 0.22 && fem / gen < 0.38, `female share ${fem / gen}`);
});

test('every nationality code has a pool with ≥ 40 / 40 / 60 entries', () => {
  const required = [...Object.keys(COUNTRY_NAMES), 'ws', 'ph', 'ma', 'gh', 'kr'];
  const staticNats = [
    ...[solaris.DRIVERS, solaris.TIER2_DRIVERS, horizon.DRIVERS, horizon.TIER2_DRIVERS].flat().map((d) => d.nationality),
    ...[ridgeline.CREWS, ridgeline.TIER2_CREWS].flat().flatMap((c) => [c.driverNat, c.coDriverNat]),
  ];
  for (const c of [...required, ...staticNats]) assert.ok(NAME_POOLS[c], `pool for ${c}`);
  assert.ok(Object.keys(COUNTRY_NAMES).length >= 36);
  for (const c of POOL_CODES) {
    const p = NAME_POOLS[c];
    assert.ok(p.m.length >= 40, `${c} m ${p.m.length}`);
    assert.ok(p.f.length >= 40, `${c} f ${p.f.length}`);
    assert.ok(p.last.length >= 60, `${c} last ${p.last.length}`);
    if (p.lastF) assert.equal(p.lastF.length, p.last.length, `${c} lastF aligned`);
    assert.equal(new Set(p.m).size, p.m.length); assert.equal(new Set(p.f).size, p.f.length);
    assert.ok(typeof p.adj === 'string' && p.adj && typeof p.name === 'string' && p.name);
    for (const l of [...p.last, ...(p.lastF ?? [])]) assert.ok(!BANNED_SURNAMES.includes(l), `${c} uses banned surname ${l}`);
    for (const n of [...p.m, ...p.f, ...p.last]) assert.ok(n.trim() === n && n.length > 0);
  }
  for (const d of DISCIPLINES) {
    assert.deepEqual(Object.keys(NATIONALITY_WEIGHTS[d]).sort(), POOL_CODES);
  }
  // Discipline flavour: rally weights the Nordic/Baltic countries above others.
  assert.ok(NATIONALITY_WEIGHTS.rally.fi > NATIONALITY_WEIGHTS.rally.us);
  assert.ok(NATIONALITY_WEIGHTS.drift.jp > NATIONALITY_WEIGHTS.drift.it);
  assert.equal(NAME_POOLS.pl.lastF[NAME_POOLS.pl.last.indexOf('Kowalczyk')], 'Kowalczyk');
  assert.equal(NAME_POOLS.pl.lastF[NAME_POOLS.pl.last.indexOf('Wiśniewski')], 'Wiśniewska');
  assert.equal(NAME_POOLS.cz.lastF[NAME_POOLS.cz.last.indexOf('Novák')], 'Nováková');
  assert.equal(NAME_POOLS.is.lastF[NAME_POOLS.is.last.indexOf('Jónsson')], 'Jónsdóttir');
  assert.equal(genderOfFirstName('Sofie', 'no'), 'f');
  assert.equal(genderOfFirstName('Kwame', 'gh'), 'm');
});

test('name collisions re-draw, then fall back to a middle initial', () => {
  const taken = new Set();
  const rng = mulberry32(5);
  // Fill a tiny-looking space by pre-taking every name the rng would draw: simulate with a set that says "taken".
  const always = { has: (n) => !/ [A-Z]\. /.test(n) };
  const r = drawName(rng, 'fi', 'm', always);
  assert.match(r.name, /^\S+ [A-Z]\. \S+$/);
  const r2 = drawName(mulberry32(5), 'fi', 'm', taken);
  assert.equal(r2.name, `${r2.first} ${r2.last}`);
});

// ---------------------------------------------------------------- generatePerson / generateTeam

test('generatePerson follows the signature and rules', () => {
  const taken = new Set();
  const rng = mulberry32(11);
  const rookies = Array.from({ length: 400 }, () => generatePerson({ discipline: 'touring', tier: 4, role: 'driver', age: 18, skillMean: 34, skillSd: 6, rng, taken }));
  assert.equal(taken.size, 400);
  for (const p of rookies) {
    assert.equal(p.primary, 'touring'); assert.equal(p.birthYear, BASE_YEAR - 18);
    assert.deepEqual(Object.keys(p.skills), DISCIPLINES);
    assert.ok(p.potential >= p.skills.touring && p.potential <= 97);
    assert.ok(p.potential >= p.skills.touring + 10 || p.potential === 97);
    for (const d of DISCIPLINES) if (d !== 'touring') assert.ok(p.skills[d] < p.skills.touring + 10);
    assert.ok(Object.values(p.traits).every((v) => v >= 0 && v <= 1));
    assert.ok(VENUE_AFFINITY.gp.values.includes(p.affinity.gp) && VENUE_AFFINITY.touring.values.includes(p.affinity.touring));
    assert.equal(p.status, 'free_agent'); assert.equal(p.form, 0); assert.equal(p.morale, 55);
  }
  const m = mean(rookies.map((p) => p.skills.touring));
  assert.ok(Math.abs(m - 34) < 1.2, `rookie mean ${m}`);
  // Cross-discipline skill ordering follows similarity: touring→gp (0.75) above touring→rally (0.55).
  assert.ok(mean(rookies.map((p) => p.skills.gp)) > mean(rookies.map((p) => p.skills.rally)));

  const co = generatePerson({ discipline: 'rally', tier: 2, role: 'codriver', nationality: 'fi', skillMean: 50, skillSd: 5, rng, taken, id: 'p99999' });
  assert.deepEqual(Object.keys(co.skills), ['rally']); assert.equal(co.primary, 'rally'); assert.equal(co.nationality, 'fi');
  assert.equal(co.id, 'p99999'); assert.deepEqual(co.affinity, {});

  const a = generatePerson({ discipline: 'drift', tier: 1, skillMean: 80, skillSd: 7, rng: mulberry32(3), taken: new Set() });
  const b = generatePerson({ discipline: 'drift', tier: 1, skillMean: 80, skillSd: 7, rng: mulberry32(3), taken: new Set() });
  assert.deepEqual(a, b);
  const band = PYRAMID[1].ages;
  const age = BASE_YEAR - a.birthYear;
  assert.ok(age >= band[0] && age <= band[1]);
});

test('generateTeam follows the signature, liveries and car pools', () => {
  const taken = makeTaken();
  const rng = mulberry32(9);
  const ts = Array.from({ length: 12 }, () => generateTeam({ discipline: 'touring', tier: 3, rng, taken }));
  assert.equal(new Set(ts.map((t) => t.short)).size, 12);
  assert.equal(new Set(ts.map((t) => t.colors.join())).size, 12);
  assert.equal(new Set(ts.map((t) => t.name)).size, 12);
  for (const t of ts) {
    assert.equal(t.leagueId, 'touring-3'); assert.ok(/ (Touring|Racing)$/.test(t.name), t.name);
    assert.ok(CAR_IMAGE_POOL.touring.includes(t.carImageId));
    assert.deepEqual(t.lineup, { race: [], reserve: null }); assert.deepEqual(t.titles, []);
    assert.ok(NAME_POOLS[t.country]);
  }
  const gt = generateTeam({ discipline: 'endurance', tier: 2, cls: 'GT', rng, taken });
  assert.equal(gt.class, 'GT'); assert.ok(!/Prototypes$/.test(gt.name));
  const ra = generateTeam({ discipline: 'rally', tier: 4, rng, taken });
  assert.deepEqual(ra.lineup, { race: [], reserve: null, codriver: null });
  const dr = generateTeam({ discipline: 'drift', tier: 4, rng, taken });
  assert.ok(/(Drift Works|Slide Co\.|Drift Team)$/.test(dr.name));
  assert.equal(LIVERIES.length, 24);
  for (const [a, b] of LIVERIES) assert.ok(contrastRatio(a, b) >= 3, `${a}/${b} contrast ${contrastRatio(a, b).toFixed(2)}`);
  assert.ok(TEAM_WORDS.length >= 100);
  assert.equal(shortCode('Solar Racing', new Set(['SOL'])), 'SOA');
  assert.equal(shortCode('Solar Racing', new Set(['SOL', 'SOA', 'SOR'])), 'SLA');
  assert.ok(!BANNED_SHORT_CODES.includes(shortCode('Wec Racing', new Set())));
  const name = generateTeamName(mulberry32(1), 'gp', { takenNames: new Set() });
  assert.match(name, / (Racing|Grand Prix|Motorsport)$/);
});

test('generateLeagueRoster fills a league from scratch', () => {
  const taken = makeTaken();
  const counters = { person: 0, team: 0, contract: 0, bid: 0, saga: 0, transfer: 0 };
  const { teams, people } = generateLeagueRoster({ discipline: 'endurance', tier: 3, count: 8, existingNames: taken, rng: mulberry32(4), counters });
  assert.equal(teams.length, 8);
  assert.equal(people.length, 8 * (3 + 1));
  assert.deepEqual(teams.map((t) => t.class), ['Prototype', 'Prototype', 'Prototype', 'Prototype', 'GT', 'GT', 'GT', 'GT']);
  assert.equal(counters.team, 8); assert.equal(counters.person, 32);
  const rally = generateLeagueRoster({ discipline: 'rally', tier: 4, count: 8, existingNames: taken, rng: mulberry32(4), counters });
  assert.equal(rally.people.filter((p) => p.role === 'codriver').length, 8);
});

test('the optional model/rating.js SIM matches the seed copy (when T6 has landed)', async (t) => {
  const path = new URL('../../src/sim/model/rating.js', import.meta.url);
  if (!existsSync(fileURLToPath(path))) { t.skip('model/rating.js not landed yet'); return; }
  const rating = await import(path.href);
  if (!rating.SIM) { t.skip('rating.js has no SIM export'); return; }
  assert.deepEqual({ ...rating.SIM }, { ...SEED_SIM });
});

// ---------------------------------------------------------------- venues

test('venues: 16 per discipline, static ones included unchanged', () => {
  for (const d of DISCIPLINES) {
    const v = VENUES[d];
    assert.equal(v.length, 16, d);
    assert.deepEqual(v.map((x) => x.round), Array.from({ length: 16 }, (_, i) => i + 1));
    assert.equal(new Set(v.map((x) => x.name)).size, 16, `${d} names unique`);
    for (const x of v) assert.match(x.country, /^[a-z]{2}$/);
  }
  // GP: the 16 static races, unchanged, plus `type`.
  solaris.RACES.forEach((r, i) => {
    const { type, ...rest } = VENUES.gp[i];
    assert.deepEqual(rest, r);
    assert.ok(VENUE_AFFINITY.gp.values.includes(type));
  });
  // Endurance / rally: every static event present with all fields equal except round.
  for (const [d, list] of [['endurance', horizon.RACES], ['rally', ridgeline.RALLIES]]) {
    for (const r of list) {
      const mapped = VENUES[d][STATIC_ROUND_MAP[d][r.round] - 1];
      const { round: _a, ...want } = r;
      const { round: _b, ...got } = mapped;
      assert.deepEqual(got, want, `${d} ${r.name}`);
    }
    assert.equal(new Set(Object.values(STATIC_ROUND_MAP[d])).size, 8);
  }
  const en = VENUES.endurance;
  assert.equal(en[7].name, 'Sarthe Valley 24 Hours');
  const staticEn = new Set(horizon.RACES.map((r) => r.name));
  assert.ok(en.filter((x) => !staticEn.has(x.name) && x.hours === 12).length >= 1, 'an additional 12h');
  assert.equal(en.filter((x) => !staticEn.has(x.name)).length, 8);
  const surf = (s) => VENUES.rally.filter((x) => x.surface === s).length;
  assert.deepEqual([surf('Gravel'), surf('Tarmac'), surf('Snow')], [8, 5, 3]);
  assert.ok(VENUES.rally.every((x) => Number.isInteger(x.stages) && x.stages >= 12));
  assert.ok(VENUES.touring.every((x) => ['wet', 'dry'].includes(x.weather) && x.circuit));
  assert.ok(VENUES.touring.some((x) => x.weather === 'wet') && VENUES.touring.some((x) => x.weather === 'dry'));
  assert.ok(VENUES.drift.every((x) => ['high-speed', 'technical'].includes(x.style) && x.circuit));
  assert.ok(Object.isFrozen(VENUES.gp[0]));
});

// ---------------------------------------------------------------- determinism

test('deterministic for the same seed; different seeds differ', () => {
  const a = seedUniverse({ staticSeed, rng: mulberry32(42) });
  const b = seedUniverse({ staticSeed, rng: mulberry32(42) });
  assert.deepEqual(a, b);
  assert.equal(JSON.stringify(a), JSON.stringify(U));
  const c = universes.get(7);
  assert.notDeepEqual(a.people, c.people);
  // Static identity is seed-independent; only generated draws change.
  assert.equal(a.people.p00001.name, c.people.p00001.name);
  const fs1 = fromStatic(staticSeed, mulberry32(1));
  const fs2 = fromStatic(staticSeed, mulberry32(1));
  assert.deepEqual(fs1, fs2);
  assert.equal(Object.keys(fs1.teams).length, 10 + 6 + 8 + 4 + 8 + 6);
  assert.equal(Object.keys(fs1.people).length, 20 + 12 + 24 + 12 + 2 * (8 + 6));
  // The seed never mutates the static input.
  assert.equal(JSON.stringify(staticSeed), readFileSync(fileURLToPath(new URL('../../src/sim/seed/static-seed.json', import.meta.url)), 'utf8').trim());
});
