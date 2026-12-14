// T10: cross-league events (DESIGN.md §3.13) — Apex Champions League and Apex World Cup.
import test from 'node:test';
import assert from 'node:assert/strict';
import { register } from 'node:module';
import { existsSync } from 'node:fs';

import { DISCIPLINES, ROSTER, CYCLE, seasonStartDay, crossSeasonLabel } from '../../src/sim/config/universe.js';
import { mulberry32, gaussian, randInt, rngFor } from '../../src/sim/rng.js';

// ---------------------------------------------------------------- effectiveSkill (T6) fake until it lands
// Mirrors §3.5: skills[d] − adaptationPenalty + FORM_W*form + MORALE_W*(morale−50).
const SIM = {
  'gp|endurance': 0.85, 'gp|touring': 0.75, 'gp|rally': 0.45, 'gp|drift': 0.40,
  'endurance|touring': 0.80, 'endurance|rally': 0.50, 'endurance|drift': 0.45,
  'rally|touring': 0.55, 'rally|drift': 0.65, 'touring|drift': 0.60,
};
const sim = (a, b) => (a === b ? 1 : SIM[`${a}|${b}`] ?? SIM[`${b}|${a}`]);

const REAL_RATING = new URL('../../src/sim/model/rating.js', import.meta.url);
const USING_FAKE_RATING = !existsSync(REAL_RATING);
if (USING_FAKE_RATING) {
  const fake = `
    export function adaptationPenalty(p, d) { return d === p.primary ? 0 : 6 * Math.exp(-((p.starts && p.starts[d]) || 0) / 8); }
    export function effectiveSkill(p, d) {
      return (p.skills[d] ?? 0) - adaptationPenalty(p, d) + 0.5 * (p.form || 0) + 0.06 * ((p.morale ?? 50) - 50);
    }`;
  const fakeUrl = `data:text/javascript,${encodeURIComponent(fake)}`;
  const hook = `export async function resolve(s, c, next) {
    if (s.endsWith('/model/rating.js')) return { url: ${JSON.stringify(fakeUrl)}, shortCircuit: true };
    return next(s, c);
  }`;
  register(`data:text/javascript,${encodeURIComponent(hook)}`);
}

const Q = await import('../../src/sim/cross/qualify.js');
const CL = await import('../../src/sim/cross/championsLeague.js');
const WC = await import('../../src/sim/cross/worldCup.js');
const { effectiveSkill } = await import('../../src/sim/model/rating.js');

test(`effectiveSkill source: ${USING_FAKE_RATING ? 'local fake (T6 not landed)' : 'real src/sim/model/rating.js'}`, () => {
  assert.equal(typeof effectiveSkill, 'function');
});

// ---------------------------------------------------------------- synthetic tier-1 world
const NATS = ['gb', 'de', 'fr', 'it', 'jp', 'us', 'fi', 'es', 'br', 'au', 'nz', 'se'];
const SEATS = { gp: 2, endurance: 3, rally: 1, touring: 2, drift: 2 };

