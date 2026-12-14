// Universe orchestration (DESIGN.md §3.10): one universe day per stepDay call, plus the day-0 bootstrap.
//
//   stepDay(world, dayIndex, opts?) → StepOutput { world, events, news, records, log }
//     opts: { templates (news index; no news without it), engines (default ENGINES),
//             inPlace (skip the defensive clone and mutate `world` itself — offline simulator / tests only) }
//   bootstrapUniverse({ universeSeed, anchorEpochDay?, staticSeed, templates?, engines? }) → { world, output }
//
// Pure ES module: no Worker, DOM or Node APIs; every random draw comes from rngFor(seed, day, scope).
// stepDay never mutates its input (unless opts.inPlace): it clones once (structuredClone) and mutates the clone.
//
// Fixed pipeline (§3.10):
//   1. clone; cycle day, season, phase
//   2. race days: tickRecoveries → per league (DISCIPLINES order, tier 1..4): resolveLineup per team → RoundInput →
//      simulateRound('race:<league>') → standings → form / morale / learning → rollInjuries('injury:<league>') →
//      evaluateSackings('sack:<league>') → arc events
//   3. day 9: evaluateSackings (P_MIDSEASON) → midseason market round → midseason_report
//   4. day 18: finalizeSeason (records, P/R decided, relegation releases, retirements, cross qualifiers frozen)
//   5. days 19–21 / 22–27: Champions League / World Cup
//   6. days 19–27: offseason market round
//   7. day 28: deadline market round, then rollover (season++)
//   8. events numbered e<day>-<seq>, slot values resolved; news generated (world.newsMemory updated)
//   9. world.dayIndex = dayIndex

import {
  ENGINE_VERSION, LEAGUES, CYCLE, CROSS_EVENTS, ROUNDS_PER_SEASON, BASE_YEAR, PROMOTION, DISCIPLINE_META,
  cycleDay, seasonOfDay, roundOfCycleDay, phaseOfCycleDay, seasonStartDay,
} from './config/universe.js';
import { rngFor, sortedIds, compareIds, gaussian } from './rng.js';
import { ENGINES } from './engines/index.js';
import { STUB_ENGINES } from './engines/_stub.js';
import { applyRound, standingsSnapshot, roundRoster, emptyStandings } from './standings.js';
import { applyClassified } from './model/form.js';
import { roundMoraleDelta, applyMorale, MORALE } from './model/morale.js';
import { learnFromStart } from './model/rating.js';
import { resolveLineup } from './roster/lineup.js';
import { rollInjuries, tickRecoveries } from './roster/injury.js';
import { evaluateSackings } from './roster/sacking.js';
import { runMarketDay } from './market/window.js';
import * as championsLeague from './cross/championsLeague.js';
import * as worldCup from './cross/worldCup.js';
import { generateNews } from './news/engine.js';
import { emptyMemory } from './news/select.js';
import { seedUniverse } from './seed/generate.js';
import { finalizeSeason, rivalRow, seasonTeamOf, personSeasonRows } from './season/finalize.js';
import { rollover, newLeagueState } from './season/rollover.js';
import { buildCalendar } from './season/calendar.js';
import {
  teamsInLeague, simEvent, personSlot, teamSlot, venueSlot, leagueSlot, disciplineSlot, pointsPhrase, countryInfo, uniqIds, TIER_K,
} from './world.js';

const pad = (n, w) => String(n).padStart(w, '0');
const round1 = (x) => Math.round(x * 10) / 10;
const DRIVER_DISC = new Set(['gp', 'touring', 'drift']);
const START_MILESTONES = [50, 100, 150, 200, 250, 300, 400, 500];
const WIN_MILESTONES = [10, 25, 50, 75, 100];

function emptyRecords() {
  return { rounds: [], results: [], personSeasons: [], transfers: [], bids: [], contractsEnded: [], seasons: [], cross: [] };
}

function resolveEngines(opts) {
  return (opts && opts.engines) || ENGINES || STUB_ENGINES;
}

// ====================================================================== stepDay

/**
 * Advance the universe by exactly one day. Does not mutate `world0`.
 * @param {object} world0
 * @param {number} dayIndex  must equal world0.dayIndex + 1
 * @param {{ templates?:any, engines?:object, inPlace?:boolean }} [opts]
 * @returns {{ world:object, events:object[], news:object[], records:object, log:object[] }}
 */
export function stepDay(world0, dayIndex, opts = {}) {
  if (!world0 || typeof world0 !== 'object') throw new TypeError('stepDay: world required');
  if (world0.dayIndex !== dayIndex - 1) throw new Error(`stepDay: world is at day ${world0.dayIndex}, cannot step to ${dayIndex}`);
  const world = opts.inPlace ? world0 : structuredClone(world0);
  const cd = cycleDay(dayIndex);
  const season = seasonOfDay(dayIndex);
  if (world.season !== season) throw new Error(`stepDay: world.season ${world.season} !== season ${season} of day ${dayIndex}`);
  const S = {
    world, day: dayIndex, cd, season, engines: resolveEngines(opts), records: emptyRecords(), events: [], log: [], quiet: false,
  };
  if (world.phase !== 'offseason' || cd < CYCLE.finaleDay) world.phase = phaseOfCycleDay(cd);

  // 2. race day
  const round = roundOfCycleDay(cd);
  if (round) raceDay(S, round);

  // 3. mid-season
  if (cd === CYCLE.midseasonDay) midseasonDay(S);

  // 4. finale
  if (cd === CYCLE.finaleDay) {
    for (const ev of finalizeSeason(world, { day: dayIndex, records: S.records })) pushEvent(S, ev);
  }

  // 5. cross-league events
  if (CYCLE.championsLeagueDays.includes(cd)) {
    const r = championsLeague.runDay(world, dayIndex, rngFor(world.universeSeed, dayIndex, 'cross:championsLeague'));
    for (const ev of r.events) pushEvent(S, ev);
    S.records.cross.push(...r.records);
  }
  if (CYCLE.worldCupDays.includes(cd)) {
    const r = worldCup.runDay(world, dayIndex, rngFor(world.universeSeed, dayIndex, 'cross:worldCup'));
    for (const ev of r.events) pushEvent(S, ev);
    S.records.cross.push(...r.records);
  }

  // 6–7. market, deadline, rollover
  if (CYCLE.marketDays.includes(cd)) marketRound(S, 'offseason');
  if (cd === CYCLE.deadlineDay) {
    marketRound(S, 'deadline');
    for (const ev of rollover(world, { day: dayIndex, records: S.records })) pushEvent(S, ev);
  }

  // 8. events → slots → news
  const events = finalizeEvents(S);
  let news = [];
  const templates = opts && opts.templates;
  if (templates) {
    const res = generateNews(events, world, rngFor(world.universeSeed, dayIndex, 'news'), templates, { dayIndex, season });
    world.newsMemory = res.memory;
    news = res.items;
  } else {
    S.log.push({ dayIndex, level: 'warn', message: 'stepDay: no news templates supplied; news skipped', data: {} });
  }

  world.dayIndex = dayIndex;
  world.engineVersion = ENGINE_VERSION;
  S.records.personSeasons = dedupePersonSeasons(S.records.personSeasons);
  return { world, events, news, records: S.records, log: S.log };
}

