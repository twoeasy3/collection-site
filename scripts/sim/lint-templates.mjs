#!/usr/bin/env node
// Lints the news template corpus against DESIGN.md §4.3–§4.5 and templates/_schema.json.
//
// Usage:
//   node scripts/sim/lint-templates.mjs                       lint everything (missing files are warnings)
//   node scripts/sim/lint-templates.mjs templates/race        only report/fail on files under these paths
//   node scripts/sim/lint-templates.mjs --strict              also require all 81 event files, 4 quote files and >= 3,600 strings
//   flags: --quiet (errors + summary only), --no-warn (hide warnings), --json (machine-readable summary on stdout)
//
// Checks: valid JSON; event known, family = directory, file name = event, frequency matches; ids unique corpus-wide and
// shaped <event>.<h|l|d|q>.<nnn>; tones / disc / tiers / sentiment values valid; `when` keys known and enum values valid;
// `needs` and every {slot} in the text reference known slots (§4.3 dictionary in _schema.json); text syntax
// ([[a|b]], {?slot: ...}, braces); every template renders for both genders with sample slots; §4.5 minimums
// (headlines generic + per discipline, ledes, details, >= 3 tones with >= 4 headlines each, 15 quotes per
// speaker x sentiment). Exit code 1 on any error in the reported files.

import { resolve, relative, sep } from 'node:path';
import { pathToFileURL } from 'node:url';
import { loadTemplates, TEMPLATE_DIR, ROOT } from './build-template-index.mjs';
import { analyzeTemplate, render, parseSlotRef, PRONOUNS } from '../../src/sim/news/render.js';
import { mulberry32 } from '../../src/sim/rng.js';

const PART_LETTER = { headlines: 'h', ledes: 'l', details: 'd', quotes: 'q' };
const ENTRY_FIELDS = new Set(['id', 't', 'tones', 'disc', 'tiers', 'when', 'needs', 'w', 'sentiment', 'speaker', 'note']);
const EVENT_FIELDS = new Set(['event', 'family', 'frequency', 'headlines', 'ledes', 'details', 'quotes', 'note', '$comment']);
const DISCS = ['gp', 'endurance', 'rally', 'touring', 'drift'];

/** Expand the schema slot dictionary into { known:Set<string>, samples:{m:{}, f:{}} }. */
export function slotDictionary(schema) {
  const known = new Set();
  const sample = {};
  for (const g of Object.values(schema.slots.groups)) {
    for (const root of Object.keys(g.roots)) {
      for (const [k, v] of Object.entries(g.keys)) {
        known.add(`${root}.${k}`);
        let ex = v.example;
        if (typeof ex === 'string' && ['name', 'last', 'first'].includes(k) && root !== 'driver') ex = `${ex}-${root}`;
        sample[`${root}.${k}`] = ex;
      }
    }
  }
  for (const [k, v] of Object.entries(schema.slots.scalars)) { known.add(k); sample[k] = v.example; }
  for (const k of Object.keys(schema.conditions)) if (k !== 'note') known.add(k);
  const m = { ...sample };
  const f = { ...sample };
  for (const g of Object.values(schema.slots.groups)) {
    if (!g.keys.gender) continue;
    for (const root of Object.keys(g.roots)) { m[`${root}.gender`] = 'm'; f[`${root}.gender`] = 'f'; }
  }
  return { known, samples: { m, f } };
}

function isKnownRef(ref, known) {
  if (known.has(`${ref}.name`)) return true; // a bare root ('driver', 'venue') in needs means '<root>.name'
  const p = parseSlotRef(ref);
  if (p.pronoun) return known.has(`${p.root}.gender`);
  return known.has(p.base) || known.has(ref);
}

/**
 * Lint a loaded corpus. Returns per-file reports plus corpus-level results. Pure (no I/O), so tests can call it.
 * @param {ReturnType<typeof loadTemplates>} loaded
 * @param {{ strict?:boolean }} opts
 */
