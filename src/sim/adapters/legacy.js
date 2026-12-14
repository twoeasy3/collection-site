// Legacy adapter (DESIGN.md §6.1): turns the live `/api/sim/universe` payload (§5.4) into
// objects with EXACTLY the export names of the static `src/racingLeague/<league>/data.js`
// modules, so the existing tabs can render the live season through the F2 façades
// without per-tab edits.
//
// Pure ES module: no DOM / Worker / Node APIs, explicit `.js` imports. Node-tested by
// tests/sim/adapter.test.mjs against tests/sim/fixtures/universe.sample.json.
//
// Rules implemented here (§6.1 "Adapter rules"):
// - SEASON.races / SEASON.rallies hold COMPLETED rounds only, each merged with its calendar
//   venue, with the per-round standings snapshots (driverStandingsAfter / teamStandingsAfter
//   / standingsAfter) rebuilt from the compact rounds.
// - RACES / RALLIES are the full 16-round calendar.
// - final standings = the last snapshot (an all-zero table before round 1).
// - teamById[driver.teamId] and driverById[id] resolve for every id referenced by a round:
//   missing people are looked up in reserves / codrivers, then stubbed; same for teams.
// - Qualifier ids keep the legacy prefix form (`solaris-<personId>`, `ridgeline-<teamId>`).
// - Labels come from the payload config (falling back to config/universe.js).
//
// Extra keys (beyond the static shapes) are allowed on nested objects and are listed in
// LEGACY_EXTRA_KEYS so the adapter test can verify nothing else leaks in.

import {
  DISCIPLINES, DISCIPLINE_META, CROSS_EVENTS, POINTS, PROMOTION, ENDURANCE_CLASSES,
  leagueName as cfgLeagueName, leagueShort as cfgLeagueShort,
} from '../config/universe.js';

/** discipline → legacy module key */
export const LEGACY_KEYS = Object.freeze({ gp: 'solaris', endurance: 'horizon', rally: 'ridgeline', touring: 'touring', drift: 'drift' });

/** Extra keys the adapter adds on top of the static shapes (documented; asserted by the test). */
export const LEGACY_EXTRA_KEYS = Object.freeze({
  venue: ['dayIndex', 'isoDate', 'status', 'type', 'weather', 'style'],
  gpRace: ['gridOrder', 'dnf', 'subs'],
  enduranceRace: ['crews', 'dnf', 'overallWinner'],
  rally: ['gaps', 'stageWins', 'lineups', 'dnf'],
  duel: ['discipline'],
});

const UNKNOWN_TEAM = 't-unknown';
const TIER_IDS = ['tier1', 'tier2', 'tier3', 'tier4'];
const SURFACES = ['Gravel', 'Tarmac', 'Snow'];
export const SURFACE_COLOR = Object.freeze({ Gravel: '#c2542d', Tarmac: '#6b7280', Snow: '#38bdf8' });

const NUM_WORDS = ['zero', 'one', 'two', 'three', 'four', 'five'];
const word = (n) => NUM_WORDS[n] ?? String(n);
const cmpId = (a, b) => (a < b ? -1 : a > b ? 1 : 0);

// ---------------------------------------------------------------- config helpers

function metaFor(discipline, config) {
  const m = config?.disciplines?.[discipline] ?? DISCIPLINE_META[discipline];
  return m ?? DISCIPLINE_META[discipline];
}

function tierNames(discipline, tier, config) {
  const t = metaFor(discipline, config)?.tiers?.[tier];
  if (Array.isArray(t)) return { name: t[0], short: t[1] };
  if (t && typeof t === 'object') return { name: t.name, short: t.short };
  return { name: cfgLeagueName(discipline, tier), short: cfgLeagueShort(discipline, tier) };
}

/** Legacy driver category for endurance line-ups (same thresholds as horizon/data.js). */
export const driverCategory = (skill) => (skill >= 88 ? 'Platinum' : skill >= 78 ? 'Gold' : skill >= 68 ? 'Silver' : 'Bronze');

// ---------------------------------------------------------------- indexes

/**
 * Person/team lookup for one TierBundle. People: drivers ∪ reserves ∪ codrivers (first wins).
 * `ensurePerson` / `ensureTeam` add a stub for an id referenced by a round but absent from the
 * payload, so lookups never return undefined.
 */
export function tierIndex(tb) {
  const teams = (tb?.teams ?? []).map((t) => ({ ...t }));
  const teamById = Object.fromEntries(teams.map((t) => [t.id, t]));
  const peopleById = {};
  for (const list of [tb?.drivers, tb?.reserves, tb?.codrivers]) {
    for (const p of list ?? []) if (!peopleById[p.id]) peopleById[p.id] = p;
  }
  const ensureTeam = (id) => {
    if (id == null) return null;
    if (!teamById[id]) {
      const t = { id, legacyId: null, name: 'Unknown team', short: '???', country: 'un', principal: '', colorPrimary: '#6b7280', colorSecondary: '#d1d5db', pace: 0, carImageId: null, prestige: 0, reliability: 0, lineup: { race: [], reserve: null } };
      teamById[id] = t; teams.push(t);
    }
    return teamById[id];
  };
  const ensurePerson = (id, teamId = null) => {
    if (id == null) return null;
    if (!peopleById[id]) {
      peopleById[id] = { id, legacyId: null, name: 'Unknown driver', number: null, nationality: 'un', teamId, age: null, skill: 0, note: '', role: 'driver', seat: null, status: 'active', form: 0, morale: 55, value: 0, primary: null, injured: false };
    }
    return peopleById[id];
  };
  return { teams, teamById, peopleById, ensureTeam, ensurePerson };
}