/** Five tier-1 leagues with a finished season `season`; standings follow skill plus noise. */
function makeWorld(seed, { season = 1 } = {}) {
  const rng = mulberry32(seed);
  const world = { universeSeed: seed, season, people: {}, teams: {}, leagues: {}, cross: {} };
  let pc = 0;
  let tc = 0;
  const newPerson = (d, role, skill) => {
    const id = `p${String(++pc).padStart(5, '0')}`;
    const skills = {};
    if (role === 'codriver') skills.rally = skill;
    else for (const x of DISCIPLINES) skills[x] = x === d ? skill : skill - 30 * (1 - sim(d, x)) + gaussian(rng, 3);
    world.people[id] = {
      id, name: `Driver ${id}`, first: 'Driver', last: id, gender: 'm',
      nationality: NATS[randInt(rng, 0, NATS.length - 1)], birthYear: 2000, role, primary: d,
      skills, starts: { [d]: 40 }, potential: 90, consistency: 60,
      affinity: {}, traits: { ambition: 0.5, loyalty: 0.5, greed: 0.5, disciplineLoyalty: 0.5 },
      form: gaussian(rng, 1.5), morale: 45 + randInt(rng, 0, 20), recentResiduals: [],
      status: 'active', injury: null, teamId: null, seat: null, contractId: null, number: pc, note: '',
      seasonsUnsigned: 0, bannedLeagueThisSeason: null,
    };
    return world.people[id];
  };
  for (const d of DISCIPLINES) {
    const lid = `${d}-1`;
    const league = { id: lid, discipline: d, tier: 1, season, calendar: [], roundsDone: 16, standings: { drivers: {}, teams: {} }, rounds: [] };
    world.leagues[lid] = league;
    const lineups = {};
    for (let t = 0; t < ROSTER[d].teams; t++) {
      const id = `t${String(++tc).padStart(4, '0')}`;
      const team = {
        id, discipline: d, leagueId: lid, name: `Team ${id}`, short: `T${tc}`, country: 'gb', principal: 'X',
        colors: ['#123456', '#abcdef'], carNumber: t + 1, carImageId: 100 + tc, pace: 80 - t, reliability: 85,
        prestige: 70, budget: 400, budgetUsed: 0, scouting: 50, lineup: { race: [], reserve: null }, titles: [],
      };
      world.teams[id] = team;
      const crew = [];
      for (let s = 0; s < SEATS[d]; s++) {
        const p = newPerson(d, 'driver', 72 + gaussian(rng, 6));
        p.teamId = id; p.seat = 'race';
        team.lineup.race.push(p.id);
        crew.push(p);
      }
      if (d === 'rally') {
        const co = newPerson(d, 'codriver', 70);
        co.teamId = id; co.seat = 'codriver';
        team.lineup.codriver = co.id;
        lineups[id] = { driver: crew[0].id, codriver: co.id };
        crew.push(co);
      }
      const teamPerf = team.pace + crew.filter((p) => p.role === 'driver').reduce((a, p) => a + p.skills[d], 0) / SEATS[d];
      const teamPts = Math.max(0, Math.round(2 * teamPerf - 200 + gaussian(rng, 40)));
      league.standings.teams[id] = { points: teamPts, wins: randInt(rng, 0, 3), podiums: 0, starts: 16, finishes: [] };
      for (const p of crew) {
        const pts = d === 'endurance' || d === 'rally'
          ? teamPts // car / crew points credited to every crew member
          : Math.max(0, Math.round(3 * p.skills[d] - 150 + gaussian(rng, 40)));
        league.standings.drivers[p.id] = { points: pts, wins: randInt(rng, 0, 3), podiums: 0, starts: 16, finishes: [] };
      }
    }
    if (d === 'rally') for (let r = 1; r <= 16; r++) league.rounds.push({ round: r, lineups });
  }
  return world;
}

const clone = (x) => structuredClone(x);
const tableTop = (world, d, n) => Q.tierOneDriverTable(world, d, world.season).slice(0, n);

// ---------------------------------------------------------------- qualify.js

test('tierOneDriverTable: sorted, ranked, no co-drivers; rally lists the crew driver from the round lineups', () => {
  const w = makeWorld(11);
  for (const d of DISCIPLINES) {
    const t = Q.tierOneDriverTable(w, d, 1);
    assert.ok(t.length > 0, d);
    t.forEach((row, i) => {
      assert.equal(row.rank, i + 1);
      if (i) assert.ok(t[i - 1].points >= row.points, `${d} sorted`);
      assert.equal(w.people[row.personId].role, 'driver');
    });
  }
  const rally = Q.tierOneDriverTable(w, 'rally', 1);
  assert.equal(rally.length, ROSTER.rally.teams);
  // Post-season seat change: the qualifier is still the person who drove the rallies.
  const top = rally[0];
  const w2 = clone(w);
  const stranger = Object.values(w2.people).find((p) => p.primary === 'gp');
  w2.teams[top.teamId].lineup.race = [stranger.id];
  assert.equal(Q.tierOneDriverTable(w2, 'rally', 1)[0].personId, top.personId);
  // Season mismatch (standings already reset) → empty table.
  assert.deepEqual(Q.tierOneDriverTable(w, 'gp', 2), []);
});