function pushEvent(S, ev) {
  if (!ev) return;
  S.events.push(ev);
}

// ====================================================================== race day

function raceDay(S, round) {
  const { world } = S;
  const recoveries = tickRecoveries(world);
  if (!S.quiet) for (const ev of recoveries) pushEvent(S, normalizeRosterEvent(S, ev, round));
  for (const L of LEAGUES) raceLeague(S, L, round);
}

/** Which race-session ranks count per discipline (for results / win detection). */
function mainOrder(discipline, result) {
  const byId = Object.fromEntries(result.sessions.map((s) => [s.id, s]));
  const s = byId[{ gp: 'race', endurance: 'overall', rally: 'overall', touring: 'race1', drift: 'final' }[discipline]];
  if (!s) return [];
  return s.order.filter((id) => !s.status || s.status[id] === 'FIN' || s.status[id] === undefined);
}

const SESSION_NAME = { quali: 'qualifying', qualifying: 'qualifying', sprint: 'sprint', race: 'race', class: 'class', power: 'power', race1: 'race1', race2: 'race2', final: 'final', overall: 'overall' };

function resultRows(L, season, round, result, roster) {
  const rows = [];
  const lineups = (result.compact && result.compact.lineups) || {};
  for (const s of result.sessions) {
    if (L.discipline === 'endurance' && s.id === 'overall') continue;
    const session = SESSION_NAME[s.id] || s.id;
    const order = s.positions ? Object.keys(s.positions).sort(compareIds) : s.order;
    let i = 0;
    const gridIdx = {};
    (s.grid || []).forEach((id, k) => { gridIdx[id] = k + 1; });
    for (const eid of order) {
      const st = (s.status && s.status[eid]) || 'FIN';
      let position;
      if (s.positions) position = s.positions[eid] ?? null;
      else { i++; position = st === 'FIN' ? i : null; }
      const pts = (s.points && s.points[eid]) || 0;
      const persons = [...(roster.personsOf[eid] || [])];
      if (L.discipline === 'rally' && lineups[eid] && lineups[eid].codriver) persons.push(lineups[eid].codriver);
      for (const pid of persons) {
        rows.push({
          league_id: L.id, season, round, session, person_id: pid, team_id: roster.teamOfEntrant[eid] || roster.teamOf[pid] || null,
          position, status: st, points: pts, grid: gridIdx[eid] ?? null,
        });
      }
    }
  }
  return rows;
}

function raceLeague(S, L, round) {
  const { world, day } = S;
  const seed = world.universeSeed;
  const league = world.leagues[L.id];
  const d = L.discipline;
  const venue = league.calendar[round - 1];
  const engine = S.engines[d];
  const teams = teamsInLeague(world, L.id);
  const rosterEvents = [];
  const entrants = [];
  for (const team of teams) {
    const res = resolveLineup(world, team, venue, null, { day, records: S.records });
    rosterEvents.push(...res.events);
    for (const e of res.entrants) {
      if (e.personId && !((team.lineup && team.lineup.race) || []).includes(e.personId)) {
        const p = world.people[e.personId];
        e.seat = p && p.seat === 'standin' ? 'standin' : 'reserve';
        e.sub = true;
      }
      entrants.push(e);
    }
  }

  const before = standingsSnapshot(league.standings);
  const input = {
    leagueId: L.id, discipline: d, tier: L.tier, season: world.season, round, venue, dayIndex: day,
    isFinalRound: round === ROUNDS_PER_SEASON,
    standingsBefore: { drivers: before.drivers, teams: before.teams },
    entrants, universeSeed: seed,
  };
  const result = engine.simulateRound(input, rngFor(seed, day, `race:${L.id}`));
  const roster = roundRoster(d, result, entrants);
  league.standings = applyRound(league.standings, result, { discipline: d, entrants });
  league.rounds.push(result.compact);
  league.roundsDone = round;
  S.records.rounds.push({ league_id: L.id, season: world.season, round, day_index: day, venue, result: result.compact });
  S.records.results.push(...resultRows(L, world.season, round, result, roster));

  // ---- people: form, morale, learning, season accumulators
  const winnersPersons = winnerPersons(d, result);
  const personChange = {};
  const ranksByTeam = {};
  for (const pid of sortedIds(result.classified)) {
    const tid = roster.teamOf[pid];
    if (!tid || roster.codrivers.has(pid)) continue;
    (ranksByTeam[tid] ||= []).push(pid);
  }
  const acc = league.personSeasons || (league.personSeasons = {});
  for (const pid of sortedIds(result.classified)) {
    const p = world.people[pid];
    if (!p) continue;
    const entry = result.classified[pid];
    const formBefore = p.form ?? 0;
    const moraleBefore = p.morale ?? MORALE.NEUTRAL;
    const r = applyClassified(p, entry);
    let teammate = null;
    if (DRIVER_DISC.has(d)) {
      const mates = (ranksByTeam[roster.teamOf[pid]] || []).filter((x) => x !== pid);
      if (mates.length) {
        const mine = entry.rank ?? Infinity;
        const theirs = result.classified[mates[0]].rank ?? Infinity;
        if (mine < theirs) teammate = 'beat'; else if (mine > theirs) teammate = 'lost';
      }
    }
    p.morale = round1(applyMorale(moraleBefore, roundMoraleDelta({ rank: entry.rank, status: entry.status, residual: r, teammate })));
    p.form = Math.round(p.form * 1000) / 1000;
    learnFromStart(p, d);
    if (p.skills[d] !== undefined) p.skills[d] = Math.round(p.skills[d] * 1000) / 1000;
    if (winnersPersons.includes(pid)) p.careerWins = { ...(p.careerWins || {}), [d]: ((p.careerWins || {})[d] || 0) + 1 };
    const a = acc[pid] || (acc[pid] = { teamId: roster.teamOf[pid] || p.teamId, dnfs: 0, best: null, form: [], morale: [] });
    if (entry.status === 'DNF_MECH' || entry.status === 'DNF_CRASH') a.dnfs += 1;
    if (entry.rank != null && (a.best == null || entry.rank < a.best)) a.best = entry.rank;
    a.form.push([round, round1(p.form)]);
    a.morale.push([round, round1(p.morale)]);
    personChange[pid] = { formBefore, moraleBefore };
  }
  S.records.personSeasons.push(...personSeasonRows(world, league).filter((row) => personChange[row.person_id]));

  // ---- injuries, sackings
  const injuries = rollInjuries(world, L.id, result, rngFor(seed, day, `injury:${L.id}`));
  const sackings = evaluateSackings(world, L.id, rngFor(seed, day, `sack:${L.id}`), { day, records: S.records });

  if (S.quiet) return;
  const after = standingsSnapshot(league.standings);
  const C = {
    S, L, d, league, venue, round, result, roster, before, after, entrants, personChange, winnersPersons,
    flavor: rngFor(seed, day, `flavor:${L.id}`),
    slotCtx: { season: world.season, discipline: d, snapshot: after },
    tof: seasonTeamOf(world, league),
  };
  for (const ev of rosterEvents) pushEvent(S, normalizeRosterEvent(S, ev, round, venue));
  raceEvents(C);
  const rosterAfter = [...injuries, ...sackings];
  for (const ev of rosterAfter) {
    if (ev.type === 'sacking') {
      const promo = rosterAfter.find((x) => x.type === 'promotion_to_race' && x.data.replaced && x.data.replaced.id === ev.data.driver.id);
      if (promo) ev.data.replacement = promo.data.driver;
    }
    pushEvent(S, normalizeRosterEvent(S, ev, round, venue));
  }
}

