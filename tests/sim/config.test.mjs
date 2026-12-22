// Run via `npm run test:sim` (needs tests/sim/register.mjs for the static data.js imports).
import test from 'node:test';
import assert from 'node:assert/strict';

import * as U from '../../src/sim/config/universe.js';
import * as solaris from '../../src/racingLeague/solaris/data.js';
import * as horizon from '../../src/racingLeague/horizon/data.js';
import * as ridgeline from '../../src/racingLeague/ridgeline/data.js';
import * as championsLeague from '../../src/racingLeague/championsLeague/data.js';
import * as worldCup from '../../src/racingLeague/worldCup/data.js';
import * as pointsSystem from '../../src/racingLeague/shared/pointsSystem.js';

const { DISCIPLINES, DISCIPLINE_META, TIER_KINDS, POINTS, PROMOTION, ROSTER, CYCLE } = U;

test('preserved points systems equal the static exports', () => {
  assert.deepEqual([...POINTS.gp.race], solaris.RACE_POINTS);
  assert.deepEqual([...POINTS.gp.sprint], solaris.SPRINT_POINTS);
  assert.equal(POINTS.gp.fastestLap, solaris.FASTEST_LAP_POINT);
  assert.deepEqual([...POINTS.gp.race], pointsSystem.STANDARD_POINTS);
  assert.deepEqual([...POINTS.gp.sprint], pointsSystem.SPRINT_POINTS);
  assert.equal(POINTS.gp.fastestLap, pointsSystem.FASTEST_LAP_POINT);

  assert.deepEqual([...POINTS.endurance.race], horizon.RACE_POINTS);

  assert.deepEqual([...POINTS.rally.rally], ridgeline.RALLY_POINTS);
  assert.deepEqual([...POINTS.rally.powerStage], ridgeline.POWER_STAGE_POINTS);
  assert.deepEqual([...POINTS.rally.powerStage], pointsSystem.POWER_STAGE_POINTS);
});

test('new-discipline points tables match the spec', () => {
  assert.equal(POINTS.touring.race.length, 15);
  assert.equal(POINTS.touring.race.reduce((a, b) => a + b, 0), 131);
  assert.equal(POINTS.touring.reverseGridTop, 8);
  assert.equal(POINTS.drift.final.length, 16);
  assert.equal(POINTS.drift.final.reduce((a, b) => a + b, 0), 127);
  assert.equal(POINTS.drift.qualifying.reduce((a, b) => a + b, 0), 6);
  for (const d of DISCIPLINES) {
    for (const table of Object.values(POINTS[d]).filter(Array.isArray)) {
      for (let i = 1; i < table.length; i++) assert.ok(table[i] <= table[i - 1], `${d} table non-increasing`);
    }
  }
});

test('preserved promotion/relegation counts equal the static exports', () => {
  assert.equal(PROMOTION.gp.count, solaris.PROMOTION_RELEGATION.count);
  assert.equal(PROMOTION.endurance.countPerClass, horizon.PROMOTION_RELEGATION.countPerClass);
  assert.equal(PROMOTION.rally.count, ridgeline.PROMOTION_RELEGATION.count);
  assert.equal(PROMOTION.touring.count, 2);
  assert.equal(PROMOTION.drift.count, 2);
});