function buildIndexes(teams, drivers) {
  const teamById = Object.fromEntries(teams.map((t) => [t.id, t]));
  const driverById = Object.fromEntries(drivers.map((d) => [d.id, d]));
  const driversByTeam = teams.reduce((acc, t) => {
    acc[t.id] = drivers.filter((d) => d.teamId === t.id);
    return acc;
  }, {});
  return { teamById, driverById, driversByTeam };
}

// ---------------------------------------------------------------- per-round points

/**
 * Points and wins earned in one compact round.
 * @returns {{ person: Record<string,number>, team: Record<string,number>, personWins: Record<string,number>,
 *   teamWins: Record<string,number>, personFinishes: Record<string,number[]>, teamFinishes: Record<string,number[]>,
 *   teamPowerStageWins?: Record<string,number> }}
 * `teamOf(personId)` resolves a person's team for driver-based disciplines (gp/touring/drift).
 * Finishes are classified positions in the main session(s), used for countback.
 */
export function roundPointMaps(discipline, c, teamOf) {
  const person = {}; const team = {}; const personWins = {}; const teamWins = {};
  const personFinishes = {}; const teamFinishes = {};
  const add = (m, id, v) => { if (id != null && v) m[id] = (m[id] ?? 0) + v; };
  const touch = (m, id) => { if (id != null && !(id in m)) m[id] = 0; };
  const fin = (m, id, pos) => { if (id != null) (m[id] ??= []).push(pos); };
  const classifiedOrder = (order, dnf) => (order ?? []).filter((id) => !(dnf && dnf[id]));
  const credit = (pid, v) => { touch(person, pid); add(person, pid, v); const t = teamOf(pid); touch(team, t); add(team, t, v); };
  const win = (pid) => { add(personWins, pid, 1); add(teamWins, teamOf(pid), 1); };

  if (discipline === 'gp') {
    for (const id of c.raceOrder ?? []) credit(id, c.racePoints?.[id] ?? 0);
    for (const id of c.sprintOrder ?? []) credit(id, c.sprintPoints?.[id] ?? 0);
    if (c.raceOrder?.length) win(c.raceOrder[0]);
    classifiedOrder(c.raceOrder, c.dnf).forEach((id, i) => { fin(personFinishes, id, i + 1); fin(teamFinishes, teamOf(id), i + 1); });
  } else if (discipline === 'touring') {
    const ids = new Set([...(c.race1?.order ?? []), ...(c.race2?.order ?? [])]);
    for (const id of ids) credit(id, (c.race1?.points?.[id] ?? 0) + (c.race2?.points?.[id] ?? 0) + (c.polePerson === id ? POINTS.touring.pole : 0));
    for (const r of [c.race1, c.race2]) {
      if (!r?.order?.length) continue;
      win(r.order[0]);
      classifiedOrder(r.order, r.dnf).forEach((id, i) => { fin(personFinishes, id, i + 1); fin(teamFinishes, teamOf(id), i + 1); });
    }
  } else if (discipline === 'drift') {
    // `points` = final-position points + qualifying top-3 bonus (the round total).
    const ids = new Set([...(c.finalOrder ?? []), ...Object.keys(c.points ?? {})]);
    for (const id of ids) credit(id, c.points?.[id] ?? 0);
    if (c.finalOrder?.length) win(c.finalOrder[0]);
    (c.finalOrder ?? []).forEach((id, i) => { fin(personFinishes, id, i + 1); fin(teamFinishes, teamOf(id), i + 1); });
  } else if (discipline === 'endurance') {
    for (const cls of Object.keys(c.classOrders ?? {})) {
      const order = c.classOrders[cls] ?? [];
      for (const t of order) {
        const v = c.classPoints?.[cls]?.[t] ?? 0;
        touch(team, t); add(team, t, v);
        for (const pid of c.crews?.[t] ?? []) { touch(person, pid); add(person, pid, v); }
      }
      if (order.length) {
        add(teamWins, order[0], 1);
        for (const pid of c.crews?.[order[0]] ?? []) add(personWins, pid, 1);
      }
      classifiedOrder(order, c.dnf).forEach((t, i) => {
        fin(teamFinishes, t, i + 1);
        for (const pid of c.crews?.[t] ?? []) fin(personFinishes, pid, i + 1);
      });
    }
  } else if (discipline === 'rally') {
    const teamPowerStageWins = {};
    const ids = new Set([...(c.overallOrder ?? []), ...(c.powerStageOrder ?? [])]);
    for (const t of ids) {
      const v = (c.overallPoints?.[t] ?? 0) + (c.powerStagePoints?.[t] ?? 0);
      touch(team, t); add(team, t, v);
      const l = c.lineups?.[t];
      for (const pid of [l?.driver, l?.codriver]) if (pid) { touch(person, pid); add(person, pid, v); }
    }
    if (c.overallOrder?.length) {
      const t = c.overallOrder[0];
      add(teamWins, t, 1);
      const l = c.lineups?.[t];
      for (const pid of [l?.driver, l?.codriver]) if (pid) add(personWins, pid, 1);
    }
    if (c.powerStageOrder?.length) add(teamPowerStageWins, c.powerStageOrder[0], 1);
    classifiedOrder(c.overallOrder, c.dnf).forEach((t, i) => { fin(teamFinishes, t, i + 1); });
    return { person, team, personWins, teamWins, personFinishes, teamFinishes, teamPowerStageWins };
  }
  return { person, team, personWins, teamWins, personFinishes, teamFinishes };
}

