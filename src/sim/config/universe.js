// Universe configuration: every name, code, tier, round count, points table and
// cycle constant of the autonomous motorsport universe lives here (DESIGN.md §3.1).
// Renaming a league / trophy / event is a one-line edit in this file.
//
// Pure ES module: no Worker, DOM or Node APIs. Every exported object is deep-frozen
// so no consumer can mutate shared config by accident (copy before modifying).

const deepFreeze = (o) => {
  if (o && typeof o === 'object' && !Object.isFrozen(o)) {
    Object.freeze(o);
    for (const v of Object.values(o)) deepFreeze(v);
  }
  return o;
};

/** Bump whenever balance or logic changes (stored on every sim_runs row). */
export const ENGINE_VERSION = 1;

export const GOVERNING_BODY = deepFreeze({ name: 'The Apex Federation', short: 'TAF', founded: 2016 });

/** Universe season s ⇒ year BASE_YEAR + s; season 0 = the static 2031 season (bootstrap). */
export const BASE_YEAR = 2031;

/** Canonical processing order. Never iterate disciplines in any other order when it affects RNG. */
export const DISCIPLINES = deepFreeze(['gp', 'endurance', 'rally', 'touring', 'drift']);

/** Tier numbers, top to bottom. */
export const TIERS = deepFreeze([1, 2, 3, 4]);

export const TIER_KINDS = deepFreeze({ 1: 'World Championship', 2: 'Pro Series', 3: 'Regional Cup', 4: 'Academy' });

/** Every league in every discipline runs this many rounds per season (one per race day). */
export const ROUNDS_PER_SEASON = 16;

/** Label used for season 0 of disciplines whose numbering starts at season 1 (seasonOffset 0). */
export const INAUGURAL_LABEL = 'Inaugural Trials';

/**
 * Short codes deliberately avoid real-world acronyms. Kept here so the config test
 * (and anyone renaming) can check against it.
 */
export const BANNED_SHORT_CODES = deepFreeze(['WEC', 'WRC', 'WTCC', 'WTCR', 'TCR', 'WDC', 'F1']);

// tiers: { tier: [league name, short code] }
export const DISCIPLINE_META = deepFreeze({
  gp:        { noun: 'Grand Prix',  legacyKey: 'solaris',   urlSlug: 'grand-prix',  trophy: 'Solaris Trophy',   seasonOffset: 8,  founded: 2024, accent: ['#f97316', '#eda100'],
               tiers: { 1: ['World Grand Prix Championship', 'WGP'], 2: ['Grand Prix Pro Series', 'GPPS'], 3: ['Grand Prix Regional Cup', 'GPRC'], 4: ['Grand Prix Academy', 'GPAC'] } },
  endurance: { noun: 'Endurance',   legacyKey: 'horizon',   urlSlug: 'endurance',   trophy: 'Horizon Cup',      seasonOffset: 11, founded: 2021, accent: ['#0891b2', '#22d3ee'],
               tiers: { 1: ['World Endurance Championship', 'WEN'], 2: ['Endurance Pro Series', 'ENPS'], 3: ['Endurance Regional Cup', 'ENRC'], 4: ['Endurance Academy', 'ENAC'] } },
  rally:     { noun: 'Rally',       legacyKey: 'ridgeline', urlSlug: 'rally',       trophy: 'Ridgeline Shield', seasonOffset: 6,  founded: 2018, accent: ['#7c3aed', '#c084fc'],
               tiers: { 1: ['World Rally Championship', 'WRL'], 2: ['Rally Pro Series', 'RLPS'], 3: ['Rally Regional Cup', 'RLRC'], 4: ['Rally Academy', 'RLAC'] } },
  touring:   { noun: 'Touring Car', legacyKey: 'touring',   urlSlug: 'touring-car', trophy: 'Ironclad Trophy',  seasonOffset: 0,  founded: 2032, accent: ['#2563eb', '#60a5fa'],
               tiers: { 1: ['World Touring Car Championship', 'WTC'], 2: ['Touring Car Pro Series', 'TCPS'], 3: ['Touring Car Regional Cup', 'TCRC'], 4: ['Touring Car Academy', 'TCAC'] } },
  drift:     { noun: 'Drift',       legacyKey: 'drift',     urlSlug: 'drift',       trophy: 'Smokeline Crown',  seasonOffset: 0,  founded: 2032, accent: ['#db2777', '#f472b6'],
               tiers: { 1: ['World Drift Championship', 'WDR'], 2: ['Drift Pro Series', 'DRPS'], 3: ['Drift Regional Cup', 'DRRC'], 4: ['Drift Academy', 'DRAC'] } },
});

