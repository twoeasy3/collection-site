// News engine: SimEvent[] → NewsItem[] (DESIGN.md §4.1). No LLM: composable clippings from JSON template pools.
// Pure ES module: no Worker, DOM or Node APIs.
//
// generateNews(events, world, rng, templates, opts?) → { items, memory }
//   events     SimEvent[] of one day (slot values pre-resolved in event.data, nested or flat dotted keys)
//   world      read-only: newsMemory, season, dayIndex, universeSeed; people/teams only to fill missing person/team slots
//   rng        rngFor(seed, day, 'news'). ONE draw is taken from it to derive a base seed; every event part then gets its
//              own stream mulberry32(hash32(`${base}|news:${event.id}:${part}`)), so adding an event never shifts another.
//   templates  the generated index (`TEMPLATES` from templates/_index.generated.js, or the module namespace):
//              { events: { [type]: EventFile }, quotes: { [speaker]: QuoteFile }, fallback: FallbackFile }
//   opts       { dayIndex?, season? } (defaults: max event.day, world.season)
// The input world is NOT mutated; the caller stores the returned `memory` as world.newsMemory.

import { mulberry32, hash32, compareIds, weightedPick } from '../rng.js';
import { BASE_YEAR, DISCIPLINE_META, LEAGUE_BY_ID, GOVERNING_BODY, ROUNDS_PER_SEASON, parseLeagueId, seasonLabel } from '../config/universe.js';
import { render, flattenSlots, isPresent } from './render.js';
import { toneFor, familyOf, MARKET_FAMILIES, sentimentsFor, speakersFor } from './tone.js';
import { pickOutlet } from './outlets.js';
import { eligible, relaxedPool, chooseTemplate, emptyMemory, pruneMemory } from './select.js';
import { buildDigests, isDigestEvent } from './digest.js';

export const DAILY_CAP = 70;
export const IMPORTANCE_MIN = 30;          // T1/T2 and universe-wide events
export const MARKET_IMPORTANCE_MIN = 25;   // transfer/ and rumour/ families, any tier
export const DETAILS_BY_TIER = Object.freeze({ 1: 2, 2: 1, 3: 0, 4: 0 });
export const DETAILS_UNIVERSE_WIDE = 1;    // tier null (cross events, window news)
export const QUOTE_P = 0.5;                // T1/T2 only
/** Parts recorded in memory.entityRecent (per-entity 60-day rule); limited to keep world:meta small. */
export const STAMPED_PARTS = Object.freeze(['headlines', 'ledes']);

const LAST_RESORT = Object.freeze({ headlines: 'Paddock notebook', ledes: 'The paddock had plenty to talk about today.' });
const PERSON_ROOTS = ['driver', 'rival', 'teammate', 'codriver', 'replacement', 'leader'];
const TEAM_ROOTS = ['team', 'from_team', 'to_team', 'rival_team'];

// ---- quote suitability (T9 news-quality pass): a quote must match the story, not just its sentiment.
// Quotes carry no topic tag, so contract / staying / injury talk is recognised from the text and allowed only on
// events where it makes sense (e.g. no "signing on for another chapter here" under a team one-two or a buyout).
const QUOTE_TOPICS = Object.freeze([
  // staying with the current team: renewals and sagas that end with the driver staying
  { re: /another chapter here|signing on for|\bstay(?:ing)? (?:here|put|with (?:us|this team))\b/i,
    ok: (type) => type === 'renewal' || type === 'saga_end_stays' || type === 'contract_rebel' },
  // the speaker's team holds the contract (fending off interest)
  { re: /under contract with us/i,
    ok: (type) => ['rumour_linked', 'bid_rejected', 'saga_update', 'saga_end_stays', 'counter_offer', 'contract_rebel', 'renewal'].includes(type) },
  // generic contract / deal talk: market stories only
  { re: /\bcontracts?\b|\bsign(?:ed|ing|s)?\b|\brenew(?:al|ed|ing)?\b|\bnew deal\b|\bextension\b|\bmy manager\b/i,
    ok: (type) => MARKET_FAMILIES.includes(familyOf(type)) },
  // injuries, medical and crash-safety talk: misfortune stories only
  { re: /\binjur(?:y|ies|ed)\b|\bhospital\b|\bmedical\b|\bunharmed\b|\bwalked away\b|\bsafety measures\b|\brehab/i,
    ok: (type) => familyOf(type) === 'misfortune' || type === 'dnf_crash' || type === 'rivalry_flashpoint' },
]);