test('5 disciplines × 4 tiers = 20 leagues with unique names and short codes', () => {
  assert.deepEqual([...DISCIPLINES], ['gp', 'endurance', 'rally', 'touring', 'drift']);
  assert.deepEqual(Object.keys(DISCIPLINE_META).sort(), [...DISCIPLINES].sort());
  assert.deepEqual([...U.TIERS], [1, 2, 3, 4]);
  assert.deepEqual(Object.keys(TIER_KINDS).map(Number), [1, 2, 3, 4]);

  assert.equal(U.LEAGUES.length, 20);
  const names = U.LEAGUES.map((l) => l.name);
  const shorts = U.LEAGUES.map((l) => l.short);
  assert.equal(new Set(names).size, 20, 'league names unique');
  assert.equal(new Set(shorts).size, 20, 'short codes unique');
  for (const s of shorts) {
    assert.ok(!U.BANNED_SHORT_CODES.includes(s), `${s} is banned`);
    assert.match(s, /^[A-Z]{2,5}$/);
  }
  for (const banned of ['WEC', 'WRC', 'WTCC', 'WTCR', 'TCR', 'WDC', 'F1']) {
    assert.ok(U.BANNED_SHORT_CODES.includes(banned));
    assert.ok(!shorts.includes(banned));
  }
  // short codes must not collide with cross events or the governing body either
  const allCodes = [...shorts, ...Object.values(U.CROSS_EVENTS).map((e) => e.short), U.GOVERNING_BODY.short];
  assert.equal(new Set(allCodes).size, allCodes.length);
  // trophies, url slugs, legacy keys unique
  for (const k of ['trophy', 'urlSlug', 'legacyKey', 'noun']) {
    assert.equal(new Set(DISCIPLINES.map((d) => DISCIPLINE_META[d][k])).size, 5, `${k} unique`);
  }
  // registry rows are in canonical order and consistent with helpers
  U.LEAGUES.forEach((l, i) => {
    assert.equal(l.discipline, DISCIPLINES[Math.floor(i / 4)]);
    assert.equal(l.tier, (i % 4) + 1);
    assert.equal(l.id, U.leagueId(l.discipline, l.tier));
    assert.equal(l.name, U.leagueName(l.discipline, l.tier));
    assert.equal(l.short, U.leagueShort(l.discipline, l.tier));
    assert.equal(l.tierKind, TIER_KINDS[l.tier]);
    assert.deepEqual(U.parseLeagueId(l.id), { discipline: l.discipline, tier: l.tier });
    assert.equal(U.LEAGUE_BY_ID[l.id], l);
  });
  assert.equal(U.leagueId('gp', 1), 'gp-1');
  assert.equal(U.parseLeagueId('gp-5'), null);
  assert.equal(U.parseLeagueId('nope-1'), null);
});

test('every league runs 16 rounds on the 28-day cycle', () => {
  assert.equal(U.ROUNDS_PER_SEASON, 16);
  assert.equal(CYCLE.roundDays.length, U.ROUNDS_PER_SEASON);
  assert.equal(CYCLE.length, 28);
  for (let i = 1; i < CYCLE.roundDays.length; i++) assert.ok(CYCLE.roundDays[i] > CYCLE.roundDays[i - 1]);
  const special = [CYCLE.midseasonDay, CYCLE.finaleDay, ...CYCLE.championsLeagueDays, ...CYCLE.worldCupDays, CYCLE.deadlineDay];
  for (const d of special) assert.ok(!CYCLE.roundDays.includes(d), `day ${d} is not a race day`);
  assert.equal(CYCLE.roundDays[CYCLE.roundDays.length - 1], CYCLE.finaleDay - 1);
  assert.equal(CYCLE.championsLeagueDays.length, 3);
  assert.equal(CYCLE.worldCupDays.length, 6);
  assert.deepEqual([...CYCLE.marketDays], [...CYCLE.championsLeagueDays, ...CYCLE.worldCupDays]);
  assert.equal(CYCLE.deadlineDay, CYCLE.length);
});

