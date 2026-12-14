import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

import { mulberry32, rngFor } from '../../src/sim/rng.js';
import { render, ordinal, analyzeTemplate, flattenSlots, RenderError } from '../../src/sim/news/render.js';
import { eligible, chooseTemplate, recentWindow, emptyMemory, relaxedPool, ENTITY_COOLDOWN_DAYS, RECENT_STORE_MAX } from '../../src/sim/news/select.js';
import { toneFor, EVENT_TAXONOMY, TONES } from '../../src/sim/news/tone.js';
import { OUTLETS, pickOutlet, outletWeight } from '../../src/sim/news/outlets.js';
import { buildDigests } from '../../src/sim/news/digest.js';
import { generateNews, selectEvents, DAILY_CAP } from '../../src/sim/news/engine.js';
import { loadTemplates } from '../../scripts/sim/build-template-index.mjs';
import { lintCorpus, slotDictionary } from '../../scripts/sim/lint-templates.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const TEMPLATE_DIR = join(HERE, '..', '..', 'src', 'sim', 'news', 'templates');
const SCHEMA = JSON.parse(readFileSync(join(TEMPLATE_DIR, '_schema.json'), 'utf8'));
const FALLBACK = JSON.parse(readFileSync(join(TEMPLATE_DIR, '_fallback.json'), 'utf8'));
const DISCS = ['gp', 'endurance', 'rally', 'touring', 'drift'];
const pad = (n) => String(n).padStart(3, '0');

// ------------------------------------------------------------------ fixtures

/** A §4.5-compliant event file generated programmatically. */
function fixtureEventFile(event, { perDisc = false, quotes = 0 } = {}) {
  const [family, freq] = EVENT_TAXONOMY[event];
  const min = SCHEMA.minimums[freq];
  const tones = ['neutral', 'hype', 'dramatic'];
  const headlines = [];
  let n = 0;
  for (let i = 0; i < Math.max(min.headlines, 12); i++) {
    headlines.push({ id: `${event}.h.${pad(++n)}`, t: `{driver.last} [[wins|takes it|triumphs]] at {venue.name} (h${n})`, tones: [tones[i % 3]], needs: ['driver', 'venue'] });
  }
  if (perDisc) for (const d of DISCS) for (let i = 0; i < min.perDiscipline; i++) {
    headlines.push({ id: `${event}.h.${pad(++n)}`, t: `${d}: {driver.name} delivers for {team.name} (h${n})`, disc: [d], tones: ['neutral'] });
  }
  const ledes = Array.from({ length: min.ledes }, (_, i) => ({
    id: `${event}.l.${pad(i + 1)}`, t: `{driver.name} {?team.name: of {team.name}} won round {round} of the {league.name}, and {driver.he} [[celebrated|was delighted]] (l${i + 1}).`,
  }));
  const details = Array.from({ length: min.details }, (_, i) => ({
    id: `${event}.d.${pad(i + 1)}`, t: `{driver.His} result leaves {driver.him} {driver.pos.ord} on {driver.points} points (d${i + 1}).`,
  }));
  const qs = Array.from({ length: quotes }, (_, i) => ({ id: `${event}.q.${pad(i + 1)}`, t: `Event quote ${i + 1} for {venue.name}`, sentiment: 'elated' }));
  return { event, family, frequency: freq, headlines, ledes, details, quotes: qs };
}

function fixtureQuotes(speaker) {
  const quotes = [];
  let n = 0;
  for (const s of SCHEMA.sentiments) for (let i = 0; i < 15; i++) quotes.push({ id: `${speaker}.q.${pad(++n)}`, t: `A ${s} remark number ${i + 1} about {venue.name}`, sentiment: s });
  return { speaker, quotes };
}

