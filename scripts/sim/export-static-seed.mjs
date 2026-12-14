#!/usr/bin/env node
// Exports the static racing-league data (src/racingLeague/{solaris,horizon,ridgeline,championsLeague,worldCup}/data.js)
// into src/sim/seed/static-seed.json, which is committed and is the ONLY way the sim / Worker sees the static
// universe (DESIGN.md §3.12: the Worker never imports src/racingLeague/**).
//
// Run (the static modules use Vite-style extensionless imports, hence the loader):
//   node --no-warnings --import ./tests/sim/register.mjs scripts/sim/export-static-seed.mjs
//   node --no-warnings --import ./tests/sim/register.mjs scripts/sim/export-static-seed.mjs --check   (exit 1 if stale)
//
// Shape (version 1):
// { version, gp|endurance|rally: { legacyKey, foundedYear, promotion, calendar, tier1, tier2 },
//   championsLeague: { ..., seeded, bracket }, worldCup: { ..., qualifiers, roundsMeta, result } }
// Per-round running standings (driverStandingsAfter / teamStandingsAfter / standingsAfter) are dropped:
// they are derivable from the round results (standings.js#rebuildLegacySnapshots) and would triple the size.
// Cross-event qualifier objects are referenced by id inside bracket / result.

import { writeFileSync, readFileSync, existsSync } from 'node:fs';
import { fileURLToPath, pathToFileURL } from 'node:url';
import path from 'node:path';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
export const OUTPUT = path.join(ROOT, 'src', 'sim', 'seed', 'static-seed.json');

const STANDINGS_AFTER_KEYS = new Set(['driverStandingsAfter', 'teamStandingsAfter', 'standingsAfter']);

const stripRound = (r) => Object.fromEntries(Object.entries(r).filter(([k]) => !STANDINGS_AFTER_KEYS.has(k)));

function stripSeason(season) {
  const out = {};
  for (const [k, v] of Object.entries(season)) {
    if (k === 'races' || k === 'rallies') out[k] = v.map(stripRound);
    else out[k] = v;
  }
  return out;
}

const plain = (x) => JSON.parse(JSON.stringify(x));

/** Builds the static-seed object from the five static modules (imported lazily so tests can reuse this). */
export async function buildStaticSeed() {
  const rl = (p) => pathToFileURL(path.join(ROOT, 'src', 'racingLeague', p)).href;
  const solaris = await import(rl('solaris/data.js'));
  const horizon = await import(rl('horizon/data.js'));
  const ridgeline = await import(rl('ridgeline/data.js'));
  const cl = await import(rl('championsLeague/data.js'));
  const wc = await import(rl('worldCup/data.js'));

  const tier = (mod, t2, extra) => ({
    leagueName: t2 ? mod.TIER2_LEAGUE_NAME : mod.LEAGUE_NAME,
    leagueShort: t2 ? mod.TIER2_LEAGUE_SHORT : mod.LEAGUE_SHORT,
    seasonLabel: mod.SEASON_LABEL,
    ...extra,
    season: stripSeason(t2 ? mod.TIER2_SEASON : mod.SEASON),
  });

  const duelRef = (d) => ({ a: d.a.id, b: d.b.id, perfA: d.perfA, perfB: d.perfB, winner: d.winner.id, margin: d.margin, marginLabel: d.marginLabel });

  return plain({
    version: 1,
    source: 'src/racingLeague/*/data.js via scripts/sim/export-static-seed.mjs',
    gp: {
      legacyKey: 'solaris', foundedYear: solaris.FOUNDED_YEAR, promotion: solaris.PROMOTION_RELEGATION,
      points: { race: solaris.RACE_POINTS, sprint: solaris.SPRINT_POINTS, fastestLap: solaris.FASTEST_LAP_POINT },
      calendar: solaris.RACES,
      tier1: tier(solaris, false, { teams: solaris.TEAMS, drivers: solaris.DRIVERS }),
      tier2: tier(solaris, true, { teams: solaris.TIER2_TEAMS, drivers: solaris.TIER2_DRIVERS }),
    },
    endurance: {
      legacyKey: 'horizon', foundedYear: horizon.FOUNDED_YEAR, promotion: horizon.PROMOTION_RELEGATION,
      classes: horizon.CLASSES, points: { race: horizon.RACE_POINTS },
      calendar: horizon.RACES,
      tier1: tier(horizon, false, { teams: horizon.TEAMS, drivers: horizon.DRIVERS }),
      tier2: tier(horizon, true, { teams: horizon.TIER2_TEAMS, drivers: horizon.TIER2_DRIVERS }),
    },
    rally: {
      legacyKey: 'ridgeline', foundedYear: ridgeline.FOUNDED_YEAR, promotion: ridgeline.PROMOTION_RELEGATION,
      points: { rally: ridgeline.RALLY_POINTS, powerStage: ridgeline.POWER_STAGE_POINTS },
      surfaceColor: ridgeline.SURFACE_COLOR,
      calendar: ridgeline.RALLIES,
      tier1: tier(ridgeline, false, { crews: ridgeline.CREWS }),
      tier2: tier(ridgeline, true, { crews: ridgeline.TIER2_CREWS }),
    },
    championsLeague: {
      eventName: cl.EVENT_NAME, eventShort: cl.EVENT_SHORT, seasonLabel: cl.SEASON_LABEL,
      qualificationNote: cl.QUALIFICATION_NOTE, qualifierCounts: cl.QUALIFIER_COUNTS,
      seeded: cl.SEEDED,
      bracket: { rounds: cl.BRACKET.rounds.map((round) => round.map(duelRef)), champion: cl.BRACKET.champion.id },
    },
    worldCup: {
      eventName: wc.EVENT_NAME, eventShort: wc.EVENT_SHORT, seasonLabel: wc.SEASON_LABEL,
      qualificationNote: wc.QUALIFICATION_NOTE, qualifierCounts: wc.QUALIFIER_COUNTS,
      qualifiers: wc.QUALIFIERS,
      roundsMeta: wc.ROUNDS_META,
      result: {
        rounds: wc.RESULT.rounds,
        goldenDriverStandings: wc.RESULT.goldenDriverStandings.map((r) => ({ id: r.id, points: r.points })),
        nationsStandings: wc.RESULT.nationsStandings.map((r) => ({ country: r.country, points: r.points, squad: r.squad.map((q) => q.id) })),
      },
    },
  });
}

export const serializeSeed = (seed) => JSON.stringify(seed) + '\n';

async function main() {
  const text = serializeSeed(await buildStaticSeed());
  if (process.argv.includes('--check')) {
    const current = existsSync(OUTPUT) ? readFileSync(OUTPUT, 'utf8') : '';
    if (current !== text) {
      console.error(`static-seed.json is stale; re-run scripts/sim/export-static-seed.mjs`);
      process.exit(1);
    }
    console.log('static-seed.json is up to date');
    return;
  }
  writeFileSync(OUTPUT, text);
  console.log(`wrote ${path.relative(ROOT, OUTPUT)} (${(text.length / 1024).toFixed(1)} KB)`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  main().catch((err) => { console.error(err); process.exit(1); });
}