/** true when a quote template's content suits the event type (sentiment/needs/disc are checked by `eligible`). */
export function quoteSuits(tpl, eventType) {
  const text = (tpl && tpl.t) || '';
  for (const topic of QUOTE_TOPICS) if (topic.re.test(text) && !topic.ok(eventType)) return false;
  return true;
}

/** Accepts TEMPLATES, the module namespace ({ TEMPLATES } / { default }), or a partial object. */
export function normalizeTemplates(t) {
  const src = t && (t.TEMPLATES || (t.default && t.default.events ? t.default : t));
  return { events: (src && src.events) || {}, quotes: (src && src.quotes) || {}, fallback: (src && src.fallback) || {} };
}

const byImportance = (a, b) => (b.importance || 0) - (a.importance || 0) || compareIds(String(a.id), String(b.id));

/**
 * §4.1 step 2: keep T1/T2 (and universe-wide) events with importance ≥ 30, one digest per tier 3/4 league,
 * market events (transfer/, rumour/) with importance ≥ 25; cap at DAILY_CAP, lowest importance dropped first.
 * Returned in publication order: importance desc, then id.
 */
export function selectEvents(events, cap = DAILY_CAP) {
  const kept = [];
  for (const ev of events) {
    const fam = familyOf(ev.type);
    const imp = ev.importance || 0;
    if (MARKET_FAMILIES.includes(fam)) { if (imp >= MARKET_IMPORTANCE_MIN) kept.push(ev); continue; }
    if (isDigestEvent(ev)) continue;
    if (imp >= IMPORTANCE_MIN) kept.push(ev);
  }
  kept.push(...buildDigests(events));
  kept.sort(byImportance);
  return kept.slice(0, cap);
}

/** Event → flat slot map, with engine defaults (discipline, league, season, year) and person/team lookups for missing keys. */
export function buildSlots(event, world = {}, season) {
  const s = flattenSlots(event.data || {});
  const setIfAbsent = (k, v) => { if (!isPresent(s[k]) && isPresent(v)) s[k] = v; };
  const lg = event.leagueId ? LEAGUE_BY_ID[event.leagueId] : null;
  const disc = event.discipline || (lg && lg.discipline) || null;
  if (disc && DISCIPLINE_META[disc]) {
    const m = DISCIPLINE_META[disc];
    setIfAbsent('discipline.noun', m.noun);
    setIfAbsent('discipline.lower', m.noun.toLowerCase());
    setIfAbsent('discipline.trophy', m.trophy);
  }
  if (lg) {
    setIfAbsent('league.id', lg.id);
    setIfAbsent('league.name', lg.name);
    setIfAbsent('league.short', lg.short);
    setIfAbsent('league.tierName', lg.tierKind);
    setIfAbsent('league.tier', lg.tier);
  }
  if (Number.isInteger(season)) {
    if (disc && DISCIPLINE_META[disc] && season >= 0) setIfAbsent('season.label', seasonLabel(disc, season));
    setIfAbsent('year', BASE_YEAR + season);
  }
  setIfAbsent('rounds.total', ROUNDS_PER_SEASON);
  const people = world.people || {};
  const teams = world.teams || {};
  for (const r of PERSON_ROOTS) {
    const p = people[s[`${r}.id`]];
    if (!p) continue;
    setIfAbsent(`${r}.name`, p.name);
    setIfAbsent(`${r}.first`, p.first);
    setIfAbsent(`${r}.last`, p.last);
    setIfAbsent(`${r}.gender`, p.gender);
    setIfAbsent(`${r}.number`, p.number);
    if (Number.isInteger(season) && Number.isFinite(p.birthYear)) setIfAbsent(`${r}.age`, BASE_YEAR + season - p.birthYear);
    if (p.teamId && teams[p.teamId]) setIfAbsent(`${r}.team`, teams[p.teamId].name);
  }
  for (const r of TEAM_ROOTS) {
    const t = teams[s[`${r}.id`]];
    if (!t) continue;
    setIfAbsent(`${r}.name`, t.name);
    setIfAbsent(`${r}.short`, t.short);
    setIfAbsent(`${r}.principal`, t.principal);
  }
  return s;
}