export const CROSS_EVENTS = deepFreeze({
  championsLeague: { name: 'Apex Champions League', short: 'ACL', editionOffset: 4, accent: ['#eab308', '#a16207'] },
  worldCup:        { name: 'Apex World Cup',        short: 'AWC', editionOffset: 3, accent: ['#059669', '#34d399'] },
});

/** Engine entrant kind per discipline (§3.7 META.entrantKind). */
export const ENTRANT_KIND = deepFreeze({ gp: 'driver', endurance: 'car', rally: 'crew', touring: 'driver', drift: 'driver' });

// ---------------------------------------------------------------- rosters & formats

export const ROSTER = deepFreeze({
  gp:        { teams: 10, raceSeats: 2, reserve: 1 },
  endurance: { teams: 8,  raceSeats: 3, reserve: 1, classes: { Prototype: 4, GT: 4 } },
  rally:     { teams: 8,  raceSeats: 1, codriverSeats: 1, reserve: 1 },   // team == crew == one car
  touring:   { teams: 12, raceSeats: 2, reserve: 1 },
  drift:     { teams: 8,  raceSeats: 2, reserve: 1 },                     // 16 drivers ⇒ exact Top-16 bracket
});

/** Endurance class names in display order. */
export const ENDURANCE_CLASSES = deepFreeze(['Prototype', 'GT']);

/** Between every adjacent tier pair (1↔2, 2↔3, 3↔4), by TEAM standings. Tier 1 has no promotion, tier 4 no relegation. */
export const PROMOTION = deepFreeze({
  gp: { count: 2 }, endurance: { countPerClass: 1 }, rally: { count: 2 }, touring: { count: 2 }, drift: { count: 2 },
});

export const POINTS = deepFreeze({
  gp:        { race: [25, 18, 15, 12, 10, 8, 6, 4, 2, 1], sprint: [8, 7, 6, 5, 4, 3, 2, 1], fastestLap: 1 },   // FL only if classified top 10
  endurance: { race: [25, 18, 15, 12, 10, 8, 6, 4, 2, 1] },                                              // per class; every crew driver gets the car's points
  rally:     { rally: [25, 18, 15, 12, 10, 8, 6, 4], powerStage: [5, 4, 3, 2, 1] },
  touring:   { race: [20, 17, 15, 13, 11, 10, 9, 8, 7, 6, 5, 4, 3, 2, 1], pole: 1, fastestLap: 1, reverseGridTop: 8 },
  drift:     { final: [25, 20, 16, 14, 10, 9, 8, 7, 5, 4, 3, 2, 1, 1, 1, 1], qualifying: [3, 2, 1] },
});

// ---------------------------------------------------------------- universe cycle

export const CYCLE = deepFreeze({
  length: 28,
  roundDays: [1, 2, 3, 4, 5, 6, 7, 8, 10, 11, 12, 13, 14, 15, 16, 17],   // round r on roundDays[r-1]; length === ROUNDS_PER_SEASON
  midseasonDay: 9, finaleDay: 18,
  championsLeagueDays: [19, 20, 21],                                       // QF, SF, Final
  worldCupDays: [22, 23, 24, 25, 26, 27],                                  // 5 discipline trials + Grand Final
  marketDays: [19, 20, 21, 22, 23, 24, 25, 26, 27], deadlineDay: 28,      // rollover at end of day 28
});

/** Seasons per aging step (risk §8.8). 1 = people age one year every season. */
export const AGE_EVERY_N_SEASONS = 1;

// ---------------------------------------------------------------- helpers (pure)

/** 'gp', 1 → 'gp-1' */
export const leagueId = (discipline, tier) => `${discipline}-${tier}`;