test('qualifier: legacy shape plus extras; rating is effectiveSkill in the primary discipline', () => {
  const w = makeWorld(12);
  const [row] = tableTop(w, 'endurance', 1);
  const q = Q.qualifier(w, row.personId, 'endurance', row.rank, row.points);
  const LEGACY = ['id', 'name', 'nationality', 'sourceLeague', 'sourceShort', 'teamName', 'teamColor', 'carImageId', 'rating', 'leaguePoints', 'leagueRank'];
  for (const k of LEGACY) assert.ok(k in q, k);
  assert.equal(q.id, `horizon-${row.personId}`);
  assert.equal(q.personId, row.personId);
  assert.equal(q.discipline, 'endurance');
  assert.equal(q.sourceLeague, 'World Endurance Championship');
  assert.equal(q.sourceShort, 'WEN');
  assert.equal(q.teamName, w.teams[w.people[row.personId].teamId].name);
  assert.equal(q.teamColor, '#123456');
  const p = w.people[row.personId];
  assert.ok(Math.abs(q.rating - effectiveSkill(p, p.primary)) < 0.01);
  assert.equal(q.leaguePoints, row.points);
  assert.equal(q.leagueRank, 1);
});

// ---------------------------------------------------------------- Champions League

test('CL: 8 unique qualifiers = five champions + three highest-rated runners-up', () => {
  for (const seed of [1, 2, 3, 4, 5]) {
    const w = makeWorld(seed);
    const qs = CL.selectQualifiers(w, 1);
    assert.equal(qs.length, 8);
    assert.equal(new Set(qs.map((q) => q.personId)).size, 8, 'unique persons');
    assert.equal(new Set(qs.map((q) => q.id)).size, 8, 'unique ids');
    const champs = DISCIPLINES.map((d) => tableTop(w, d, 1)[0].personId);
    for (const c of champs) assert.ok(qs.some((q) => q.personId === c), `champion ${c} qualified`);
    const runners = DISCIPLINES.map((d) => Q.qualifier(w, tableTop(w, d, 2)[1].personId, d, 2, 0))
      .sort((a, b) => b.rating - a.rating).slice(0, 3).map((q) => q.personId);
    assert.deepEqual(qs.filter((q) => !champs.includes(q.personId)).map((q) => q.personId).sort(), runners.sort());
    const counts = Object.values(Q.qualifierCounts(qs));
    assert.equal(counts.reduce((a, b) => a + b, 0), 8);
  }
});

test('CL: a person topping two tables is counted once and the field stays 8 unique', () => {
  const w = makeWorld(21);
  const gpChamp = tableTop(w, 'gp', 1)[0].personId;
  // Same person also tops the touring table (e.g. raced there after a mid-season move).
  w.leagues['touring-1'].standings.drivers[gpChamp] = { points: 99999, wins: 16, podiums: 16, starts: 8, finishes: [] };
  const qs = CL.selectQualifiers(w, 1);
  assert.equal(qs.length, 8);
  assert.equal(new Set(qs.map((q) => q.personId)).size, 8);
  const touringChamp = tableTop(w, 'touring', 2)[1].personId;
  assert.ok(qs.some((q) => q.personId === touringChamp && q.discipline === 'touring'), 'next touring driver promoted to champion slot');
});