function fixtureTemplates() {
  const events = {};
  for (const e of ['race_win', 'dominant_win', 'pole_position', 'signing', 'injury', 'leader_change']) events[e] = fixtureEventFile(e, { perDisc: SCHEMA.perDisciplineHeadlineEvents.includes(e) });
  const quotes = {};
  for (const s of SCHEMA.speakers) quotes[s] = fixtureQuotes(s);
  return { events, quotes, fallback: FALLBACK };
}

const PEOPLE = Array.from({ length: 40 }, (_, i) => ({
  id: `p${String(i + 1).padStart(5, '0')}`, name: `First${i} Last${i}`, first: `First${i}`, last: `Last${i}`, gender: i % 3 ? 'm' : 'f',
}));

function makeEvent(i, { type = 'race_win', tier = 1, discipline = 'gp', importance = 60, day = 1, person = PEOPLE[i % PEOPLE.length] } = {}) {
  return {
    id: `e${String(day).padStart(6, '0')}-${pad(i + 1)}`, day, type, leagueId: `${discipline}-${tier}`, discipline, tier, importance,
    entities: [person.id],
    data: {
      driver: { ...person, team: 'Basalt Racing', pos: (i % 12) + 1, points: 100 - i },
      team: { name: 'Basalt Racing', short: 'BAS', principal: 'Ilse Brandt' },
      venue: { name: `Venue ${i % 5}`, short: 'V' }, round: (i % 16) + 1, gap: '4.2s', margin: 'clear',
    },
  };
}

function dayOfEvents(day, n = 30) {
  const types = ['race_win', 'dominant_win', 'pole_position', 'signing', 'injury', 'leader_change', 'dnf_crash', 'bid_made'];
  return Array.from({ length: n }, (_, i) => makeEvent(i, {
    type: types[i % types.length], tier: (i % 4) + 1, discipline: DISCS[i % 5], importance: 20 + ((i * 37 + day * 11) % 80), day,
  }));
}

// ------------------------------------------------------------------ render

test('render: slots, modifiers, pronouns, variations, optional fragments', () => {
  const slots = flattenSlots({ driver: { last: 'Velde', name: 'Mara Velde', gender: 'f', pos: 3 }, team: { name: 'Basalt' }, round: 13, gap: '4.2s' });
  assert.equal(render('{driver.He} is {driver.pos.ord}; {driver.his} {round.ord} round; {team.name.upper} {driver.last.lower}', slots, mulberry32(1)),
    'She is third; her 13th round; BASALT velde');
  const m = { ...slots, 'driver.gender': 'm' };
  assert.equal(render('{driver.he} beat {driver.himself}', m, mulberry32(1)), 'He beat himself');
  assert.equal(render('{driver.pos.ord.Cap} place', slots, mulberry32(1)), 'Third place');
  assert.equal(ordinal(1), 'first'); assert.equal(ordinal(10), 'tenth'); assert.equal(ordinal(11), '11th');
  assert.equal(ordinal(13), '13th'); assert.equal(ordinal(21), '21st'); assert.equal(ordinal(22), '22nd'); assert.equal(ordinal(103), '103rd');
  // optional fragments
  assert.equal(render('{driver.name} {?team.name: of {team.name}} won.', slots, mulberry32(1)), 'Mara Velde of Basalt won.');
  assert.equal(render('{driver.name} {?rival.name: beat {rival.name}} won.', slots, mulberry32(1)), 'Mara Velde won.');
  // variations: seeded, deterministic, all options reachable
  const seen = new Set();
  for (let s = 0; s < 60; s++) seen.add(render('[[a|b|c]] {gap}', slots, mulberry32(s)));
  assert.deepEqual([...seen].sort(), ['A 4.2s', 'B 4.2s', 'C 4.2s']);
  assert.equal(render('[[x|y|z]]', slots, mulberry32(9)), render('[[x|y|z]]', slots, mulberry32(9)));
  // failures throw
  assert.throws(() => render('{rival.name} won', slots, mulberry32(1)), RenderError);
  assert.throws(() => render('{driver.he} won', { 'driver.name': 'X' }, mulberry32(1)), RenderError);
  assert.throws(() => render('{driver name} won', slots, mulberry32(1)), RenderError);
  assert.throws(() => render('[[a|b] won', slots, mulberry32(1)), RenderError);
  const a = analyzeTemplate('{driver.His} {?team.name: for {team.name}} [[a|{venue.name}]]');
  assert.deepEqual(a.required.sort(), ['driver.gender', 'venue.name']);
  assert.deepEqual(a.optional, ['team.name']);
  assert.deepEqual(analyzeTemplate('[[a|[[b|c]]]]').errors.length > 0, true);
});

