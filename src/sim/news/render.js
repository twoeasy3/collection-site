// Template renderer for news clippings (DESIGN.md §4.3).
// Pure ES module: no Worker, DOM or Node APIs.
//
// Syntax:
//   {path}               dotted slot path, e.g. {driver.last}, {points.behind}
//   {path.ord}           modifier: 3 → "third", 13 → "13th"   (also .Cap .upper .lower; up to 2 chained)
//   {driver.he}          pronouns he/him/his/himself (+ capitalised He/Him/His/Himself), from `<root>.gender` (m|f)
//   [[a|b|c]]            inline variation, uniform seeded pick, one level only (may contain {slots})
//   {?slot: text}        optional fragment, rendered only if `slot` is present (text may contain {slots} and [[..]])
//
// Slots are a FLAT map keyed by dotted path ('driver.name' → 'Mara Velde'). Use flattenSlots()
// to turn nested event.data into that shape. A slot is "present" when it is not null/undefined/''/NaN.

export const MODIFIERS = Object.freeze(['ord', 'Cap', 'upper', 'lower']);

/** pronoun key → [masculine, feminine] */
export const PRONOUNS = Object.freeze({
  he: ['he', 'she'], him: ['him', 'her'], his: ['his', 'her'], himself: ['himself', 'herself'],
  He: ['He', 'She'], Him: ['Him', 'Her'], His: ['His', 'Her'], Himself: ['Himself', 'Herself'],
});

const ORD_WORDS = ['zeroth', 'first', 'second', 'third', 'fourth', 'fifth', 'sixth', 'seventh', 'eighth', 'ninth', 'tenth'];

export class RenderError extends Error {
  constructor(message, info) { super(message); this.name = 'RenderError'; this.info = info; }
}

/** 3 → 'third', 10 → 'tenth', 11 → '11th', 13 → '13th', 21 → '21st', 102 → '102nd'. */
export function ordinal(n) {
  const x = Number(n);
  if (!Number.isFinite(x)) return String(n);
  if (Number.isInteger(x) && x >= 0 && x <= 10) return ORD_WORDS[x];
  const i = Math.trunc(x);
  const m100 = Math.abs(i) % 100;
  const m10 = Math.abs(i) % 10;
  const suf = m100 >= 11 && m100 <= 13 ? 'th' : m10 === 1 ? 'st' : m10 === 2 ? 'nd' : m10 === 3 ? 'rd' : 'th';
  return `${i}${suf}`;
}

/** ['a','b','c'] → 'a, b and c' */
export function listJoin(arr) {
  const a = arr.map(String).filter((s) => s.length);
  if (a.length <= 1) return a.join('');
  return `${a.slice(0, -1).join(', ')} and ${a[a.length - 1]}`;
}

export function isPresent(v) {
  if (v === null || v === undefined || v === '') return false;
  if (typeof v === 'number' && !Number.isFinite(v)) return false;
  if (Array.isArray(v) && v.length === 0) return false;
  return true;
}

/**
 * Nested data → flat dotted map. { driver: { name: 'X' }, 'points.behind': 4 } → { 'driver.name': 'X', 'points.behind': 4 }.
 * Arrays are kept as values. Flat dotted keys pass through. Later keys win.
 */
export function flattenSlots(data, prefix = '', out = {}) {
  if (!data || typeof data !== 'object') return out;
  for (const k of Object.keys(data)) {
    const v = data[k];
    const key = prefix ? `${prefix}.${k}` : k;
    if (v && typeof v === 'object' && !Array.isArray(v)) flattenSlots(v, key, out);
    else out[key] = v;
  }
  return out;
}

/**
 * Split a slot reference into { base, mods, pronoun }.
 * 'driver.pos.ord' → { base:'driver.pos', mods:['ord'] }; 'driver.He' → { base:'driver.gender', pronoun:'He', root:'driver' }.
 */
