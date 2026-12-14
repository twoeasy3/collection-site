#!/usr/bin/env node
// Offline universe simulator (DESIGN.md §7 T9): bootstrap + N seasons in memory, with balance / size / timing report.
//
//   node scripts/sim/simulate.mjs --seed 1 --seasons 20 --report
//   node scripts/sim/simulate.mjs --seed 1 --dump [path]     # writes a real UniversePayload fixture
//                                                              # (default tests/sim/fixtures/universe.sample.json)
// Options: --seed N (default 1) · --seasons N (default 1) · --days N (overrides --seasons) · --report (JSON report on
// stdout) · --no-news (skip news generation) · --dump [path] (--dump-day N: universe day to dump at, default 31 = season 2 round 3, so the season-1 Champions League and World Cup are complete).
//
// Also importable: `simulate({ seed, seasons, days, news, onDay, inPlace })` returns { world, report }. Steps run
// in place (no per-day clone) unless inPlace === false; the world hash is identical either way.

import { readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, resolve } from 'node:path';
import { performance } from 'node:perf_hooks';

import { bootstrapUniverse, stepDay } from '../../src/sim/step.js';
import { TEMPLATES } from '../../src/sim/news/templates/_index.generated.js';
import { DISCIPLINES, LEAGUES, CYCLE, cycleDay } from '../../src/sim/config/universe.js';
import { hash32 } from '../../src/sim/rng.js';
import { worldToStateRows, byteLength, buildUniversePayload } from '../../src/sim/serialize.js';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../..');

export function loadStaticSeed() {
  return JSON.parse(readFileSync(resolve(ROOT, 'src/sim/seed/static-seed.json'), 'utf8'));
}

/** Count active people per discipline (by their team's discipline). */
export function activeByDiscipline(world) {
  const out = Object.fromEntries(DISCIPLINES.map((d) => [d, 0]));
  for (const id of Object.keys(world.people)) {
    const p = world.people[id];
    if (p.status !== 'active' || !p.teamId || !world.teams[p.teamId]) continue;
    out[world.teams[p.teamId].discipline]++;
  }
  return out;
}

/** Free agents (not retired, not announced-retiring). */
export const freeAgentCount = (world) => Object.values(world.people).filter((p) => p.status === 'free_agent' && !p.retiring).length;

export function stateSize(world) {
  const rows = worldToStateRows(world);
  let total = 0;
  let max = 0;
  let maxKey = null;
  for (const r of rows) {
    const n = byteLength(r.json);
    total += n;
    if (n > max) { max = n; maxKey = r.key; }
  }
  return { total, max, maxKey, rows: rows.length };
}

export const worldHash = (world) => hash32(JSON.stringify(world));

/**
 * Run the universe in memory.
 * @param {{ seed?:number, seasons?:number, days?:number, news?:boolean, onDay?:(out, day) => void, staticSeed?:object }} opts
 */
export function simulate(opts = {}) {
  const seed = opts.seed ?? 1;
  const days = opts.days ?? (opts.seasons ?? 1) * CYCLE.length;
  const templates = opts.news === false ? undefined : TEMPLATES;
  const staticSeed = opts.staticSeed || loadStaticSeed();
  const t0 = performance.now();
  const boot = bootstrapUniverse({ universeSeed: seed, staticSeed, templates });
  const bootMs = performance.now() - t0;
  let world = boot.world;
  if (opts.onBootstrap) opts.onBootstrap(boot);
  const seedActive = activeByDiscipline(world);
  const seedFa = freeAgentCount(world);

  const champions = {};   // leagueId → [{ season, person, team }]
  const fa = { min: seedFa, max: seedFa };
  const active = { min: { ...seedActive }, max: { ...seedActive } };
  const size = { maxTotal: 0, maxBlob: 0, maxBlobKey: null };
  const coverage = {};
  const eventCounts = {};
  const stepMs = [];
  let newsCount = 0;

  for (let d = 1; d <= days; d++) {
    const t = performance.now();
    const out = stepDay(world, d, { templates, inPlace: opts.inPlace !== false });
    stepMs.push(performance.now() - t);
    world = out.world;
    if (opts.onDay) opts.onDay(out, d);
    for (const e of out.events) eventCounts[e.type] = (eventCounts[e.type] || 0) + 1;
    for (const n of out.news) {
      newsCount++;
      const c = coverage[n.eventType] || (coverage[n.eventType] = { real: 0, fallback: 0 });
      const head = n.templateIds[0] || '';
      if (head.startsWith('_fallback') || !n.templateIds.length) c.fallback++; else c.real++;
    }
    for (const s of out.records.seasons) {
      (champions[s.league_id] ||= []).push({ season: s.season, person: s.champion_person_id, team: s.champion_team_id });
    }
    const f = freeAgentCount(world);
    fa.min = Math.min(fa.min, f);
    fa.max = Math.max(fa.max, f);
    const cd = cycleDay(d);
    if (cd === CYCLE.finaleDay || cd === CYCLE.deadlineDay || cd === CYCLE.finaleDay - 1) {
      const sz = stateSize(world);
      if (sz.total > size.maxTotal) size.maxTotal = sz.total;
      if (sz.max > size.maxBlob) { size.maxBlob = sz.max; size.maxBlobKey = sz.maxKey; }
    }
    if (cd === CYCLE.deadlineDay) {
      const a = activeByDiscipline(world);
      for (const k of DISCIPLINES) { active.min[k] = Math.min(active.min[k], a[k]); active.max[k] = Math.max(active.max[k], a[k]); }
    }
  }

  const t1 = {};
  for (const L of LEAGUES.filter((l) => l.tier === 1)) {
    const rows = (champions[L.id] || []);
    const teamTitles = {};
    for (const r of rows) teamTitles[r.team] = (teamTitles[r.team] || 0) + 1;
    const maxTeam = Math.max(0, ...Object.values(teamTitles));
    t1[L.id] = {
      seasons: rows.length, distinctDriverChampions: new Set(rows.map((r) => r.person)).size,
      maxTeamTitleShare: rows.length ? maxTeam / rows.length : 0,
    };
  }
  const realTotal = Object.values(coverage).reduce((a, c) => a + c.real, 0);
  const fbTotal = Object.values(coverage).reduce((a, c) => a + c.fallback, 0);
  const report = {
    seed, days, seasons: days / CYCLE.length, bootstrapMs: Math.round(bootMs),
    stepMs: { mean: stepMs.reduce((a, b) => a + b, 0) / Math.max(1, stepMs.length), max: Math.max(...stepMs) },
    tier1: t1,
    population: { seed: seedActive, min: active.min, max: active.max },
    freeAgents: { seed: seedFa, ...fa },
    state: size,
    news: { items: newsCount, real: realTotal, fallback: fbTotal, realShare: realTotal / Math.max(1, realTotal + fbTotal), byType: coverage },
    events: eventCounts,
    people: Object.keys(world.people).length,
    hash: worldHash(world),
  };
  return { world, report };
}