/** points desc, wins desc, countback (more 1sts, then 2nds, …), id asc — §3.9 tie-break. */
function sortRows(rows, finishes) {
  const countback = (a, b) => {
    const fa = finishes[a.id] ?? []; const fb = finishes[b.id] ?? [];
    for (let pos = 1; pos <= 40; pos++) {
      const na = fa.filter((x) => x === pos).length; const nb = fb.filter((x) => x === pos).length;
      if (na !== nb) return nb - na;
    }
    return 0;
  };
  return rows.sort((a, b) => b.points - a.points || b.wins - a.wins || countback(a, b) || cmpId(a.id, b.id));
}

/**
 * Cumulative standings after every completed round (the legacy "standingsAfter" snapshots).
 * opts: { personIds, teamIds, teamOf } — personIds/teamIds are the zero-initialised entrants
 * (everyone appears in every snapshot, as in the static data).
 * @returns {Array<{ drivers:{id,points,wins}[], teams:{id,points,wins,powerStageWins?}[] }>}
 */
export function rebuildSnapshots(discipline, rounds, { personIds = [], teamIds = [], teamOf = () => null } = {}) {
  const pPts = {}; const pWins = {}; const pFin = {};
  const tPts = {}; const tWins = {}; const tFin = {}; const tPsw = {};
  for (const id of personIds) { pPts[id] = 0; pWins[id] = 0; }
  for (const id of teamIds) { tPts[id] = 0; tWins[id] = 0; tPsw[id] = 0; }
  const snaps = [];
  const empty = () => ({
    drivers: sortRows(Object.keys(pPts).map((id) => ({ id, points: pPts[id], wins: pWins[id] })), pFin),
    teams: sortRows(Object.keys(tPts).map((id) => (discipline === 'rally'
      ? { id, points: tPts[id], wins: tWins[id], powerStageWins: tPsw[id] }
      : { id, points: tPts[id], wins: tWins[id] })), tFin),
  });
  for (const c of rounds) {
    const m = roundPointMaps(discipline, c, teamOf);
    for (const [id, v] of Object.entries(m.person)) { pPts[id] = (pPts[id] ?? 0) + v; pWins[id] ??= 0; }
    for (const [id, v] of Object.entries(m.personWins)) pWins[id] = (pWins[id] ?? 0) + v;
    for (const [id, v] of Object.entries(m.team)) { tPts[id] = (tPts[id] ?? 0) + v; tWins[id] ??= 0; tPsw[id] ??= 0; }
    for (const [id, v] of Object.entries(m.teamWins)) tWins[id] = (tWins[id] ?? 0) + v;
    for (const [id, v] of Object.entries(m.teamPowerStageWins ?? {})) tPsw[id] = (tPsw[id] ?? 0) + v;
    for (const [id, f] of Object.entries(m.personFinishes)) (pFin[id] ??= []).push(...f);
    for (const [id, f] of Object.entries(m.teamFinishes)) (tFin[id] ??= []).push(...f);
    snaps.push(empty());
  }
  return { snapshots: snaps, initial: snaps.length ? null : empty() };
}

// ---------------------------------------------------------------- venues

function venueLegacy(v, keys) {
  const out = {};
  for (const k of keys) if (k in v) out[k] = v[k];
  for (const k of LEGACY_EXTRA_KEYS.venue) if (v[k] !== undefined) out[k] = v[k];
  return out;
}
const GP_VENUE = ['round', 'name', 'country', 'circuit', 'laps', 'sprint', 'date'];
const END_VENUE = ['round', 'name', 'country', 'circuit', 'hours', 'date'];
const RALLY_VENUE = ['round', 'name', 'country', 'surface', 'stages', 'date'];
const TOURING_VENUE = ['round', 'name', 'country', 'circuit', 'laps', 'date'];
const DRIFT_VENUE = ['round', 'name', 'country', 'circuit', 'date'];

function venueOf(calendar, round) {
  return (calendar ?? []).find((v) => v.round === round) ?? { round, name: `Round ${round}`, country: 'un', date: '' };
}

// ---------------------------------------------------------------- driver-based tiers (gp / touring / drift)

function driverTier(discipline, tb, calendar, mergeRound) {
  const ix = tierIndex(tb);
  const drivers = (tb?.drivers ?? []).slice();
  const known = new Set(drivers.map((d) => d.id));
  const rounds = (tb?.rounds ?? []).slice().sort((a, b) => a.round - b.round);
  // Every id referenced by a round must resolve in driverById.
  const referenced = new Set();
  for (const c of rounds) for (const id of personIdsInRound(discipline, c)) referenced.add(id);
  for (const id of referenced) {
    if (known.has(id)) continue;
    const p = ix.ensurePerson(id, UNKNOWN_TEAM);
    drivers.push(p); known.add(id);
  }
  for (const d of drivers) ix.ensureTeam(d.teamId);
  const { teamById, driverById, driversByTeam } = buildIndexes(ix.teams, drivers);
  const teamOf = (pid) => driverById[pid]?.teamId ?? null;
  const { snapshots, initial } = rebuildSnapshots(discipline, rounds, { personIds: drivers.map((d) => d.id), teamIds: ix.teams.map((t) => t.id), teamOf });
  const races = rounds.map((c, i) => mergeRound(venueOf(calendar, c.round), c, snapshots[i]));
  const last = snapshots[snapshots.length - 1] ?? initial;
  return {
    teams: ix.teams, drivers, teamById, driverById, driversByTeam,
    season: { races, finalDriverStandings: last.drivers, finalTeamStandings: last.teams },
  };
}

