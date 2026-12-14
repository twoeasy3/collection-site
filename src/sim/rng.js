// Deterministic RNG for the sim (DESIGN.md §3.4).
// Re-implements the semantics of src/racingLeague/shared/pointsSystem.js without importing it.
// Pure ES module: no Worker, DOM or Node APIs. Never use Math.random() in src/sim.
//
// An `Rng` is a zero-argument function returning a float in [0, 1).

/** Mulberry32 PRNG — identical algorithm to shared/pointsSystem.js. @returns {() => number} */
export function mulberry32(seed) {
  let a = seed;
  return function () {
    a |= 0; a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Box–Muller normal with mean 0 — identical to shared/pointsSystem.js (consumes exactly 2 draws). */
export function gaussian(rng, stdev) {
  const u1 = Math.max(rng(), 1e-9);
  const u2 = rng();
  return Math.sqrt(-2 * Math.log(u1)) * Math.cos(2 * Math.PI * u2) * stdev;
}

/** FNV-1a 32-bit over UTF-16 code units (charCodeAt), using Math.imul. Returns a uint32. */
export function hash32(str) {
  const s = String(str);
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return h >>> 0;
}

/**
 * Independent stream per (seed, day, scope), e.g. rngFor(seed, day, 'race:gp-1').
 * Adding a new scope never shifts an existing one.
 */
export function rngFor(universeSeed, dayIndex, scope) {
  return mulberry32(hash32(`${universeSeed}|${dayIndex}|${scope}`));
}

/** Integer in [lo, hi], inclusive. One draw. */
export function randInt(rng, lo, hi) {
  return lo + Math.floor(rng() * (hi - lo + 1));
}

/** Float in [lo, hi). One draw. (U(lo, hi) in the spec.) */
export function uniform(rng, lo, hi) {
  return lo + rng() * (hi - lo);
}

/** Uniform element of arr. Empty array → undefined (no draw). One draw otherwise. */
export function pick(rng, arr) {
  if (!arr.length) return undefined;
  return arr[Math.floor(rng() * arr.length)];
}

/**
 * Weighted pick, stable: iterates in array order. Negative / non-finite weights count as 0.
 * Empty array → undefined (no draw). If every weight is 0, falls back to a uniform pick.
 * Exactly one draw when non-empty.
 */
export function weightedPick(rng, items, weightFn) {
  if (!items.length) return undefined;
  const weights = items.map((it, i) => {
    const w = Number(weightFn(it, i));
    return Number.isFinite(w) && w > 0 ? w : 0;
  });
  const total = weights.reduce((a, b) => a + b, 0);
  const u = rng();
  if (total <= 0) return items[Math.floor(u * items.length)];
  let x = u * total;
  for (let i = 0; i < items.length; i++) {
    if (weights[i] === 0) continue;
    x -= weights[i];
    if (x < 0) return items[i];
  }
  // Floating-point edge: return the last positive-weight item.
  for (let i = items.length - 1; i >= 0; i--) if (weights[i] > 0) return items[i];
  return items[items.length - 1];
}

/** Fisher–Yates; returns a NEW array (input untouched). arr.length - 1 draws. */
export function shuffle(rng, arr) {
  const out = arr.slice();
  for (let i = out.length - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1));
    const t = out[i]; out[i] = out[j]; out[j] = t;
  }
  return out;
}

/** true with probability p. One draw. */
export function chance(rng, p) {
  return rng() < p;
}

/**
 * Keys of an id map sorted by plain code-unit comparison (not localeCompare).
 * Use this whenever iteration order affects RNG draws.
 */
export function sortedIds(obj) {
  return Object.keys(obj).sort(compareIds);
}

/** Deterministic string comparator (code-unit order) for tie-breaks by id. */
export function compareIds(a, b) {
  return a < b ? -1 : a > b ? 1 : 0;
}