/** Persons credited with a win this round (main race sessions; touring race 2 too). */
function winnerPersons(d, result) {
  const c = result.compact || {};
  const out = [];
  if (d === 'gp' || d === 'drift') { if (result.winners.main) out.push(result.winners.main); }
  else if (d === 'touring') { for (const w of [result.winners.race1, result.winners.race2]) if (w && !out.includes(w)) out.push(w); }
  else if (d === 'rally') {
    const l = result.winners.main && c.lineups && c.lineups[result.winners.main];
    if (l) { out.push(l.driver); if (l.codriver) out.push(l.codriver); }
  } else if (d === 'endurance') {
    for (const cls of ['Prototype', 'GT']) {
      const w = result.winners[cls];
      if (w && c.crews && c.crews[w]) out.push(...c.crews[w]);
    }
  }
  return out;
}

// ---------------------------------------------------------------------- race-day news events

function marginFromGap(sec, d) {
  const T = { gp: [0.5, 2.5, 8], touring: [0.3, 1, 4], rally: [2, 10, 40], endurance: [5, 30, 90], drift: [1, 4, 10] }[d] || [0.5, 2.5, 8];
  if (sec < T[0]) return 'photo';
  if (sec < T[1]) return 'close';
  if (sec < T[2]) return 'clear';
  return 'dominant';
}

function fmtSeconds(sec) {
  return sec < 1 ? `${sec.toFixed(3)}s` : sec < 60 ? `${sec.toFixed(1)}s` : `${Math.floor(sec / 60)}m ${(sec % 60).toFixed(1)}s`;
}

/** Fictional (seeded, flavour-only) winning gap for disciplines whose engines do not time the race. */
function flavourGap(C, scale) {
  return Math.abs(gaussian(C.flavor, 1)) * scale + scale * 0.05;
}

function baseRaceData(C) {
  const { venue, round, d } = C;
  return {
    venue: venueSlot(venue, d), round, 'rounds.left': ROUNDS_PER_SEASON - round, isFinalRound: round === ROUNDS_PER_SEASON,
    ...(venue.weather ? { weather: venue.weather } : {}), ...(venue.surface ? { surface: venue.surface } : {}),
  };
}

function P(C, pid, extra) {
  return personSlot(C.S.world, pid, { ...C.slotCtx, teamName: C.S.world.teams[C.roster.teamOf[pid]]?.name }, extra);
}
function T(C, tid) {
  return teamSlot(C.S.world, tid, C.slotCtx);
}
function ev(C, type, importance, entities, data, opts) {
  return simEvent(type, C.L.id, importance, entities, { ...baseRaceData(C), ...data }, opts);
}