export function parseSlotRef(path) {
  const segs = String(path).split('.');
  if (segs.length >= 2 && Object.prototype.hasOwnProperty.call(PRONOUNS, segs[segs.length - 1])) {
    const root = segs.slice(0, -1).join('.');
    return { base: `${root}.gender`, root, mods: [], pronoun: segs[segs.length - 1] };
  }
  const mods = [];
  while (segs.length > 1 && mods.length < 2 && MODIFIERS.includes(segs[segs.length - 1])) mods.unshift(segs.pop());
  return { base: segs.join('.'), mods, pronoun: null };
}

function formatValue(v) {
  if (Array.isArray(v)) return listJoin(v);
  if (typeof v === 'number') return Number.isInteger(v) ? String(v) : String(Math.round(v * 10) / 10);
  return String(v);
}

/** Resolve one slot reference against a flat slot map. Returns undefined when unresolvable. */
export function resolveSlot(path, slots) {
  if (Object.prototype.hasOwnProperty.call(slots, path) && isPresent(slots[path]) && typeof slots[path] !== 'object') {
    return formatValue(slots[path]);
  }
  if (Object.prototype.hasOwnProperty.call(slots, path) && Array.isArray(slots[path]) && slots[path].length) return formatValue(slots[path]);
  const ref = parseSlotRef(path);
  const v = slots[ref.base];
  if (!isPresent(v) || (typeof v === 'object' && !Array.isArray(v))) return undefined;
  if (ref.pronoun) {
    const g = String(v).toLowerCase();
    if (g !== 'm' && g !== 'f') return undefined;
    return PRONOUNS[ref.pronoun][g === 'm' ? 0 : 1];
  }
  let s = null;
  for (const m of ref.mods) {
    if (m === 'ord') s = ordinal(s === null ? v : s);
    else {
      if (s === null) s = formatValue(v);
      if (m === 'Cap') s = s.charAt(0).toUpperCase() + s.slice(1);
      else if (m === 'upper') s = s.toUpperCase();
      else if (m === 'lower') s = s.toLowerCase();
    }
  }
  return s === null ? formatValue(v) : s;
}

// ---------------------------------------------------------------- parsing

/**
 * Split text into top-level segments: { kind:'text', text } | { kind:'opt', slot, body }.
 * Throws RenderError on an unterminated optional fragment.
 */
function splitOptional(t) {
  const out = [];
  let i = 0;
  let buf = '';
  while (i < t.length) {
    if (t[i] === '{' && t[i + 1] === '?') {
      let depth = 0;
      let j = i;
      for (; j < t.length; j++) {
        if (t[j] === '{') depth++;
        else if (t[j] === '}') { depth--; if (depth === 0) break; }
      }
      if (j >= t.length) throw new RenderError(`unterminated optional fragment in: ${t}`);
      const inner = t.slice(i + 2, j);
      const colon = inner.indexOf(':');
      if (colon === -1) throw new RenderError(`optional fragment without ':' in: ${t}`);
      if (buf) { out.push({ kind: 'text', text: buf }); buf = ''; }
      out.push({ kind: 'opt', slot: inner.slice(0, colon).trim(), body: inner.slice(colon + 1).replace(/^ /, '') });
      i = j + 1;
    } else { buf += t[i]; i++; }
  }
  if (buf) out.push({ kind: 'text', text: buf });
  return out;
}

const SLOT_RE = /\{([A-Za-z_][\w]*(?:\.[\w]+)*)\}/g;
const VAR_RE = /\[\[([^[\]]*)\]\]/g;

/**
 * Static analysis of a template string, used by eligibility (implicit needs) and the linter.
 * @returns {{ required:string[], optional:string[], refs:string[], errors:string[] }}
 *   required: base slot paths that must be present (outside optional fragments; pronouns → '<root>.gender')
 *   optional: condition slots of {?slot: ...} fragments
 *   refs:     every raw slot reference (with modifiers), for unknown-slot checks
 */