test('CL: legacy-shaped BRACKET, seeding pattern, a discipline on every duel, winners advance', async () => {
  const legacy = await import('../../src/racingLeague/championsLeague/data.js');
  for (const seed of [7, 8, 9]) {
    const w = makeWorld(seed);
    const before = JSON.stringify(w);
    const { state, events } = CL.simulateEdition(w, 1, mulberry32(seed * 31));
    assert.equal(JSON.stringify(w), before, 'simulateEdition does not mutate the world');
    const view = CL.legacyView(state);
    assert.deepEqual(Object.keys(view).sort(), Object.keys(legacy).sort(), 'legacy export names');
    const B = view.BRACKET;
    assert.deepEqual(Object.keys(B).sort(), Object.keys(legacy.BRACKET).sort());
    assert.deepEqual(B.rounds.map((r) => r.length), [4, 2, 1]);
    for (const k of Object.keys(legacy.BRACKET.rounds[0][0])) assert.ok(k in B.rounds[0][0], `duel key ${k}`);
    for (const k of Object.keys(legacy.QUALIFIERS[0])) assert.ok(k in view.QUALIFIERS[0], `qualifier key ${k}`);
    // seeding
    assert.deepEqual(view.SEEDED.map((q) => q.seed), [1, 2, 3, 4, 5, 6, 7, 8]);
    for (let i = 1; i < 8; i++) assert.ok(view.SEEDED[i - 1].rating >= view.SEEDED[i].rating);
    assert.deepEqual(B.rounds[0].map((d) => [d.a.seed, d.b.seed]), [[1, 8], [4, 5], [3, 6], [2, 7]]);
    // disciplines
    assert.deepEqual(B.rounds[0].map((d) => d.discipline), ['gp', 'endurance', 'rally', 'touring']);
    assert.equal(B.rounds[1][0].discipline, 'drift');
    assert.ok(['gp', 'endurance', 'rally', 'touring'].includes(B.rounds[1][1].discipline));
    assert.ok(DISCIPLINES.includes(B.rounds[2][0].discipline));
    // duels
    for (const round of B.rounds) {
      for (const d of round) {
        assert.ok(d.winner.personId === d.a.personId || d.winner.personId === d.b.personId);
        assert.equal(d.winner.personId, (d.perfA >= d.perfB ? d.a : d.b).personId);
        assert.ok(Math.abs(d.margin - Math.abs(d.perfA - d.perfB)) < 0.011);
        assert.equal(d.marginLabel, CL.marginLabel(d.margin));
      }
    }
    assert.deepEqual(B.rounds[1].flatMap((d) => [d.a.personId, d.b.personId]), B.rounds[0].map((d) => d.winner.personId));
    assert.deepEqual([B.rounds[2][0].a.personId, B.rounds[2][0].b.personId], B.rounds[1].map((d) => d.winner.personId));
    assert.equal(B.champion.personId, B.rounds[2][0].winner.personId);
    assert.equal(view.CHAMPION, B.champion);
    assert.equal(view.SEASON_LABEL, crossSeasonLabel('championsLeague', 1));
    assert.equal(state.status, 'complete');
    // events
    assert.equal(events.filter((e) => e.type === 'cl_qualifiers').length, 1);
    assert.equal(events.filter((e) => e.type === 'cl_champion').length, 1);
    assert.equal(events.filter((e) => e.type === 'cl_duel' || e.type === 'cl_upset').length, 6);
    for (const e of events) {
      assert.ok(Number.isFinite(e.importance) && Array.isArray(e.entities) && e.data);
      for (const id of e.entities) assert.ok(w.people[id], 'entities are person ids');
    }
  }
  assert.equal(CL.marginLabel(1.99), 'Photo finish');
  assert.equal(CL.marginLabel(2), 'Close duel');
  assert.equal(CL.marginLabel(5), 'Clear win');
  assert.equal(CL.marginLabel(10), 'Dominant win');
});