function raceEvents(C) {
  const { S, d, result, roster, before, after, round, L, league } = C;
  const world = S.world;
  const out = [];
  const highlights = result.highlights || [];
  const has = (t) => highlights.some((h) => h.type === t);

  // ---- the win
  if (d !== 'endurance') {
    const fin = mainOrder(d, result);
    const toPerson = (eid) => (d === 'rally' ? (result.compact.lineups[eid] || {}).driver : eid);
    const wE = fin[0];
    const sE = fin[1];
    const w = wE && toPerson(wE);
    if (w && !(d === 'touring' && has('touring_double'))) {
      const rival = sE ? toPerson(sE) : null;
      let gapSec;
      let gapText;
      let margin;
      if (d === 'rally') {
        gapSec = sE ? result.compact.gaps[sE] : 60;
        margin = marginFromGap(gapSec, d);
        gapText = fmtSeconds(gapSec);
      } else if (d === 'drift') {
        const fm = (result.compact.bracket[3] || [])[0];
        gapSec = fm && fm.scoreA != null ? Math.abs(fm.scoreA - fm.scoreB) : 5;
        margin = fm && fm.omt && gapSec < 1 ? 'photo' : marginFromGap(gapSec, d);
        gapText = `${gapSec.toFixed(1)} judging points`;
      } else {
        gapSec = flavourGap(C, d === 'gp' ? 4 : 1.6);
        margin = marginFromGap(gapSec, d);
        gapText = fmtSeconds(gapSec);
      }
      const p = world.people[w];
      const wins = (p.careerWins || {})[d] || 0;
      const starts = (p.starts || {})[d] || 0;
      const streakPrev = league.arc && league.arc.streak && league.arc.streak.pid === w ? league.arc.streak.n : 0;
      const streak = streakPrev + 1;
      league.arc = { ...(league.arc || {}), streak: { pid: w, n: streak } };
      const isMaiden = wins === 1 && starts <= 60;
      const isHome = !!(C.venue.country && p.nationality === C.venue.country);
      const comeback = highlights.find((h) => h.type === 'comeback_win');
      const gridPos = comeback ? comeback.data.grid : null;
      let type = 'race_win';
      if (isMaiden) type = 'maiden_win';
      else if (streak >= 3) type = 'win_streak';
      else if (isHome) type = 'home_win';
      else if (comeback) type = 'comeback_win';
      else if (margin === 'dominant') type = 'dominant_win';
      else if (margin === 'close' || margin === 'photo') type = 'close_win';
      else if (streak === 2) type = 'back_to_back';
      const codriver = d === 'rally' ? (result.compact.lineups[wE] || {}).codriver : null;
      const tid = roster.teamOf[w];
      out.push(ev(C, type, 70, [w, tid, rival, codriver], {
        driver: P(C, w, { finish: 1, grid: gridPos }), rival: rival ? P(C, rival, { finish: 2 }) : null, team: T(C, tid),
        codriver: codriver ? P(C, codriver) : null,
        gap: gapText, margin, streak, wins, starts, isMaiden, isHome, grid: gridPos,
        isLeader: after.drivers[0] && after.drivers[0].id === w, wasLeader: before.drivers[0] && before.drivers[0].id === w && before.drivers[0].points > 0,
        upset: (result.classified[w] && result.classified[w].expectedRank >= 6) || false,
      }));
    }
  }

  // ---- engine highlights
  for (const h of highlights) {
    if (h.type === 'comeback_win') continue;
    if (h.type === 'endurance_class_win' && has('endurance_24h_win') && h.data.overall) continue;
    const e = normalizeHighlight(C, h);
    if (e) out.push(e);
  }

  // ---- podium surprise
  if (d !== 'endurance') {
    const fin = mainOrder(d, result);
    let best = null;
    for (let i = 1; i < Math.min(3, fin.length); i++) {
      const pid = d === 'rally' ? (result.compact.lineups[fin[i]] || {}).driver : fin[i];
      const c = pid && result.classified[pid];
      if (!c) continue;
      const gain = c.expectedRank - (i + 1);
      if (gain >= Math.max(4, Math.ceil(c.fieldSize * 0.35)) && (!best || gain > best.gain)) best = { pid, gain, pos: i + 1, c };
    }
    if (best) {
      out.push(ev(C, 'podium_surprise', 45, [best.pid, roster.teamOf[best.pid]], {
        driver: P(C, best.pid, { finish: best.pos }), team: T(C, roster.teamOf[best.pid]), upset: true, expectedRank: best.c.expectedRank,
      }));
    }
  }

  // ---- DNFs of contenders (T1/T2)
  if (L.tier <= 2) {
    const posBefore = {};
    before.drivers.forEach((r, i) => { posBefore[r.id] = i + 1; });
    let pickDnf = null;
    for (const pid of sortedIds(result.classified)) {
      const c = result.classified[pid];
      if (c.status !== 'DNF_MECH' && c.status !== 'DNF_CRASH') continue;
      if (roster.codrivers.has(pid)) continue;
      const pos = posBefore[pid] && before.drivers[posBefore[pid] - 1].points > 0 ? posBefore[pid] : 99;
      const score = Math.min(pos, c.expectedRank);
      if (score > 3) continue;
      if (!pickDnf || score < pickDnf.score) pickDnf = { pid, c, score };
    }
    if (pickDnf) {
      const crash = pickDnf.c.status === 'DNF_CRASH';
      const tid = roster.teamOf[pickDnf.pid];
      out.push(ev(C, crash ? 'dnf_crash' : 'dnf_mechanical', 45, [pickDnf.pid, tid], {
        driver: P(C, pickDnf.pid), team: T(C, tid), kind: crash ? 'crash' : 'mech', atFault: crash,
        codriver: d === 'rally' ? P(C, (result.compact.lineups[tid] || {}).codriver) : null,
      }));
    }
  }

  // ---- championship arc
  arcEvents(C, out);

  // ---- form / morale swings (T1/T2), first points, milestones
  if (L.tier <= 2) personEvents(C, out);

  for (const e of out) pushEvent(S, e);
}

function arcEvents(C, out) {
  const { S, league, round, before, after, L, d, tof } = C;
  const world = S.world;
  const lead = after.drivers[0];
  if (!lead) return;
  const rival = rivalRow(world, after.drivers, lead.id, tof);
  const ahead = rival ? lead.points - rival.points : lead.points;
  const prevLead = before.drivers[0];
  if (round >= 2 && prevLead && prevLead.points > 0 && prevLead.id !== lead.id && tof(prevLead.id) !== tof(lead.id) && lead.points > 0) {
    out.push(ev(C, 'leader_change', 55, [lead.id, prevLead.id], {
      driver: P(C, lead.id), rival: P(C, prevLead.id), team: T(C, tof(lead.id)), 'points.ahead': pointsPhrase(ahead),
      isLeader: true, wasLeader: false,
    }));
  }
  league.arc = league.arc || {};
  if (!league.arc.clinched && rival) {
    const engine = S.engines[d];
    let remaining = 0;
    for (let r = round + 1; r <= ROUNDS_PER_SEASON; r++) remaining += engine.maxPointsPerRound(league.calendar[r - 1]);
    const base = {
      driver: P(C, lead.id), rival: P(C, rival.id), team: T(C, tof(lead.id)), 'points.ahead': pointsPhrase(ahead),
      isLeader: true, titleDecided: true,
    };
    if (round < ROUNDS_PER_SEASON && ahead > remaining) {
      league.arc.clinched = round;
      out.push(ev(C, 'title_clinch', 75, [lead.id, tof(lead.id), rival.id], base));
    } else if (round === ROUNDS_PER_SEASON) {
      league.arc.clinched = round;
      out.push(ev(C, 'title_won_final_round', 85, [lead.id, tof(lead.id), rival.id], { ...base, isFinalRound: true }));
    } else if (round === ROUNDS_PER_SEASON - 1) {
      const next = league.calendar[ROUNDS_PER_SEASON - 1];
      out.push(ev(C, 'title_decider_preview', 60, [lead.id, rival.id], {
        ...base, titleDecided: false, venue: venueSlot(next, d), round: ROUNDS_PER_SEASON, 'rounds.left': 1,
      }));
    }
  }
  if (round === 12 && L.tier <= 3) {
    const n = d === 'endurance' ? PROMOTION.endurance.countPerClass * 2 : PROMOTION[d].count;
    const zone = after.teams.length - n;
    const row = after.teams[zone];
    if (row) {
      const safe = after.teams[zone - 1];
      out.push(ev(C, 'relegation_battle', 40, [row.id], {
        team: T(C, row.id), 'rounds.left': ROUNDS_PER_SEASON - round,
        'points.behind': safe ? pointsPhrase(safe.points - row.points) : null, rival_team: safe ? T(C, safe.id) : null,
      }));
    }
  }
}