function personIdsInRound(discipline, c) {
  if (discipline === 'gp') return [...(c.raceOrder ?? []), ...(c.sprintOrder ?? []), ...(c.gridOrder ?? []), ...(c.subs ?? []), ...(c.fastestLapDriver ? [c.fastestLapDriver] : [])];
  if (discipline === 'touring') return [...(c.race1?.order ?? []), ...(c.race2?.order ?? []), ...(c.polePerson ? [c.polePerson] : [])];
  if (discipline === 'drift') return [...(c.finalOrder ?? []), ...(c.qualifying?.order ?? [])];
  if (discipline === 'endurance') return Object.values(c.crews ?? {}).flat();
  if (discipline === 'rally') return Object.values(c.lineups ?? {}).flatMap((l) => [l.driver, l.codriver]).filter(Boolean);
  return [];
}

const tierLabel = (tb, i) => tb?.label ?? `Tier ${i + 1}`;

function tierBundles(bundle) {
  return TIER_IDS.map((id) => bundle?.tiers?.[id] ?? null);
}

function prNote(discipline, noun) {
  if (discipline === 'endurance') {
    return 'The last-place team in each class of every tier swaps places with the class-leading team of the tier below ahead of next season.';
  }
  const n = PROMOTION[discipline]?.count ?? 2;
  return `The bottom ${word(n)} ${noun} in each tier's standings swap places with the top ${word(n)} of the tier below ahead of next season.`;
}

// ---------------------------------------------------------------- GP → solaris

export function legacySolaris(bundle, config) {
  const d = 'gp';
  const meta = metaFor(d, config);
  const points = bundle?.points ?? POINTS.gp;
  const cal = bundle?.calendar ?? [];
  const merge = (v, c, snap) => {
    const r = venueLegacy(v, GP_VENUE);
    if (c.sprintOrder) { r.sprintOrder = c.sprintOrder; r.sprintPoints = c.sprintPoints ?? {}; }
    r.raceOrder = c.raceOrder ?? [];
    r.fastestLapDriver = c.fastestLapDriver ?? null;
    r.racePoints = c.racePoints ?? {};
    r.driverStandingsAfter = snap.drivers;
    r.teamStandingsAfter = snap.teams;
    if (c.gridOrder) r.gridOrder = c.gridOrder;
    r.dnf = c.dnf ?? {};
    r.subs = c.subs ?? [];
    return r;
  };
  const built = tierBundles(bundle).map((tb) => driverTier(d, tb, cal, merge));
  const TIERS = {};
  tierBundles(bundle).forEach((tb, i) => {
    const b = built[i]; const nm = tierNames(d, i + 1, config);
    TIERS[TIER_IDS[i]] = { id: TIER_IDS[i], label: tierLabel(tb, i), leagueName: tb?.leagueName ?? nm.name, leagueShort: tb?.leagueShort ?? nm.short, teams: b.teams, drivers: b.drivers, teamById: b.teamById, driverById: b.driverById, driversByTeam: b.driversByTeam, season: b.season };
  });
  const [t1, t2] = built;
  return {
    LEAGUE_NAME: TIERS.tier1.leagueName,
    LEAGUE_SHORT: TIERS.tier1.leagueShort,
    SEASON_LABEL: bundle?.seasonLabel ?? '',
    FOUNDED_YEAR: meta.founded,
    TIER2_LEAGUE_NAME: TIERS.tier2.leagueName,
    TIER2_LEAGUE_SHORT: TIERS.tier2.leagueShort,
    RACE_POINTS: [...points.race],
    SPRINT_POINTS: [...points.sprint],
    FASTEST_LAP_POINT: points.fastestLap,
    PROMOTION_RELEGATION: { count: bundle?.promotion?.count ?? PROMOTION.gp.count, note: prNote(d, 'constructors') },
    TEAMS: t1.teams,
    DRIVERS: t1.drivers,
    TIER2_TEAMS: t2.teams,
    TIER2_DRIVERS: t2.drivers,
    RACES: cal.map((v) => venueLegacy(v, GP_VENUE)),
    teamById: t1.teamById,
    driverById: t1.driverById,
    driversByTeam: t1.driversByTeam,
    tier2TeamById: t2.teamById,
    tier2DriverById: t2.driverById,
    tier2DriversByTeam: t2.driversByTeam,
    SEASON: t1.season,
    TIER2_SEASON: t2.season,
    TIERS,
  };
}

// ---------------------------------------------------------------- Endurance → horizon