/** 'gp-1' → { discipline: 'gp', tier: 1 } (null when malformed / unknown). */
export function parseLeagueId(id) {
  const m = /^([a-z]+)-(\d)$/.exec(String(id));
  if (!m || !DISCIPLINE_META[m[1]] || !TIER_KINDS[m[2]]) return null;
  return { discipline: m[1], tier: Number(m[2]) };
}

export const leagueName = (discipline, tier) => DISCIPLINE_META[discipline].tiers[tier][0];
export const leagueShort = (discipline, tier) => DISCIPLINE_META[discipline].tiers[tier][1];

/**
 * All 20 leagues in canonical processing order (DISCIPLINES order, tier 1..4).
 * Row shape matches the sim_leagues table plus tierKind.
 * @type {ReadonlyArray<{ id:string, discipline:string, tier:number, name:string, short:string, tierKind:string }>}
 */
export const LEAGUES = deepFreeze(DISCIPLINES.flatMap((d) => TIERS.map((t) => ({
  id: leagueId(d, t), discipline: d, tier: t, name: leagueName(d, t), short: leagueShort(d, t), tierKind: TIER_KINDS[t],
}))));

/** { [leagueId]: league row } */
export const LEAGUE_BY_ID = deepFreeze(Object.fromEntries(LEAGUES.map((l) => [l.id, l])));

/** 1 → 'I', 14 → 'XIV'. n must be a positive integer. */
export function toRoman(n) {
  if (!Number.isInteger(n) || n <= 0) throw new RangeError(`toRoman: expected positive integer, got ${n}`);
  const table = [[1000, 'M'], [900, 'CM'], [500, 'D'], [400, 'CD'], [100, 'C'], [90, 'XC'], [50, 'L'], [40, 'XL'], [10, 'X'], [9, 'IX'], [5, 'V'], [4, 'IV'], [1, 'I']];
  let out = '';
  for (const [v, s] of table) while (n >= v) { out += s; n -= v; }
  return out;
}

/**
 * 'gp', 0 → 'Season VIII · 2031'; 'touring', 1 → 'Season I · 2032'; 'touring', 0 → 'Inaugural Trials · 2031'.
 */
export const seasonLabel = (discipline, season) => {
  const n = season + DISCIPLINE_META[discipline].seasonOffset;
  return `${n > 0 ? `Season ${toRoman(n)}` : INAUGURAL_LABEL} · ${BASE_YEAR + season}`;
};

/** 'championsLeague', 0 → 'Edition IV · 2031' (matches the static cross-event labels). */
export const crossSeasonLabel = (eventId, season) =>
  `Edition ${toRoman(season + CROSS_EVENTS[eventId].editionOffset)} · ${BASE_YEAR + season}`;

/** Universe day → cycle day 1..28. Day 0 (bootstrap) → 28. */
export const cycleDay = (dayIndex) => ((((dayIndex - 1) % CYCLE.length) + CYCLE.length) % CYCLE.length) + 1;

/** Universe day → season. Day 1..28 → 1; day 0 (bootstrap) → 0. */
export const seasonOfDay = (dayIndex) => Math.floor((dayIndex - 1) / CYCLE.length) + 1;

/** First universe day of a season (season 1 → day 1). */
export const seasonStartDay = (season) => (season - 1) * CYCLE.length + 1;

/** Cycle day → round number 1..16, or null on non-race days. */
export const roundOfCycleDay = (cd) => {
  const i = CYCLE.roundDays.indexOf(cd);
  return i === -1 ? null : i + 1;
};

/** (season, round) → universe dayIndex of that round. */
export const roundDayIndex = (season, round) => seasonStartDay(season) - 1 + CYCLE.roundDays[round - 1];

/**
 * Cycle day → phase stored on sim_runs / world.phase:
 * race days → 'racing', midseasonDay → 'midseason', finaleDay → 'finale', 19..28 → 'offseason'.
 * @returns {'racing'|'midseason'|'finale'|'offseason'}
 */
export const phaseOfCycleDay = (cd) => {
  if (cd === CYCLE.midseasonDay) return 'midseason';
  if (cd === CYCLE.finaleDay) return 'finale';
  if (cd < CYCLE.finaleDay) return 'racing';
  return 'offseason';
};