function speakerSlots(slots, speaker) {
  const out = { ...slots };
  if (speaker === 'driver' || speaker === 'rival') {
    for (const k of Object.keys(slots)) if (k.startsWith(`${speaker}.`)) out[`speaker.${k.slice(speaker.length + 1)}`] = slots[k];
    if (slots[`${speaker}.team`] && !out['speaker.role']) out['speaker.role'] = `the ${slots[`${speaker}.team`]} driver`;
  } else if (speaker === 'principal') {
    out['speaker.name'] = slots['team.principal'];
    if (slots['team.name']) out['speaker.role'] = `${slots['team.name']} team principal`;
    if (slots['team.principalGender']) out['speaker.gender'] = slots['team.principalGender'];
  } else if (speaker === 'steward') {
    out['speaker.name'] = `a ${GOVERNING_BODY.short} steward`;
  }
  return out;
}

function attribute(q, slots, rng) {
  let text = q.trim().replace(/^["“]+|["”]+$/g, '').trim();
  const endsStrong = /[!?]$/.test(text);
  text = text.replace(/[.,;:]+$/, '');
  const p = endsStrong ? '' : ',';
  const name = slots['speaker.name'];
  const variants = [`"${text}${p}" said ${name}.`, `"${text}${p}" ${name} said.`];
  if (slots['outlet.name']) variants.push(`"${text}${p}" ${name} told ${slots['outlet.name']}.`);
  if (slots['speaker.role'] && !/^a /.test(name)) variants.push(`"${text}${p}" said ${name}, ${slots['speaker.role']}.`);
  const out = variants[Math.floor(rng() * variants.length)];
  return out.charAt(0) === '"' ? `"${out.charAt(1).toUpperCase()}${out.slice(2)}` : out;
}

/**
 * Compose one NewsItem (§4.1 step 3). Mutates `memory`.
 * @returns {object} NewsItem without id
 */