function enduranceTier(tb, calendar) {
  const d = 'endurance';
  const ix = tierIndex(tb);
  const drivers = (tb?.drivers ?? []).slice();
  const known = new Set(drivers.map((p) => p.id));
  const rounds = (tb?.rounds ?? []).slice().sort((a, b) => a.round - b.round);
  for (const c of rounds) {
    for (const [teamId, crew] of Object.entries(c.crews ?? {})) {
      ix.ensureTeam(teamId);
      for (const pid of crew) if (!known.has(pid)) { drivers.push(ix.ensurePerson(pid, teamId)); known.add(pid); }
    }
    for (const cls of Object.keys(c.classOrders ?? {})) for (const t of c.classOrders[cls]) ix.ensureTeam(t);
  }
  for (const p of drivers) ix.ensureTeam(p.teamId);
  const { teamById, driverById, driversByTeam } = buildIndexes(ix.teams, drivers);
  const teamsByClass = ENDURANCE_CLASSES.reduce((acc, cls) => { acc[cls] = ix.teams.filter((t) => t.class === cls); return acc; }, {});
  const { snapshots, initial } = rebuildSnapshots(d, rounds, { personIds: drivers.map((p) => p.id), teamIds: ix.teams.map((t) => t.id), teamOf: (pid) => driverById[pid]?.teamId ?? null });
  const classSnap = (snap) => Object.fromEntries(ENDURANCE_CLASSES.map((cls) => [cls, snap.teams.filter((r) => teamById[r.id]?.class === cls)]));
  const races = rounds.map((c, i) => {
    const r = venueLegacy(venueOf(calendar, c.round), END_VENUE);
    r.classOrders = c.classOrders ?? {};
    r.classPoints = c.classPoints ?? {};
    r.standingsAfter = classSnap(snapshots[i]);
    r.crews = c.crews ?? {};
    r.dnf = c.dnf ?? {};
    r.overallWinner = c.overallWinner ?? null;
    return r;
  });
  const last = snapshots[snapshots.length - 1] ?? initial;
  const finalDriverPoints = Object.fromEntries(drivers.map((p) => [p.id, 0]));
  for (const row of last.drivers) finalDriverPoints[row.id] = row.points;
  return {
    teams: ix.teams, drivers, teamById, driverById, driversByTeam, teamsByClass,
    season: { races, finalStandings: classSnap(last), finalDriverPoints },
  };
}

export function legacyHorizon(bundle, config) {
  const d = 'endurance';
  const meta = metaFor(d, config);
  const points = bundle?.points ?? POINTS.endurance;
  const cal = bundle?.calendar ?? [];
  const tbs = tierBundles(bundle);
  const built = tbs.map((tb) => enduranceTier(tb, cal));
  const TIERS = {};
  tbs.forEach((tb, i) => {
    const b = built[i]; const nm = tierNames(d, i + 1, config);
    TIERS[TIER_IDS[i]] = { id: TIER_IDS[i], label: tierLabel(tb, i), leagueName: tb?.leagueName ?? nm.name, leagueShort: tb?.leagueShort ?? nm.short, teams: b.teams, drivers: b.drivers, teamById: b.teamById, driverById: b.driverById, driversByTeam: b.driversByTeam, teamsByClass: b.teamsByClass, season: b.season };
  });
  const [t1, t2] = built;
  return {
    LEAGUE_NAME: TIERS.tier1.leagueName,
    LEAGUE_SHORT: TIERS.tier1.leagueShort,
    SEASON_LABEL: bundle?.seasonLabel ?? '',
    FOUNDED_YEAR: meta.founded,
    TIER2_LEAGUE_NAME: TIERS.tier2.leagueName,
    TIER2_LEAGUE_SHORT: TIERS.tier2.leagueShort,
    CLASSES: [...ENDURANCE_CLASSES],
    RACE_POINTS: [...points.race],
    driverCategory,
    PROMOTION_RELEGATION: { countPerClass: bundle?.promotion?.countPerClass ?? PROMOTION.endurance.countPerClass, note: prNote(d) },
    TEAMS: t1.teams,
    DRIVERS: t1.drivers,
    TIER2_TEAMS: t2.teams,
    TIER2_DRIVERS: t2.drivers,
    RACES: cal.map((v) => venueLegacy(v, END_VENUE)),
    teamById: t1.teamById,
    driverById: t1.driverById,
    driversByTeam: t1.driversByTeam,
    teamsByClass: t1.teamsByClass,
    tier2TeamById: t2.teamById,
    tier2DriverById: t2.driverById,
    tier2DriversByTeam: t2.driversByTeam,
    tier2TeamsByClass: t2.teamsByClass,
    SEASON: t1.season,
    TIER2_SEASON: t2.season,
    TIERS,
  };
}

// ---------------------------------------------------------------- Rally → ridgeline

/** Most frequent value (ties: first seen). */
function mode(values) {
  const n = new Map();
  for (const v of values) if (v != null) n.set(v, (n.get(v) ?? 0) + 1);
  let best = null; let bestN = 0;
  for (const [v, k] of n) if (k > bestN) { best = v; bestN = k; }
  return best;
}

function inferSurface(teamId, rounds, calendar) {
  const per = Object.fromEntries(SURFACES.map((s) => [s, []]));
  for (const c of rounds) {
    const s = venueOf(calendar, c.round).surface;
    if (!per[s]) continue;
    per[s].push((c.overallPoints?.[teamId] ?? 0) + (c.powerStagePoints?.[teamId] ?? 0));
  }
  let best = 'Gravel'; let bestAvg = -1;
  for (const s of SURFACES) {
    if (!per[s].length) continue;
    const avg = per[s].reduce((a, b) => a + b, 0) / per[s].length;
    if (avg > bestAvg) { best = s; bestAvg = avg; }
  }
  return best;
}