export function analyzeTemplate(t) {
  const errors = [];
  const required = new Set();
  const optional = new Set();
  const refs = new Set();
  if (typeof t !== 'string' || !t.trim()) return { required: [], optional: [], refs: [], errors: ['empty text'] };
  let segs;
  try { segs = splitOptional(t); } catch (e) { return { required: [], optional: [], refs: [], errors: [e.message] }; }
  const scan = (text, req) => {
    // variations: well-formed, not nested, >= 2 options
    const stripped = text.replace(VAR_RE, (m, body) => {
      if (body.split('|').length < 2) errors.push(`variation needs at least 2 options: ${m}`);
      if (body.split('|').some((o) => !o.trim())) errors.push(`empty variation option: ${m}`);
      return body.replace(/\|/g, ' ');
    });
    if (/\[\[|\]\]/.test(stripped)) errors.push('malformed or nested [[...]] variation');
    const noSlots = stripped.replace(SLOT_RE, (m, p) => {
      refs.add(p);
      if (req) required.add(parseSlotRef(p).base);
      return '';
    });
    if (/[{}]/.test(noSlots)) errors.push('stray or malformed { } (slot paths are letters, digits, _ and dots)');
  };
  for (const s of segs) {
    if (s.kind === 'text') scan(s.text, true);
    else {
      if (!/^[A-Za-z_][\w]*(?:\.[\w]+)*$/.test(s.slot)) errors.push(`bad optional slot name '${s.slot}'`);
      optional.add(parseSlotRef(s.slot).base);
      refs.add(s.slot);
      if (s.body.includes('{?')) errors.push('nested optional fragments are not allowed');
      scan(s.body, false);
    }
  }
  return { required: [...required], optional: [...optional], refs: [...refs], errors };
}

function tidy(s) {
  let out = s.replace(/[ \t]{2,}/g, ' ').replace(/ +([,.;:!?])/g, '$1').replace(/\( +/g, '(').replace(/ +\)/g, ')').trim();
  out = out.replace(/,([.!?])/g, '$1');
  // Capitalise the first letter (after any leading quote marks).
  out = out.replace(/^(["'“‘]*)([a-z])/, (m, q, c) => q + c.toUpperCase());
  return out;
}

function renderPlain(text, slots, rng, missing) {
  const varied = text.replace(VAR_RE, (m, body) => {
    const opts = body.split('|');
    return opts[Math.floor(rng() * opts.length)];
  });
  return varied.replace(SLOT_RE, (m, p) => {
    const v = resolveSlot(p, slots);
    if (v === undefined) { missing.push(p); return m; }
    return v;
  });
}

/**
 * Render a template (object with `t`, or a string) against a FLAT slot map.
 * Throws RenderError if a slot is missing or any '{', '}', '[[' or ']]' survives.
 * Draws from rng once per [[...]] variation actually rendered, in text order.
 * @returns {string}
 */
export function render(template, slots, rng) {
  const t = typeof template === 'string' ? template : template && template.t;
  const id = template && typeof template === 'object' ? template.id : undefined;
  if (typeof t !== 'string') throw new RenderError('template has no text', { id });
  const flat = slots || {};
  const missing = [];
  let out = '';
  for (const seg of splitOptional(t)) {
    if (seg.kind === 'text') out += renderPlain(seg.text, flat, rng, missing);
    else if (resolveSlot(seg.slot, flat) !== undefined) out += renderPlain(seg.body, flat, rng, missing);
  }
  if (missing.length) throw new RenderError(`missing slot(s) ${missing.join(', ')}${id ? ` in ${id}` : ''}`, { id, missing });
  out = tidy(out);
  if (/[{}]|\[\[|\]\]/.test(out)) throw new RenderError(`unresolved syntax survives${id ? ` in ${id}` : ''}: ${out}`, { id });
  return out;
}