function personEvents(C, out) {
  const { S, result, roster, before, d } = C;
  const world = S.world;
  let surge = null;
  let slump = null;
  let crisis = null;
  let first = null;
  let milestone = null;
  const ptsBefore = Object.fromEntries(before.drivers.map((r) => [r.id, r.points]));
  for (const pid of sortedIds(C.personChange)) {
    if (roster.codrivers.has(pid)) continue;
    const p = world.people[pid];
    const { formBefore, moraleBefore } = C.personChange[pid];
    if (formBefore < 3.5 && p.form >= 3.5 && (!surge || p.form > surge.v)) surge = { pid, v: p.form };
    if (formBefore > -3.5 && p.form <= -3.5 && (!slump || p.form < slump.v)) slump = { pid, v: p.form };
    if (moraleBefore >= 25 && p.morale < 25 && (!crisis || p.morale < crisis.v)) crisis = { pid, v: p.morale };
    const row = C.league.standings.drivers[pid];
    if (row && ptsBefore[pid] === 0 && row.points > 0 && row.starts >= 4 && !first) first = { pid };
    const st = (p.starts || {})[d] || 0;
    const wins = (p.careerWins || {})[d] || 0;
    if (!milestone) {
      if (START_MILESTONES.includes(st)) milestone = { pid, text: `${ordinalNum(st)} career start`, kind: 'starts', starts: st, wins };
      else if (C.winnersPersons.includes(pid) && WIN_MILESTONES.includes(wins)) milestone = { pid, text: `${ordinalNum(wins)} career win`, kind: 'wins', starts: st, wins };
    }
  }
  const mk = (type, imp, x, extra = {}) => out.push(ev(C, type, imp, [x.pid, roster.teamOf[x.pid]], { driver: P(C, x.pid), team: T(C, roster.teamOf[x.pid]), ...extra }));
  if (surge) mk('form_surge', 38, surge);
  if (slump) mk('form_slump', 38, slump);
  if (crisis) mk('morale_crisis', 38, crisis);
  if (first) mk('first_points', 36, first, { starts: C.league.standings.drivers[first.pid].starts });
  if (milestone) mk('milestone', 42, milestone, { milestone: milestone.text, starts: milestone.starts, wins: milestone.wins });
}

function ordinalNum(n) {
  const m100 = n % 100;
  const m10 = n % 10;
  return `${n}${m100 >= 11 && m100 <= 13 ? 'th' : m10 === 1 ? 'st' : m10 === 2 ? 'nd' : m10 === 3 ? 'rd' : 'th'}`;
}

const DRIFT_STAGE = { R16: 'round of 16', QF: 'quarter-final', SF: 'semi-final', F: 'final' };

/** Engine highlight (type, importance, entities, data with raw ids) → SimEvent with §4.3 slots. */
function normalizeHighlight(C, h) {
  const { d, result, roster, L } = C;
  const world = C.S.world;
  const x = h.data || {};
  const imp = d === 'endurance' ? h.importance : h.importance * TIER_K[L.tier];
  const mk = (data, ents = h.entities) => simEvent(h.type, L.id, imp, ents, { ...baseRaceData(C), ...data }, { raw: true });
  const crewStar = (tid) => {
    const crew = (result.compact.crews && result.compact.crews[tid]) || [];
    return crew.slice().sort((a, b) => ((world.people[b]?.skills?.[d] ?? 0) - (world.people[a]?.skills?.[d] ?? 0)) || compareIds(a, b));
  };
  switch (h.type) {
    case 'pole_position': {
      const grid = (result.sessions.find((s) => s.id === 'quali' || s.id === 'qualifying') || {}).order || [];
      const second = grid[1] || null;
      return mk({ driver: P(C, x.personId, { grid: 1 }), team: T(C, x.teamId), rival: second ? P(C, second, { grid: 2 }) : null,
        gap: fmtSeconds(flavourGap(C, 0.25)), grid: 1, kg: x.kg ?? null });
    }
    case 'team_one_two':
      return mk({ driver: P(C, x.personId, { finish: 1 }), teammate: P(C, x.secondPersonId, { finish: 2 }), team: T(C, x.teamId),
        gap: fmtSeconds(flavourGap(C, 3)) });
    case 'gp_sprint_win':
    case 'gp_sprint_double': {
      const sprint = result.sessions.find((s) => s.id === 'sprint');
      const second = sprint && sprint.order[1];
      return mk({ driver: P(C, x.personId, { finish: 1, grid: x.grid }), team: T(C, x.teamId), grid: x.grid,
        rival: second && second !== x.personId ? P(C, second, { finish: 2 }) : null, gap: fmtSeconds(flavourGap(C, 2)) });
    }
    case 'endurance_class_win':
    case 'endurance_24h_win': {
      const [star, mate] = crewStar(x.teamId);
      const ru = x.runnerUp ? crewStar(x.runnerUp)[0] : null;
      const margin = typeof x.margin === 'number' ? (x.margin < 1 ? 'photo' : x.margin < 3 ? 'close' : x.margin < 7 ? 'clear' : 'dominant') : 'clear';
      const gapSec = typeof x.margin === 'number' ? Math.max(0.4, x.margin * 9 + flavourGap(C, 4)) : 60;
      return mk({ driver: star ? P(C, star, { finish: 1 }) : null, teammate: mate ? P(C, mate) : null, team: T(C, x.teamId),
        rival: ru ? P(C, ru) : null, rival_team: x.runnerUp ? T(C, x.runnerUp) : null, cls: x.class, margin, gap: fmtSeconds(gapSec),
        overall: !!x.overall });
    }
    case 'endurance_crew_hero': {
      const mate = (x.crew || []).find((p) => p !== x.personId);
      return mk({ driver: P(C, x.personId, { finish: x.position }), teammate: mate ? P(C, mate) : null, team: T(C, x.teamId),
        cls: x.class, finish: x.position, shortCrew: !!x.shortCrew });
    }
    case 'rally_power_stage': {
      const ps = result.compact.powerStageOrder || [];
      const second = ps[1] ? (result.compact.lineups[ps[1]] || {}).driver : null;
      return mk({ driver: P(C, x.personId, { finish: x.overallPos }), codriver: x.codriverId ? P(C, x.codriverId) : null,
        team: T(C, x.teamId), rival: second ? P(C, second) : null, finish: x.overallPos, gap: fmtSeconds(flavourGap(C, 1.2)),
        points: x.points });
    }
    case 'rally_stage_domination':
      return mk({ driver: P(C, x.personId, { finish: x.overallPos }), team: T(C, x.teamId),
        codriver: P(C, (result.compact.lineups[x.teamId] || {}).codriver), stages: { won: x.stageWins, total: x.stages, share: x.share },
        won: !!x.won });
    case 'rally_puncture':
      return mk({ driver: P(C, x.personId, { finish: x.finalPos }), team: T(C, x.teamId),
        codriver: P(C, (result.compact.lineups[x.teamId] || {}).codriver), stage: x.stage, finish: x.finalPos,
        wasLeader: !!x.lostLead, gap: fmtSeconds(x.timeLost) });
    case 'touring_reverse_grid_win':
    case 'touring_ballast_leader_win':
    case 'touring_double':
      return mk({ driver: P(C, x.personId, { finish: 1, grid: x.grid }), team: T(C, x.teamId), grid: x.grid ?? null, race: x.race ?? null,
        kg: x.kg ?? null, wins: x.wins ?? null, gap: fmtSeconds(flavourGap(C, 1.5)) });
    case 'drift_omt':
    case 'drift_upset_battle':
      return mk({ driver: P(C, x.driverId, { seed: x.winnerSeed }), rival: P(C, x.rivalId, { seed: x.loserSeed }), team: T(C, x.teamId),
        rival_team: T(C, x.rivalTeamId), battle: DRIFT_STAGE[x.stage] || x.stage, gap: x.gap, margin: x.margin,
        omt: h.type === 'drift_omt', upset: h.type === 'drift_upset_battle', seedGap: x.seedGap ?? null });
    case 'drift_qualifying_top':
      return mk({ driver: P(C, x.driverId, { seed: 1 }), rival: x.rivalId ? P(C, x.rivalId, { seed: 2 }) : null, team: T(C, x.teamId),
        score: x.score, gap: x.gap });
    case 'drift_perfect_run':
      return mk({ driver: P(C, x.driverId, { seed: x.qualiRank }), team: T(C, x.teamId), score: x.score, record: true });
    default:
      return mk({ ...(x.personId ? { driver: P(C, x.personId) } : {}), ...(x.teamId ? { team: T(C, x.teamId) } : {}) });
  }
}