// ------------------------------------------------------------------ engine output

test('generated news has no unresolved { or [[ over many days, events and both genders', () => {
  const T = fixtureTemplates();
  let memory = emptyMemory();
  let total = 0;
  for (let day = 1; day <= 30; day++) {
    const { items, memory: m } = generateNews(dayOfEvents(day, 40), { season: 1, newsMemory: memory }, rngFor(7, day, 'news'), T);
    memory = m;
    for (const it of items) {
      total++;
      for (const s of [it.headline, it.body]) {
        assert.equal(typeof s, 'string');
        assert.ok(s.length > 0);
        assert.ok(!/[{}]|\[\[|\]\]/.test(s), `unresolved syntax in ${it.id}: ${s}`);
      }
      assert.match(it.id, /^n\d{6}-\d{3}$/);
      assert.ok(it.templateIds.length >= 2);
      assert.ok(OUTLETS.some((o) => o.id === it.outletId));
      assert.ok(TONES.includes(it.tone));
    }
  }
  assert.ok(total > 300);
});

test('body composition: T1 gets lede + 2 details (+ optional quote), T2 1 detail, quotes attributed', () => {
  const T = fixtureTemplates();
  let quotes = 0;
  for (let i = 0; i < 40; i++) {
    const e1 = makeEvent(i, { tier: 1, day: 3 });
    const e2 = { ...makeEvent(i + 100, { tier: 2, day: 3 }), id: `x${i}` };
    const { items } = generateNews([e1, e2], { season: 1 }, mulberry32(i), T);
    const t1 = items.find((x) => x.tier === 1);
    const t2 = items.find((x) => x.tier === 2);
    const p1 = t1.body.split('\n\n');
    const p2 = t2.body.split('\n\n');
    assert.ok(p1.length === 3 || p1.length === 4, `T1 paragraphs ${p1.length}`);
    assert.ok(p2.length === 2 || p2.length === 3, `T2 paragraphs ${p2.length}`);
    for (const p of [p1[3], p2[2]].filter(Boolean)) { quotes++; assert.match(p, /^"[A-Z][^"]*[,!?]" (said .+|.+ (said|told)( .+)?)\.$/); }
  }
  assert.ok(quotes > 15 && quotes < 65, `quote rate ${quotes}/80`);
});

test('anti-repeat LRU: no headline id repeats within the window (memory carried across days)', () => {
  const T = fixtureTemplates();
  for (const h of T.events.race_win.headlines) h.tones = ['neutral']; // one constant pool (no outlet voice switch)
  const pool = eligible(T.events.race_win.headlines, { tone: 'neutral', discipline: 'gp', tier: 1, slots: flattenSlots(makeEvent(0).data) });
  const window = recentWindow(pool.length);
  assert.ok(pool.length >= 8 && window >= 3);
  let memory = emptyMemory();
  const chosen = [];
  for (let day = 1; day <= 120; day++) {
    const ev = makeEvent(day, { day, person: { ...PEOPLE[0], id: `pX${day}` } });
    const { items, memory: m } = generateNews([ev], { season: 1, newsMemory: memory }, rngFor(11, day, 'news'), T);
    memory = m;
    chosen.push(items[0].templateIds[0]);
  }
  for (let i = 0; i < chosen.length; i++) {
    const prev = chosen.slice(Math.max(0, i - window), i);
    assert.ok(!prev.includes(chosen[i]), `headline ${chosen[i]} repeated within ${window} at pick ${i}`);
  }
  assert.ok(new Set(chosen).size >= pool.length - 1, 'rotation covers the pool');
  // the memory list is bounded by the window
  for (const list of Object.values(memory.recent)) assert.ok(list.length <= RECENT_STORE_MAX);
});

test('chooseTemplate: LRU fallback when every item is recent, entity cooldown, one draw', () => {
  const pool = [{ id: 'a.h.001', t: 'A' }, { id: 'a.h.002', t: 'B' }];
  const memory = { recent: { k: ['a.h.001', 'a.h.002'] }, entityRecent: {} };
  const c = chooseTemplate(pool, { poolKey: 'k', day: 5 }, memory, mulberry32(1));
  assert.equal(c.id, 'a.h.002', 'least recently used item');
  assert.deepEqual(memory.recent.k, ['a.h.002', 'a.h.001']);
  // entity cooldown: p1 saw x.h.001 recently ⇒ x.h.002 is preferred, unless outside 60 days
  const pool3 = [{ id: 'x.h.001', t: 'x' }, { id: 'x.h.002', t: 'y' }, { id: 'x.h.003', t: 'z' }, { id: 'x.h.004', t: 'w' }];
  for (let s = 0; s < 20; s++) {
    const mem = { recent: {}, entityRecent: { p1: { 'x.h.001': 10, 'x.h.003': 12, 'x.h.004': 15 } } };
    assert.equal(chooseTemplate(pool3, { poolKey: 'q', leadEntity: 'p1', day: 20 }, mem, mulberry32(s)).id, 'x.h.002');
    assert.equal(mem.entityRecent.p1['x.h.002'], 20);
  }
  const old = { recent: {}, entityRecent: { p1: { 'x.h.001': 1, 'x.h.002': 1, 'x.h.003': 1 } } };
  const picks = new Set();
  for (let s = 0; s < 40; s++) picks.add(chooseTemplate(pool3, { poolKey: 'q', leadEntity: 'p1', day: 1 + ENTITY_COOLDOWN_DAYS }, structuredClone(old), mulberry32(s)).id);
  assert.ok(picks.size >= 3, 'cooldown expires after 60 days');
  let draws = 0;
  const counting = () => { draws++; return 0.5; };
  chooseTemplate(pool3, { poolKey: 'z', day: 1 }, emptyMemory(), counting);
  assert.equal(draws, 1);
});

test('deterministic: same inputs → deep-equal output; input world untouched; different seeds differ', () => {
  const T = fixtureTemplates();
  const world = { season: 2, newsMemory: { recent: { 'race_win|headlines|gp': ['race_win.h.001'] }, entityRecent: {} } };
  const snapshot = structuredClone(world);
  const evs = dayOfEvents(4, 50);
  const a = generateNews(evs, world, rngFor(42, 4, 'news'), T);
  const b = generateNews(structuredClone(evs), structuredClone(world), rngFor(42, 4, 'news'), T);
  assert.deepEqual(a, b);
  assert.deepEqual(world, snapshot, 'world not mutated');
  const c = generateNews(evs, world, rngFor(43, 4, 'news'), T);
  assert.notDeepEqual(a.items.map((x) => x.headline), c.items.map((x) => x.headline));
  // adding an unrelated event does not change another event's clipping
  const extra = { ...makeEvent(99, { day: 4, importance: 99, type: 'signing' }), id: 'e000004-999' };
  const d = generateNews([...evs, extra], world, rngFor(42, 4, 'news'), T);
  const target = a.items.find((x) => x.eventType === 'leader_change');
  const same = d.items.find((x) => x.eventType === 'leader_change' && x.entities[0] === target.entities[0] && x.importance === target.importance);
  assert.equal(same.headline, target.headline);
});

// ------------------------------------------------------------------ filter & budget

test('per-day cap is 70, lowest importance dropped first; T3/T4 only as digests; market ≥ 25', () => {
  const T = fixtureTemplates();
  const evs = Array.from({ length: 200 }, (_, i) => makeEvent(i, { tier: (i % 2) + 1, discipline: DISCS[i % 5], importance: 30 + (i % 70), day: 2 }));
  const kept = selectEvents(evs);
  assert.equal(DAILY_CAP, 70);
  assert.equal(kept.length, 70);
  const minKept = Math.min(...kept.map((e) => e.importance));
  const dropped = evs.filter((e) => !kept.includes(e));
  assert.ok(dropped.every((e) => e.importance <= minKept));
  const { items } = generateNews(evs, { season: 1 }, mulberry32(5), T);
  assert.equal(items.length, 70);
  assert.equal(new Set(items.map((x) => x.id)).size, 70);
  for (let i = 1; i < items.length; i++) assert.ok(items[i - 1].importance >= items[i].importance);

  const mixed = [
    makeEvent(0, { tier: 1, importance: 29 }), // dropped (< 30)
    makeEvent(1, { tier: 2, importance: 30 }), // kept
    makeEvent(2, { tier: 3, importance: 90 }), // digest only
    makeEvent(3, { tier: 3, importance: 50, type: 'dominant_win' }), // same league → same digest
    makeEvent(4, { tier: 4, importance: 10, discipline: 'rally' }), // digest even at low importance
    makeEvent(5, { tier: 3, importance: 80, type: 'injury' }), // T3 non-win → no own item
    makeEvent(6, { tier: 4, importance: 25, type: 'signing' }), // market ≥ 25 kept at any tier
    makeEvent(7, { tier: 1, importance: 24, type: 'bid_made' }), // market < 25 dropped
  ];
  const sel = selectEvents(mixed);
  const types = sel.map((e) => `${e.type}:${e.leagueId}`).sort();
  assert.deepEqual(types, ['race_win:gp-2', 'signing:gp-4', 'tier_roundup:gp-3', 'tier_roundup:rally-4']);
  const digest = sel.find((e) => e.leagueId === 'gp-3');
  assert.match(digest.data.winners.list, /Last2 \(Basalt Racing\) and Last3|First2 Last2 \(Basalt Racing\) and First3 Last3 \(Basalt Racing\)/);
  assert.equal(digest.data.winners.count, 2);
  assert.equal(digest.importance, 90);
  assert.equal(buildDigests([makeEvent(9, { tier: 3, type: 'injury' })]).length, 0);
});

// ------------------------------------------------------------------ selection relaxation, tone, outlets

test('relaxation: tone → neutral → generic → _fallback; unknown event types still produce a clipping', () => {
  const T = fixtureTemplates();
  const slots = flattenSlots(makeEvent(0).data);
  const r1 = relaxedPool(T.events.race_win.headlines, FALLBACK.headlines, { tone: 'somber', discipline: 'gp', tier: 1, slots });
  assert.equal(r1.source, 'event'); assert.equal(r1.relaxed, 1);
  assert.ok(r1.pool.every((t) => (t.tones || ['neutral']).includes('neutral')));
  const r2 = relaxedPool([], FALLBACK.headlines, { tone: 'hype', discipline: 'gp', tier: 1, slots: {} });
  assert.equal(r2.source, 'fallback');
  assert.ok(r2.pool.length >= 1);
  const ev = { ...makeEvent(0), type: 'season_recap', importance: 70 };
  const { items } = generateNews([ev], { season: 1 }, mulberry32(1), T);
  assert.equal(items.length, 1);
  assert.ok(items[0].templateIds.every((id) => id.startsWith('_fallback.')));
  assert.ok(!/[{}]/.test(items[0].headline + items[0].body));
  // even with no templates at all
  const bare = generateNews([ev], {}, mulberry32(1), {});
  assert.equal(bare.items[0].headline, 'Paddock notebook');
});

test('disc / tier / when / needs filters', () => {
  const slots = flattenSlots({ driver: { name: 'A B', last: 'B' }, margin: 'close', isLeader: false });
  const pool = [
    { id: 'x.h.001', t: '{driver.last}', disc: ['drift'] },
    { id: 'x.h.002', t: '{driver.last}', tiers: [3, 4] },
    { id: 'x.h.003', t: '{driver.last}', when: { margin: ['close', 'photo'], isLeader: [false] } },
    { id: 'x.h.004', t: '{driver.last}', when: { margin: ['dominant'] } },
    { id: 'x.h.005', t: '{rival.last}' },
    { id: 'x.h.006', t: 'plain', needs: ['venue'] },
    { id: 'x.h.007', t: 'plain', needs: ['driver'], when: { streak: [3] } },
    { id: 'x.h.008', t: '{driver.last}', disc: ['gp', 'touring'] },
  ];
  assert.deepEqual(eligible(pool, { tone: 'neutral', discipline: 'gp', tier: 1, slots }).map((t) => t.id), ['x.h.003', 'x.h.008']);
  assert.deepEqual(eligible(pool, { tone: 'neutral', discipline: 'drift', tier: 3, slots }).map((t) => t.id), ['x.h.001', 'x.h.002', 'x.h.003']);
  assert.deepEqual(eligible(pool, { tone: 'hype', discipline: 'gp', tier: 1, slots }), []);
});

test('toneFor rules', () => {
  const t = (type, data = {}) => toneFor({ type, data });
  assert.equal(t('dominant_win'), 'hype');
  assert.equal(t('race_win', { margin: 'dominant' }), 'hype');
  assert.equal(t('record_broken'), 'hype');
  assert.equal(t('race_win', { isFinalRound: true }), 'dramatic');
  assert.equal(t('cl_upset'), 'dramatic');
  assert.equal(t('drift_omt'), 'dramatic');
  assert.equal(t('sacking'), 'critical');
  assert.equal(t('dnf_crash'), 'critical');
  assert.equal(t('dnf_crash', { atFault: false }), 'neutral');
  assert.equal(t('relegation_confirmed'), 'critical');
  assert.equal(t('injury'), 'somber');
  assert.equal(t('rumour_linked'), 'speculative');
  assert.equal(t('bid_made'), 'speculative');
  assert.equal(t('race_win'), 'neutral');
});

test('outlets: 14 fictional outlets, focus-weighted, never off-discipline, voice switch', () => {
  assert.equal(OUTLETS.length, 14);
  assert.equal(new Set(OUTLETS.map((o) => o.id)).size, 14);
  const gpWin = { type: 'race_win', discipline: 'gp', tier: 1, data: {} };
  const counts = {};
  for (let s = 0; s < 2000; s++) { const o = pickOutlet(gpWin, 'neutral', mulberry32(s)); counts[o.id] = (counts[o.id] || 0) + 1; }
  assert.deepEqual(Object.keys(counts).sort(), ['apex-wire', 'pit-lane-gazette']);
  assert.ok(counts['pit-lane-gazette'] > counts['apex-wire']);
  assert.equal(outletWeight(OUTLETS.find((o) => o.id === 'paddock-whispers'), { type: 'bid_made', data: {} }, 'speculative'), 8);
  assert.equal(outletWeight(OUTLETS.find((o) => o.id === 'tyre-smoke'), gpWin, 'hype'), 0);
  // Paddock Whispers switches a speculative rumour to its wry voice when ≥ 3 wry headlines are eligible
  const T = fixtureTemplates();
  T.events.bid_made = fixtureEventFile('bid_made');
  for (const h of T.events.bid_made.headlines) h.tones = ['speculative', 'wry'];
  const tones = new Set();
  for (let s = 0; s < 60; s++) {
    const { items } = generateNews([makeEvent(0, { type: 'bid_made', importance: 60 })], { season: 1 }, mulberry32(s), T);
    tones.add(`${items[0].outletId}:${items[0].tone}`);
  }
  assert.ok(tones.has('paddock-whispers:wry'));
  assert.ok([...tones].filter((x) => !x.startsWith('paddock-whispers')).every((x) => x.endsWith(':speculative')));
});

// ------------------------------------------------------------------ schema, taxonomy, linter

test('_schema.json documents the full slot dictionary and the 81-event taxonomy', () => {
  assert.equal(Object.keys(SCHEMA.events).length, 81);
  assert.deepEqual(Object.fromEntries(Object.entries(EVENT_TAXONOMY).map(([k, [family, frequency]]) => [k, { family, frequency }])), SCHEMA.events);
  const { known } = slotDictionary(SCHEMA);
  const standard = [
    ...['driver', 'rival', 'teammate', 'codriver'].flatMap((r) => ['name', 'first', 'last', 'nat', 'natAdj', 'number', 'age', 'team', 'pos', 'points'].map((k) => `${r}.${k}`)),
    ...['team', 'from_team', 'to_team'].flatMap((r) => ['name', 'short', 'principal', 'country'].map((k) => `${r}.${k}`)),
    ...['name', 'short', 'country', 'surface', 'hours', 'stages', 'circuit'].map((k) => `venue.${k}`),
    ...['league', 'from_league', 'to_league'].flatMap((r) => ['name', 'short', 'tierName'].map((k) => `${r}.${k}`)),
    'discipline.noun', 'discipline.lower', 'round', 'rounds.left', 'season.label', 'year', 'gap', 'margin', 'points', 'points.behind',
    'streak', 'wins', 'starts', 'kg', 'score', 'fee', 'salary', 'years', 'grid', 'stage', 'winners.list', 'nation', 'outlet.name',
  ];
  for (const s of standard) assert.ok(known.has(s), `slot ${s} documented`);
  for (const g of Object.values(SCHEMA.slots.groups)) for (const v of Object.values(g.keys)) assert.ok(v.desc && v.example !== undefined);
  for (const v of Object.values(SCHEMA.slots.scalars)) assert.ok(v.desc && v.example !== undefined);
});

function writeCorpus(files) {
  const dir = mkdtempSync(join(tmpdir(), 'news-lint-'));
  writeFileSync(join(dir, '_schema.json'), JSON.stringify(SCHEMA));
  writeFileSync(join(dir, '_fallback.json'), JSON.stringify(FALLBACK));
  for (const [rel, json] of Object.entries(files)) {
    mkdirSync(join(dir, dirname(rel)), { recursive: true });
    writeFileSync(join(dir, rel), typeof json === 'string' ? json : JSON.stringify(json));
  }
  return dir;
}

function lintFiles(files, opts) {
  const dir = writeCorpus(files);
  try {
    const loaded = loadTemplates(dir);
    const res = lintCorpus(loaded, opts);
    const byRel = Object.fromEntries(res.reports.map((r) => [r.rel, r]));
    return { ...res, byRel, loaded };
  } finally { rmSync(dir, { recursive: true, force: true }); }
}

test('linter: compliant fixtures pass; fallback passes', () => {
  const res = lintFiles({
    'race/race_win.json': fixtureEventFile('race_win', { perDisc: true, quotes: 2 }),
    'transfer/signing.json': fixtureEventFile('signing'),
    'arc/title_clinch.json': fixtureEventFile('title_clinch'),
    'discipline/drift_omt.json': fixtureEventFile('drift_omt'),
    'quotes/driver.json': fixtureQuotes('driver'),
  });
  for (const r of res.reports) assert.deepEqual(r.errors, [], `${r.rel}: ${r.errors.join('; ')}`);
  assert.equal(res.corpus.errors.length, 0);
  assert.ok(res.corpus.warnings.some((w) => /missing/.test(w)), 'missing files are warnings when not strict');
  const strict = lintFiles({ 'transfer/signing.json': fixtureEventFile('signing') }, { strict: true });
  assert.ok(strict.corpus.errors.some((e) => /event file\(s\) missing/.test(e)));
  assert.ok(strict.corpus.errors.some((e) => /strings < 3600/.test(e)));
});

test('linter: enforces §4.5 minimums, unique ids, valid tones/disc/tiers, known slots in needs and text', () => {
  const short = fixtureEventFile('race_win', { perDisc: true });
  short.headlines = short.headlines.filter((h) => !(h.disc || ['*']).includes('rally') || h.id.endsWith('1'));
  short.ledes = short.ledes.slice(0, 5);
  short.details = short.details.slice(0, 3);
  const bad = fixtureEventFile('signing');
  bad.headlines[0].tones = ['angry'];
  bad.headlines[1].disc = ['karting'];
  bad.headlines[2].tiers = [5];
  bad.headlines[3].needs = ['driver.shoeSize'];
  bad.headlines[4].t = '{driver.nickname} signs';
  bad.headlines[5].id = 'signing.x.1';
  bad.headlines[6].when = { margin: ['huge'] };
  bad.headlines[7].t = '[[a|b] broken';
  bad.ledes[1].id = bad.ledes[0].id; // duplicate within file
  const oneTone = fixtureEventFile('renewal');
  for (const h of oneTone.headlines) h.tones = ['neutral'];
  oneTone.ledes[0].tones = ['hype'];
  const dupAcross = fixtureEventFile('release');
  dupAcross.headlines[0].id = 'signing.h.010';
  const q = fixtureQuotes('principal');
  q.quotes = q.quotes.filter((x) => x.sentiment !== 'ominous' || x.id.endsWith('0'));
  q.quotes[0].sentiment = 'smug';
  const res = lintFiles({
    'race/race_win.json': short,
    'transfer/signing.json': bad,
    'transfer/renewal.json': oneTone,
    'transfer/release.json': dupAcross,
    'race/wrong_dir.json': { ...fixtureEventFile('injury') },
    'race/not_an_event.json': { ...fixtureEventFile('race_win'), event: 'not_an_event' },
    'quotes/principal.json': q,
    'arc/broken.json': '{ not json',
  });
  const errs = (rel) => res.byRel[rel].errors.join('\n');
  assert.match(errs('race/race_win.json'), /rally-specific headlines \d < 6/);
  assert.match(errs('race/race_win.json'), /ledes 5 < 24/);
  assert.match(errs('race/race_win.json'), /details 3 < 12/);
  const s = errs('transfer/signing.json');
  assert.match(s, /invalid tone 'angry'/);
  assert.match(s, /invalid disc 'karting'/);
  assert.match(s, /invalid tier 5/);
  assert.match(s, /needs references unknown slot 'driver.shoeSize'/);
  assert.match(s, /unknown slot \{driver.nickname\}/);
  assert.match(s, /id must look like signing.h.001/);
  assert.match(s, /when.margin value "huge"/);
  assert.match(s, /syntax/);
  assert.match(errs('transfer/renewal.json'), /headlines cover 1 tone\(s\) < 3/);
  assert.match(errs('transfer/renewal.json'), /tone 'hype' is used but has 0 headline/);
  assert.match(errs('race/wrong_dir.json'), /must live at misfortune\/injury.json/);
  assert.match(errs('race/not_an_event.json'), /unknown event 'not_an_event'/);
  assert.match(errs('quotes/principal.json'), /sentiment 'ominous' has \d quote\(s\) < 15/);
  assert.match(errs('quotes/principal.json'), /valid sentiment/);
  assert.match(errs('arc/broken.json'), /invalid JSON/);
  const dupErrors = res.loaded.errors.filter((e) => /duplicate template id/.test(e));
  assert.ok(dupErrors.some((e) => e.includes("'signing.l.001'")));
  assert.ok(dupErrors.some((e) => e.includes("'signing.h.010'")));
  assert.ok(res.corpus.errors.some((e) => /duplicate template id/.test(e)));
});