test('CL: deterministic for the same rng, differs across rngs', () => {
  const w = makeWorld(5);
  const a = CL.simulateEdition(w, 1, mulberry32(99));
  const b = CL.simulateEdition(clone(w), 1, mulberry32(99));
  assert.deepEqual(a, b);
  const champs = new Set();
  for (let s = 0; s < 20; s++) champs.add(CL.simulateEdition(w, 1, mulberry32(s)).state.bracket.champion.personId);
  assert.ok(champs.size > 1);
});

test('CL: runDay — no-op outside days 19–21, QF/SF/Final on 19/20/21, idempotent, survives JSON round-trip', () => {
  const w = makeWorld(31);
  const start = seasonStartDay(1);
  const dayOf = (cd) => start - 1 + cd;
  for (const cd of [1, 9, 18, 22, 28]) {
    const out = CL.runDay(w, dayOf(cd), rngFor(1, dayOf(cd), 'cross:championsLeague'));
    assert.deepEqual(out, { events: [], records: [] });
  }
  assert.equal(w.cross.championsLeague, undefined);

  // Frozen on the finale day.
  const fr = CL.freezeQualifiers(w, 1, { dayIndex: dayOf(CYCLE.finaleDay) });
  assert.equal(fr.events[0].type, 'cl_qualifiers');
  assert.equal(w.cross.championsLeague.status, 'qualified');
  assert.equal(fr.records[0].event_id, 'championsLeague');

  // Reference: whole edition run day by day on a JSON round-tripped world.
  let world = JSON.parse(JSON.stringify(w));
  const statuses = [];
  CYCLE.championsLeagueDays.forEach((cd, i) => {
    world = JSON.parse(JSON.stringify(world)); // state reloaded from its blob between days
    const day = dayOf(cd);
    const out = CL.runDay(world, day, rngFor(1, day, 'cross:championsLeague'));
    assert.equal(world.cross.championsLeague.bracket.rounds.length, i + 1);
    assert.equal(out.records.length, 1);
    assert.equal(out.records[0].season, 1);
    assert.equal(out.records[0].edition, 1 + 4);
    statuses.push(out.records[0].status);
    // Same day again: nothing new.
    const again = CL.runDay(world, day, rngFor(1, day, 'cross:championsLeague'));
    assert.equal(again.events.length, 0);
    assert.equal(world.cross.championsLeague.bracket.rounds.length, i + 1);
  });
  assert.deepEqual(statuses, ['live', 'live', 'complete']);
  const final = world.cross.championsLeague;
  assert.ok(final.bracket.champion);

  // Same days on an in-memory world give an identical bracket (round-tripping changes nothing).
  const w2 = clone(w);
  for (const cd of CYCLE.championsLeagueDays) CL.runDay(w2, dayOf(cd), rngFor(1, dayOf(cd), 'cross:championsLeague'));
  assert.deepEqual(w2.cross.championsLeague, final);

  // Without the finale freeze, day 19 freezes first.
  const w3 = makeWorld(31);
  const out = CL.runDay(w3, dayOf(19), rngFor(1, dayOf(19), 'cross:championsLeague'));
  assert.equal(out.events[0].type, 'cl_qualifiers');
  assert.equal(w3.cross.championsLeague.bracket.rounds.length, 1);
});