/** UniversePayload (§5.4) built in memory from a world plus the bootstrap records (no D1). */
export function buildPayload(world, { bootstrapRecords, personSeasons = [], crossRows = {}, anchorEpochDay = 20_000 } = {}) {
  const raced = {};
  for (const r of [...((bootstrapRecords && bootstrapRecords.personSeasons) || []), ...personSeasons]) {
    (raced[`${r.league_id}|${r.season}`] ||= {})[r.person_id] = r.team_id;
  }
  const history = {};
  for (const L of LEAGUES) {
    const league = world.leagues[L.id];
    if (league.roundsDone >= 1) continue;
    const season = league.season - 1;
    const rounds = ((bootstrapRecords && bootstrapRecords.rounds) || []).filter((r) => r.league_id === L.id && r.season === season)
      .map((r) => ({ round: r.round, day_index: r.day_index, venue: JSON.stringify(r.venue), result: JSON.stringify(r.result) }));
    const s = ((bootstrapRecords && bootstrapRecords.seasons) || []).find((x) => x.league_id === L.id && x.season === season);
    history[L.id] = { season, rounds, seasonRow: s ? { ...s, final_standings: JSON.stringify(s.final_standings), teams_snapshot: JSON.stringify(s.teams_snapshot) } : null };
  }
  const meta = { anchorEpochDay, clockOffset: 0, lastDay: world.dayIndex, paused: false, universeSeed: world.universeSeed, engineVersion: world.engineVersion };
  const now = (anchorEpochDay + world.dayIndex) * 86_400_000 + 3_600_000;
  const cr = {};
  for (const [k, row] of Object.entries(crossRows)) cr[k] = { ...row, qualifiers: JSON.stringify(row.qualifiers), result: JSON.stringify(row.result) };
  return buildUniversePayload({ world, meta, now, history, raced, crossRows: cr });
}

// ---------------------------------------------------------------- CLI

function parseArgs(argv) {
  const a = { seed: 1, seasons: 1, report: false, news: true, dump: null, dumpDay: 31 };
  for (let i = 0; i < argv.length; i++) {
    const k = argv[i];
    const next = () => argv[++i];
    if (k === '--seed') a.seed = Number(next());
    else if (k === '--seasons') a.seasons = Number(next());
    else if (k === '--days') a.days = Number(next());
    else if (k === '--report') a.report = true;
    else if (k === '--no-news') a.news = false;
    else if (k === '--dump-day') a.dumpDay = Number(next());
    else if (k === '--dump') a.dump = argv[i + 1] && !argv[i + 1].startsWith('--') ? next() : resolve(ROOT, 'tests/sim/fixtures/universe.sample.json');
  }
  return a;
}

function main() {
  const args = parseArgs(process.argv.slice(2));
  if (args.dump) {
    let boot = null;
    const personSeasons = [];
    const crossRows = {};
    const { world } = simulate({
      seed: args.seed, days: args.dumpDay, news: args.news,
      onBootstrap: (b) => { boot = b; for (const c of b.output.records.cross) crossRows[c.event_id] = c; },
      onDay: (out) => { personSeasons.push(...out.records.personSeasons); for (const c of out.records.cross) crossRows[c.event_id] = c; },
    });
    const payload = buildPayload(world, { bootstrapRecords: boot.output.records, personSeasons, crossRows });
    writeFileSync(args.dump, `${JSON.stringify(payload)}\n`);
    console.error(`wrote ${args.dump} (${byteLength(JSON.stringify(payload))} bytes, day ${world.dayIndex})`);
    return;
  }
  const { report } = simulate({ seed: args.seed, seasons: args.seasons, days: args.days, news: args.news });
  if (args.report) console.log(JSON.stringify(report, null, 2));
  else {
    console.log(`seed ${report.seed} · ${report.seasons} seasons · mean step ${report.stepMs.mean.toFixed(1)} ms · hash ${report.hash}`);
    for (const [lid, r] of Object.entries(report.tier1)) console.log(`  ${lid}: ${r.distinctDriverChampions} champions / ${r.seasons}, max team share ${(r.maxTeamTitleShare * 100).toFixed(0)}%`);
    console.log(`  FA pool ${report.freeAgents.min}–${report.freeAgents.max} · state ${(report.state.maxTotal / 1024).toFixed(0)} KB (max blob ${report.state.maxBlobKey} ${(report.state.maxBlob / 1024).toFixed(0)} KB)`);
    console.log(`  news ${report.news.items} items, ${(report.news.realShare * 100).toFixed(1)}% real templates`);
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main();