function rallyTier(tb, calendar) {
  const d = 'rally';
  const ix = tierIndex(tb);
  const rounds = (tb?.rounds ?? []).slice().sort((a, b) => a.round - b.round);
  for (const c of rounds) {
    for (const t of [...(c.overallOrder ?? []), ...(c.powerStageOrder ?? []), ...Object.keys(c.lineups ?? {})]) ix.ensureTeam(t);
  }
  const crews = ix.teams.map((t) => {
    const driverId = mode(rounds.map((c) => c.lineups?.[t.id]?.driver)) ?? t.lineup?.race?.[0] ?? null;
    const coDriverId = mode(rounds.map((c) => c.lineups?.[t.id]?.codriver)) ?? t.lineup?.codriver ?? null;
    const drv = ix.ensurePerson(driverId, t.id); const co = ix.ensurePerson(coDriverId, t.id);
    return {
      id: t.id,
      team: t.name,
      country: t.country,
      driver: drv?.name ?? 'TBA',
      driverNat: drv?.nationality ?? 'un',
      coDriver: co?.name ?? 'TBA',
      coDriverNat: co?.nationality ?? 'un',
      colorPrimary: t.colorPrimary,
      colorSecondary: t.colorSecondary,
      pace: t.pace,
      strongSurface: drv?.affinity?.rally ?? drv?.strongSurface ?? inferSurface(t.id, rounds, calendar),
      carImageId: t.carImageId ?? null,
      // extras for live pages
      driverId, coDriverId, short: t.short, principal: t.principal,
    };
  });
  const crewById = Object.fromEntries(crews.map((c) => [c.id, c]));
  const { snapshots, initial } = rebuildSnapshots(d, rounds, { teamIds: crews.map((c) => c.id) });
  const rallies = rounds.map((c, i) => {
    const r = venueLegacy(venueOf(calendar, c.round), RALLY_VENUE);
    r.overallPoints = c.overallPoints ?? {};
    r.powerStagePoints = c.powerStagePoints ?? {};
    r.overallOrder = c.overallOrder ?? [];
    r.powerStageOrder = c.powerStageOrder ?? [];
    r.standingsAfter = snapshots[i].teams;
    r.gaps = c.gaps ?? {};
    r.stageWins = c.stageWins ?? {};
    r.lineups = c.lineups ?? {};
    r.dnf = c.dnf ?? {};
    return r;
  });
  const last = snapshots[snapshots.length - 1] ?? initial;
  return { crews, crewById, season: { rallies, finalStandings: last.teams } };
}

export function legacyRidgeline(bundle, config) {
  const d = 'rally';
  const meta = metaFor(d, config);
  const points = bundle?.points ?? POINTS.rally;
  const cal = bundle?.calendar ?? [];
  const tbs = tierBundles(bundle);
  const built = tbs.map((tb) => rallyTier(tb, cal));
  const TIERS = {};
  tbs.forEach((tb, i) => {
    const b = built[i]; const nm = tierNames(d, i + 1, config);
    TIERS[TIER_IDS[i]] = { id: TIER_IDS[i], label: tierLabel(tb, i), leagueName: tb?.leagueName ?? nm.name, leagueShort: tb?.leagueShort ?? nm.short, crews: b.crews, crewById: b.crewById, season: b.season };
  });
  const [t1, t2] = built;
  return {
    LEAGUE_NAME: TIERS.tier1.leagueName,
    LEAGUE_SHORT: TIERS.tier1.leagueShort,
    SEASON_LABEL: bundle?.seasonLabel ?? '',
    FOUNDED_YEAR: meta.founded,
    TIER2_LEAGUE_NAME: TIERS.tier2.leagueName,
    TIER2_LEAGUE_SHORT: TIERS.tier2.leagueShort,
    RALLY_POINTS: [...points.rally],
    POWER_STAGE_POINTS: [...points.powerStage],
    PROMOTION_RELEGATION: { count: bundle?.promotion?.count ?? PROMOTION.rally.count, note: prNote(d, 'crews') },
    CREWS: t1.crews,
    TIER2_CREWS: t2.crews,
    RALLIES: cal.map((v) => venueLegacy(v, RALLY_VENUE)),
    SURFACE_COLOR: { ...SURFACE_COLOR },
    crewById: t1.crewById,
    tier2CrewById: t2.crewById,
    SEASON: t1.season,
    TIER2_SEASON: t2.season,
    TIERS,
  };
}

// ---------------------------------------------------------------- Touring / Drift (new leagues; solaris-like shape)

function newLeague(d, bundle, config, venueKeys, merge, extraConsts) {
  const meta = metaFor(d, config);
  const cal = bundle?.calendar ?? [];
  const tbs = tierBundles(bundle);
  const built = tbs.map((tb) => driverTier(d, tb, cal, merge));
  const TIERS = {};
  tbs.forEach((tb, i) => {
    const b = built[i]; const nm = tierNames(d, i + 1, config);
    TIERS[TIER_IDS[i]] = { id: TIER_IDS[i], label: tierLabel(tb, i), leagueName: tb?.leagueName ?? nm.name, leagueShort: tb?.leagueShort ?? nm.short, teams: b.teams, drivers: b.drivers, teamById: b.teamById, driverById: b.driverById, driversByTeam: b.driversByTeam, season: b.season, reserves: tb?.reserves ?? [] };
  });
  const t1 = built[0];
  return {
    LEAGUE_NAME: TIERS.tier1.leagueName,
    LEAGUE_SHORT: TIERS.tier1.leagueShort,
    SEASON_LABEL: bundle?.seasonLabel ?? '',
    FOUNDED_YEAR: meta.founded,
    TROPHY: meta.trophy,
    ...extraConsts,
    PROMOTION_RELEGATION: { count: bundle?.promotion?.count ?? PROMOTION[d].count, note: prNote(d, 'teams') },
    TEAMS: t1.teams,
    DRIVERS: t1.drivers,
    RACES: cal.map((v) => venueLegacy(v, venueKeys)),
    teamById: t1.teamById,
    driverById: t1.driverById,
    driversByTeam: t1.driversByTeam,
    SEASON: t1.season,
    TIERS,
  };
}