test('CL: over 200 editions a primary-GP champion wins GP duels more often than drift duels', () => {
  const tally = { gp: [0, 0], drift: [0, 0] };
  for (let e = 0; e < 200; e++) {
    const w = makeWorld(1000 + e);
    const champ = tableTop(w, 'gp', 1)[0].personId;
    assert.equal(w.people[champ].primary, 'gp');
    const { state } = CL.simulateEdition(w, 1, mulberry32(5000 + e));
    for (const round of state.bracket.rounds) {
      for (const d of round) {
        if (!(d.discipline in tally)) continue;
        if (d.a.personId !== champ && d.b.personId !== champ) continue;
        tally[d.discipline][1]++;
        if (d.winner.personId === champ) tally[d.discipline][0]++;
      }
    }
  }
  const rate = (d) => tally[d][0] / tally[d][1];
  console.log(`# GP champion duel wins: gp ${tally.gp[0]}/${tally.gp[1]}, drift ${tally.drift[0]}/${tally.drift[1]}`);
  assert.ok(tally.gp[1] >= 50, `gp duels sampled: ${tally.gp[1]}`);
  assert.ok(tally.drift[1] >= 30, `drift duels sampled: ${tally.drift[1]}`);
  assert.ok(rate('gp') > rate('drift'), `gp ${rate('gp').toFixed(3)} vs drift ${rate('drift').toFixed(3)}`);
  assert.ok(rate('gp') - rate('drift') > 0.15, `gap ${(rate('gp') - rate('drift')).toFixed(3)}`);
});

// ---------------------------------------------------------------- World Cup

test('WC: 25 unique qualifiers (top 5 per table), squads by nationality', () => {
  const w = makeWorld(41);
  const { state } = WC.simulateEdition(w, 1, mulberry32(1));
  assert.equal(state.qualifiers.length, 25);
  assert.equal(new Set(state.qualifiers.map((q) => q.personId)).size, 25);
  for (const d of DISCIPLINES) {
    const mine = state.qualifiers.filter((q) => q.discipline === d).map((q) => q.personId);
    assert.deepEqual(mine, tableTop(w, d, 5).map((r) => r.personId), d);
  }
  assert.deepEqual(state.counts, { solaris: 5, horizon: 5, ridgeline: 5, touring: 5, drift: 5 });
  const squadTotal = Object.values(state.squads).reduce((a, s) => a + s.length, 0);
  assert.equal(squadTotal, 25);
  for (const [nat, squad] of Object.entries(state.squads)) for (const q of squad) assert.equal(q.nationality, nat);
});

test('WC: 6 rounds, legacy-shaped RESULT, nations sum to golden-driver points', async () => {
  const legacy = await import('../../src/racingLeague/worldCup/data.js');
  for (const seed of [42, 43, 44]) {
    const w = makeWorld(seed);
    const before = JSON.stringify(w);
    const { state, events } = WC.simulateEdition(w, 1, mulberry32(seed));
    assert.equal(JSON.stringify(w), before, 'exhibitions do not touch people (no starts, no learning)');
    const view = WC.legacyView(state);
    assert.deepEqual(Object.keys(view).sort(), Object.keys(legacy).sort(), 'legacy export names');
    const R = view.RESULT;
    assert.deepEqual(Object.keys(R).sort(), Object.keys(legacy.RESULT).sort());
    assert.deepEqual(Object.keys(R.rounds[0]).sort(), Object.keys(legacy.RESULT.rounds[0]).sort());
    for (const k of Object.keys(legacy.RESULT.goldenDriverStandings[0])) assert.ok(k in R.goldenDriverStandings[0], k);
    assert.deepEqual(Object.keys(R.nationsStandings[0]).sort(), Object.keys(legacy.RESULT.nationsStandings[0]).sort());

    assert.equal(R.rounds.length, 6);
    assert.deepEqual(R.rounds.map((r) => r.id), ['gp', 'endurance', 'rally', 'touring', 'drift', 'final']);
    assert.equal(R.rounds[5].name, 'Grand Final');
    assert.equal(R.rounds[4].name, 'Drift Trial');
    assert.equal(R.rounds[0].name, 'Grand Prix Trial');
    const perRound = WC.STANDARD_POINTS.reduce((a, b) => a + b, 0);
    for (const r of R.rounds) {
      assert.equal(r.order.length, 25);
      assert.equal(new Set(r.order).size, 25);
      assert.equal(Object.values(r.pointsAwarded).reduce((a, b) => a + b, 0), perRound);
      r.order.slice(0, 10).forEach((id, i) => assert.equal(r.pointsAwarded[id], WC.STANDARD_POINTS[i]));
    }
    const golden = R.goldenDriverStandings.reduce((a, q) => a + q.points, 0);
    const nations = R.nationsStandings.reduce((a, n) => a + n.points, 0);
    assert.equal(golden, 6 * perRound);
    assert.equal(nations, golden, 'nations sum to golden-driver points');
    for (const n of R.nationsStandings) {
      const squadPts = R.goldenDriverStandings.filter((q) => q.nationality === n.country).reduce((a, q) => a + q.points, 0);
      assert.equal(n.points, squadPts, `nation ${n.country}`);
    }
    for (let i = 1; i < R.goldenDriverStandings.length; i++) assert.ok(R.goldenDriverStandings[i - 1].points >= R.goldenDriverStandings[i].points);
    for (let i = 1; i < R.nationsStandings.length; i++) assert.ok(R.nationsStandings[i - 1].points >= R.nationsStandings[i].points);
    assert.equal(state.status, 'complete');
    assert.equal(view.SEASON_LABEL, crossSeasonLabel('worldCup', 1));
    const types = events.map((e) => e.type);
    assert.equal(types.filter((t) => t === 'wc_round').length, 6);
    assert.deepEqual(types.filter((t) => t !== 'wc_round'), ['wc_squads', 'wc_nation_champion', 'wc_golden_driver']);
  }
});