test('cycle helpers', () => {
  assert.equal(U.cycleDay(1), 1);
  assert.equal(U.cycleDay(28), 28);
  assert.equal(U.cycleDay(29), 1);
  assert.equal(U.cycleDay(0), 28);
  assert.equal(U.seasonOfDay(0), 0);
  assert.equal(U.seasonOfDay(1), 1);
  assert.equal(U.seasonOfDay(28), 1);
  assert.equal(U.seasonOfDay(29), 2);
  assert.equal(U.seasonStartDay(1), 1);
  assert.equal(U.seasonStartDay(3), 57);
  assert.equal(U.roundOfCycleDay(1), 1);
  assert.equal(U.roundOfCycleDay(9), null);
  assert.equal(U.roundOfCycleDay(10), 9);
  assert.equal(U.roundOfCycleDay(17), 16);
  assert.equal(U.roundDayIndex(1, 9), 10);
  assert.equal(U.roundDayIndex(2, 1), 29);
  const phases = Array.from({ length: 28 }, (_, i) => U.phaseOfCycleDay(i + 1));
  assert.equal(phases.filter((p) => p === 'racing').length, 16);
  assert.equal(phases[8], 'midseason');
  assert.equal(phases[17], 'finale');
  assert.ok(phases.slice(18).every((p) => p === 'offseason'));
  for (let r = 1; r <= 16; r++) assert.equal(U.phaseOfCycleDay(CYCLE.roundDays[r - 1]), 'racing');
});

test('season labels continue the static numbering', () => {
  assert.equal(U.seasonLabel('gp', 0), solaris.SEASON_LABEL);
  assert.equal(U.seasonLabel('endurance', 0), horizon.SEASON_LABEL);
  assert.equal(U.seasonLabel('rally', 0), ridgeline.SEASON_LABEL);
  assert.equal(U.seasonLabel('gp', 1), 'Season IX · 2032');
  assert.equal(U.seasonLabel('touring', 0), 'Inaugural Trials · 2031');
  assert.equal(U.seasonLabel('drift', 1), 'Season I · 2032');
  assert.equal(U.crossSeasonLabel('championsLeague', 0), championsLeague.SEASON_LABEL);
  assert.equal(U.crossSeasonLabel('worldCup', 0), worldCup.SEASON_LABEL);
  assert.equal(U.CROSS_EVENTS.championsLeague.name, championsLeague.EVENT_NAME);
  assert.equal(U.CROSS_EVENTS.worldCup.name, worldCup.EVENT_NAME);
  assert.equal(U.toRoman(14), 'XIV');
  assert.equal(U.toRoman(1999), 'MCMXCIX');
  assert.throws(() => U.toRoman(0));
});

test('rosters match the spec', () => {
  assert.equal(ROSTER.gp.teams * ROSTER.gp.raceSeats, 20);
  assert.equal(ROSTER.drift.teams * ROSTER.drift.raceSeats, 16);
  assert.equal(ROSTER.drift.teams * ROSTER.drift.raceSeats, POINTS.drift.final.length);
  const cls = ROSTER.endurance.classes;
  assert.equal(cls.Prototype + cls.GT, ROSTER.endurance.teams);
  assert.deepEqual(Object.keys(cls), [...U.ENDURANCE_CLASSES]);
  assert.deepEqual([...U.ENDURANCE_CLASSES], horizon.CLASSES);
  for (const d of DISCIPLINES) {
    assert.ok(ROSTER[d].teams >= 2 * Math.max(PROMOTION[d].count ?? PROMOTION[d].countPerClass * 2, 1));
  }
  assert.deepEqual(U.ENTRANT_KIND, { gp: 'driver', endurance: 'car', rally: 'crew', touring: 'driver', drift: 'driver' });
});

test('config is deep-frozen', () => {
  assert.ok(Object.isFrozen(POINTS) && Object.isFrozen(POINTS.gp) && Object.isFrozen(POINTS.gp.race));
  assert.ok(Object.isFrozen(DISCIPLINE_META.gp.tiers[1]));
  assert.ok(Object.isFrozen(U.LEAGUES[0]));
  assert.ok(Number.isInteger(U.ENGINE_VERSION) && U.ENGINE_VERSION >= 1);
  assert.equal(U.BASE_YEAR, 2031);
  assert.equal(U.AGE_EVERY_N_SEASONS, 1);
});