/** lineup / injury / sacking events: rebuild person/team slots from the world (nationality names, standings). */
function normalizeRosterEvent(S, e, round, venue) {
  const world = S.world;
  const x = e.data || {};
  const team = x.team && x.team.id ? world.teams[x.team.id] : null;
  const leagueId = e.leagueId || (team && team.leagueId);
  const league = leagueId && world.leagues[leagueId];
  const snapshot = league ? standingsSnapshot(league.standings) : null;
  const d = (league && league.discipline) || e.discipline;
  const ctx = { season: world.season, discipline: d, snapshot };
  const v = venue || (league && round ? league.calendar[round - 1] : null);
  const data = { ...x };
  if (x.driver && x.driver.id) data.driver = personSlot(world, x.driver.id, { ...ctx, teamName: x.driver.team || (team && team.name) });
  if (x.team && x.team.id) data.team = teamSlot(world, x.team.id, ctx);
  if (x.replaced && x.replaced.id) data.replaced = personSlot(world, x.replaced.id, ctx);
  if (x.replacement && x.replacement.id) data.replacement = personSlot(world, x.replacement.id, ctx);
  if (e.type === 'reserve_debut' || e.type === 'standin_debut' || e.type === 'promotion_to_race') {
    data.replacement = data.driver;
  }
  if (v) { data.venue = venueSlot(v, d); data.round = round; }
  if (x.rounds && x.rounds.out !== undefined) data.rounds = { ...(data.rounds || {}), out: x.rounds.out, left: league ? ROUNDS_PER_SEASON - league.roundsDone : null };
  if (e.type === 'sacking' || e.type === 'demotion_to_reserve' || e.type === 'promotion_to_race') data.window = S.world.phase === 'offseason' ? 'offseason' : 'midseason';
  return { ...e, data };
}

// ====================================================================== mid-season, market

function midseasonDay(S) {
  const { world, day } = S;
  const sack = [];
  for (const L of LEAGUES) {
    sack.push(...evaluateSackings(world, L.id, rngFor(world.universeSeed, day, `sack:${L.id}`), { day, records: S.records, midseason: true }));
  }
  for (const e of sack) {
    if (e.type === 'sacking') {
      const promo = sack.find((x) => x.type === 'promotion_to_race' && x.data.replaced && x.data.replaced.id === e.data.driver.id);
      if (promo) e.data.replacement = promo.data.driver;
    }
    pushEvent(S, normalizeRosterEvent(S, e, null, null));
  }
  marketRound(S, 'midseason');
  for (const L of LEAGUES) {
    const league = world.leagues[L.id];
    const snap = standingsSnapshot(league.standings);
    const lead = snap.drivers[0];
    if (!lead) continue;
    const tof = seasonTeamOf(world, league);
    const rival = rivalRow(world, snap.drivers, lead.id, tof);
    const ctx = { season: world.season, discipline: L.discipline, snapshot: snap };
    pushEvent(S, simEvent('midseason_report', L.id, 45, [lead.id, tof(lead.id), rival && rival.id], {
      driver: personSlot(world, lead.id, { ...ctx, teamName: world.teams[tof(lead.id)]?.name }),
      rival: rival ? personSlot(world, rival.id, ctx) : null, team: teamSlot(world, tof(lead.id), ctx),
      'points.ahead': rival ? pointsPhrase(lead.points - rival.points) : null, round: league.roundsDone,
      'rounds.left': ROUNDS_PER_SEASON - league.roundsDone, isLeader: true,
    }));
  }
}

function marketRound(S, kind) {
  const { world, day } = S;
  const out = runMarketDay(world, { kind, dayIndex: day, marketDay: S.cd }, rngFor(world.universeSeed, day, kind === 'deadline' ? 'market:deadline' : 'market'));
  S.records.transfers.push(...out.transfers);
  S.records.bids.push(...out.bids);
  S.records.contractsEnded.push(...out.contractsEnded);
  for (const e of out.events) pushEvent(S, normalizeMarketEvent(S, e, kind));
}

const fmtMoney = (k) => (k == null ? null : k >= 1000 ? `${(k / 1000).toFixed(1)}m Cr` : `${round1(k)}k Cr`);