export function composeItem(event, { world = {}, templates, memory, base, day, season }) {
  const T = normalizeTemplates(templates);
  const file = T.events[event.type] || {};
  const fb = T.fallback || {};
  const streamFor = (part) => mulberry32(hash32(`${base}|news:${event.id}:${part}`));
  const slots = buildSlots(event, world, season);
  const lg = event.leagueId ? parseLeagueId(event.leagueId) : null;
  const discipline = event.discipline || (lg && lg.discipline) || null;
  const tier = event.tier ?? (lg && lg.tier) ?? null;
  const lead = (event.entities && event.entities[0]) || slots['driver.id'] || slots['team.id'] || null;
  const discKey = discipline || '*';

  let tone = toneFor(event);
  const outlet = pickOutlet(event, tone, streamFor('outlet'));
  slots['outlet.name'] = outlet.name;
  const baseCtx = { discipline, tier, slots };
  if (outlet.voice !== 'neutral' && outlet.voice !== tone) {
    if (eligible(file.headlines, { ...baseCtx, tone: outlet.voice }).length >= 3) tone = outlet.voice;
  }
  const ctx = { ...baseCtx, tone };
  const templateIds = [];

  const pickPart = (part, rngTag = part) => {
    const rng = streamFor(rngTag);
    const { pool, source } = relaxedPool(file[part], fb[part], ctx);
    if (pool.length) {
      const poolKey = `${source === 'fallback' ? '_fallback' : event.type}|${part}|${discKey}`;
      const tpl = chooseTemplate(pool, { poolKey, leadEntity: lead, day, stampEntity: STAMPED_PARTS.includes(part) }, memory, rng);
      try {
        const text = render(tpl, slots, rng);
        templateIds.push(tpl.id);
        return text;
      } catch {
        // Eligibility guarantees slots; a malformed template falls through to the fallback pool.
        const fpool = eligible(fb[part], { ...ctx, tone: null }).filter((t) => t.id !== tpl.id);
        const f = chooseTemplate(fpool, { poolKey: `_fallback|${part}|${discKey}`, leadEntity: lead, day, stampEntity: false }, memory, rng);
        if (f) {
          try { const text = render(f, slots, rng); templateIds.push(f.id); return text; } catch { /* last resort below */ }
        }
      }
    }
    return LAST_RESORT[part] || null;
  };

  const headline = pickPart('headlines');
  const paragraphs = [pickPart('ledes')];
  const nDetails = tier == null ? DETAILS_UNIVERSE_WIDE : (DETAILS_BY_TIER[tier] ?? 0);
  for (let i = 0; i < nDetails; i++) {
    const before = templateIds.length;
    const d = pickPart('details', `details:${i}`);
    if (!d || templateIds.length === before) continue;
    if (paragraphs.includes(d)) templateIds.length = before;
    else paragraphs.push(d);
  }

  // Optional quote (T1/T2 at 50%).
  const qrng = streamFor('quote');
  if ((tier === 1 || tier === 2) && qrng() < QUOTE_P) {
    const speakers = speakersFor(event, slots);
    const speaker = weightedPick(qrng, speakers, (s) => (s === 'driver' ? 3 : s === 'principal' ? 2 : 1));
    if (speaker) {
      const qs = speakerSlots(slots, speaker);
      if (isPresent(qs['speaker.name'])) {
        const qctx = { discipline, tier, slots: qs, tone: null, sentiments: sentimentsFor(event, speaker), speaker };
        const suits = (t) => quoteSuits(t, event.type);
        let pool = eligible(file.quotes, qctx).filter(suits);
        let poolKey = `${event.type}|quotes|${discKey}`;
        if (!pool.length) { pool = eligible(T.quotes[speaker] && T.quotes[speaker].quotes, qctx).filter(suits); poolKey = `quotes:${speaker}|quotes|${discKey}`; }
        if (!pool.length) { pool = eligible(fb.quotes, qctx).filter(suits); poolKey = `_fallback|quotes|${discKey}`; }
        const tpl = chooseTemplate(pool, { poolKey, leadEntity: lead, day, stampEntity: false }, memory, qrng);
        if (tpl) {
          try {
            paragraphs.push(attribute(render(tpl, qs, qrng), qs, qrng));
            templateIds.push(tpl.id);
          } catch { /* skip the quote */ }
        }
      }
    }
  }

  return {
    dayIndex: day,
    season,
    discipline,
    leagueId: event.leagueId || null,
    tier,
    eventType: event.type,
    tone,
    outletId: outlet.id,
    importance: Math.max(0, Math.min(100, Math.round(event.importance || 0))),
    headline,
    body: paragraphs.filter(Boolean).join('\n\n'),
    entities: [...new Set(event.entities || [])],
    templateIds,
  };
}

const pad = (n, w) => String(n).padStart(w, '0');

/**
 * §4.1: filter/budget → compose → memory. Deterministic for equal inputs.
 * @returns {{ items: object[], memory: { recent:Record<string,string[]>, entityRecent:Record<string,Record<string,number>> } }}
 */
export function generateNews(events, world = {}, rng, templates, opts = {}) {
  const evs = Array.isArray(events) ? events : [];
  const memory = world.newsMemory ? JSON.parse(JSON.stringify(world.newsMemory)) : emptyMemory();
  if (!memory.recent) memory.recent = {};
  if (!memory.entityRecent) memory.entityRecent = {};
  const day = opts.dayIndex ?? (evs.length ? Math.max(...evs.map((e) => e.day ?? 0)) : (world.dayIndex ?? 0));
  const season = opts.season ?? world.season ?? 0;
  const base = Math.floor(rng() * 4294967296);
  const T = normalizeTemplates(templates);
  const items = selectEvents(evs).map((ev, i) => ({
    id: `n${pad(day, 6)}-${pad(i + 1, 3)}`,
    ...composeItem(ev, { world, templates: T, memory, base, day, season }),
  }));
  pruneMemory(memory, day);
  return { items, memory };
}

/** Alias used by step.js (§3.10 step 8: `news.generate(events, world, rng)`). */
export const generate = generateNews;
