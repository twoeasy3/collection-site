# Autonomous Motorsport Universe: Design

Status: architecture spec for parallel builders. Date: 2026-12-14.
Scope: 5 disciplines × 4 tiers = **20 leagues**, all racing daily, plus a universe-wide transfer market, two cross-league events and a template-driven news engine with no LLM. Everything runs on the existing Cloudflare Worker (`src/worker.js`), D1 (`DB`) and the Vite/React frontend.

Conventions used below:
- "MUST" is a contract other builders depend on. Do not change it without updating this file.
- All `src/sim/**` files are plain ES modules, **with explicit `.js` extensions on every relative import**, and use no Worker, DOM or Node APIs. They must run unchanged under `node` (tests) and inside the Worker bundle.
- IDs, names and constants given here are final unless §8 lists them as open.

---

## 0. Decisions at a glance

| Topic | Decision | Why (one line) |
|---|---|---|
| Disciplines | `gp`, `endurance`, `rally`, `touring`, `drift` | The user's pick. Each has a distinct scoring shape, so the news reads differently. |
| Tiers | 4 per discipline: World Championship / Pro Series / Regional Cup / Academy | User's naming pattern. |
| Old names | Solaris/Horizon/Ridgeline are **retired as league names** and **kept as trophy names** (Solaris Trophy = WGP drivers' title, Horizon Cup = WEN, Ridgeline Shield = WRL). Folder names stay. | Continuity without misleading league names. Avoids churn in folders that open PRs touch. |
| Calendar | Every league has **16 rounds**, one per day; all 20 leagues race on the same days | Daily content for every league. A single clock keeps the global market simple. |
| Universe cycle | **28 days** = 1 season (16 race days, 1 mid-season day, finale, cross-league events, transfer market, rollover) | Four real weeks per in-universe year. |
| Clock | Day index derived from UTC date; **hourly cron** `7 * * * *`; a day is processed by the first tick after 00:00 UTC | Self-healing: a missed tick is retried an hour later. |
| Cron fan-out | **One cron runs the whole universe in one step** (all 20 leagues + market + news) | Estimated CPU is under 1 s (§5.5). The global market needs one consistent state. |
| Source of truth | **JSON state blobs** in `sim_state` (a few rows), plus **normalised projection/append tables** for the API | The sim needs the whole world every step. The API needs indexed queries. |
| Idempotency | `sim_runs(day_index PRIMARY KEY)` is inserted in the **same D1 batch (transaction)** as all writes | A duplicate run hits the PK, so the whole batch rolls back. |
| Bulk writes | One statement per table using `INSERT … SELECT … FROM json_each(?1)` | Keeps a day to about 30 statements, well inside D1's per-invocation query limits. |
| Seats | **One contract (race or reserve seat) per person at a time** | Every league races every day, so dual seats always clash. |
| Market | Universe-wide, deterministic, one market round per day on days 19–27, deadline day 28 | Cross-discipline poaching, plus daily saga news through the off-season. |
| Cross-league events | Keep **Apex Champions League** (8-driver knockout; each duel in a rotating discipline) and **Apex World Cup** (nations; one trial per discipline plus a Grand Final) | Same shapes as today's tabs (QF/SF/F, rounds + nations), so the legacy UI keeps working. |
| Frontend | "Hydrate then lazy-import": fetch `/api/sim/universe`, build legacy-shaped data with a pure adapter, then lazy-load the league modules whose `data.js` façades read the hydrated store | Existing tabs keep working **without per-tab edits**. |
| News | Composable clippings (headline + lede + details + quote) from JSON template pools; seeded selection; LRU anti-repeat | No LLM. Combinatorial variety from about 3,600 hand-written strings. |

---

## 1. Architecture

```
                    ┌──────────────────────── src/sim/ (pure, deterministic) ────────────────────────┐
                    │ config/  rng.js  types.js                                                       │
                    │ engines/{gp,endurance,rally,touring,drift}.js  (shared RoundInput→RoundResult)  │
                    │ model/{rating,form,morale,development}.js   roster/{lineup,injury,sacking}.js   │
                    │ market/*  season/*  cross/*  news/*  seed/*  names/*  people/*                  │
                    │ step.js  stepDay(world, dayIndex) → StepOutput   serialize.js   adapters/legacy │
                    └──────────────▲──────────────────────────────────────────────▲──────────────────┘
                                   │ imports                                        │ imports (pure adapter only)
 ┌──────────── Worker layer (src/simWorker/) ───────────┐          ┌──────── Frontend (src/racingLeague/live/) ────────┐
 │ cron.js   runDueDays(env)  ← scheduled() hourly       │  JSON    │ store.js hydrateUniverse()  hooks.js               │
 │ db.js     loadWorld / commitStep (one D1 batch)       │ ───────► │ legacy façades (F2) → existing tabs unchanged      │
 │ routes.js GET /api/sim/*   admin.js POST /api/sim/admin/* │      │ News / Profile / Transfers / Countdown / TC / Drift │
 └──────────────────────────────────────────────────────┘          └────────────────────────────────────────────────────┘
```

### 1.1 Layer responsibilities

**Sim core (`src/sim/`)**
- Pure functions over a plain-object `World` (§3.1). No `Date.now()`, no `Math.random()`. All randomness comes from `rngFor(world.universeSeed, dayIndex, scope)`.
- `stepDay(world, dayIndex, opts)` advances exactly one universe day. It returns a new world plus append-only records (results, news, transfers, events). It must not mutate its input. Use `structuredClone` once at the top, then mutate the clone.
- Determinism contract: `stepDay(W, d)` returns deep-equal output for deep-equal `W` and `d` **within one `ENGINE_VERSION`**. `ENGINE_VERSION` (integer, in `config/universe.js`) is bumped whenever balance or logic changes, and is stored on every `sim_runs` row. History is never re-simulated. Stored state is authoritative.
- RNG scoping: every consumer gets its own stream, `rngFor(seed, day, 'race:gp-1')`, `rngFor(seed, day, 'market:bids')` and so on. Adding a new consumer therefore never shifts an existing one.

**Worker layer (`src/simWorker/`)**
- `scheduled()` calls `runDueDays(env)`. It loads the state rows, runs `stepDay`, serialises, and commits one D1 batch. After the commit it rebuilds the API cache row.
- HTTP routes under `/api/sim/` are wired from `src/worker.js` with the same pattern as `handleSantaAPI` (`handleSimAPI(request, env, url, { json, isAuthorized })` returns a `Response` or `null`).
- Contains no sim logic. All shaping functions are imported from `src/sim/serialize.js` and `src/sim/adapters/*`.

**Frontend**
- Never runs the sim. It fetches JSON and converts it to legacy shapes with `src/sim/adapters/legacy.js` (pure, node-tested).

### 1.2 Persistence model: blobs + projections (justification)

| Option | Problem |
|---|---|
| Fully normalised source of truth | About 700 people, 184 teams and contracts must be read every step anyway, and the market touches everyone. Mapping about 15 tables both ways is bug-prone and costs about 15 queries per step. |
| One giant JSON blob | D1 caps a row or bound value at about 2 MB. A ~600 KB blob would grow with history. API reads would need the whole blob. |
| **Chosen: state split into ~10 blob rows + projections** | Loading takes one `SELECT key, json FROM sim_state`. Each blob stays well under 1 MB. The API reads indexed tables and a precomputed cache row. |

State keys (MUST):

| key | contents | approx size |
|---|---|---|
| `world:meta` | scalars, counters, phase, `newsMemory`, `market`, `cross` | 30–80 KB |
| `world:teams` | `{ [teamId]: Team }` | 60 KB |
| `world:contracts` | active contracts only (expired ones go to the `sim_contracts` table) | 60 KB |
| `world:people:0` … `world:people:3` | `{ [personId]: Person }` bucketed by `hash32(id) % 4` | 4 × ~80 KB |
| `world:leagues` | 20 `LeagueState`s with standings accumulators and the current-season compact rounds | ~350 KB at the end of a season |

Rule: no blob may exceed 900 KB. `serialize.js` asserts this and throws, so the run fails loudly rather than D1 failing silently. If `world:leagues` approaches the limit, split it per discipline as `world:leagues:gp` etc. Every reader goes through `stateRowsToWorld`, so the split is a serialize-only change.

### 1.3 Clock, idempotency, catch-up

- `sim_meta` keys: `anchor_epoch_day` (int, UTC epoch day of universe day 1), `clock_offset` (int, default 0), `last_day` (int), `paused` (0/1), `universe_seed` (int), `engine_version`.
- `targetDay = floor(Date.now()/86_400_000) − anchor_epoch_day + 1 + clock_offset`.
- `runDueDays(env, { maxDays = 2, trigger })`:
  1. Read `sim_meta`. If `paused` is set, return.
  2. `backlog = targetDay − last_day`. If `backlog ≤ 0`, return (no-op; costs 1 query).
  3. **If `backlog > 7`: re-anchor.** Set `clock_offset −= (backlog − 1)` so that only one day is due, and write a `sim_log` warning. The universe pauses through long outages instead of replaying them in bulk.
  4. Otherwise process `min(backlog, maxDays)` days sequentially. Each day is: load state → assert `world.dayIndex === d − 1` → `stepDay` → commit batch.
- **Commit batch (one `env.DB.batch`, which is atomic)**. Statement 1 is `INSERT INTO sim_runs (day_index, …)`. A concurrent or duplicate run violates the PK and the whole batch rolls back. Then come: `UPDATE sim_meta SET value=? WHERE key='last_day'`, the state upserts (dirty keys only), the snapshot insert, the projection upserts and appends, and the pruning deletes.
- On an exception during compute: write `sim_log(level='error')` outside the batch and do not insert into `sim_runs`. The next tick retries. Because the sim is deterministic, a logic bug fails every time. `/api/sim/status` reports `stalled: true` once the same day has failed 3 times. The admin fixes the bug and redeploys, or rolls back (§5.3).
- Results go live at about **00:07 UTC** (08:07 in UTC+8).

---

## 2. D1 schema

New file **`sim_schema.sql`** at the repo root, alongside `schema.sql` and in the same style (`CREATE TABLE IF NOT EXISTS`, a comment block per table). Apply with `wrangler d1 execute collection-data --remote --file=sim_schema.sql`. Every table is prefixed `sim_`. `schema.sql` is not touched.

```sql
-- ===================== Autonomous motorsport universe (src/sim) =====================
-- Source of truth = sim_state JSON blobs. Everything else is a projection or an
-- append-only log written in the same D1 batch as the state (see docs/autonomous-sim/DESIGN.md).

CREATE TABLE IF NOT EXISTS sim_meta (
  key   TEXT PRIMARY KEY,          -- anchor_epoch_day | clock_offset | last_day | paused | universe_seed | engine_version
  value TEXT NOT NULL
);

-- One row per processed universe day. PK makes double-runs impossible (batch rolls back).
CREATE TABLE IF NOT EXISTS sim_runs (
  day_index      INTEGER PRIMARY KEY,
  season         INTEGER NOT NULL,
  cycle_day      INTEGER NOT NULL,      -- 1..28
  phase          TEXT NOT NULL,         -- racing | midseason | finale | offseason
  trigger        TEXT NOT NULL,         -- cron | admin | seed
  engine_version INTEGER NOT NULL,
  compute_ms     INTEGER NOT NULL DEFAULT 0,
  summary        TEXT NOT NULL DEFAULT '{}',   -- JSON: counts of rounds/news/transfers
  created_at     TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS sim_state (
  key         TEXT PRIMARY KEY,        -- world:meta | world:teams | world:contracts | world:people:N | world:leagues
  json        TEXT NOT NULL,
  updated_day INTEGER NOT NULL
);

-- Last 14 days of state for rollback/debug; pruned in every commit batch.
CREATE TABLE IF NOT EXISTS sim_state_snapshots (
  day_index INTEGER NOT NULL,
  key       TEXT NOT NULL,
  json      TEXT NOT NULL,
  PRIMARY KEY (day_index, key)
);

-- Precomputed API payloads (rebuilt after each commit). key e.g. 'universe', 'discipline:gp'.
CREATE TABLE IF NOT EXISTS sim_cache (
  key       TEXT PRIMARY KEY,
  day_index INTEGER NOT NULL,
  json      TEXT NOT NULL
);

-- Static registry of the 20 leagues (seeded once, renames via config only).
CREATE TABLE IF NOT EXISTS sim_leagues (
  id         TEXT PRIMARY KEY,         -- '<discipline>-<tier>' e.g. 'gp-1'
  discipline TEXT NOT NULL,            -- gp | endurance | rally | touring | drift
  tier       INTEGER NOT NULL,         -- 1..4
  name       TEXT NOT NULL,
  short      TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS sim_seasons (
  league_id          TEXT NOT NULL,
  season             INTEGER NOT NULL,     -- universe season number (0 = bootstrap/static history)
  label              TEXT NOT NULL,        -- 'Season IX · 2032'
  year               INTEGER NOT NULL,
  start_day          INTEGER NOT NULL,
  status             TEXT NOT NULL,        -- scheduled | live | complete
  rounds_total       INTEGER NOT NULL,
  rounds_done        INTEGER NOT NULL DEFAULT 0,
  champion_person_id TEXT,
  champion_team_id   TEXT,
  promoted           TEXT NOT NULL DEFAULT '[]',   -- JSON team ids leaving upward
  relegated          TEXT NOT NULL DEFAULT '[]',   -- JSON team ids leaving downward
  final_standings    TEXT,                         -- JSON {drivers:[{id,points,wins}], teams:[...], classes?:{...}}
  teams_snapshot     TEXT,                         -- JSON TeamDTO[] as they were this season (for history pages)
  PRIMARY KEY (league_id, season)
);

-- Current-view projections (fully derived from state each commit; only changed rows written).
CREATE TABLE IF NOT EXISTS sim_teams (
  id              TEXT PRIMARY KEY,       -- 't0001'
  legacy_id       TEXT,                   -- 't1','h3','r5','u2','g1','c4' for seeded static teams
  discipline      TEXT NOT NULL,
  league_id       TEXT NOT NULL,
  name            TEXT NOT NULL,
  short           TEXT NOT NULL,
  country         TEXT NOT NULL,
  principal       TEXT NOT NULL,
  color_primary   TEXT NOT NULL,
  color_secondary TEXT NOT NULL,
  class           TEXT,                   -- endurance only: Prototype | GT
  car_number      INTEGER,
  car_image_id    INTEGER,
  pace            REAL NOT NULL,
  reliability     REAL NOT NULL,
  prestige        REAL NOT NULL,
  budget          REAL NOT NULL,
  lineup          TEXT NOT NULL DEFAULT '{}',   -- JSON {race:[pid..], reserve:pid|null, codriver?:pid}
  updated_day     INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS sim_teams_league ON sim_teams(league_id);

CREATE TABLE IF NOT EXISTS sim_people (
  id                 TEXT PRIMARY KEY,    -- 'p00001'
  legacy_id          TEXT,                -- 'd1','hd4','u3d1','r1:driver','r1:codriver' for static people
  name               TEXT NOT NULL,
  first_name         TEXT NOT NULL,
  last_name          TEXT NOT NULL,
  gender             TEXT NOT NULL,       -- m | f (drives pronoun slots)
  nationality        TEXT NOT NULL,       -- ISO-3166 alpha-2 lowercase (flag-icons)
  birth_year         INTEGER NOT NULL,
  role               TEXT NOT NULL,       -- driver | codriver
  primary_discipline TEXT NOT NULL,
  skills             TEXT NOT NULL,       -- JSON {gp,endurance,rally,touring,drift} (codriver: {rally})
  starts             TEXT NOT NULL,       -- JSON per-discipline career starts
  form               REAL NOT NULL,
  morale             REAL NOT NULL,
  status             TEXT NOT NULL,       -- active | free_agent | injured | retired
  team_id            TEXT,
  seat               TEXT,                -- race | reserve | codriver | null
  number             INTEGER,
  market_value       REAL NOT NULL,
  note               TEXT NOT NULL DEFAULT '',
  updated_day        INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS sim_people_team ON sim_people(team_id);
CREATE INDEX IF NOT EXISTS sim_people_status ON sim_people(status, primary_discipline);

-- Full contract history (active + ended). Active ones mirror world:contracts.
CREATE TABLE IF NOT EXISTS sim_contracts (
  id                 TEXT PRIMARY KEY,    -- 'k000001'
  person_id          TEXT NOT NULL,
  team_id            TEXT NOT NULL,
  seat               TEXT NOT NULL,       -- race | reserve | codriver | standin
  salary             REAL NOT NULL,       -- k Cr per season
  start_season       INTEGER NOT NULL,
  end_season         INTEGER NOT NULL,    -- inclusive
  release_clause     REAL NOT NULL,       -- k Cr; 0 = none
  relegation_release INTEGER NOT NULL DEFAULT 0,
  status             TEXT NOT NULL,       -- active | expired | terminated | bought_out | retired
  signed_day         INTEGER NOT NULL,
  ended_day          INTEGER,
  end_reason         TEXT
);
CREATE INDEX IF NOT EXISTS sim_contracts_person ON sim_contracts(person_id);
CREATE INDEX IF NOT EXISTS sim_contracts_team ON sim_contracts(team_id, status);

-- One row per league round. `result` is the discipline CompactRound (§5.4) — the API serves it verbatim.
CREATE TABLE IF NOT EXISTS sim_rounds (
  league_id TEXT NOT NULL,
  season    INTEGER NOT NULL,
  round     INTEGER NOT NULL,
  day_index INTEGER NOT NULL,
  venue     TEXT NOT NULL,          -- JSON Venue
  result    TEXT NOT NULL,          -- JSON CompactRound
  PRIMARY KEY (league_id, season, round)
);
CREATE INDEX IF NOT EXISTS sim_rounds_day ON sim_rounds(day_index);

-- Per-person per-session result rows, for profiles and head-to-head queries.
CREATE TABLE IF NOT EXISTS sim_results (
  league_id TEXT NOT NULL,
  season    INTEGER NOT NULL,
  round     INTEGER NOT NULL,
  session   TEXT NOT NULL,          -- race | sprint | class | overall | power | race1 | race2 | final | qualifying
  person_id TEXT NOT NULL,
  team_id   TEXT NOT NULL,
  position  INTEGER,                -- NULL when not classified
  status    TEXT NOT NULL,          -- FIN | DNF_MECH | DNF_CRASH | DNS
  points    REAL NOT NULL DEFAULT 0,
  grid      INTEGER,
  PRIMARY KEY (league_id, season, round, session, person_id)
);
CREATE INDEX IF NOT EXISTS sim_results_person ON sim_results(person_id, season);

-- Season line per person per league (series arrays appended daily).
CREATE TABLE IF NOT EXISTS sim_person_seasons (
  person_id     TEXT NOT NULL,
  season        INTEGER NOT NULL,
  league_id     TEXT NOT NULL,
  team_id       TEXT NOT NULL,
  starts        INTEGER NOT NULL DEFAULT 0,
  wins          INTEGER NOT NULL DEFAULT 0,
  podiums       INTEGER NOT NULL DEFAULT 0,
  points        REAL NOT NULL DEFAULT 0,
  dnfs          INTEGER NOT NULL DEFAULT 0,
  best_finish   INTEGER,
  final_rank    INTEGER,
  form_series   TEXT NOT NULL DEFAULT '[]',   -- JSON [[round, form], ...]
  morale_series TEXT NOT NULL DEFAULT '[]',   -- JSON [[round, morale], ...]
  PRIMARY KEY (person_id, season, league_id)
);

CREATE TABLE IF NOT EXISTS sim_transfers (
  id           TEXT PRIMARY KEY,         -- 'x000001'
  day_index    INTEGER NOT NULL,
  season       INTEGER NOT NULL,         -- season the move takes effect in
  window       TEXT NOT NULL,            -- offseason | midseason | emergency
  type         TEXT NOT NULL,            -- signing | renewal | release | sacking | buyout | retirement | rookie | standin | promotion_to_race | demotion_to_reserve
  person_id    TEXT NOT NULL,
  from_team_id TEXT,
  to_team_id   TEXT,
  fee          REAL NOT NULL DEFAULT 0,
  salary       REAL NOT NULL DEFAULT 0,
  years        INTEGER NOT NULL DEFAULT 0,
  cross_discipline INTEGER NOT NULL DEFAULT 0,
  saga_id      TEXT
);
CREATE INDEX IF NOT EXISTS sim_transfers_person ON sim_transfers(person_id);
CREATE INDEX IF NOT EXISTS sim_transfers_season ON sim_transfers(season, day_index);

CREATE TABLE IF NOT EXISTS sim_bids (
  id         TEXT PRIMARY KEY,           -- 'b000001'
  day_index  INTEGER NOT NULL,
  season     INTEGER NOT NULL,
  team_id    TEXT NOT NULL,
  person_id  TEXT NOT NULL,
  seat       TEXT NOT NULL,
  salary     REAL NOT NULL,
  years      INTEGER NOT NULL,
  fee        REAL NOT NULL DEFAULT 0,
  status     TEXT NOT NULL,              -- accepted | rejected | countered | withdrawn | outbid
  is_counter INTEGER NOT NULL DEFAULT 0,
  saga_id    TEXT
);
CREATE INDEX IF NOT EXISTS sim_bids_person ON sim_bids(person_id);

CREATE TABLE IF NOT EXISTS sim_news (
  id           TEXT PRIMARY KEY,         -- 'n<day>-<seq>' e.g. 'n000123-007' (sortable)
  day_index    INTEGER NOT NULL,
  season       INTEGER NOT NULL,
  discipline   TEXT,                     -- NULL for universe-wide
  league_id    TEXT,
  tier         INTEGER,
  event_type   TEXT NOT NULL,
  tone         TEXT NOT NULL,
  outlet_id    TEXT NOT NULL,
  importance   INTEGER NOT NULL,         -- 0..100
  headline     TEXT NOT NULL,
  body         TEXT NOT NULL,            -- paragraphs joined by '\n\n'
  template_ids TEXT NOT NULL             -- JSON array (debug / anti-repeat audit)
);
CREATE INDEX IF NOT EXISTS sim_news_feed ON sim_news(day_index DESC, importance DESC);
CREATE INDEX IF NOT EXISTS sim_news_disc ON sim_news(discipline, day_index DESC);

CREATE TABLE IF NOT EXISTS sim_news_entities (
  news_id   TEXT NOT NULL,
  entity_id TEXT NOT NULL,               -- person or team id
  PRIMARY KEY (entity_id, news_id)
);

-- Raw sim events (input to news). Pruned to the last 2 seasons.
CREATE TABLE IF NOT EXISTS sim_events (
  id        TEXT PRIMARY KEY,            -- 'e<day>-<seq>'
  day_index INTEGER NOT NULL,
  season    INTEGER NOT NULL,
  league_id TEXT,
  type      TEXT NOT NULL,
  payload   TEXT NOT NULL                -- JSON SimEvent
);
CREATE INDEX IF NOT EXISTS sim_events_day ON sim_events(day_index);

CREATE TABLE IF NOT EXISTS sim_cross_events (
  event_id   TEXT NOT NULL,              -- championsLeague | worldCup
  season     INTEGER NOT NULL,
  edition    INTEGER NOT NULL,
  status     TEXT NOT NULL,              -- qualified | live | complete
  qualifiers TEXT NOT NULL,              -- JSON Qualifier[]
  result     TEXT NOT NULL DEFAULT '{}', -- JSON legacy-shaped BRACKET / RESULT (§5.4)
  PRIMARY KEY (event_id, season)
);

CREATE TABLE IF NOT EXISTS sim_log (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  day_index  INTEGER,
  level      TEXT NOT NULL,              -- info | warn | error
  message    TEXT NOT NULL,
  data       TEXT NOT NULL DEFAULT '{}',
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
```

**Bulk-write pattern (MUST, owned by `src/simWorker/db.js`):**

```sql
INSERT INTO sim_results (league_id, season, round, session, person_id, team_id, position, status, points, grid)
SELECT json_extract(value,'$.league_id'), json_extract(value,'$.season'), json_extract(value,'$.round'),
       json_extract(value,'$.session'), json_extract(value,'$.person_id'), json_extract(value,'$.team_id'),
       json_extract(value,'$.position'), json_extract(value,'$.status'), json_extract(value,'$.points'),
       json_extract(value,'$.grid')
FROM json_each(?1) WHERE true
ON CONFLICT DO NOTHING;
```

The `WHERE true` is required by SQLite's upsert-after-SELECT parsing rule. Chunk the bound JSON parameter at 800 KB. Upserts use `ON CONFLICT(pk) DO UPDATE SET col = excluded.col, …`.

**Pruning, done in each commit batch:** `DELETE FROM sim_state_snapshots WHERE day_index < ?d-14`; `DELETE FROM sim_events WHERE season < ?s-2`.

---

## 3. Sim core

### 3.1 Universe config: `src/sim/config/universe.js` (names in ONE place)

```js
export const ENGINE_VERSION = 1;
export const GOVERNING_BODY = { name: 'The Apex Federation', short: 'TAF', founded: 2016 };
export const BASE_YEAR = 2031;                 // universe season s ⇒ year BASE_YEAR + s ; season 0 = static 2031
export const DISCIPLINES = ['gp', 'endurance', 'rally', 'touring', 'drift'];   // canonical processing order
export const TIER_KINDS = { 1: 'World Championship', 2: 'Pro Series', 3: 'Regional Cup', 4: 'Academy' };

export const DISCIPLINE_META = {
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
};
export const CROSS_EVENTS = {
  championsLeague: { name: 'Apex Champions League', short: 'ACL', editionOffset: 4, accent: ['#eab308', '#a16207'] },
  worldCup:        { name: 'Apex World Cup',        short: 'AWC', editionOffset: 3, accent: ['#059669', '#34d399'] },
};
export const leagueId = (discipline, tier) => `${discipline}-${tier}`;
export const seasonLabel = (discipline, season) => `Season ${toRoman(season + DISCIPLINE_META[discipline].seasonOffset)} · ${BASE_YEAR + season}`;
// Touring/Drift: seasonOffset 0 ⇒ season 1 = "Season I · 2032". Season 0 (bootstrap) for them is labelled "Inaugural Trials · 2031".
```

**Naming flag for the user.** "World Rally Championship", "World Endurance Championship" and "World Touring Car Championship" are, or were, real FIA championship titles. "Grand Prix Academy" is close to the real "F1 Academy". Short codes were chosen to avoid real acronyms: `TCRC` rather than `TCR`, `WEN` rather than `WEC`, `WRL` rather than `WRC`, `WDR` rather than `WDC`. Renaming is a one-line edit in `DISCIPLINE_META`.

Roster and format constants (MUST, same file):

```js
export const ROSTER = {
  gp:        { teams: 10, raceSeats: 2, reserve: 1 },
  endurance: { teams: 8,  raceSeats: 3, reserve: 1, classes: { Prototype: 4, GT: 4 } },
  rally:     { teams: 8,  raceSeats: 1, codriverSeats: 1, reserve: 1 },   // team == crew == one car
  touring:   { teams: 12, raceSeats: 2, reserve: 1 },
  drift:     { teams: 8,  raceSeats: 2, reserve: 1 },                     // 16 drivers ⇒ exact Top-16 bracket
};
export const PROMOTION = {     // between every adjacent tier pair (1↔2, 2↔3, 3↔4), by TEAM standings
  gp: { count: 2 }, endurance: { countPerClass: 1 }, rally: { count: 2 }, touring: { count: 2 }, drift: { count: 2 },
};
export const POINTS = {
  gp:        { race: [25,18,15,12,10,8,6,4,2,1], sprint: [8,7,6,5,4,3,2,1], fastestLap: 1 },   // FL only if classified top 10 (as today)
  endurance: { race: [25,18,15,12,10,8,6,4,2,1] },                                            // per class; every crew driver gets the car's points
  rally:     { rally: [25,18,15,12,10,8,6,4], powerStage: [5,4,3,2,1] },
  touring:   { race: [20,17,15,13,11,10,9,8,7,6,5,4,3,2,1], pole: 1, fastestLap: 1, reverseGridTop: 8 },
  drift:     { final: [25,20,16,14,10,9,8,7,5,4,3,2,1,1,1,1], qualifying: [3,2,1] },
};
export const CYCLE = {
  length: 28,
  roundDays: [1,2,3,4,5,6,7,8, 10,11,12,13,14,15,16,17],   // round r on roundDays[r-1]
  midseasonDay: 9, finaleDay: 18,
  championsLeagueDays: [19, 20, 21],                       // QF, SF, Final
  worldCupDays: [22, 23, 24, 25, 26, 27],                  // 5 discipline trials + Grand Final
  marketDays: [19, 20, 21, 22, 23, 24, 25, 26, 27], deadlineDay: 28,   // rollover at end of day 28
};
```

A test (`tests/sim/config.test.mjs`) MUST assert that `POINTS.gp`, `POINTS.endurance` and `POINTS.rally` equal the values exported by `src/racingLeague/shared/pointsSystem.js` and the static `data.js` files. That keeps the preserved points systems verified.

Promotion and relegation counts preserved from today: GP 2 teams, Endurance 1 per class, Rally 2 crews. The new disciplines use 2. Tier 4 has no relegation and tier 1 has no promotion.

### 3.2 Universe cycle (28 days)

| Cycle day | What happens |
|---|---|
| 1–8 | Rounds 1–8 in all 20 leagues |
| 9 | **Mid-season window**: sack/demote checks (probability ×3), FA signings, reserve promotions, mid-season report news |
| 10–17 | Rounds 9–16 |
| 18 | **Finale**: champions, awards, P/R decided and announced (not yet applied), retirements announced, contract-expiry list, season recap |
| 19–21 | Champions League QF / SF / Final (qualifiers frozen on day 18) |
| 22–27 | World Cup: Grand Prix, Endurance, Rally, Touring, Drift trials, then Grand Final |
| 19–27 | **Transfer market round** once per day (offseason window) |
| 28 | **Deadline day** (forced fills, rookies), then **rollover**: apply P/R, aging/development, team pace drift, new calendars, reset standings, `season++` |

`cycleDay(dayIndex) = ((dayIndex − 1) mod 28) + 1`. `season = floor((dayIndex − 1)/28) + 1`. Day 1 of season 1 is the anchor date. Bootstrap happens on "day 0".

In-universe time runs fast: 1 season = 28 real days, so 13 in-universe years pass per real year. Aging and retirement are tuned to this (§3.6), and the churn is intended.

### 3.3 Core data shapes: `src/sim/types.js` (JSDoc typedefs only)

```js
/** @typedef {'gp'|'endurance'|'rally'|'touring'|'drift'} Discipline */
/** @typedef {{ universeSeed:number, engineVersion:number, dayIndex:number, season:number, phase:'racing'|'midseason'|'finale'|'offseason',
 *   people:Record<string,Person>, teams:Record<string,Team>, contracts:Record<string,Contract>,
 *   leagues:Record<string,LeagueState>, market:MarketState, cross:CrossState,
 *   newsMemory:{ recent:Record<string,string[]>, entityRecent:Record<string,Record<string,number>> },
 *   counters:{ person:number, team:number, contract:number, bid:number, saga:number, transfer:number },
 *   tierMeans: Record<string,{ pace:number, skill:number }> }} World */

/** @typedef {{ id:string, legacyId?:string, name:string, first:string, last:string, gender:'m'|'f', nationality:string,
 *   birthYear:number, role:'driver'|'codriver', primary:Discipline,
 *   skills:Partial<Record<Discipline,number>>, starts:Partial<Record<Discipline,number>>,
 *   potential:number, consistency:number,                      // 0..100
 *   affinity:{ gp?:'street'|'high-speed'|'technical', rally?:'Gravel'|'Tarmac'|'Snow', touring?:'wet'|'dry', drift?:'high-speed'|'technical' },
 *   traits:{ ambition:number, loyalty:number, greed:number, disciplineLoyalty:number },   // 0..1
 *   form:number, morale:number, recentResiduals:number[],        // last 6
 *   status:'active'|'free_agent'|'retired', injury:null|{ kind:'injury'|'illness', roundsOut:number },
 *   teamId:string|null, seat:'race'|'reserve'|'codriver'|'standin'|null, contractId:string|null,
 *   number:number|null, note:string, seasonsUnsigned:number, bannedLeagueThisSeason:string|null }} Person */

/** @typedef {{ id:string, legacyId?:string, discipline:Discipline, leagueId:string, name:string, short:string, country:string,
 *   principal:string, colors:[string,string], class?:'Prototype'|'GT', carNumber:number, carImageId:number|null,
 *   pace:number, reliability:number, prestige:number, budget:number, budgetUsed:number, scouting:number,
 *   lineup:{ race:string[], reserve:string|null, codriver?:string|null },
 *   titles:number[], nextTier?:number }} Team */

/** @typedef {{ id:string, personId:string, teamId:string, seat:'race'|'reserve'|'codriver'|'standin', salary:number,
 *   startSeason:number, endSeason:number, releaseClause:number, relegationRelease:boolean, signedDay:number }} Contract */

/** @typedef {{ id:string, discipline:Discipline, tier:number, season:number, calendar:Venue[], roundsDone:number,
 *   standings:{ drivers:Record<string,StandingRow>, teams:Record<string,StandingRow> },
 *   rounds: CompactRound[] }} LeagueState          // current season only; older seasons live in sim_rounds
/** @typedef {{ points:number, wins:number, podiums:number, starts:number, finishes:number[] }} StandingRow   // finishes = count per position for countback
/** @typedef {{ round:number, dayIndex:number, name:string, country:string, circuit?:string, laps?:number, sprint?:boolean,
 *   hours?:number, surface?:'Gravel'|'Tarmac'|'Snow', stages?:number, style?:string, type?:string }} Venue */

/** @typedef {{ id:string, day:number, type:string, leagueId?:string, discipline?:Discipline, tier?:number,
 *   importance:number, entities:string[], data:Record<string,any> }} SimEvent   // data = slot values for news */

/** @typedef {{ world:World, events:SimEvent[], news:NewsItem[], records:{ rounds:any[], results:any[], personSeasons:any[],
 *   transfers:any[], bids:any[], contractsEnded:any[], seasons:any[], cross:any[] }, log:any[] }} StepOutput */
```

ID formats: people `p00001`, teams `t0001`, contracts `k000001`, bids `b000001`, sagas `s00001`, transfers `x000001`, events `e<6-digit day>-<3-digit seq>`, news `n<6-digit day>-<3-digit seq>`. Counters live in `world.counters`.

### 3.4 RNG: `src/sim/rng.js`

Re-implements the semantics of `shared/pointsSystem.js` without importing it.

```js
export function mulberry32(seed) { /* identical algorithm to shared/pointsSystem.js */ }
export function gaussian(rng, stdev) { /* identical Box–Muller to shared/pointsSystem.js */ }
export function hash32(str) { /* FNV-1a 32-bit with Math.imul, returns uint32 */ }
export function rngFor(universeSeed, dayIndex, scope) { return mulberry32(hash32(`${universeSeed}|${dayIndex}|${scope}`)); }
export function randInt(rng, lo, hi) {}                // inclusive
export function pick(rng, arr) {}
export function weightedPick(rng, items, weightFn) {}  // stable: iterates in array order
export function shuffle(rng, arr) {}                    // returns a new array (Fisher–Yates)
export function chance(rng, p) { return rng() < p; }
```

Rule: never iterate `Object.keys()` of an id map when the order affects RNG draws. Always sort ids first (`sortedIds(obj)`, exported from `rng.js`).

### 3.5 Rating model: `src/sim/model/rating.js`

```js
export const SIM = { // symmetric discipline similarity
  'gp|endurance': 0.85, 'gp|touring': 0.75, 'gp|rally': 0.45, 'gp|drift': 0.40,
  'endurance|touring': 0.80, 'endurance|rally': 0.50, 'endurance|drift': 0.45,
  'rally|touring': 0.55, 'rally|drift': 0.65, 'touring|drift': 0.60 };
export const RATING = { FORM_W: 0.5, MORALE_W: 0.06, ADAPT_MAX: 6, ADAPT_TAU: 8, LEARN_RATE: 0.04,
  CROSS_START_GAP: 30, CROSS_CEIL_GAP: 15 };
export function similarity(a, b) {}                              // 1 if a===b
export function adaptationPenalty(person, d) {}                  // d===primary ? 0 : ADAPT_MAX*exp(-starts[d]/ADAPT_TAU)
export function effectiveSkill(person, d) {}                     // skills[d] - adaptationPenalty + FORM_W*form + MORALE_W*(morale-50)
export function projectedSkill(person, d) {}                     // skills[d] - 0.5*adaptationPenalty   (what scouts expect)
export function crossSkillInitial(primarySkill, d, primary) {}   // primarySkill - CROSS_START_GAP*(1-SIM)
export function crossSkillCeiling(potential, d, primary) {}      // potential   - CROSS_CEIL_GAP*(1-SIM)
export function learnFromStart(person, d) {}                     // non-primary: skills[d] += LEARN_RATE*(ceiling-skills[d]); starts[d]++
export function age(person, season) { return BASE_YEAR + season - person.birthYear; }
```

Each engine combines `effectiveSkill` with car `pace`, discipline affinity and noise (§3.8). Off-discipline skills for every person are created at seed and rookie generation time with `crossSkillInitial ± N(0,3)`. Co-drivers have only `skills.rally`.

### 3.6 Form, morale, development, injuries, sacking

`src/sim/model/form.js`
```js
export const FORM = { ALPHA: 0.25, RESIDUAL_SCALE: 20, CLAMP: 10, CRASH_RESIDUAL: -6 };
// expectedRank: rank of the entrant by noise-free expected performance in this session's field.
// residual = clamp((expectedRank - actualRank) / fieldSize * RESIDUAL_SCALE, ±CLAMP); DNF_MECH ⇒ no form update; DNF_CRASH ⇒ CRASH_RESIDUAL
export function residual({ expectedRank, actualRank, fieldSize, status }) {}
export function updateForm(form, residual) { return 0.75*form + 0.25*residual; }   // α = 0.25
```
`src/sim/model/morale.js`
```js
export const MORALE = { NEUTRAL: 55, REVERT: 0.05, MIN: 5, MAX: 95,
  WIN: 3, PODIUM: 1.5, RESIDUAL_K: 0.4, BEAT_TEAMMATE: 1, LOST_TO_TEAMMATE: -1, DNF_MECH: -2, DNF_CRASH: -4,
  NEW_CONTRACT: 8, RENEWED: 5, DEMOTED: -15, SACKED: -20, PROMOTED_TEAM: 10, RELEGATED_TEAM: -10,
  BID_REJECTED_BY_CLUB: -6, INJURED: -5 };
export function roundMoraleDelta(ctx) {}              // sum of applicable terms
export function applyMorale(m, delta) {}             // clamp(m + delta - REVERT*(m - NEUTRAL), MIN, MAX)
```
`src/sim/model/development.js` (run at rollover)
```js
export const DEV = {
  GROW_RATE: [[21, 0.25], [25, 0.15], [28, 0.05]],     // age ≤ k ⇒ skill += rate*(potential-skill) + N(0,1.5)
  DECLINE: [[33, [0, 1.5]], [36, [1, 2.5]], [99, [2, 4]]],   // age > 30: subtract U(lo,hi) by band (31–33, 34–36, 37+)
  RETIRE: { fromAge: 34, base: 0.08, perYear: 0.12, forcedAge: 42, lowSkillAge: 28, lowSkill: 25, unsignedSeasons: 3 },
  TEAM_PACE: { REVERT: 0.10, NOISE: 2.5, PROMOTED: +4, RELEGATED: -3, MIN: 20, MAX: 99 },
  RELIABILITY: { REVERT: 0.2, TARGET_T: { 1: 88, 2: 82, 3: 76, 4: 70 }, NOISE: 3 } };
export function developPerson(person, season, rng) {}       // primary skill + learning carry-over to other skills (×SIM)
export function shouldRetire(person, season, rng) {}        // P = base + perYear*(age-34), forced at 42; FA unsigned 3 windows ⇒ retire
export function developTeam(team, { promoted, relegated, tierMean }, rng) {}
export function reassignPrimary(person) {}                  // primary = argmax skill over disciplines with ≥16 starts (or current)
```
`src/sim/roster/injury.js`
```js
export const INJURY = { CRASH_INJURY_P: { gp: 0.25, endurance: 0.20, rally: 0.30, touring: 0.15, drift: 0.10 },
  ILLNESS_P_PER_ROUND: 0.002, DURATION: (rng) => 1 + Math.floor(rng()**2 * 5) };   // 1–5 rounds, mostly 1–2
export function rollInjuries(world, leagueId, roundResult, rng) {}  // → SimEvent[] ('injury' | 'illness')
export function tickRecoveries(world) {}                            // roundsOut--, emits 'return_from_injury'
```
`src/sim/roster/lineup.js` runs before every round, for every team:
```js
export function resolveLineup(world, team, round, rng) {}  // → { entrants info, events }
```
Rules, in order:
1. Every injured race-seat person sits out.
2. The fit reserve fills the gap (event `reserve_debut`).
3. If no reserve is available, sign the best willing free agent with `projectedSkill` in the team's discipline as a `standin` contract running to the season end (event `standin_debut`; FAs always accept; cross-discipline allowed). A person with `bannedLeagueThisSeason === team.leagueId` is excluded.
4. Endurance only: with no FA available the car runs 2 drivers with a penalty (§3.8).

`src/sim/roster/sacking.js`, run after each round and on day 9:
```js
export const SACK = { MIN_STARTS: 6, RESIDUAL_AVG: -4, MORALE_MAX: 30, P_ROUND: 0.15, P_MIDSEASON: 0.5,
  REPLACEMENT_MARGIN: 1, SEVERANCE: 0.5 };
export function evaluateSackings(world, leagueId, rng) {}   // → events: 'sacking' | 'demotion_to_reserve' | 'promotion_to_race'
```
A race-seat driver is at risk when all of these hold: season starts ≥ 6, mean of `recentResiduals` < −4, morale < 30, and a reserve or FA exists with `projectedSkill ≥ effectiveSkill + 1`. With probability `P`:
- If the contract has ≥ 2 seasons left, **demote** the driver (swap with the reserve, which is cheaper).
- Otherwise **sack**: the contract is terminated, the team pays 50% of the remaining salary, the person becomes a free agent with `bannedLeagueThisSeason = leagueId`, and morale takes −20.

The vacancy is filled by the reserve, or by an FA via the lineup rules.

Invariant this protects (needed by the adapter): **within one league-season a person drives for at most one team.**

### 3.7 Engine interface (MUST): `src/sim/engines/*.js`

Every engine module exports:

```js
export const META = { discipline: 'gp', entrantKind: 'driver' | 'car' | 'crew', sessions: ['quali','sprint?','race'] };
export function expectedPerformance(entrant, venue, ctx) {}   // noise-free, used for expectedRank & news "upset" detection
export function simulateRound(input /* RoundInput */, rng) {} // → RoundResult. Pure. Must not read anything outside input.
export function maxPointsPerRound(venue) {}                    // used by tests and settledIndex-style "title clinched" checks
```

```js
/** RoundInput = { leagueId, discipline, tier, season, round, venue, dayIndex, isFinalRound:boolean,
 *    standingsBefore: { drivers: [{id, points, wins}], teams: [...] },   // sorted
 *    entrants: Entrant[] }
 * Entrant (driver-based gp/touring/drift): { entrantId: personId, personId, teamId, eff, consistency, affinity, car, reliability }
 * Entrant (car — endurance): { entrantId: teamId, teamId, class, drivers: [{ personId, eff, consistency }], car, reliability }
 * Entrant (crew — rally):     { entrantId: teamId, teamId, driver: { personId, eff, consistency, affinity }, codriver: { personId, eff }, car, reliability }
 *   eff = effectiveSkill(person, discipline) — engines never touch Person objects.
 *
 * RoundResult = {
 *   sessions: [{ id, kind, order: entrantId[], status: {[entrantId]: 'FIN'|'DNF_MECH'|'DNF_CRASH'|'DNS'}, points: {[entrantId]: n}, grid?: entrantId[] }],
 *   personPoints: {[personId]: n},      // after crediting crews / car drivers
 *   teamPoints:   {[teamId]: n},
 *   classified:   {[personId]: { rank: number|null, expectedRank: number, fieldSize: number, status }},  // main session, for form
 *   winners:      { main: entrantId, [sessionId]: entrantId },
 *   highlights:   SimEvent-like objects without id/day: { type, importance, entities, data },  // engine-specific news hooks
 *   compact:      CompactRound  // §5.4, stored in sim_rounds.result and served by the API
 * } */
```

`src/sim/engines/common.js` (owned by T0):
```js
export function rankByPerf(rows) {}                        // rows [{id, perf}] → ids sorted desc, ties by id
export function rollDnf(rng, { base, reliability, consistency, crashBase }) {}   // → 'DNF_MECH'|'DNF_CRASH'|null
export function awardTable(order, statusMap, table) {}     // FIN only, in order → {id: pts}
export function expectedRanks(entrants, perfFn) {}         // → {entrantId: rank}
export function sumPoints(...maps) {}
```

### 3.8 Race engines

All performance values are in "rating points", the same scale as skill and pace. Weights for GP, Endurance and Rally reproduce the static `data.js` models so that seeded strength orders carry over.

**GP: `engines/gp.js`** (circuit GP + sprint)
- `perf = 0.55*car + 0.45*eff + aff + N(0, σ)`, where `aff = +2` if `entrant.affinity === venue.type`.
- Qualifying uses σ = 4 and gives the `grid`. Sprint uses σ = 7 with an extra `−0.10*(grid−1)`. Race uses σ = 7 with `−0.10*(grid−1)`.
- DNF, race and sprint independently: mechanical `p = 0.03*(1.6 − reliability/100)`, crash `p = 0.015*(1.5 − consistency/100)`. Sprint probabilities are halved. DNFs are appended to `order` after all finishers, in lap-of-retirement order (random).
- Points: `POINTS.gp`. The fastest lap is picked with the static weighting (`11 − i` over the top-10 finishers), so the FL point only goes to a top-10 classified finisher, as today.
- `compact` (legacy-compatible keys): `{ round, gridOrder, sprintOrder?, sprintPoints?, raceOrder, racePoints, fastestLapDriver, dnf: {pid: 'mech'|'crash'}, subs: [pid] }`
- Highlights: `pole_position`, `team_one_two`, `comeback_win` (grid ≥ 8), `gp_sprint_win`, `gp_sprint_double`.

**Endurance: `engines/endurance.js`** (classes, 3 drivers per car share results)
- Per class: `perf = 0.7*car + 0.3*mean(eff of drivers who drove) + N(0, 6) − shortCrew`, where `shortCrew = 1.5` if the car runs 2 drivers (`venue.hours ≥ 12` ⇒ 3).
- DNF per car: `p = (0.02 + 0.004*hours) * (1.6 − reliability/100)`. Driver-error share: 40% are flagged `DNF_CRASH`, attributed to a random crew member (that person's form is hit; the rest are treated as mechanical).
- Points: `POINTS.endurance.race` by class order of finishers. Every driver in the car's crew receives the car's points (`personPoints`), the same rule as today.
- `compact`: `{ round, classOrders: {Prototype: [teamId], GT: [...]}, classPoints: {cls: {teamId: pts}}, crews: {teamId: [pid, pid, pid]}, dnf: {teamId: 'mech'|'crash'}, overallWinner: teamId }`
- Highlights: `endurance_class_win`, `endurance_24h_win` (hours ≥ 24), `endurance_crew_hero`.

**Rally: `engines/rally.js`** (stages + power stage)
- Rally-day performance per crew: `P = 0.8*(0.5*car + 0.4*driverEff + 0.1*codriverEff) + surf + N(0, 8)`, with `surf = 6` if `driver.affinity === venue.surface` (identical to today's bonus).
- Stage `s` of `venue.stages`: length `L_s ~ U(480, 900)` seconds (drawn from `rngFor(...,'rally:stages:<venue>')`, the same for all crews). Crew time `t = L_s*(1 − 0.0005*(P − 70)) + N(0, 2.5)`.
- Per stage: puncture `p = 0.01` (+`U(30, 120)` s); retirement `p = 0.004*(1.5 − consistency/100) + 0.002*(1.6 − reliability/100)` (≈ 9% per rally). A retired crew does not finish.
- The overall order is total time over finishers. The **power stage** is the last stage, ranked by that stage's time with extra `N(0, 3)` s of "push" noise, **among crews still running**. (Change from the static model, where retired crews could score power-stage points.)
- Points: `POINTS.rally` to the crew. Driver and co-driver both get `personPoints` (co-driver points are used only for co-driver profiles).
- `compact`: `{ round, overallOrder: [teamId], overallPoints, powerStageOrder, powerStagePoints, gaps: {teamId: seconds}, stageWins: {teamId: n}, lineups: {teamId: {driver: pid, codriver: pid}}, dnf: {teamId: {stage, kind}} }`
- Highlights: `rally_power_stage`, `rally_stage_domination` (≥ 40% of stages), `rally_puncture` (puncture and still on the podium, or lost the lead).

**Touring: `engines/touring.js`** (short sprints, reverse-grid race 2, success ballast)
- Ballast for this round from `standingsBefore.drivers` position `pos` (1-based): `kg = max(0, 57 − 6*pos)`, so P1 51 kg down to P9 3 kg. **No ballast in the final round.**
- `perf = 0.45*car + 0.55*eff − 0.07*kg − 0.35*(grid − 1) + aff(+2 wet/dry vs venue.weather) + N(0, 6)`.
- Qualifying uses σ = 4 → Race 1 grid; pole earns `+1`. Race 1: contact DNF `p = 0.04*(1.5 − consistency/100)`, mechanical `0.02*(1.6 − rel/100)`. **Race 2 grid** = Race 1 finishers' top 8 reversed, then 9th onward in Race 1 order, then DNFs.
- Points: `POINTS.touring.race` to each race's top 15, plus `+1` for the fastest lap in each race (weighted pick over the top 10, as in GP).
- `compact`: `{ round, polePerson, ballast: {pid: kg}, race1: {grid, order, points, fastestLap, dnf}, race2: {grid, order, points, fastestLap, dnf} }`
- Highlights: `touring_reverse_grid_win` (win from grid ≥ 6 in Race 2), `touring_ballast_leader_win`, `touring_double` (wins both races).

**Drift: `engines/drift.js`** (judged qualifying + tandem knockout)
- Performance `P = 0.35*car + 0.65*eff + aff(+3 if venue.style matches)`.
- **Qualifying**: 2 solo runs. `score = clamp(50 + 0.6*(P − 50) + N(0, 4), 0, 100)`. A spin happens with `p = 0.06*(1.5 − consistency/100)` and gives `score = U(0, 30)`. The best run counts. Judges' breakdown: `line = score*0.35`, `angle = score*0.35`, `style = score*0.30`, each ± N(0, 1) and renormalised to the total (display only).
- **Top 16 bracket** seeded 1v16, 8v9, 5v12, 4v13, 3v14, 6v11, 7v10, 2v15. An empty slot gives a bye.
- Battle: each driver's `B = P + N(0, 6)` summed over 2 runs (lead and chase). If `|ΔB| < 1.0` there is **OMT** (one more time): one re-run of both runs, then the higher total wins, with ties going to the better qualifier.
- Final positions: 1 = winner, 2 = runner-up, 3–4 = SF losers, 5–8 = QF losers, 9–16 = R16 losers. Ties within a band are ordered by qualifying rank.
- Points: `POINTS.drift.final[pos−1]` plus qualifying top 3 (`3, 2, 1`). Team points are the sum over the team's two drivers.
- `compact`: `{ round, qualifying: {order, scores: {pid: n}, breakdown: {pid: [line, angle, style]}}, bracket: [[{a, b, winner, scoreA, scoreB, omt}] ×8, ×4, ×2, ×1], finalOrder, points }`
- Highlights: `drift_omt`, `drift_upset_battle` (seed difference ≥ 8), `drift_perfect_run` (qualifying score ≥ 95), `drift_qualifying_top`.

### 3.9 Standings: `src/sim/standings.js` (shared by sim and adapter)

```js
export function emptyStandings(entrantIds) {}
export function applyRound(standings, roundResult) {}   // returns new standings (drivers+teams), counts wins/podiums/finishes
export function sortStandings(rowsById) {}              // points desc, wins desc, countback (more 2nds, 3rds…), id asc
export function standingsSnapshot(standings) {}         // → { drivers:[{id,points,wins}], teams:[...] } (legacy row shape)
export function classStandings(teamRows, teamsById) {}  // endurance: { Prototype:[...], GT:[...] }
export function rebuildLegacySnapshots(discipline, compactRounds, teams) {} // used by adapter to recreate driverStandingsAfter etc.
```

The tie-break is static-compatible (points, then wins) and is extended with countback and then id for determinism.

### 3.10 Season orchestration: `src/sim/step.js`, `src/sim/season/*`

```js
export function stepDay(world, dayIndex, opts = { templates }) {}   // → StepOutput
export function bootstrapUniverse({ universeSeed, anchorEpochDay, staticSeed, templates }) {}  // → { world, output }  (day 0)
```

`stepDay` pipeline (fixed order, MUST):
1. Clone the world. Compute `cycleDay`, `season` and `phase`.
2. **Race days**: `tickRecoveries` → for each discipline in `DISCIPLINES` order, for tier 1..4:
   - `resolveLineup` for every team (sorted ids)
   - build `RoundInput`
   - `engine.simulateRound(input, rngFor(seed, day, 'race:' + leagueId))`
   - `applyRound` standings
   - for each classified person: `residual` → `updateForm`, `applyMorale`, `learnFromStart`, `recentResiduals`
   - `rollInjuries` (`'injury:' + leagueId`)
   - `evaluateSackings` (`'sack:' + leagueId`)
   - detect arc events (`leader_change`, `title_clinch` when the leader's margin > `remaining × maxPointsPerRound`, promotion/relegation clinched, `win_streak`, `maiden_win`, `milestone`).
3. **Day 9**: `evaluateSackings` with `P_MIDSEASON`, then `runMarketDay(world, { kind: 'midseason' })` (FA and reserve only), then the `midseason_report` event per league.
4. **Day 18**: `finalizeSeason(world)` writes `sim_seasons` final records, decides P/R (`decidePromotion` → `team.nextTier`), announces retirements, sets `phase = 'offseason'`, freezes cross-event qualifiers.
5. **Days 19–21 / 22–27**: `cross/championsLeague.runDay`, `cross/worldCup.runDay`.
6. **Days 19–27**: `market/window.runMarketDay(world, { kind: 'offseason', marketDay })`.
7. **Day 28**: `runMarketDay({ kind: 'deadline' })`, then `rollover(world)`:
   - apply P/R (teams change `leagueId`; contracts with `relegationRelease` become FA)
   - `developPerson` / `retire` / `developTeam`
   - recompute `prestige` and `budget`
   - `buildCalendar` for season+1
   - empty standings
   - `season++`, `phase = 'racing'`
   - emit `season_preview` events
8. `news.generate(events, world, rngFor(seed, day, 'news'))` returns `NewsItem[]` and updates `world.newsMemory`.
9. Assemble `records`. Set `world.dayIndex = dayIndex`.

`src/sim/season/calendar.js`: `buildCalendar(discipline, season, startDay) → Venue[16]`. Venues come from `config/venues.js` and are the same for all 4 tiers (lower tiers are support races). Each venue gets `dayIndex = startDay − 1 + CYCLE.roundDays[r−1]`.

`src/sim/season/promotion.js`:
- `decidePromotion(world, discipline) → [{ teamId, from, to }]`. For each adjacent pair (k, k+1) the bottom `count` of tier k by team standings swap with the top `count` of tier k+1. Endurance does this per class.
- Tier sizes are invariant.
- Prestige after the move: `prestige = clamp(TIER_PRESTIGE[tier] + 20*rankPct + 2*min(titlesLast10, 5), 0, 100)`, with `TIER_PRESTIGE = {1: 70, 2: 45, 3: 25, 4: 10}` and `rankPct = 1 − (rank − 1)/(n − 1)`.
- `budget = TIER_BASE[tier]*(0.7 + 0.6*prestige/100)` with `TIER_BASE = {1: 400, 2: 120, 3: 40, 4: 15}` k Cr per season.

### 3.11 Universe-wide transfer market: `src/sim/market/*`

**Constraints:**
- One seat contract per person. A reserve is still that person's only seat.
- Mid-season moves are only from FA or within a team (the reserve swap), and never to another team in a league the person already raced in that season.

`market/valuation.js`
```js
export const VALUE = { AGE_ADJ: [[21, +3], [25, +2], [30, 0], [33, -3], [99, -7]], RESULT_BONUS: 4, POTENTIAL_K: 0.1 };
export function marketValue(person, discipline, ctx) {}  // projectedSkill_d + ageAdj + POTENTIAL_K*(potential-skill)*(age<25) + RESULT_BONUS*rankPct(last season)
export function fairSalary(value) { return round1(2 * 1.07 ** (value - 40)); }   // k Cr/season: v40→2, v60→7.7, v80→29.9, v95→82.6
export function releaseClause(salary, years, tier) { return round1(salary * years * (tier === 1 ? 1.5 : 1.0)); }
```
`market/scouting.js`
```js
export function teamNeeds(world, team) {}      // → [{ seat:'race'|'reserve'|'codriver', reason:'vacancy'|'upgrade'|'expiring', replaces?:pid }]
export function shortlist(world, team, need, rng, k = 5) {}  // perceived = projectedSkill + N(0, 6 - team.scouting/20); filters below
```
Candidates are the whole universe, filtered by:
- role match (co-driver seats only consider co-drivers)
- `status !== 'retired'`
- not already moved today
- availability: FA, OR contract ends this season, OR (contracted AND `releaseClause ≤ team.budget − team.budgetUsed` AND `(morale < 45 OR ambition > 0.6)` AND `team.prestige ≥ currentTeam.prestige + 10`)

**Upgrade need:** a candidate's perceived value is at least the weakest race driver's value + 4, and that driver is expiring or the team can afford severance.

`market/offers.js`
```js
export function makeBid(world, team, candidate, need) {}   // salary = fairSalary(value)*(1 + 0.1*attempt), years = age<25 ? 3 : age<31 ? 2 : 1, fee = releaseClause if contracted
export function counterOffer(world, currentTeam, person, bestRival) {}  // if team values person ≥ best alternative + 2 and budget allows: salary ×1.2 (cap budget), years +1
```
`market/decide.js`
```js
export const PREF = { P: 0.35, M: 0.25, S: 0.30, D: 0.20, L: 0.15, MOR: 0.10, STAY_MARGIN: 0.03 };
export function utility(person, offer, world) {}
// P = prestige/100 ; M = clamp(log2(offer.salary / refSalary)/2, -0.5, 1) ; S = seat==='race' ? 1 : 0.2
// D = (team.discipline === person.primary) ? 0 : -1 ; L = isCurrentTeam ? 1 : 0
// U = 0.35*P*(0.5+ambition) + 0.25*M*(0.5+greed) + 0.30*S + 0.20*D*disciplineLoyalty + 0.15*L*loyalty + 0.10*L*(morale-50)/50
export function decide(person, offers, world) {}   // best by U (ties: lower teamId). Accept if U_best > U_stay + 0.03.
// U_stay: contracted ⇒ utility of current terms; expiring/FA ⇒ -Infinity (any offer accepted).
```
`market/window.js`
```js
export function runMarketDay(world, { kind /* 'midseason'|'offseason'|'deadline' */, marketDay }, rng) {}  // → { events, transfers, bids, contractsEnded }
```

**Deterministic order** for one market round:
1. Day 19 only: renewal bids. Each team bids on expiring players whose value ≥ best affordable shortlisted alternative − 1.
2. Compute needs for all teams.
3. Teams act in **priority order**: `(tier asc, prestige desc, id asc)` across **all disciplines**. Each team makes **1 bid** per day (2 on deadline day) to the top shortlisted candidate it has not already been rejected by 3 times.
4. Current teams that receive rival bids may counter (one counter per person per day).
5. **Persons decide** in id order (`decide`). An accepted bid executes immediately: the contract is created, the old contract ends (`bought_out` if a fee was paid, and the fee is added to the old team's budget), the lineup changes, and every other bid on that person becomes `outbid`. A rejected bid on a contracted player opens or advances a **saga** (`saga_id`), which can be re-bid at +10% salary and +15% fee up to 3 attempts.
6. Emit events: `bid_made`, `bid_rejected`, `counter_offer`, `signing` (`cross_discipline` flag), `renewal`, `buyout`, `saga_update`, `saga_end_moves`, `saga_end_stays`, plus 0–3 `rumour_linked` per day. A rumour is a seeded pick of shortlist entries with no bid yet, and 30% of rumours are "false" (never followed up).
7. **Deadline (day 28)**: after the normal pass, every still-empty race and co-driver seat is filled by the best willing FA (FAs accept any offer). If none exists, `people/generate.js` creates a rookie. Reserves are filled the same way but may stay empty in tiers 3–4.

**Rookies** (on day 19 of every season): per discipline `R = max(8, retirementsInDiscipline + 4)` drivers, plus 2 co-drivers for rally. Skill `N(34, 6)`, age 16–20, `potential = min(97, skill + 10 + U(0, 40))`, with nationality from the discipline's weighted pool. They join the FA pool, where tier 4 teams get first look because they bid last but the most willing candidates remain. FAs unsigned for 3 windows retire, so the pool stays bounded.

**Multi-championship conflicts:** one active seat per person, full stop. Every league races every day, so any dual seat would clash.

### 3.12 Seed generation: `src/sim/seed/*`, `src/sim/names/*`, `src/sim/people/generate.js`

- `scripts/sim/export-static-seed.mjs` (node, runs with the extensionless loader) imports the five static `data.js` modules and writes **`src/sim/seed/static-seed.json`**, which is committed. It contains teams, people, crews, calendars, static Season VIII results, and the CL/WC editions. **The Worker never imports `src/racingLeague/**`**, which decouples it from the F2 renames.
- `seed/fromStatic.js`: `fromStatic(staticSeed, rng) → { teams, people, history }`. It maps:
  - Solaris teams to GP tiers 1–2, Horizon to Endurance 1–2, Ridgeline crews to Rally 1–2
  - each Ridgeline crew to a team plus a `driver` person (`skill = crew.pace`, `affinity.rally = strongSurface`) and a `codriver` person (`skill = pace − 4 + N(0, 2)`), with team `pace = crew.pace`
  - `legacyId`s are kept; gender comes from `names/pools.js` first-name lookup plus `GENDER_OVERRIDES` (a hand-checked map of every static first name)
  - consistency: `60 + 0.5*(skill − 70) + N(0, 5)`, with `+15` for notes matching /consisten|steady/i
- `seed/generate.js`: `generateLeagueRoster({ discipline, tier, count, existingNames, rng }) → { teams, people }` fills every missing tier and team:
  - GP T2 +4 teams, T3, T4
  - Endurance T2 +4 cars (2 Proto / 2 GT), T3, T4
  - Rally T2 +2 crews, T3, T4
  - Touring and Drift: all four tiers
  - all reserves everywhere
  - an initial FA pool of 20 per discipline plus 10 co-drivers

**Rating pyramid** (per discipline; the generated T1 for touring and drift copies GP T1's distribution):

| Tier | Team pace | Driver skill | Ages | Reserve skill |
|---|---|---|---|---|
| T1 | static, or N(80, 8) clamp 62–94 | static, or N(80, 7) | 21–36 | N(62, 5) |
| T2 | static ∪ N(57, 5) | static ∪ N(56, 5) | 19–30 | N(48, 5) |
| T3 | N(44, 4) | N(45, 5) | 18–27 | N(38, 4) |
| T4 | N(32, 4) | N(35, 6) | 16–22 | N(30, 4) |

Generated teams are sorted so that the pace order inside a tier is the order of team creation. Reliability = `TARGET_T[tier] + N(0, 4)`. Scouting = U(20, 80).

**Names** (`names/pools.js`): `NAME_POOLS[nat] = { m: string[≥40], f: string[≥40], last: string[≥60], adj: 'Italian', name: 'Italy' }` for **at least the 36 codes** in `hub/driverIndex.js` `COUNTRY_NAMES`, plus `ws`, `ph`, `ma`, `gh` and `kr`. Per-discipline nationality weights live in `NATIONALITY_WEIGHTS` (e.g. rally weights fi/no/se/ee/fr/es/gb heavily; drift weights jp/us/ie/nz/pl/lt; touring weights gb/de/se/au/ar/cn). Names are unique universe-wide: collisions are re-drawn up to 10 times, then a middle initial is added. Gender is 70/30 m/f.

**Team names** (`names/teamNames.js`): `[Place|Nature|Material word] + [discipline suffix]`. Example word lists: Basalt, Kestrel, Meridian, Larchmont, Sable, Cobalt, Tidewater…; suffixes: GP "Racing" / "Grand Prix" / "Motorsport", endurance "Endurance" / "Prototypes", rally "Rally Team" / "Motorsport", touring "Touring" / "Racing", drift "Drift Works" / "Slide Co." / "Drift Team".
- `short` is 3 letters, unique per league.
- Principal names come from the name pool of the team's country.

**Liveries** (`names/liveries.js`): 24 curated `[primary, secondary]` pairs with contrast ≥ 3:1, picked without replacement per league. `carImageId` comes from `CAR_IMAGE_POOL[discipline]`, which is seeded from the static carImageIds of the nearest discipline (touring ← GP and Endurance GT ids, drift ← Rally ids), cycled. `null` is allowed and the UI then shows the mystery image.

**Venues** (`config/venues.js`):
- GP: the 16 static races, unchanged, plus a `type`.
- Endurance: the 8 static races plus **8 new** (≥ 1 additional 12h; the Sarthe Valley 24h stays the centrepiece at round 8).
- Rally: the 8 static rallies plus **8 new**, with a surface mix of Gravel 8 / Tarmac 5 / Snow 3.
- Touring: **16 new** with `weather: 'wet'|'dry'` bias.
- Drift: **16 new** with `style`.
- Every venue is fictional and uses the existing naming flavour.

**Bootstrap** (`step.js#bootstrapUniverse`, day 0):
1. Build the world from static plus generated rosters.
2. Import static Season VIII rounds as **season 0** for GP/EN/RL tiers 1–2, converted to CompactRound with mapped ids.
3. **Simulate season 0** for every other league (T3, T4, all of touring and drift, and the extra T2 teams count as season 0 entrants of T3 in history). No news is generated.
4. Import the static CL and WC editions as season 0 cross events.
5. Run `rollover` with **P/R applied**. That honours the static promise that the bottom two Solaris teams swap with the top two of the Development Series.
6. Season 1 starts on the anchor day.

### 3.13 Cross-league events: `src/sim/cross/*`

`cross/qualify.js` re-implements `shared/qualification.js` semantics over the world:
```js
export function tierOneDriverTable(world, discipline, season) {}  // [{personId, points, rank}] — gp/touring/drift: driver standings;
   // endurance: driver points (car points credited to each crew member, as today); rally: crew standings → crew driver
export function qualifier(world, personId, discipline, rank, points) {}
// → { id: `${legacyKey}-${personId}`, personId, name, nationality, sourceLeague, sourceShort, discipline, teamName, teamColor,
//     carImageId, rating: effectiveSkill(person, person.primary), leaguePoints: points, leagueRank: rank }   (legacy shape + extras)
```
**Apex Champions League** (`cross/championsLeague.js`), days 19–21:
- 8 qualifiers: the **five tier-1 drivers' champions**, plus the **three highest-rated runners-up** among the five P2s. Seeding is by rating, and the bracket pattern is unchanged (1v8, 4v5, 3v6, 2v7).
- Each tie is raced in one discipline: QF ties take `['gp','endurance','rally','touring']` in bracket order, the SFs take `['drift', <seeded pick>]`, and the Final discipline is a seeded pick.
- Duel: `perf = effectiveSkill(person, tieDiscipline) + N(0, 6)`. Note that `effectiveSkill` includes the adaptation penalty, so a rally champion in a GP duel is genuinely disadvantaged.
- Legacy output: `BRACKET = { rounds: [qf[4], sf[2], [final]], champion }`, and each duel is `{ a, b, perfA, perfB, winner, margin, marginLabel, discipline }`. `marginLabel` uses the same thresholds as today.

**Apex World Cup** (`cross/worldCup.js`), days 22–27:
- Qualifiers: the top 5 of each tier-1 table, giving 25, grouped by nationality into `SQUADS`.
- Rounds: `[{id:'gp',name:'Grand Prix Trial'}, {id:'endurance',…}, {id:'rally',…}, {id:'touring',…}, {id:'drift',name:'Drift Trial'}, {id:'final',name:'Grand Final'}]`.
- Trial perf = `effectiveSkill(person, trialDiscipline) + N(0, 8)`. The Grand Final uses the primary discipline.
- STANDARD points go to the top 10. Output is the legacy `RESULT = { rounds: [{id, name, inspiredBy, order, pointsAwarded}], goldenDriverStandings, nationsStandings }`.
- Bonus: an `effectiveSkill` change during a trial does not feed back into `learnFromStart`, because exhibitions do not count as starts.

---

## 4. News and clippings

### 4.1 Pipeline

1. **Events in.** The sim emits `SimEvent`s with every slot value pre-resolved into `event.data` (names, numbers, venue). The news engine never reads the world directly. The exception is entity lookups through `ctx.entity(id)`, which returns a frozen DTO.
2. **Filter and budget.** Per day, keep:
   - every T1 and T2 event with importance ≥ 30
   - for T3 and T4, **one digest per discipline per tier** (`tier_roundup`, listing the winners)
   - all market events with importance ≥ 25
   - cap 70 items per day, lowest importance dropped first
3. **Compose.** For each kept event: `tone = toneFor(event)` → `outlet = pickOutlet(event, tone)` → headline + lede + details (T1: 2, T2: 1, T3/4: 0) + optional quote (T1/T2 at 50%) → render slots → `NewsItem`.
4. **Memory.** Update the LRU (`world.newsMemory.recent`) and the per-entity recents.

```js
// src/sim/news/engine.js
export function generateNews(events, world, rng, templates) {}   // → { items: NewsItem[], memory }
// src/sim/news/select.js
export function eligible(pool, ctx) {}            // filters by tones, disc, tiers, when, needs
export function chooseTemplate(pool, ctx, memory, rng) {}
// src/sim/news/render.js
export function render(template, slots, rng) {}   // → string; throws in test mode if any '{' survives
// src/sim/news/tone.js
export function toneFor(event) {}
// src/sim/news/outlets.js
export const OUTLETS = [...]; export function pickOutlet(event, tone, rng) {}
/** NewsItem = { id, dayIndex, season, discipline|null, leagueId|null, tier|null, eventType, tone, outletId, importance,
 *   headline, body, entities: string[], templateIds: string[] } */
```

### 4.2 Event taxonomy (the `event` key in template files)

Frequency class sets the minimum template counts (§4.5). H = high (≥ 3 per day universe-wide), M = medium (about 1 per day to 1 per week), L = low (≤ 1 per championship-season).

| Family (dir) | Event types (freq) |
|---|---|
| `race/` | `race_win`(H), `dominant_win`(H), `close_win`(H), `maiden_win`(M), `home_win`(M), `comeback_win`(M), `podium_surprise`(H), `win_streak`(M), `back_to_back`(M), `pole_position`(H), `team_one_two`(M), `first_points`(M), `tier_roundup`(H) |
| `discipline/` | `gp_sprint_win`(M), `gp_sprint_double`(L), `endurance_class_win`(H), `endurance_24h_win`(L), `endurance_crew_hero`(M), `rally_power_stage`(H), `rally_stage_domination`(M), `rally_puncture`(M), `touring_reverse_grid_win`(H), `touring_ballast_leader_win`(M), `touring_double`(M), `drift_omt`(H), `drift_upset_battle`(H), `drift_perfect_run`(M), `drift_qualifying_top`(H) |
| `misfortune/` | `dnf_mechanical`(H), `dnf_crash`(H), `injury`(M), `illness`(M), `return_from_injury`(M), `standin_debut`(M), `reserve_debut`(M), `form_slump`(M), `form_surge`(M), `morale_crisis`(M) |
| `arc/` | `leader_change`(H), `title_clinch`(L), `title_decider_preview`(L), `title_won_final_round`(L), `promotion_clinched`(M), `relegation_confirmed`(M), `relegation_battle`(M), `midseason_report`(M), `season_preview`(M), `season_recap`(M), `record_broken`(L), `milestone`(M), `rivalry_flashpoint`(M) |
| `transfer/` | `signing`(H), `signing_cross_discipline`(M), `renewal`(H), `release`(M), `sacking`(M), `demotion_to_reserve`(M), `promotion_to_race`(M), `rookie_signing`(H), `retirement`(M), `buyout`(M), `window_open`(L), `window_close`(L), `deadline_day`(L), `unsigned_veteran`(M) |
| `rumour/` | `rumour_linked`(H), `bid_made`(H), `bid_rejected`(H), `counter_offer`(M), `saga_update`(H), `saga_end_moves`(M), `saga_end_stays`(M), `contract_rebel`(M) |
| `cross/` | `cl_qualifiers`(L), `cl_duel`(M), `cl_upset`(M), `cl_champion`(L), `wc_squads`(L), `wc_round`(M), `wc_nation_champion`(L), `wc_golden_driver`(L) |
| `quotes/` | not events: quote pools keyed by `speaker` × `sentiment` (§4.4) |

That is 81 event types in total. Discipline-specific `race_win` flavour lives inside `race/race_win.json` as entries with a `disc` filter (see §4.5).

**Tones:** `neutral`, `hype`, `dramatic`, `critical`, `wry`, `somber`, `speculative`. `toneFor` rules (in `tone.js`):
- dominant or record events → hype
- final-round, upset or OMT events → dramatic
- sacking, crash at fault, relegation → critical
- injury → somber
- rumours and bids → speculative, or wry when the outlet's voice is wry
- everything else → neutral

The template's `tones` filter must include the chosen tone. Otherwise selection relaxes to `neutral`.

### 4.3 Template file format (MUST)

Path: `src/sim/news/templates/<family>/<event>.json`, with one file per event type. Writers create JSON files **only**. The index `src/sim/news/templates/_index.generated.js` is produced by `scripts/sim/build-template-index.mjs` (owned by T11, run by the integrator and by `npm run prebuild`) and is **never hand-edited or committed by writers**.

```json
{
  "event": "race_win",
  "family": "race",
  "frequency": "H",
  "headlines": [
    { "id": "race_win.h.001", "t": "{driver.last} [[wins|takes victory|triumphs]] at {venue.name}", "tones": ["neutral"], "disc": ["*"], "tiers": [1,2], "needs": ["driver","venue"] },
    { "id": "race_win.h.031", "t": "{driver.last} kept it clean while {rival.last} [[ran wide|spun]] in the final sector", "tones": ["dramatic"], "disc": ["drift"], "tiers": [1,2], "when": { "margin": ["close"] }, "needs": ["driver","rival"] }
  ],
  "ledes": [
    { "id": "race_win.l.001", "t": "{driver.name} ({team.name}) won round {round} of the {league.name} at {venue.name}, finishing {gap} clear of {rival.name}.", "tones": ["neutral"], "disc": ["gp","touring"], "needs": ["gap","rival"] }
  ],
  "details": [
    { "id": "race_win.d.001", "t": "The result moves {driver.last} to {driver.pos.ord} in the standings, {points.behind} points off the lead.", "needs": ["points.behind"], "when": { "isLeader": [false] } }
  ],
  "quotes": []
}
```

Fields: `id` (unique, `<event>.<h|l|d|q>.<nnn>`), `t` (text), `tones` (default `["neutral"]`), `disc` (default `["*"]`), `tiers` (default `[1,2,3,4]`), `when` (each key must be in `event.data`, value ∈ list), `needs` (slot paths that must be non-null), `w` (weight, default 1).

**Slot syntax** (`render.js`):
- `{path}`: dotted path into slots. Unknown or missing → the template is ineligible (checked up front through `needs`, and render throws in tests).
- Modifiers resolved by the renderer: `.ord` (3 → "third", 13 → "13th"), `.Cap` (capitalise first letter), `.upper`.
- Inline variation: `[[a|b|c]]`, uniform seeded pick. One level only, no nesting.
- Optional fragment: `{?slot: text using {slot}}` is rendered only if `slot` is present.
- Pronouns: `{driver.he}` / `{driver.him}` / `{driver.his}`, with capitalised forms `{driver.He}` and so on. These resolve to he/him/his or she/her/her from `gender`. Templates must be written so both forms read grammatically (singular verbs).

**Standard slot dictionary** (the sim MUST provide these in `event.data` where relevant):
- `driver.{name,first,last,nat,natAdj,number,age,team,pos,points}`; the same keys for `rival.*`, `teammate.*` and `codriver.*`
- `team.{name,short,principal,country}`, `from_team.*`, `to_team.*`
- `venue.{name,short,country,surface,hours,stages,circuit}`
- `league.{name,short,tierName}`, `from_league.*`, `to_league.*`
- `discipline.{noun,lower}`, `round`, `rounds.left`, `season.label`, `year`
- `gap` (pre-formatted: "4.2s", "12 points", "0.8 judging points"), `margin` (dominant | clear | close | photo), `points`, `points.behind`
- `streak`, `wins`, `starts`, `kg`, `score`, `fee` ("3.4m Cr"), `salary`, `years`, `grid`, `stage`
- `winners.list` (digest), `nation`, `outlet.name`

### 4.4 Quotes and outlets

Quotes live in `quotes/<speaker>.json`, with `{ "speaker": "driver"|"principal"|"rival"|"steward", "quotes": [{ id, t, sentiment, disc?, needs? }] }`. Sentiments: `elated`, `satisfied`, `frustrated`, `defiant`, `gutted`, `diplomatic`, `ominous`. Each event family maps to sentiments in `tone.js`. A quote is rendered as `"<t>," said {speaker.name}.` with an attribution variant pool.

**Outlets** (`news/outlets.js`, data owned by T11; all fictional):

| id | name | voice | focus |
|---|---|---|---|
| `apex-wire` | The Apex Wire | neutral | all |
| `taf-bulletin` | TAF Official Bulletin | neutral | window open/close, P/R, cross events |
| `pit-lane-gazette` | Pit Lane Gazette | hype | gp |
| `night-stint` | Night Stint Journal | neutral | endurance |
| `pace-notes` | Pace Notes Weekly | dramatic | rally |
| `door-to-door` | Door to Door | hype | touring |
| `tyre-smoke` | Tyre Smoke Daily | hype | drift |
| `paddock-whispers` | Paddock Whispers | wry/speculative | rumour/, transfer/ |
| `transfer-desk` | The Transfer Desk | neutral | transfer/ |
| `red-flag-review` | Red Flag Review | critical | misfortune/, sacking |
| `chequered-times` | The Chequered Times | dramatic | T1 arc/ |
| `grassroots-grid` | Grassroots Grid | neutral | tiers 3–4 |
| `academy-report` | The Academy Report | hype | tier 4, rookies |
| `crosswind` | Crosswind | wry | cross-discipline signings, cross/ |

`pickOutlet` weights: focus match ×4, voice equal to tone ×2, otherwise 1. If the outlet's voice is not `neutral` and at least 3 templates are eligible in that voice, the tone switches to the outlet's voice.

### 4.5 Minimum counts, anti-repeat and corpus size

**Minimum per event file:**

| Freq | headlines (generic `disc:*`) | + per-discipline headlines (only for race/discipline-flavoured events) | ledes | details | 
|---|---|---|---|---|
| H | 24 | 6 × 5 disciplines | 24 | 12 |
| M | 12 | 0 (optional) | 12 | 6 |
| L | 8 | 0 | 8 | 4 |

Every file must cover at least 3 tones, and every tone it uses must have at least 4 headlines. Discipline-specific event files (e.g. `drift_omt`) count as their own discipline.

Corpus arithmetic (target, for the writers):
- H events: 22 × (24 + 24 + 12) = 1,320, plus per-discipline headlines on the 8 race-type H events (8 × 30 = 240) → **1,560**
- M events: 45 × 30 = **1,350**
- L events: 14 × 20 = **280**
- quotes: 7 sentiments × 4 speakers × ≥ 15 = **420**
- **Total ≥ 3,610 strings.** The generation pass MUST deliver at least **3,600**, and `lint-templates.mjs` reports counts per file.

**Repetition sanity check.**
- `race_win` fires about 10 times per day: T1 and T2 in 5 disciplines get full reports; T3 and T4 go to digests.
- For one discipline that is 2 per day, drawing from 24 generic + 6 discipline-specific = 30 eligible headlines.
- With an LRU window of `floor(0.6 × 30) = 18`, a given headline cannot recur within 9 days in that discipline. Its realistic recurrence is about 15 days, and with names substituted the text differs anyway.
- Lede combinations: 30 × 24 = 720, and with details more than 10⁵.

**Anti-repeat algorithm** (`select.js`):
1. `pool = eligible(templates[event][part], ctx)`, filtered by tone, disc, tier, `when` and `needs`. If empty, relax tone → neutral, then disc → `*`, then use `_fallback.json[part]`.
2. `poolKey = event|part|discipline`. `recent = memory.recent[poolKey]` (most recent first, max length `max(3, floor(0.6 × |pool|))`).
3. `candidates = pool − recent`. If empty, `candidates = [the least recently used item in pool]`.
4. Weighted pick by `w` with `rngFor(seed, day, 'news:' + event.id + ':' + part)`.
5. Per-entity rule: `memory.entityRecent[entityId][templateId] = day`. Skip candidates used for the same lead entity within 60 days, unless that empties the set.
6. Push the chosen id onto `recent` and trim.

---

## 5. Worker API, cron and budgets

### 5.1 Files and wiring

- `src/simWorker/index.js` exports `handleSimAPI(request, env, url, helpers)` and `scheduledHandler(controller, env, ctx)`.
- `src/worker.js` gets three additive lines (owned by T13): one import, `const sim = await handleSimAPI(request, env, url, { json, isAuthorized }); if (sim) return sim;` next to the santa hook, and `scheduled: scheduledHandler` on the default export.
- `wrangler.jsonc` addition (T13):
  ```jsonc
  "triggers": { "crons": ["7 * * * *"] }
  ```
  **Cron choice:** one hourly cron runs everything. The day boundary is 00:00 UTC and the first tick (00:07 UTC) publishes the day, so a missed tick self-heals within an hour. Per-league crons would complicate the global market and gain nothing at this CPU cost (§5.5).
- Local testing: `wrangler dev --test-scheduled`, then `curl "http://localhost:8787/__scheduled?cron=7+*+*+*+*"`.

### 5.2 Public GET routes (no auth; `Cache-Control: public, max-age=60`; `ETag: "sim-<last_day>"`; honour `If-None-Match` → 304)

| Route | Returns |
|---|---|
| `GET /api/sim/status` | `{ dayIndex, season, cycleDay, phase, paused, stalled, nextRunAt (ISO), nextRound: { round, dayIndex, isoDate } \| null, crossToday: [...], engineVersion }` |
| `GET /api/sim/universe` | `UniversePayload`, served from `sim_cache['universe']` in 1 row read. This is the hydration payload. |
| `GET /api/sim/discipline/:d?season=N` | `DisciplineBundle` (current display season, or a past season from `sim_rounds` and `sim_seasons`) |
| `GET /api/sim/league/:leagueId/history` | `[{ season, label, championPerson, championTeam, promoted, relegated }]` |
| `GET /api/sim/news?discipline=&league=&entity=&type=&before=<newsId>&limit=30` | `{ items: NewsDTO[], next: newsId \| null }`, ordered by `day_index DESC, importance DESC, id` |
| `GET /api/sim/person/:id` | `PersonProfile` |
| `GET /api/sim/team/:id` | `{ team: TeamDTO, lineup, contracts, seasons: [...], transfers, news }` |
| `GET /api/sim/transfers?season=&discipline=&type=&limit=50` | `{ items: TransferDTO[] }` |
| `GET /api/sim/market` | `{ open: boolean, day, sagas: [{ sagaId, person, bidders: [...], status, history: [BidDTO] }], rumours: NewsDTO[] }` |
| `GET /api/sim/people?q=&discipline=&status=` | `[PersonDTO-lite]` (Hub driver index; max 200) |
| `GET /api/sim/cross/:eventId?season=N` | legacy-shaped `{ QUALIFIERS, SEEDED, BRACKET }` or `{ QUALIFIERS, SQUADS, RESULT }` |

### 5.3 Admin routes (`isAuthorized` Bearer `API_KEY`; JSON body)

| Route | Body | Effect |
|---|---|---|
| `POST /api/sim/admin/seed` | `{ universeSeed: int, startDate: 'YYYY-MM-DD', confirm: 'RESET' }` | Deletes from all `sim_*` tables, then runs `bootstrapUniverse`, writes the day-0 state and history, and sets meta (`anchor_epoch_day` = startDate, `last_day = 0`). |
| `POST /api/sim/admin/run` | `{ days: 1..7 }` | `clock_offset += days − backlog⁺`, then `runDueDays({ maxDays: days, trigger: 'admin' })`. "Force next round now." |
| `POST /api/sim/admin/dry-run` | `{ days: 1..28 }` | Loads state, steps in memory, returns `{ summaries, news, events, transfers }` without writing anything. CPU-capped by the days limit. |
| `POST /api/sim/admin/pause` | `{ paused: bool }` | Sets meta. On unpause, `clock_offset` is adjusted so that no backlog forms. |
| `POST /api/sim/admin/rollback` | `{ toDay }` | Requires a snapshot. Restores state, deletes rows with `day_index > toDay` from runs, rounds, results, news, events, transfers and bids, rebuilds `sim_person_seasons` for the affected season from `sim_results`, adjusts `clock_offset`. |
| `GET /api/sim/admin/log?limit=100` | | `sim_log` rows, newest first |
| `GET /api/sim/admin/state?key=` | | raw state blob |

### 5.4 Response shapes (MUST)

```js
/** UniversePayload = { status, config: { disciplines: DISCIPLINE_META-lite, cross: CROSS_EVENTS },
 *    disciplines: { gp: DisciplineBundle, endurance: …, rally: …, touring: …, drift: … },
 *    cross: { championsLeague: CrossBundle, worldCup: CrossBundle } }
 *
 * DisciplineBundle = {
 *   discipline, displaySeason, seasonLabel, isLive, roundsDone, roundsTotal: 16,
 *   points: POINTS[d], promotion: PROMOTION[d],
 *   calendar: [{ ...Venue, isoDate, date: 'Dec 15', status: 'done'|'next'|'upcoming' }],
 *   tiers: { tier1: TierBundle, tier2: …, tier3: …, tier4: … } }
 * TierBundle = { id:'tier1', tier:1, label:'Tier 1', leagueId, leagueName, leagueShort,
 *   teams: TeamDTO[], drivers: PersonDTO[] /* everyone who raced this season in this tier + current race seats */,
 *   reserves: PersonDTO[], codrivers?: PersonDTO[], rounds: CompactRound[] /* completed only */,
 *   standings: { drivers:[{id,points,wins}], teams:[...], classes?: {...} } }
 * TeamDTO = { id, legacyId, name, short, country, principal, colorPrimary, colorSecondary, pace, carImageId,
 *   class?, car?, prestige, reliability, lineup: { race:[pid], reserve, codriver? } }
 * PersonDTO = { id, legacyId, name, number, nationality, teamId /* team they raced for in this league-season */, age, skill /* rounded skills[d] */,
 *   note, role, seat, status, form, morale, value, primary, injured: bool }
 * NewsDTO = { id, dayIndex, isoDate, discipline, leagueId, tier, eventType, tone, outlet: {id,name}, importance, headline, body, entities }
 * TransferDTO = { id, dayIndex, isoDate, type, person: PersonDTO-lite, from: TeamDTO-lite|null, to: TeamDTO-lite|null, fee, salary, years, crossDiscipline, sagaId }
 * PersonProfile = { person: PersonDTO & { skills, starts, birthYear, traitsPublic: { ambition:'high'|'mid'|'low', loyalty } },
 *   contract: { team, seat, salary, endSeason, releaseClause } | null,
 *   seasons: [{ season, label, leagueId, leagueShort, team, starts, wins, podiums, points, finalRank, formSeries, moraleSeries }],
 *   transfers: TransferDTO[], bids: BidDTO[], news: NewsDTO[] (last 20), titles: [{ season, leagueId }] } */
```

**Display-season rule (MUST):** `displaySeason = current season if roundsDone ≥ 1, else the previous season`. In the off-season and on rollover day the UI therefore shows the completed season. `rounds` and `standings` always describe the display season. Tabs never receive an empty season, except on day 0 for leagues that have no history, and bootstrap guarantees every league has a season 0.

Approximate payload size: `/api/sim/universe` with 20 leagues × 16 compact rounds at 0.3–1.5 KB, plus about 700 people and 184 teams, is **~450–550 KB raw, ~70–90 KB gzipped**. Standings snapshots per round are not shipped; `rebuildLegacySnapshots` recomputes them on the client.

### 5.5 CPU, query and storage budget (reasoned estimates)

**Per day-step CPU:**
- JSON parse and stringify of ~1 MB: 10–20 ms
- 20 league rounds: worst case rally, 8 crews × 21 stages × ~10 ops ×4 tiers — trivial, ~5 ms total
- form/morale for ~600 people: < 2 ms
- news over ~70 events, filtering pre-indexed pools: < 10 ms
- market day: 184 teams × ~700 candidates ≈ 130k cheap scorings ≈ 20–40 ms
- **Total ~50–100 ms CPU.** The default Workers paid limit is 30 s CPU, and hourly crons get up to 15 min wall time, so there is ≥ 100× headroom. No `limits` change is needed. Even catching up 2 days per tick is under 0.3 s.

**D1 statements per commit:** about 25–35, one per table, with the `json_each` bulk pattern and chunks under 800 KB. That is far under the per-invocation query limit.

**Rows written per race day:**
- `sim_results`: about 130 per tier-set × 4 = ~525
- `sim_rounds`: 20
- `sim_person_seasons` upserts: ~600
- `sim_people` changed rows: ~600
- `sim_teams`: changed only
- news: ~60, plus ~180 entity links
- events: ~300
- state: ~8; snapshots: ~8
- **≈ 2,300 rows/day ≈ 0.85 M/yr**, far below the paid plan's included writes.

**Storage growth per real year:** results 525 × 16 × 13 ≈ 110k, rounds 4.2k, news about 22k plus 66k links, person-seasons about 9k, transfers and bids about 10k. Events stay flat at about 17k after pruning, and snapshots at about 14 × 1 MB. **Total ≈ 150–200 MB/yr**, against D1's 10 GB per database.

**Compaction:**
- snapshots are kept for 14 days
- events for 2 seasons
- standings-after-round are never stored (recomputed)
- `sim_state:world:leagues` holds only the current season's rounds
- v2 option: archive seasons older than 20 into R2 (`sim/archive/season-<n>.json`) and delete their `sim_results`

---

## 6. Frontend

### 6.1 Phase F1: build now, new files only (no existing file edits)

`src/racingLeague/live/`:
- `api.js`: `fetchJSON(path, { signal })`, plus `getUniverse()`, `getNews(params)`, `getPerson(id)`, `getTeam(id)`, `getTransfers(params)`, `getMarket()`, `getStatus()`. These use relative `/api/sim/...` (Vite dev already proxies `/api`).
- `store.js`: a module singleton.
  - `export const live = { status, universe, legacy: { solaris, horizon, ridgeline, touring, drift, championsLeague, worldCup }, hydrated: false }`
  - `export async function hydrateUniverse({ timeoutMs = 6000 })`: fetch, then `buildLegacyModules(universe)`, then fill `live.legacy`. On failure `live.hydrated = false` and the façades fall back to static data.
  - `export function liveOr(moduleKey, exportName, fallback)`
- `hooks.js`: `useUniverse()`, `useDiscipline(d)`, `useNews(filter)` (paged, "load more"), `usePerson(id)`, `useTransfers(filter)`, `useMarket()`, `useCountdown(isoTarget)` (1 s tick, cleared on unmount), `useStatus({ pollMs: 300_000 })`.
- Components (CSS in `live/live.css`, reusing `rl-*` classes from `shared/League.css`):
  - `NewsFeed.jsx`: filters (discipline chips, tier, family), infinite list.
  - `NewsCard.jsx`: outlet masthead, headline, body, date; entity names link to the profile.
  - `DriverProfile.jsx`: header (flag, number, team livery), skills radar or bars per discipline, **form and morale sparklines** (inline SVG, 16 points per season, season switcher), contract card (salary, years, release clause), transfer and bid history timeline, news mentions.
  - `TransfersTab.jsx`: completed moves table plus an "Open sagas" panel from `/market` during the window; cross-discipline badge.
  - `NextRaceCountdown.jsx`: shows `status.nextRunAt` plus the venue for each league that is due. In the off-season it shows "CL Final in …" or "Deadline day in …".
  - `Sparkline.jsx`, `LiveBadge.jsx` ("LIVE · Round 7/16").
  - `LivePreview.jsx`: a standalone harness that is **not routed yet** (wired in F2), for builders to eyeball.
- `src/racingLeague/touring/` (new):
  - `TouringChampionship.jsx` uses `LeagueShell` by import only, with the tab set Overview, Teams & Drivers, Calendar (both races and grids), Standings (ballast column), Progression (uses `shared/ProgressionChart` via `rebuildLegacySnapshots`), News, Transfers.
  - Reads `useDiscipline('touring')` directly.
- `src/racingLeague/drift/` (new): `DriftChampionship.jsx` with Overview, Teams, Calendar, **Battle Bracket** (per round: Top-16 tree, OMT markers, judges' breakdown), Standings, News, Transfers.

`src/sim/adapters/legacy.js` (pure, node-tested, used by `store.js`):
```js
export function buildLegacyModules(universe) {}   // → { solaris, horizon, ridgeline, touring, drift, championsLeague, worldCup }
export function legacySolaris(bundle) {}   // → { LEAGUE_NAME, LEAGUE_SHORT, SEASON_LABEL, FOUNDED_YEAR, TIER2_LEAGUE_NAME, TIER2_LEAGUE_SHORT,
                                           //     RACE_POINTS, SPRINT_POINTS, FASTEST_LAP_POINT, PROMOTION_RELEGATION, TEAMS, DRIVERS, TIER2_TEAMS,
                                           //     TIER2_DRIVERS, RACES, teamById, driverById, driversByTeam, tier2TeamById, tier2DriverById,
                                           //     tier2DriversByTeam, SEASON, TIER2_SEASON, TIERS /* tier1..tier4 */ }
export function legacyHorizon(bundle) {}   // + CLASSES, driverCategory, teamsByClass, tier2TeamsByClass; SEASON = { races, finalStandings, finalDriverPoints }
export function legacyRidgeline(bundle) {} // CREWS (synthesised crew objects: { id: teamId, team, country, driver, driverNat, coDriver, coDriverNat,
                                           //   colorPrimary, colorSecondary, pace: team.pace, strongSurface: driver.affinity.rally, carImageId }),
                                           //   TIER2_CREWS, RALLIES, SURFACE_COLOR, crewById, tier2CrewById, SEASON = { rallies, finalStandings }, TIERS
export function legacyChampionsLeague(cross) {} // EVENT_NAME, EVENT_SHORT, SEASON_LABEL, QUALIFICATION_NOTE, QUALIFIER_COUNTS
                                                //   ({ solaris, horizon, ridgeline, touring, drift } actual counts), QUALIFIERS, SEEDED, BRACKET, CHAMPION
export function legacyWorldCup(cross) {}  // EVENT_NAME, EVENT_SHORT, SEASON_LABEL, QUALIFICATION_NOTE, QUALIFIER_COUNTS, QUALIFIERS, ROUNDS_META, SQUADS, RESULT
```

Adapter rules:
- `SEASON.races` contains **completed rounds only**, each merged with its calendar venue, with `driverStandingsAfter` and `teamStandingsAfter` (or `standingsAfter`) rebuilt by `rebuildLegacySnapshots`.
- `RACES` / `RALLIES` = the full 16-round calendar.
- `finalDriverStandings` = the last snapshot.
- `teamById[driver.teamId]` must resolve for every driver in any order. The sim invariant guarantees this, because nobody changes team within a league-season.
- Qualifier ids keep the legacy prefix form (`solaris-<personId>`; for rally `ridgeline-<teamId>`, as today).
- The labels `LEAGUE_NAME` etc. come from config, so the GP tabs will read "World Grand Prix Championship".

### 6.2 Phase F2: migration, **only after** the open PRs merge

The open PRs touch progression, head-to-head, what-if, season replay, path explorer, nations race and the hub driver index. F2 is one builder working sequentially.

1. For each of `solaris`, `horizon`, `ridgeline`, `championsLeague` and `worldCup`: `git mv data.js staticData.js`, then create a new `data.js` **façade** that re-exports every name the old file exported:
   ```js
   import * as S from './staticData';
   import { liveOr } from '../live/store';
   export const TIERS = liveOr('solaris', 'TIERS', S.TIERS);
   // … one line per export, identical names
   ```
   These are `const` exports, which is safe because of step 2.
2. `Universe.jsx`: `await hydrateUniverse()` behind a small loading screen with a 6 s timeout, **then** `React.lazy` / `import()` the Hub and league shells. No module under `src/racingLeague/` except `live/*` may be statically imported before hydration. Every module-level derivation therefore evaluates against hydrated data: `driverIndex.js`, `nationsRace.js`, `pathExplorer.js`, `Hub.jsx` SUMMARIES, `championsLeague/data.js` SEEDED, and `shared/qualification.js`, which, after the façade, reads `SEASON` from live. Data refreshes on page load, which is enough for daily rounds.
3. `universeData.js`: build `LEAGUES` from `config/universe.js` (names, accents) and add touring and drift. Add routes with new URL slugs; old slugs (`/racing-league/solaris`) redirect to the new ones (`grand-prix`).
4. Add **News**, **Transfers** and **Driver profile** tabs to each league shell (`tabs` array additions), a news ticker plus countdown on the Hub, and profile links from the driver index.
5. Small tab touch-ups:
   - CalendarTab shows upcoming rounds from `RACES`.
   - QualificationTab shows 5 source tiles.
   - Copy says "16 rounds".
   - `TierSwitch` already iterates `Object.values(tiers)`, so 4 tiers work with no change.
6. Remove the static `SEASON` simulations from `staticData.js`? **No.** Keep them as the offline fallback and as the T7 seed export source.

Acceptance for F2:
- `npm run build` passes.
- With the API reachable, all existing tabs render the live season.
- With the API blocked, all tabs render static data.
- `tests/sim/adapter.test.mjs` passes against a fixture captured from production.

---

## 7. Work breakdown

**Shared rules for every task:**
- Node ≥ 22. Tests use `node --test` plus `node:assert`, with no new npm deps.
- Run them with `npm run test:sim`, which T0 defines as `node --no-warnings --import ./tests/sim/register.mjs --test tests/sim/`. `register.mjs` installs an extensionless-import resolve hook, needed only for `scripts/sim/export-static-seed.mjs` and the adapter fixtures.
- Every task owns **exactly** the files listed. Any shared need goes through T0's files or §3 interfaces.
- Until a dependency lands, code against the interface and use the stub in `src/sim/engines/_stub.js` or a local fake.

**Dependency order:**
```
T0 ─┬─► T1..T5 (engines) ─┐
    ├─► T6 (model/roster) ├─► T9 (orchestration + integration) ─► T13-int (deploy/seed) ─► T15 (F2 migration, after PRs merge)
    ├─► T7 (seed/names) ──┤
    ├─► T8 (market) ──────┤
    ├─► T10 (cross) ──────┘
    ├─► T11 (news engine) ─► T12a..h (corpus writers, in parallel; can start right after T0 using §4.3)
    ├─► T13 (worker/D1) — parallel, against StepOutput shape
    └─► T14 (frontend F1) — parallel, against §5.4 shapes with a hand-made fixture
```

| # | Task | Files owned | Depends on | Acceptance tests (offline) |
|---|---|---|---|---|
| **T0** | Foundations: config, RNG, types, engine registry, test harness | `src/sim/config/universe.js`, `src/sim/rng.js`, `src/sim/types.js`, `src/sim/engines/index.js` (registry `{gp,endurance,rally,touring,drift}`), `src/sim/engines/common.js`, `src/sim/engines/_stub.js`, `tests/sim/register.mjs`, `tests/sim/extless-loader.mjs`, `tests/sim/rng.test.mjs`, `tests/sim/config.test.mjs`, `package.json` (add only `test:sim`, `sim:templates`, and `"prebuild": "node scripts/sim/build-template-index.mjs"`) | none (land first, ~½ day) | `mulberry32` and `gaussian` match `shared/pointsSystem.js` for 1,000 draws on 5 seeds. `rngFor` scopes are independent. `POINTS.gp`, `.endurance` and `.rally` equal static exports. Names for all 20 leagues are unique. Short codes are unique and none is in `['WEC','WRC','WTCC','WTCR','TCR','WDC','F1']`. |
| **T1** | GP engine | `src/sim/engines/gp.js`, `tests/sim/engine-gp.test.mjs` | T0 | 2,000 rounds on a seeded field: points sum per round equals the table total over classified finishers (race ≤ 101+1, sprint ≤ 36). FL only within the top 10. DNF rate 4–9% per start. Car order 92 vs 65 at equal skill: the faster car wins at least 85% of head-to-heads. Deterministic for the same rng. `compact` has the legacy keys. |
| **T2** | Endurance engine | `src/sim/engines/endurance.js`, `tests/sim/engine-endurance.test.mjs` | T0 | Every crew member's `personPoints` equals the car's class points. Classes never mix. 24h DNF rate is 6–12% and 6h is 2–5%. A 2-driver car is slower on average. |
| **T3** | Rally engine | `src/sim/engines/rally.js`, `tests/sim/engine-rally.test.mjs` | T0 | Overall order is strictly increasing in time. Retired crews are absent from the power stage. Retirement 6–14% per rally. A surface-affinity crew is P1 more often than a non-affinity crew of equal pace (≥ +10 pp). Gaps between P1 and P2 have a median of 5–60 s. |
| **T4** | Touring engine | `src/sim/engines/touring.js`, `tests/sim/engine-touring.test.mjs` | T0 | The Race 2 grid's top 8 is exactly Race 1's top 8 reversed. Ballast is 0 in the final round and follows `57 − 6·pos`. The ballast leader's mean finish worsens by 1–4 places versus no ballast. Pole is +1. Points per race ≤ 131 + FL (+1 pole in Race 1). |
| **T5** | Drift engine | `src/sim/engines/drift.js`, `tests/sim/engine-drift.test.mjs` | T0 | Bracket 16 → 8 → 4 → 2 → 1 is consistent (each winner appears in the next round). Final positions are a permutation of 1..16 (or of the field with byes). Points per round = 127 + 6. OMT rate 3–12% of battles. Top seed wins 20–40% of rounds. |
| **T6** | Rating, form, morale, development, injury, lineup, sacking | `src/sim/model/{rating,form,morale,development}.js`, `src/sim/roster/{lineup,injury,sacking}.js`, `tests/sim/model.test.mjs`, `tests/sim/roster.test.mjs` | T0 | Form under pure-noise residuals has σ between 1.2 and 3. Morale stays within [5, 95] and reverts to 55. A rookie at 34 with potential 75 reaches 60–72 by age 25 (8 seasons). Retirement by 42 is certain. Lineups always fill race seats (stand-in or 2-driver endurance). Sacking rate on a synthetic league over 16 rounds is 0–2. A banned league is respected. |
| **T7** | Seed generator, name pools, venues, people/team generation | `src/sim/seed/{fromStatic,generate}.js`, `src/sim/seed/static-seed.json`, `scripts/sim/export-static-seed.mjs`, `src/sim/names/{pools,teamNames,liveries}.js`, `src/sim/people/generate.js` (exports `generatePerson({discipline, tier, role, nationality?, age?, skillMean, skillSd, rng, taken})` and `generateTeam({discipline, tier, cls?, rng, taken})`), `src/sim/config/venues.js`, `tests/sim/seed.test.mjs` | T0 | Exactly the §3.1 roster sizes for all 20 leagues. Static ids, names and ratings preserved via `legacyId`. Tier means strictly decrease (T1 > T2 > T3 > T4) for pace and skill. T4 mean age < T1 mean age. All names universe-unique. Every nationality code has a pool with ≥ 40/40/60 entries. Venues: 16 per discipline, with the static ones included unchanged. Deterministic for the same seed. |
| **T8** | Universe transfer market | `src/sim/market/{valuation,scouting,offers,decide,window}.js`, `tests/sim/market.test.mjs` | T0, T6 interfaces, T7 `generatePerson` | On a synthetic 20-league world over 10 offseasons: no person ever holds 2 active contracts. Every race seat is filled after the deadline. Budgets are never negative. 1–15% of signings are cross-discipline. At least 1 saga per window. Identical output for the same seed. Bids are processed in the documented order (snapshot test). |
| **T9** | Orchestration: step, standings, calendar, P/R, rollover, bootstrap, integration | `src/sim/step.js`, `src/sim/standings.js`, `src/sim/world.js` (helpers: `getLeague`, `teamsInLeague`, `activeContract`, `seatPeople`), `src/sim/season/{calendar,promotion,rollover,finalize}.js`, `scripts/sim/simulate.mjs` (CLI: `--seed --seasons --report`), `tests/sim/integration.test.mjs` | T0; integrates T1–T8, T10, T11 (stubs until then) | **Bootstrap + 3 full seasons (84 days)**: no crash; every round's points equal the sum of `personPoints`; standings equal the sum of rounds; roster sizes are exact on every race day; no person on two teams; nobody changes team within a league-season; P/R moves exactly the configured counts for every adjacent pair, with tier sizes constant; same seed gives an identical world hash, and seeds 1 vs 2 differ. **20 seasons, run via `simulate.mjs` in the test with a 60 s timeout**: every T1 league has ≥ 3 distinct driver champions and no team has > 60% of titles; the active population per discipline stays within ±15% of seed; the FA pool stays in 20–250; state JSON < 2.5 MB total and every blob < 900 KB; mean step time < 150 ms in node. |
| **T10** | Cross-league events | `src/sim/cross/{qualify,championsLeague,worldCup}.js`, `tests/sim/cross.test.mjs` | T0, T6 `effectiveSkill` | CL has 8 unique qualifiers including all five champions, a legacy-shaped `BRACKET` with 3 rounds, and a discipline on each duel. WC has 25 qualifiers, nations sum to the golden-driver points, and 6 rounds. Over 200 editions, a primary-GP champion wins GP-discipline duels more often than drift-discipline ones. |
| **T11** | News engine plus template tooling | `src/sim/news/{engine,select,render,tone,outlets,digest}.js`, `src/sim/news/templates/_fallback.json`, `src/sim/news/templates/_schema.json`, `scripts/sim/build-template-index.mjs`, `scripts/sim/lint-templates.mjs`, `tests/sim/news.test.mjs` | T0 | With fixture templates: no unresolved `{` or `[[`; the anti-repeat LRU holds (no headline id repeats within the window); deterministic; the slot dictionary is documented in `_schema.json`; the linter enforces §4.5 minimums, unique ids, valid tones, discipline and tier values, and that `needs` reference known slots; the per-day cap is 70. |
| **T12a–h** | **Offline template corpus** (8 parallel writers, JSON only, format §4.3, minimums §4.5; validate with `npm run sim:templates && node scripts/sim/lint-templates.mjs`) | a: `templates/race/*` · b: `templates/discipline/gp_*`, `endurance_*`, `rally_*` · c: `templates/discipline/touring_*`, `drift_*` · d: `templates/misfortune/*` · e: `templates/arc/*` · f: `templates/transfer/*` · g: `templates/rumour/*` + `templates/cross/*` · h: `templates/quotes/*` | T0 (format); lint from T11 | The linter passes for owned files. The writer's share of the ≥ 3,600 total is met (rough quotas: a 900, b 330, c 330, d 450, e 480, f 520, g 390, h 420). No real-world person or series names. Every tone used has ≥ 4 headlines. Spot-check: 20 random renders per file read grammatically for both genders. |
| **T13** | Worker layer and D1 | `sim_schema.sql`, `src/simWorker/{index,cron,db,routes,admin,payload}.js`, `src/sim/serialize.js` (`worldToStateRows`, `stateRowsToWorld`, `projectionRows(world, output)`, `buildUniversePayload(...)`), `tests/sim/worker-db.test.mjs`; **additive edits** to `src/worker.js` (3 lines) and `wrangler.jsonc` (`triggers`) | T0; uses `stepDay` stub until T9 | Using `node:sqlite` (`DatabaseSync`), applying `sim_schema.sql` to an in-memory DB and wrapping it in a tiny fake D1 (`prepare/bind/all/run/first/batch` where `batch` runs in a transaction): seed, then run 3 days; re-running the same day raises a PK error and leaves no partial rows (the rollback is verified); a backlog of 10 re-anchors; rollback to day 1 restores state; round-trip `stateRowsToWorld(worldToStateRows(w))` deep-equals `w`; the universe payload validates against §5.4 key lists; `json_each` bulk inserts with 1,000 rows work. |
| **T14** | Frontend F1 (new files only) | `src/racingLeague/live/**`, `src/racingLeague/touring/**`, `src/racingLeague/drift/**`, `src/sim/adapters/legacy.js`, `tests/sim/adapter.test.mjs`, `tests/sim/fixtures/universe.sample.json` (hand-made from §5.4 first; regenerated by `scripts/sim/simulate.mjs --dump` once T9 lands) | T0, §5.4 | The adapter output has **exactly** the export names of each static `data.js` (the test imports the static modules via `register.mjs` and compares `Object.keys`, plus key sets of `TIERS.tier1`, `SEASON`, `races[0]`, `BRACKET.rounds[0][0]` and `RESULT.rounds[0]`). Every `driverById[raceOrder[i]]` resolves. `npm run build` passes. |
| **T15** | Frontend F2 migration (**after** the open PRs merge) | façade `data.js` + `staticData.js` in 5 folders, `Universe.jsx`, `Hub.jsx`, `universeData.js`, the listed tab touch-ups, tab-array additions in league shells | everything above deployed | §6.2 acceptance. Manual: every existing tab on both live and API-blocked paths. |

**Deploy runbook** (integrator, after T9 and T13 land):
1. `wrangler d1 execute collection-data --remote --file=sim_schema.sql`
2. Deploy.
3. `POST /api/sim/admin/dry-run {days: 28}` and review the news.
4. `POST /api/sim/admin/seed {universeSeed, startDate: <tomorrow>, confirm: 'RESET'}`.
5. The cron takes over.

---

## 8. Risks, open questions and v1 cuts

**Risks**
1. **Balance drift over many seasons.** Mean reversion and noise could make T1 either a lottery or a dynasty. *Mitigation:* T9's 20-season test bounds champion diversity, and `ENGINE_VERSION` allows tuning without breaking history.
2. **Template tedium.** 3,600 strings reduce, but do not eliminate, repetitive feel. *Mitigation:* composition, an LRU window, digest-ing T3/T4, and outlet voice.
3. **D1 bound-parameter or row size.** Blobs and json_each payloads are guarded by assertions under 900 KB, with chunking.
4. **Determinism leaks.** `Object.keys` order, `Array.sort` without tie-breaks, and floating point differences between node and Workers (both V8: identical). *Mitigation:* a `sortedIds` rule, and a hash test across node runs.
5. **Migration collisions with open PRs.** F2 is strictly sequenced after merges, and the façade approach means no tab file edits beyond the listed touch-ups.
6. **Hydration latency.** About 80 KB gzipped before the league UI shows. *Mitigation:* the edge cache (`sim_cache`), a 6 s timeout, and the static fallback.
7. **Real-world name resemblance** (§3.1). The user should confirm or rename. The change is one line.
8. **Fast in-universe time** (13 years per real year). Drivers age out quickly. That is intended churn, but legends will not last long. Alternative: 2 cycles per in-universe year (age every other rollover). One config flag, `AGE_EVERY_N_SEASONS = 1`.

**Open questions (defaults chosen; the user may override)**
- Calendars are expanded to 16 rounds for Endurance and Rally (today 8) to give daily content. The alternative is to keep 8 and race every other day.
- Should co-drivers be poachable across rally teams only? Default: yes, rally only.
- Should the CL include tier-2 champions? Default: no (5 champions + 3 runners-up).
- Should past static seasons I–VII be invented? Default: no; history starts at static Season VIII (season 0).
- Should `carImageId` for generated teams come from a curated list chosen by the user from the car collection? Default: reuse the static ids, cycled.

**Cut from v1 (in priority order of what to drop first if time is short)**
1. Admin rollback endpoint (keep snapshots; restore manually via SQL).
2. Drift judges' breakdown display and rally per-stage gaps (keep totals).
3. Rivalry detection and `record_broken` events.
4. Budgets as a binding constraint (keep `fairSalary` and prestige; the `budget` check always passes).
5. Counter-offers (keep bids, rejects and sagas).
6. Illness (keep crash injuries).
7. Team-page endpoint (profiles and news are enough).

**Never cut:** idempotent runs, the adapter compatibility of existing tabs, the preserved points and P/R counts, deterministic RNG scoping, and the template linter minimums.

---

## Appendix A: balance sanity checks (by reasoning)

- **GP title spread (T1).** Static top two (pace 92 vs 90, skill 95 vs 93): Δperf = 0.55·2 + 0.45·2 = 2.0 against a per-race difference σ of √2·7 ≈ 9.9, so P(leader beats P2 in a race) ≈ Φ(0.2) ≈ 58%. Over 16 races plus sprints the title is contested among the top 3–4: not degenerate, not a lottery.
- **Team pace stationarity.** Reversion 0.10 and noise 2.5 give a stationary σ about the tier mean of 2.5/√(1−0.9²) ≈ 5.7. The seeded T1 σ is about 8.5 (92…65), so the grid compresses over about 10 seasons toward σ ≈ 6, which still spans roughly ±11 pace. Dynasties are possible but erode.
- **Form magnitude.** Residual σ is about 5 (noise-dominated rank error: a ~5 position sd in a field of 20, scaled by 20/20). An EWMA with α = 0.25 gives stationary σ = 5·√(α/(2−α)) ≈ 5·0.378 ≈ 1.9, and ×FORM_W 0.5 gives about ±1 rating typically and ±3 at extremes. That is meaningful but smaller than the car gap. Self-correcting, because expected rank includes form.
- **Morale.** Per-round Δ is roughly ±2 typical with 5% reversion to 55, so the stationary spread is about ±9 and extremes (< 30) need sustained bad runs. Its effect is (m−50)·0.06, ±3 at the clamps.
- **Sackings per season.** A 6-start residual mean has σ ≈ 5/√6 ≈ 2, so < −4 is about 2σ, roughly 2.5% of about 580 drivers ≈ 15 flagged at a time. Requiring morale < 30 and a better replacement roughly halves and then halves again, and P = 0.15 per round over about 10 eligible rounds gives **about 3–8 sackings and demotions per season universe-wide**. Enough for news, not chaos.
- **Rally gaps.** Total length ≈ 18 × 690 s ≈ 12,400 s. A 10-point P gap gives 0.5% ≈ 62 s. Rally-day noise σ 8 (×0.8 weight) ≈ 6.4 points ≈ 40 s, and stage noise √18·2.5 ≈ 11 s. The resulting winning margins of tens of seconds are realistic, and the strength-to-noise ratio (10 vs ~11) matches today's static model (pace·0.8 vs σ 8–10).
- **Touring ballast.** 51 kg × 0.07 = −3.6 rating, about 0.6 of the per-race noise σ (6). With a 0.35 grid penalty per slot this costs about 1–4 places, so leaders still score but the field closes up, which is the intended effect.
- **Endurance DNFs.** A 24h at reliability 85: (0.02 + 0.096)·(1.6 − 0.85) = 0.116·0.75 ≈ 8.7%. A 6h: 0.044·0.75 ≈ 3.3%. Plausible.
- **Salaries and budgets.** A T1 top team with prestige 90 has 400·1.24 = 496 k Cr. Two value-95 stars cost 2·82.6 = 165, so T1 is not budget-bound. A T4 team with prestige 10 has 15·0.76 = 11.4, and three value-45 drivers (2.8 each) cost 8.4, so it can afford one value-60 (7.7) only by skimping elsewhere. Lower tiers cannot hoard stars. ✓.
- **Cross-discipline plausibility.** A 90-skill rally star moving to touring (SIM 0.55) starts at 90 − 30·0.45 = 76.5, minus adaptation 6 = 70.5 effective on debut, against a T1 touring mean of about 80. A T1 team would only bid with a good projection, so most crossovers land in T2. The ceiling of 92 − 15·0.45 ≈ 85 makes them stars after about 16 starts (1 − 0.96¹⁶ ≈ 48% of the gap closed per season, while the adaptation penalty decays as e^(−16/8) ≈ 0.14 → ~0.8). This gives the target 1–15% cross-discipline share of signings.
- **Population.** About 580 seats. Retirements are about 6–8% per season (age ≥ 34 hazard plus forced plus low-skill) ≈ 35–45, against rookies of 5 × ≥ 8 + 2 ≈ 42 or more, and unsigned FAs retire after 3 windows. The population stays stable within ±15%, which T9 verifies.

---

## T0 clarifications

Binding additions and precisions made while landing T0. They are additive: no §3 contract changed.

1. **`npm run test:sim`** is `node --no-warnings --import ./tests/sim/register.mjs --test 'tests/sim/**/*.test.mjs'`. On Node 22, `--test tests/sim/` treats the directory as a module and fails with `ERR_UNSUPPORTED_DIR_IMPORT`. Name test files `tests/sim/*.test.mjs`.
2. **`prebuild`** runs `scripts/sim/build-template-index.mjs` only if that file exists, and propagates its exit code. Until T11 lands it does nothing, so `npm run build` keeps working.
3. **`engines/index.js`** exports `ENGINES` (`{ gp, endurance, rally, touring, drift }`, the module namespaces) and `getEngine(d)`. It statically imports `./gp.js` … `./drift.js`, so it will not load until all five of T1–T5 have landed. Until then, use `STUB_ENGINES` / `makeStubEngine(d)` from `engines/_stub.js` (same shape), or accept an injected `engines` map (T9: `opts.engines ?? ENGINES` is recommended).
4. **Extra `config/universe.js` exports** (everything is deep-frozen, so copy before mutating):
   - constants: `TIERS = [1,2,3,4]`, `ROUNDS_PER_SEASON = 16`, `INAUGURAL_LABEL`, `BANNED_SHORT_CODES`, `ENTRANT_KIND`, `ENDURANCE_CLASSES = ['Prototype','GT']`, `AGE_EVERY_N_SEASONS = 1`
   - registry: `LEAGUES` (20 rows `{ id, discipline, tier, name, short, tierKind }` in canonical order), `LEAGUE_BY_ID`, `parseLeagueId(id)`, `leagueName(d,t)`, `leagueShort(d,t)`
   - labels: `toRoman(n)`, `crossSeasonLabel(eventId, season)` (`'Edition IV · 2031'` for CL season 0). `seasonLabel` returns `'Inaugural Trials · <year>'` whenever `season + seasonOffset ≤ 0`.
   - clock: `cycleDay(day)`, `seasonOfDay(day)`, `seasonStartDay(season)`, `roundOfCycleDay(cd)` (null on non-race days), `roundDayIndex(season, round)`, `phaseOfCycleDay(cd)`. Day 0 (bootstrap) is cycle day 28 of season 0, so its phase is `offseason`.
5. **`Venue`** gains the optional `weather: 'wet'|'dry'` field that §3.8 touring uses.
6. **`rng.js` extras:** `uniform(rng, lo, hi)` (U(lo,hi), one draw) and `compareIds(a, b)` (code-unit comparator for id tie-breaks). `pick` and `weightedPick` return `undefined` for an empty array and consume no draw. `weightedPick` treats negative weights as 0, falls back to a uniform pick if all weights are 0, and always consumes exactly one draw. `hash32` hashes UTF-16 code units.
7. **`engines/common.js` semantics:**
   - `rollDnf(rng, { base, reliability, consistency, crashBase })` consumes ONE draw. `pMech = base*(1.6 − reliability/100)` and `pCrash = crashBase*(1.5 − consistency/100)`; `u < pMech` gives `DNF_MECH`, `u < pMech + pCrash` gives `DNF_CRASH`. Example (GP race): `{ base: 0.03, crashBase: 0.015 }`; halve both for the sprint.
   - `awardTable` gives `table[i]` to the i-th FIN entrant in `order`. Ids absent from `statusMap` count as FIN. Only scoring ids are returned.
   - `sumPoints` returns keys in sorted order.
   - Extra exports: `clamp(x, lo, hi)` and `entrantPersonIds(entrant)` (works for driver, car and crew entrants).