test('WC: trials favour the discipline specialists (effectiveSkill in the trial discipline)', () => {
  // Mean finishing position of a discipline's own qualifiers in that discipline's trial vs in other trials.
  let own = 0; let ownN = 0; let other = 0; let otherN = 0;
  for (let e = 0; e < 60; e++) {
    const { state } = WC.simulateEdition(makeWorld(300 + e), 1, mulberry32(e));
    const byId = Object.fromEntries(state.qualifiers.map((q) => [q.id, q]));
    for (const r of state.result.rounds) {
      if (r.id === 'final') continue;
      r.order.forEach((id, i) => {
        if (byId[id].discipline === r.id) { own += i; ownN++; } else { other += i; otherN++; }
      });
    }
  }
  assert.ok(own / ownN < other / otherN - 3, `own ${(own / ownN).toFixed(2)} vs other ${(other / otherN).toFixed(2)}`);
});

test('WC: runDay — days 22..27 race the six rounds in order, idempotent, deterministic', () => {
  const w = makeWorld(51);
  const start = seasonStartDay(1);
  const dayOf = (cd) => start - 1 + cd;
  for (const cd of [18, 19, 21, 28]) assert.deepEqual(WC.runDay(w, dayOf(cd), mulberry32(cd)), { events: [], records: [] });
  WC.freezeQualifiers(w, 1, { dayIndex: dayOf(18) });
  assert.equal(w.cross.worldCup.status, 'qualified');
  assert.equal(w.cross.worldCup.result.rounds.length, 0);
  assert.equal(w.cross.worldCup.result.nationsStandings.reduce((a, n) => a + n.points, 0), 0);

  const run = (world) => {
    const statuses = [];
    CYCLE.worldCupDays.forEach((cd, i) => {
      const day = dayOf(cd);
      const out = WC.runDay(world, day, rngFor(1, day, 'cross:worldCup'));
      assert.equal(world.cross.worldCup.result.rounds.length, i + 1);
      if (i === 0) assert.equal(out.events[0].type, 'wc_squads');
      statuses.push(out.records[0].status);
      assert.equal(WC.runDay(world, day, rngFor(1, day, 'cross:worldCup')).events.length, 0, 'idempotent');
    });
    return statuses;
  };
  const a = clone(w);
  const b = JSON.parse(JSON.stringify(w));
  assert.deepEqual(run(a), ['live', 'live', 'live', 'live', 'live', 'complete']);
  run(b);
  assert.deepEqual(a.cross.worldCup, b.cross.worldCup);
  assert.equal(a.cross.worldCup.edition, 1 + 3);
});
