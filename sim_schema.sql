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