/** Touring legacy-style module: races carry { polePerson, ballast, race1, race2 } + standings snapshots. */
export function legacyTouring(bundle, config) {
  const p = bundle?.points ?? POINTS.touring;
  return newLeague('touring', bundle, config, TOURING_VENUE, (v, c, snap) => ({
    ...venueLegacy(v, TOURING_VENUE),
    polePerson: c.polePerson ?? null,
    ballast: c.ballast ?? {},
    race1: c.race1 ?? { grid: [], order: [], points: {}, fastestLap: null, dnf: {} },
    race2: c.race2 ?? { grid: [], order: [], points: {}, fastestLap: null, dnf: {} },
    driverStandingsAfter: snap.drivers,
    teamStandingsAfter: snap.teams,
  }), { RACE_POINTS: [...p.race], POLE_POINT: p.pole, FASTEST_LAP_POINT: p.fastestLap, REVERSE_GRID_TOP: p.reverseGridTop });
}

/** Drift legacy-style module: races carry { qualifying, bracket, finalOrder, points } + standings snapshots. */
export function legacyDrift(bundle, config) {
  const p = bundle?.points ?? POINTS.drift;
  return newLeague('drift', bundle, config, DRIFT_VENUE, (v, c, snap) => ({
    ...venueLegacy(v, DRIFT_VENUE),
    qualifying: c.qualifying ?? { order: [], scores: {}, breakdown: {} },
    bracket: c.bracket ?? [],
    finalOrder: c.finalOrder ?? [],
    points: c.points ?? {},
    driverStandingsAfter: snap.drivers,
    teamStandingsAfter: snap.teams,
  }), { FINAL_POINTS: [...p.final], QUALIFYING_POINTS: [...p.qualifying] });
}

// ---------------------------------------------------------------- cross events

const DISC_LEGACY_NAME = { solaris: 'gp', horizon: 'endurance', ridgeline: 'rally', touring: 'touring', drift: 'drift' };

function disciplineOfQualifier(q) {
  if (q.discipline) return q.discipline;
  const prefix = String(q.id).split('-')[0];
  return DISC_LEGACY_NAME[prefix] ?? null;
}

function qualifierCounts(qualifiers) {
  const out = Object.fromEntries(DISCIPLINES.map((d) => [LEGACY_KEYS[d], 0]));
  for (const q of qualifiers) {
    const d = disciplineOfQualifier(q);
    if (d) out[LEGACY_KEYS[d]] += 1;
  }
  return out;
}

const marginLabel = (m) => (m < 2 ? 'Photo finish' : m < 5 ? 'Close duel' : m < 10 ? 'Clear win' : 'Dominant win');

function crossLabel(cross) {
  return cross?.label ?? cross?.SEASON_LABEL ?? '';
}

/**
 * Sim qualifier rows → legacy rows (T9 integration fix): the sim keys qualifiers by person (`ridgeline-<personId>`)
 * and carries `teamId`; the legacy tabs expect rally ids `ridgeline-<teamId>` (crew ids) and no `teamId` key.
 * Returns the rows plus `mapId` for every id reference (bracket, pointsAwarded, standings order).
 */
function legacyQualifiers(list) {
  const idMap = {};
  const taken = new Set((list ?? []).map((q) => q.id));
  const rows = (list ?? []).map((q) => {
    const { teamId, ...row } = q;
    if (teamId && /^ridgeline-/.test(row.id) && !/^ridgeline-t\d+/.test(row.id)) {
      const legacyId = `ridgeline-${teamId}`;
      if (!taken.has(legacyId)) { taken.add(legacyId); idMap[row.id] = legacyId; row.id = legacyId; }
    }
    return row;
  });
  return { rows, mapId: (id) => idMap[id] ?? id };
}

export function legacyChampionsLeague(cross, config) {
  const ev = config?.cross?.championsLeague ?? CROSS_EVENTS.championsLeague;
  const { rows: qualifiers, mapId } = legacyQualifiers(cross?.QUALIFIERS ?? cross?.qualifiers);
  const seedOf = Object.fromEntries((cross?.SEEDED ?? cross?.seeded ?? []).map((s) => [mapId(s.id), s.seed]));
  const ranked = [...qualifiers].sort((a, b) => (seedOf[a.id] ?? Infinity) - (seedOf[b.id] ?? Infinity) || b.rating - a.rating || cmpId(a.id, b.id));
  const SEEDED = ranked.map((q, i) => ({ ...q, seed: seedOf[q.id] ?? i + 1 }));
  const bySeedId = Object.fromEntries(SEEDED.map((q) => [q.id, q]));
  const resolve = (x) => (x == null ? null : typeof x === 'object' ? (bySeedId[mapId(x.id)] ?? { ...x }) : (bySeedId[mapId(x)] ?? { id: x, name: 'TBD', nationality: 'un', seed: null, rating: 0 }));
  const src = cross?.BRACKET ?? cross?.result ?? {};
  const rounds = (src.rounds ?? []).map((round) => round.map((m) => {
    const a = resolve(m.a); const b = resolve(m.b);
    const margin = m.margin ?? Math.abs((m.perfA ?? 0) - (m.perfB ?? 0));
    const duel = { a, b, perfA: m.perfA, perfB: m.perfB, winner: resolve(m.winner), margin, marginLabel: m.marginLabel ?? marginLabel(margin) };
    if (m.discipline) duel.discipline = m.discipline;
    return duel;
  }));
  const champion = src.champion != null ? resolve(src.champion) : (rounds[2]?.[0]?.winner ?? null);
  const counts = qualifierCounts(qualifiers);
  const sources = DISCIPLINES.filter((d) => counts[LEGACY_KEYS[d]] > 0).length;
  return {
    EVENT_NAME: ev.name,
    EVENT_SHORT: ev.short,
    SEASON_LABEL: crossLabel(cross),
    QUALIFICATION_NOTE: `The five World Championship drivers' champions plus the three highest-rated runners-up — ${qualifiers.length} drivers drawn from ${sources} disciplines' final standings — qualify for the bracket. Each duel is raced in a rotating discipline.`,
    QUALIFIER_COUNTS: counts,
    QUALIFIERS: qualifiers,
    SEEDED,
    BRACKET: { rounds, champion },
    CHAMPION: champion,
  };
}