/** Market events carry flat keys (personId, teamName, fromTeamId, …) → §4.3 slots. */
function normalizeMarketEvent(S, e, kind) {
  const world = S.world;
  const x = e.data || {};
  const tm = (id) => (id && world.teams[id] ? world.teams[id] : null);
  const team = tm(x.teamId);
  const from = tm(x.fromTeamId);
  const d = (team && team.discipline) || x.discipline || (x.personId && world.people[x.personId] && world.people[x.personId].primary) || null;
  const league = team ? world.leagues[team.leagueId] : null;
  const ctx = { season: world.season, discipline: d, snapshot: league ? standingsSnapshot(league.standings) : null };
  const tslot = (t) => (t ? teamSlot(world, t.id, ctx) : null);
  const data = {
    ...x,
    driver: x.personId ? personSlot(world, x.personId, ctx) : null,
    window: kind === 'midseason' ? 'midseason' : 'offseason',
    fee: x.fee ? fmtMoney(x.fee) : null, feeK: x.fee ?? null,
    salary: x.salary ? fmtMoney(x.salary) : null, salaryK: x.salary ?? null,
    discipline: d ? disciplineSlot(d) : null,
  };
  const set = (k, v) => { if (v) data[k] = v; };
  switch (e.type) {
    case 'counter_offer':
      set('from_team', tslot(team)); set('team', tslot(team)); set('to_team', tslot(tm(x.rivalId)));
      break;
    case 'saga_end_moves':
      set('to_team', tslot(team)); set('team', tslot(team)); set('from_team', tslot(from)); set('rival_team', tslot(tm(x.suitorId)));
      break;
    case 'renewal': case 'release': case 'promotion_to_race':
      set('team', tslot(team)); set('to_team', tslot(team)); set('from_team', e.type === 'release' ? tslot(team) : null);
      break;
    default:
      set('to_team', tslot(team)); set('team', tslot(team)); set('from_team', tslot(from));
  }
  if (team) set('to_league', leagueSlot(team.leagueId));
  if (from) set('from_league', leagueSlot(from.leagueId));
  if (x.fromDiscipline && x.toDiscipline && x.fromDiscipline !== x.toDiscipline && !from) set('from_league', { name: DISCIPLINE_META[x.fromDiscipline].noun, short: DISCIPLINE_META[x.fromDiscipline].noun });
  if (x.fromDiscipline) set('from_discipline', disciplineSlot(x.fromDiscipline));
  if (e.type === 'unsigned_veteran' && x.personId) data.starts = (world.people[x.personId]?.starts || {})[x.discipline] || 0;
  if (e.type === 'window_open' || e.type === 'window_close' || e.type === 'deadline_day') data.year = BASE_YEAR + world.season + (e.type === 'window_open' ? 0 : 0);
  data.isRookie = e.type === 'rookie_signing';
  for (const k of ['personId', 'personName', 'teamName', 'teamShort', 'fromTeamName', 'fromTeamShort']) delete data[k];
  return { ...e, data };
}

// ====================================================================== cross events / numbering

const CL_MARGIN = { 'Photo finish': 'photo', 'Close duel': 'close', 'Clear win': 'clear', 'Dominant win': 'dominant' };

/** Schema slots `{nation}` (a plain name) and `{nation.adj}`: a flat dotted key, since `{nation}` must be a string. */
function setNation(data, c) {
  data.nation = c.name;
  data['nation.adj'] = c.adj;
}

function normalizeCrossEvent(S, e) {
  const world = S.world;
  const x = e.data || {};
  const ctx = { season: world.season };
  const cross = { id: x.eventId, name: x.eventName, short: x.eventShort, edition: x.edition };
  const data = { ...x, cross };
  const p = (id, extra) => (id ? personSlot(world, id, ctx, extra) : null);
  switch (e.type) {
    case 'cl_qualifiers':
      data.driver = p(x.topSeedId, { seed: 1 }); data.count = x.count; cross.round = 'qualifiers';
      break;
    case 'cl_duel': case 'cl_upset': case 'cl_champion':
      data.driver = p(x.winnerId, { seed: x.winnerSeed, team: x.winnerTeam }); data.rival = p(x.loserId, { seed: x.loserSeed });
      cross.round = String(x.stage || '').toLowerCase(); cross.discipline = x.duelDisciplineNoun;
      data.margin = CL_MARGIN[x.marginLabel] || 'clear'; data.gap = `${round1(x.margin)} points`; data.upset = !!x.upset;
      break;
    case 'wc_squads': {
      data.count = x.drivers; const c = countryInfo(x.largestSquad); setNation(data, c); data.nationSize = x.largestSquadSize;
      cross.round = 'squads';
      break;
    }
    case 'wc_round': {
      data.driver = p(x.winnerId); cross.round = x.roundName;
      cross.discipline = x.trialDiscipline ? DISCIPLINE_META[x.trialDiscipline].noun : null; data.points = 25;
      const c = countryInfo(x.leadingNation); setNation(data, c); data.nationPoints = x.leadingNationPoints;
      break;
    }
    case 'wc_nation_champion': {
      const c = countryInfo(x.nation); setNation(data, c); data.nationPoints = x.points; data.points = x.points;
      data.margin = x.margin >= 30 ? 'dominant' : x.margin >= 15 ? 'clear' : x.margin >= 5 ? 'close' : 'photo';
      data.gap = `${x.margin} points`; cross.round = 'Grand Final';
      break;
    }
    case 'wc_golden_driver':
      data.driver = p(x.driverId); data.points = x.points; cross.round = 'Grand Final';
      break;
    default:
  }
  return { ...e, data };
}

/** Number the day's events (e<day>-<seq>), stamp day, resolve cross-event slots. */
/** One sim_person_seasons row per (person, season, league): the latest wins (bootstrap simulates many days at once). */
function dedupePersonSeasons(rows) {
  const at = new Map();
  rows.forEach((r, i) => at.set(`${r.person_id}|${r.season}|${r.league_id}`, i));
  return rows.length === at.size ? rows : rows.filter((r, i) => at.get(`${r.person_id}|${r.season}|${r.league_id}`) === i);
}

function finalizeEvents(S) {
  const out = [];
  let seq = 0;
  for (const e0 of S.events) {
    const e = e0.data && e0.data.eventId && (e0.type.startsWith('cl_') || e0.type.startsWith('wc_')) ? normalizeCrossEvent(S, e0) : e0;
    seq++;
    out.push({
      id: `e${pad(S.day, 6)}-${pad(seq, 3)}`, day: S.day, type: e.type,
      leagueId: e.leagueId ?? null, discipline: e.discipline ?? null, tier: e.tier ?? null,
      importance: Math.max(0, Math.min(100, Math.round(e.importance || 0))), entities: uniqIds(e.entities || []),
      data: stripEmpty(e.data || {}),
    });
  }
  return out;
}

/** Drop null/undefined values (so a missing slot is absent, not null) — recursively for plain objects. */
function stripEmpty(o) {
  const out = {};
  for (const [k, v] of Object.entries(o)) {
    if (v === null || v === undefined) continue;
    if (v && typeof v === 'object' && !Array.isArray(v)) {
      const s = stripEmpty(v);
      if (Object.keys(s).length) out[k] = s;
    } else out[k] = v;
  }
  return out;
}

// ====================================================================== bootstrap (day 0)

/**
 * Build the day-0 world: static + generated rosters (seedUniverse), static season 0 imported for gp/endurance/rally
 * tiers 1–2, season 0 simulated for every other league (no news), static CL/WC editions imported, then rollover
 * with promotion/relegation applied. Season 1 starts on day 1.
 * @returns {{ world:object, output:{ world, events:[], news:[], records, log } }}
 */