export function lintCorpus(loaded, { strict = false } = {}) {
  const schema = loaded.schema;
  if (!schema) throw new Error('templates/_schema.json missing or invalid');
  const { known, samples } = slotDictionary(schema);
  const tones = new Set(schema.tones);
  const discs = new Set(schema.disciplines);
  const tiers = new Set(schema.tiers);
  const sentiments = new Set(schema.sentiments);
  const speakers = new Set(schema.speakers);
  const cond = schema.conditions;
  const deny = (schema.denylist?.words || []).map((w) => new RegExp(`(^|[^A-Za-z0-9])${w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}($|[^A-Za-z0-9])`, 'i'));
  const reports = [];
  const globalErrors = [...loaded.errors.filter((e) => /duplicate template id/.test(e))];
  let totalStrings = 0;

  const checkEntry = (e, part, idPrefix, rep, { isQuote, fileDisc }) => {
    const err = (m) => rep.errors.push(`${e && e.id ? e.id : `${part}[?]`}: ${m}`);
    const warn = (m) => rep.warnings.push(`${e && e.id ? e.id : `${part}[?]`}: ${m}`);
    if (!e || typeof e !== 'object') { rep.errors.push(`${part}: entry is not an object`); return; }
    for (const k of Object.keys(e)) if (!ENTRY_FIELDS.has(k)) warn(`unknown field '${k}'`);
    const idRe = new RegExp(`^${idPrefix.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\.${PART_LETTER[part]}\\.\\d{3,}$`);
    if (typeof e.id !== 'string' || !idRe.test(e.id)) err(`id must look like ${idPrefix}.${PART_LETTER[part]}.001`);
    if (typeof e.t !== 'string' || !e.t.trim()) { err('missing text t'); return; }
    if (e.t !== e.t.trim()) warn('leading/trailing whitespace');
    if (/ {2}/.test(e.t)) warn('double space');
    const a = analyzeTemplate(e.t);
    for (const m of a.errors) err(`syntax: ${m}`);
    for (const r of a.refs) if (!isKnownRef(r, known)) err(`unknown slot {${r}}`);
    if (e.tones !== undefined) {
      if (!Array.isArray(e.tones) || !e.tones.length) err('tones must be a non-empty array');
      else for (const t of e.tones) if (!tones.has(t)) err(`invalid tone '${t}'`);
    }
    if (e.disc !== undefined) {
      if (!Array.isArray(e.disc) || !e.disc.length) err('disc must be a non-empty array');
      else for (const d of e.disc) if (!discs.has(d)) err(`invalid disc '${d}'`);
      if (fileDisc && Array.isArray(e.disc) && e.disc.some((d) => d !== '*' && d !== fileDisc)) err(`disc must be "*" or "${fileDisc}" in a ${fileDisc}-only event file`);
    }
    if (e.tiers !== undefined) {
      if (!Array.isArray(e.tiers) || !e.tiers.length) err('tiers must be a non-empty array');
      else for (const t of e.tiers) if (!tiers.has(t)) err(`invalid tier ${JSON.stringify(t)}`);
    }
    if (e.needs !== undefined) {
      if (!Array.isArray(e.needs)) err('needs must be an array');
      else for (const n of e.needs) if (typeof n !== 'string' || !isKnownRef(n, known)) err(`needs references unknown slot '${n}'`);
    }
    if (e.when !== undefined) {
      if (!e.when || typeof e.when !== 'object' || Array.isArray(e.when)) err('when must be an object');
      else for (const [k, vals] of Object.entries(e.when)) {
        if (!known.has(k)) err(`when key '${k}' is not a known condition or slot`);
        if (!Array.isArray(vals) || !vals.length) { err(`when.${k} must be a non-empty array`); continue; }
        if (Array.isArray(cond[k])) for (const v of vals) if (!cond[k].includes(v)) err(`when.${k} value ${JSON.stringify(v)} not in ${JSON.stringify(cond[k])}`);
      }
    }
    if (e.w !== undefined && !(typeof e.w === 'number' && e.w > 0 && Number.isFinite(e.w))) err('w must be a positive number');
    if (isQuote) {
      if (!sentiments.has(e.sentiment)) err(`quote needs a valid sentiment (got ${JSON.stringify(e.sentiment)})`);
      if (e.speaker !== undefined && !speakers.has(e.speaker)) err(`invalid speaker '${e.speaker}'`);
      if (/^["“]|["”]$/.test(e.t)) warn('quote text should not include surrounding quote marks');
    } else if (part === 'headlines') {
      if (/\.$/.test(e.t) && !/\.\.\.$/.test(e.t)) warn('headline ends with a full stop');
    } else if (!/[.!?"”)]$/.test(e.t)) warn(`${part.slice(0, -1)} should end with . ! or ?`);
    for (const re of deny) if (re.test(e.t)) warn(`contains a real-world name (${re.source.replace(/\(\^\|\[\^A-Za-z0-9\]\)|\(\$\|\[\^A-Za-z0-9\]\)/g, '')})`);
    if (!a.errors.length) {
      for (const g of ['m', 'f']) {
        try { render(e.t, samples[g], mulberry32(7)); } catch (x) { err(`does not render with sample slots (${g}): ${x.message}`); break; }
      }
    }
  };

  const seenEvents = new Set();
  const seenSpeakers = new Set();
  for (const f of loaded.files) {
    if (f.kind === 'schema' || f.kind === 'ignored') continue;
    const rep = { rel: f.rel, path: f.path, kind: f.kind, errors: [], warnings: [], counts: {}, strings: 0 };
    reports.push(rep);
    if (f.error) { rep.errors.push(f.error); continue; }
    const j = f.json;
    if (f.kind === 'event') {
      const ev = schema.events[j.event];
      seenEvents.add(j.event);
      for (const k of Object.keys(j)) if (!EVENT_FIELDS.has(k)) rep.warnings.push(`unknown top-level key '${k}'`);
      const segs = f.rel.split('/');
      if (!ev) { rep.errors.push(`unknown event '${j.event}' (not in §4.2 taxonomy)`); continue; }
      rep.event = j.event; rep.frequency = ev.frequency;
      if (segs.length !== 2 || segs[0] !== ev.family) rep.errors.push(`must live at ${ev.family}/${j.event}.json`);
      if (segs[segs.length - 1] !== `${j.event}.json`) rep.errors.push(`file name must be ${j.event}.json`);
      if (j.family !== undefined && j.family !== ev.family) rep.errors.push(`family '${j.family}' should be '${ev.family}'`);
      if (j.frequency === undefined) rep.warnings.push(`add "frequency": "${ev.frequency}"`);
      else if (j.frequency !== ev.frequency) rep.errors.push(`frequency '${j.frequency}' should be '${ev.frequency}'`);
      const prefix = j.event.split('_')[0];
      const fileDisc = ev.family === 'discipline' && DISCS.includes(prefix) ? prefix : null;
      for (const part of ['headlines', 'ledes', 'details', 'quotes']) {
        if (j[part] === undefined) { if (part !== 'quotes') rep.errors.push(`missing "${part}" array`); continue; }
        if (!Array.isArray(j[part])) { rep.errors.push(`"${part}" must be an array`); continue; }
        for (const e of j[part]) checkEntry(e, part, j.event, rep, { isQuote: part === 'quotes', fileDisc });
        rep.strings += j[part].length;
      }
      // minimums
      const H = Array.isArray(j.headlines) ? j.headlines : [];
      const L = Array.isArray(j.ledes) ? j.ledes : [];
      const D = Array.isArray(j.details) ? j.details : [];
      const min = schema.minimums[ev.frequency];
      const discOf = (e) => (Array.isArray(e?.disc) && e.disc.length ? e.disc : ['*']);
      const generic = H.filter((e) => discOf(e).includes('*') || (fileDisc && discOf(e).includes(fileDisc))).length;
      rep.counts = { headlines: generic, ledes: L.length, details: D.length };
      if (generic < min.headlines) rep.errors.push(`generic headlines ${generic} < ${min.headlines} (${ev.frequency})`);
      if (L.length < min.ledes) rep.errors.push(`ledes ${L.length} < ${min.ledes} (${ev.frequency})`);
      if (D.length < min.details) rep.errors.push(`details ${D.length} < ${min.details} (${ev.frequency})`);
      if (schema.perDisciplineHeadlineEvents.includes(j.event) && min.perDiscipline > 0) {
        const per = {};
        for (const d of DISCS) per[d] = H.filter((e) => discOf(e).includes(d)).length;
        rep.counts.perDiscipline = per;
        for (const d of DISCS) if (per[d] < min.perDiscipline) rep.errors.push(`${d}-specific headlines ${per[d]} < ${min.perDiscipline}`);
      }
      const toneCount = {};
      for (const e of H) for (const t of (Array.isArray(e?.tones) && e.tones.length ? e.tones : ['neutral'])) toneCount[t] = (toneCount[t] || 0) + 1;
      const used = new Set(Object.keys(toneCount));
      for (const part of ['ledes', 'details']) for (const e of (Array.isArray(j[part]) ? j[part] : [])) for (const t of (Array.isArray(e?.tones) && e.tones.length ? e.tones : ['neutral'])) used.add(t);
      rep.counts.tones = toneCount;
      if (Object.keys(toneCount).length < schema.minimums.minTonesPerFile) rep.errors.push(`headlines cover ${Object.keys(toneCount).length} tone(s) < ${schema.minimums.minTonesPerFile}`);
      for (const t of used) if ((toneCount[t] || 0) < schema.minimums.minHeadlinesPerUsedTone) rep.errors.push(`tone '${t}' is used but has ${toneCount[t] || 0} headline(s) < ${schema.minimums.minHeadlinesPerUsedTone}`);
      if (!(toneCount.neutral >= 1)) rep.warnings.push('no neutral headline: selection relaxes to neutral when a tone has no match');
    } else if (f.kind === 'quotes') {
      const sp = j.speaker;
      seenSpeakers.add(sp);
      if (!speakers.has(sp)) rep.errors.push(`unknown speaker '${sp}'`);
      if (f.rel !== `quotes/${sp}.json`) rep.errors.push(`must live at quotes/${sp}.json`);
      if (!Array.isArray(j.quotes)) { rep.errors.push('"quotes" must be an array'); continue; }
      for (const e of j.quotes) checkEntry(e, 'quotes', sp, rep, { isQuote: true });
      rep.strings += j.quotes.length;
      const per = {};
      for (const s of schema.sentiments) per[s] = j.quotes.filter((q) => q && q.sentiment === s).length;
      rep.counts = { sentiments: per };
      for (const s of schema.sentiments) if (per[s] < schema.minimums.quotesPerSpeakerSentiment) rep.errors.push(`sentiment '${s}' has ${per[s]} quote(s) < ${schema.minimums.quotesPerSpeakerSentiment}`);
    } else if (f.kind === 'fallback') {
      for (const part of ['headlines', 'ledes', 'details', 'quotes']) {
        if (j[part] === undefined) continue;
        if (!Array.isArray(j[part])) { rep.errors.push(`"${part}" must be an array`); continue; }
        for (const e of j[part]) checkEntry(e, part, '_fallback', rep, { isQuote: part === 'quotes' });
      }
      for (const part of ['headlines', 'ledes']) {
        const slotFree = (j[part] || []).filter((e) => e && typeof e.t === 'string' && analyzeTemplate(e.t).required.length === 0 && !e.needs?.length && !e.when && (!e.tiers) && (!e.disc || e.disc.includes('*')));
        if (!slotFree.length) rep.errors.push(`fallback ${part} need at least one slot-free, unconditional entry (last resort)`);
      }
    }
    totalStrings += rep.kind === 'fallback' ? 0 : rep.strings;
  }

  const missingEvents = Object.keys(schema.events).filter((e) => !seenEvents.has(e));
  const missingSpeakers = schema.speakers.filter((s) => !seenSpeakers.has(s));
  const corpus = { totalStrings, target: schema.minimums.corpusTotal, missingEvents, missingSpeakers, errors: globalErrors, warnings: [] };
  const missMsg = [];
  if (missingEvents.length) missMsg.push(`${missingEvents.length} event file(s) missing: ${missingEvents.join(', ')}`);
  if (missingSpeakers.length) missMsg.push(`quote file(s) missing: ${missingSpeakers.join(', ')}`);
  if (totalStrings < schema.minimums.corpusTotal) missMsg.push(`corpus has ${totalStrings} strings < ${schema.minimums.corpusTotal}`);
  if (strict) corpus.errors.push(...missMsg); else corpus.warnings.push(...missMsg);
  return { reports, corpus };
}

function main(argv) {
  const flags = new Set(argv.filter((a) => a.startsWith('--')));
  const filters = argv.filter((a) => !a.startsWith('--')).map((a) => {
    const abs = resolve(process.cwd(), a);
    const fromRoot = relative(TEMPLATE_DIR, abs).split(sep).join('/');
    if (!fromRoot.startsWith('..')) return fromRoot;
    return a.replace(/^\.?\/?(src\/sim\/news\/)?templates\/?/, '');
  });
  const loaded = loadTemplates();
  const parseErrors = loaded.errors.filter((e) => !/duplicate template id/.test(e));
  const { reports, corpus } = lintCorpus(loaded, { strict: flags.has('--strict') });
  const inScope = (rel) => !filters.length || filters.some((f) => f === '' || rel === f || rel.startsWith(f.endsWith('/') ? f : `${f}/`) || rel === `${f}.json`);
  const shown = reports.filter((r) => inScope(r.rel));
  const dupErrors = corpus.errors.filter((e) => /duplicate template id/.test(e) && (!filters.length || filters.some((f) => e.includes(f))));
  let nErr = 0;
  let nWarn = 0;
  if (flags.has('--json')) {
    console.log(JSON.stringify({ reports: shown.map(({ path, ...r }) => r), corpus }, null, 2));
  }
  const quiet = flags.has('--quiet') || flags.has('--json');
  const log = flags.has('--json') ? console.error : console.log;
  for (const r of shown) {
    nErr += r.errors.length;
    nWarn += r.warnings.length;
    if (!quiet || r.errors.length) {
      const c = r.counts || {};
      let line = `${r.errors.length ? 'FAIL' : 'ok  '} ${r.rel.padEnd(44)} strings=${String(r.strings).padStart(4)}`;
      if (r.kind === 'event') {
        const min = loaded.schema.minimums[r.frequency] || {};
        line += `  [${r.frequency}] H ${c.headlines}/${min.headlines}  L ${c.ledes}/${min.ledes}  D ${c.details}/${min.details}`;
        if (c.perDiscipline) line += `  perDisc ${DISCS.map((d) => `${d}:${c.perDiscipline[d]}`).join(' ')}`;
        if (c.tones) line += `  tones ${Object.entries(c.tones).map(([t, n]) => `${t}:${n}`).join(' ')}`;
      } else if (r.kind === 'quotes' && c.sentiments) line += `  ${Object.entries(c.sentiments).map(([s, n]) => `${s}:${n}`).join(' ')}`;
      log(line);
    }
    for (const e of r.errors) log(`  error: ${e}`);
    if (!flags.has('--no-warn') && !quiet) for (const w of r.warnings) log(`  warn:  ${w}`);
  }
  for (const e of [...parseErrors.filter((e) => inScope(e.split(':')[0])), ...dupErrors]) { log(`error: ${e}`); nErr++; }
  if (!filters.length) {
    for (const e of corpus.errors.filter((x) => !/duplicate template id/.test(x))) { log(`error: ${e}`); nErr++; }
    if (!flags.has('--no-warn')) for (const w of corpus.warnings) { log(`warn:  ${w}`); nWarn++; }
  }
  log(`\nlint-templates: ${shown.length} file(s), ${corpus.totalStrings} strings in corpus (target ${corpus.target}), ${nErr} error(s), ${nWarn} warning(s).`);
  process.exit(nErr ? 1 : 0);
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) main(process.argv.slice(2));
export { ROOT };