const DEFAULT_WC_ROUNDS = [
  { id: 'gp', name: 'Grand Prix Trial', inspiredBy: 'World Grand Prix Championship' },
  { id: 'endurance', name: 'Endurance Trial', inspiredBy: 'World Endurance Championship' },
  { id: 'rally', name: 'Rally Trial', inspiredBy: 'World Rally Championship' },
  { id: 'touring', name: 'Touring Car Trial', inspiredBy: 'World Touring Car Championship' },
  { id: 'drift', name: 'Drift Trial', inspiredBy: 'World Drift Championship' },
  { id: 'final', name: 'Grand Final', inspiredBy: 'All five disciplines' },
];

export function legacyWorldCup(cross, config) {
  const ev = config?.cross?.worldCup ?? CROSS_EVENTS.worldCup;
  const { rows: QUALIFIERS, mapId } = legacyQualifiers(cross?.QUALIFIERS ?? cross?.qualifiers);
  const SQUADS = QUALIFIERS.reduce((acc, q) => { (acc[q.nationality] ||= []).push(q); return acc; }, {});
  const src = cross?.RESULT ?? cross?.result ?? {};
  const rounds = (src.rounds ?? []).map((r) => ({
    id: r.id, name: r.name, inspiredBy: r.inspiredBy ?? '',
    order: (r.order ?? []).map((x) => (typeof x === 'object' && x ? { ...x, id: mapId(x.id) } : mapId(x))),
    pointsAwarded: Object.fromEntries(Object.entries(r.pointsAwarded ?? {}).map(([id, v]) => [mapId(id), v])),
  }));
  const ROUNDS_META = (rounds.length ? rounds : DEFAULT_WC_ROUNDS).map(({ id, name, inspiredBy }) => ({ id, name, inspiredBy }));

  // Golden driver: recompute from rounds so the totals always match pointsAwarded.
  const pts = Object.fromEntries(QUALIFIERS.map((q) => [q.id, 0]));
  for (const r of rounds) for (const [id, v] of Object.entries(r.pointsAwarded)) pts[id] = (pts[id] ?? 0) + v;
  const order = (src.goldenDriverStandings ?? []).map((row) => mapId(typeof row === 'object' ? row.id : row));
  const rank = Object.fromEntries(order.map((id, i) => [id, i]));
  const goldenDriverStandings = QUALIFIERS
    .map((q) => ({ ...q, points: pts[q.id] ?? 0 }))
    .sort((a, b) => b.points - a.points || (rank[a.id] ?? 1e9) - (rank[b.id] ?? 1e9) || cmpId(a.id, b.id));
  const nations = {};
  for (const q of QUALIFIERS) nations[q.nationality] = (nations[q.nationality] ?? 0) + (pts[q.id] ?? 0);
  const nRank = Object.fromEntries((src.nationsStandings ?? []).map((row, i) => [row.country, i]));
  const nationsStandings = Object.entries(nations)
    .map(([country, points]) => ({ country, points, squad: SQUADS[country] }))
    .sort((a, b) => b.points - a.points || (nRank[a.country] ?? 1e9) - (nRank[b.country] ?? 1e9) || cmpId(a.country, b.country));
  return {
    EVENT_NAME: ev.name,
    EVENT_SHORT: ev.short,
    SEASON_LABEL: crossLabel(cross),
    QUALIFICATION_NOTE: 'The top 5 drivers from each discipline’s World Championship final standings qualify and race for their home nation, grouped by nationality.',
    QUALIFIER_COUNTS: qualifierCounts(QUALIFIERS),
    QUALIFIERS,
    ROUNDS_META,
    SQUADS,
    RESULT: { rounds, goldenDriverStandings, nationsStandings },
  };
}

// ---------------------------------------------------------------- entry point

/** UniversePayload → { solaris, horizon, ridgeline, touring, drift, championsLeague, worldCup } */
export function buildLegacyModules(universe) {
  const cfg = universe?.config;
  const ds = universe?.disciplines ?? {};
  return {
    solaris: legacySolaris(ds.gp, cfg),
    horizon: legacyHorizon(ds.endurance, cfg),
    ridgeline: legacyRidgeline(ds.rally, cfg),
    touring: legacyTouring(ds.touring, cfg),
    drift: legacyDrift(ds.drift, cfg),
    championsLeague: legacyChampionsLeague(universe?.cross?.championsLeague, cfg),
    worldCup: legacyWorldCup(universe?.cross?.worldCup, cfg),
  };
}