export function bootstrapUniverse({ universeSeed, anchorEpochDay = null, staticSeed, templates, engines } = {}) {
  if (!Number.isInteger(universeSeed)) throw new TypeError('bootstrapUniverse: integer universeSeed required');
  if (!staticSeed) throw new Error('bootstrapUniverse: staticSeed required (the caller passes src/sim/seed/static-seed.json)');
  void templates; void anchorEpochDay;
  const seed = seedUniverse({ staticSeed, rng: rngFor(universeSeed, 0, 'seed'), season: 0 });
  const world = {
    universeSeed, engineVersion: ENGINE_VERSION, dayIndex: 0, season: 0, phase: 'racing',
    people: seed.people, teams: seed.teams, contracts: seed.contracts, leagues: {},
    market: {}, cross: {}, newsMemory: emptyMemory(), counters: { person: 0, team: 0, contract: 0, bid: 0, saga: 0, transfer: 0, ...seed.counters },
    tierMeans: seed.tierMeans,
  };
  for (const id of sortedIds(world.teams)) {
    const t = world.teams[id];
    t.titles ||= [];
    t.budgetUsed ??= 0;
  }
  for (const id of sortedIds(world.people)) {
    const p = world.people[id];
    p.recentResiduals ||= [];
    p.seasonsUnsigned ??= 0;
    p.bannedLeagueThisSeason ??= null;
    p.injury ??= null;
  }
  for (const L of LEAGUES) world.leagues[L.id] = newLeagueState(world, L, 0);

  const S = {
    world, day: 0, cd: 28, season: 0, engines: resolveEngines({ engines }), records: emptyRecords(), events: [], log: [], quiet: true,
  };
  const history = seed.history || { seasons: {}, cross: {} };

  // ---- static season 0 (gp / endurance / rally tiers 1–2)
  for (const L of LEAGUES) {
    const h = history.seasons && history.seasons[L.id];
    if (h) importStaticSeason(world, S.records, L, h);
  }
  // ---- simulate season 0 elsewhere (quiet)
  const simulated = LEAGUES.filter((L) => !(history.seasons && history.seasons[L.id]));
  for (let r = 1; r <= ROUNDS_PER_SEASON; r++) {
    S.day = seasonStartDay(0) - 1 + CYCLE.roundDays[r - 1];
    tickRecoveries(world);
    for (const L of simulated) raceLeague(S, L, r);
  }
  // ---- finale (quiet): records, P/R decided; no retirements, no cross freeze
  S.day = seasonStartDay(0) - 1 + CYCLE.finaleDay;
  finalizeSeason(world, { day: S.day, records: S.records, quiet: true, freezeCross: false, retire: false });
  importStaticCross(world, S.records, history.cross || {});
  // season-0 stand-ins end with the season
  for (const cid of sortedIds(world.contracts)) {
    const c = world.contracts[cid];
    if (c.endSeason >= 1) continue;
    const p = world.people[c.personId];
    delete world.contracts[cid];
    S.records.contractsEnded.push({
      id: c.id, person_id: c.personId, team_id: c.teamId, seat: c.seat, salary: c.salary, start_season: c.startSeason, end_season: c.endSeason,
      release_clause: c.releaseClause, relegation_release: c.relegationRelease ? 1 : 0, status: 'expired', signed_day: c.signedDay, ended_day: 0, end_reason: 'expired',
    });
    if (p) { p.teamId = null; p.seat = null; p.contractId = null; if (p.status !== 'retired') p.status = 'free_agent'; }
  }
  // Seats emptied during season 0 (relegation releases, season-0 stand-ins) are filled the way every season's are:
  // one deadline market round (contracts expiring with season 0 end, empty seats forced-filled). Events dropped.
  const mk = runMarketDay(world, { kind: 'deadline', dayIndex: 0, marketDay: CYCLE.deadlineDay }, rngFor(universeSeed, 0, 'market:deadline'));
  S.records.transfers.push(...mk.transfers);
  S.records.bids.push(...mk.bids);
  S.records.contractsEnded.push(...mk.contractsEnded);
  rollover(world, { day: 0, records: S.records, quiet: true, develop: false });
  world.dayIndex = 0;
  world.phase = 'racing';
  S.records.personSeasons = dedupePersonSeasons(S.records.personSeasons);
  const output = { world, events: [], news: [], records: S.records, log: [{ dayIndex: 0, level: 'info', message: 'bootstrap', data: { universeSeed } }] };
  return { world, output };
}

function importStaticSeason(world, records, L, h) {
  const league = world.leagues[L.id];
  const cal = league.calendar;
  const rounds = (h.rounds || []).slice().sort((a, b) => a.calendarRound - b.calendarRound);
  for (const r of rounds) {
    const venue = cal[r.calendarRound - 1];
    const compact = { ...r.compact, round: r.calendarRound };
    league.rounds.push(compact);
    records.rounds.push({ league_id: L.id, season: 0, round: r.calendarRound, day_index: venue.dayIndex, venue, result: compact });
  }
  league.roundsDone = ROUNDS_PER_SEASON;
  const f = h.final || {};
  const starts = rounds.length;
  const row = (x) => ({ points: x.points || 0, wins: x.wins || 0, podiums: 0, starts, finishes: [] });
  const st = emptyStandings({});
  for (const x of f.drivers || []) if (x.id) st.drivers[x.id] = row(x);
  const teamRows = f.teams || (f.classes ? Object.values(f.classes).flat() : []);
  for (const x of teamRows) if (x.id) st.teams[x.id] = row(x);
  if (f.codrivers) { st.codrivers = {}; for (const x of f.codrivers) if (x.id) st.codrivers[x.id] = row(x); }
  for (const tid of sortedIds(world.teams)) if (world.teams[tid].leagueId === L.id && !st.teams[tid]) st.teams[tid] = { points: 0, wins: 0, podiums: 0, starts: 0, finishes: [] };
  league.standings = st;
  league.personSeasons = {};
  for (const pid of [...Object.keys(st.drivers), ...Object.keys(st.codrivers || {})].sort(compareIds)) {
    const p = world.people[pid];
    if (p) league.personSeasons[pid] = { teamId: p.teamId, dnfs: 0, best: null, form: [], morale: [] };
  }
}

function importStaticCross(world, records, cross) {
  const cl = cross.championsLeague;
  if (cl) {
    const state = {
      eventId: 'championsLeague', season: 0, edition: CROSS_EVENTS.championsLeague.editionOffset, label: cl.label, status: 'complete', frozenDay: null,
      qualifiers: cl.qualifiers, seeded: cl.qualifiers, bracket: cl.bracket,
    };
    world.cross.championsLeague = state;
    records.cross.push(championsLeague.crossRecord(state));
  }
  const wc = cross.worldCup;
  if (wc) {
    const squads = {};
    for (const q of wc.qualifiers || []) (squads[q.nationality] ||= []).push(q);
    const state = {
      eventId: 'worldCup', season: 0, edition: CROSS_EVENTS.worldCup.editionOffset, label: wc.label, status: 'complete', frozenDay: null,
      qualifiers: wc.qualifiers, squads, roundsMeta: wc.roundsMeta, result: wc.result,
    };
    world.cross.worldCup = state;
    records.cross.push(worldCup.crossRecord(state));
  }
}


export { buildCalendar };
