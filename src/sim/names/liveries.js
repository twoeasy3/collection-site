// Team liveries and car images for generated teams (DESIGN.md §3.12 "Liveries").
//
// LIVERIES: 24 curated [primary, secondary] pairs, each with a WCAG contrast ratio ≥ 3:1 (asserted by the
// seed test), picked without replacement per league.
// CAR_IMAGE_POOL[discipline]: car-collection image ids reused from the static teams of the nearest discipline
// (touring ← GP + Endurance GT ids, drift ← Rally ids), cycled. `null` is allowed (UI shows the mystery image).
//
// Pure ES module; all randomness through the passed rng.

import { randInt } from '../rng.js';

export const LIVERIES = Object.freeze([
  ['#0f172a', '#f8fafc'], ['#b91c1c', '#fde68a'], ['#1d4ed8', '#e0f2fe'], ['#065f46', '#fbbf24'],
  ['#7c2d12', '#fed7aa'], ['#4c1d95', '#fcd34d'], ['#111827', '#f97316'], ['#f8fafc', '#be123c'],
  ['#facc15', '#1e1b4b'], ['#0e7490', '#ecfeff'], ['#14532d', '#d9f99d'], ['#9d174d', '#fce7f3'],
  ['#334155', '#fb923c'], ['#a16207', '#0c0a09'], ['#e11d48', '#0b1120'], ['#22d3ee', '#083344'],
  ['#84cc16', '#1a2e05'], ['#c026d3', '#fdf4ff'], ['#ea580c', '#fff7ed'], ['#1e3a8a', '#f59e0b'],
  ['#3f3f46', '#a3e635'], ['#0369a1', '#fef08a'], ['#78350f', '#f5f5f4'], ['#831843', '#99f6e4'],
].map((p) => Object.freeze(p)));

const SOLARIS_IDS = [2325, 2483, 2419, 2420, 2487, 2485, 2482, 2518, 1242, 2484, 2397, 1241, 1244, 1245, 2640, 1931];
const HORIZON_IDS = [225, 1319, 1624, 941, 143, 712, 596, 2452, 1623, 2654, 30, 7];
const HORIZON_GT_IDS = [143, 712, 596, 2452, 30, 7];
const RIDGELINE_IDS = [1155, 2659, 40, 1157, 1148, 1301, 622, 1052, 755, 306, 2663, 1090, 926, 2370];

export const CAR_IMAGE_POOL = Object.freeze({
  gp: Object.freeze(SOLARIS_IDS),
  endurance: Object.freeze(HORIZON_IDS),
  rally: Object.freeze(RIDGELINE_IDS),
  touring: Object.freeze([...SOLARIS_IDS, ...HORIZON_GT_IDS]),
  drift: Object.freeze(RIDGELINE_IDS),
});

/** WCAG 2 relative luminance of '#rrggbb'. */
export function luminance(hex) {
  const n = parseInt(String(hex).slice(1), 16);
  const ch = [(n >> 16) & 255, (n >> 8) & 255, n & 255].map((v) => {
    const c = v / 255;
    return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * ch[0] + 0.7152 * ch[1] + 0.0722 * ch[2];
}

/** WCAG contrast ratio between two '#rrggbb' colours (1..21). */
export function contrastRatio(a, b) {
  const la = luminance(a);
  const lb = luminance(b);
  return (Math.max(la, lb) + 0.05) / (Math.min(la, lb) + 0.05);
}

const key = (pair) => `${pair[0]}|${pair[1]}`.toLowerCase();

/**
 * Picks a livery not yet used in this league (`usedInLeague`: Set of 'primary|secondary' keys, lowercase).
 * Registers the pick in the set. One draw. Once all 24 are used (never with ≤ 12 teams) it falls back to any.
 * @returns {[string, string]}
 */
export function pickLivery(rng, usedInLeague) {
  const free = LIVERIES.filter((p) => !usedInLeague || !usedInLeague.has(key(p)));
  const pool = free.length ? free : LIVERIES;
  const pair = pool[randInt(rng, 0, pool.length - 1)];
  if (usedInLeague) usedInLeague.add(key(pair));
  return [pair[0], pair[1]];
}

export const liveryKey = key;

/**
 * Car image for the n-th generated team of a league (cycled through the discipline pool, offset by tier
 * so the four tiers of a discipline do not all start on the same car). Prefers ids not yet used in the league.
 */
export function pickCarImage(discipline, tier, n, usedInLeague) {
  const pool = CAR_IMAGE_POOL[discipline];
  if (!pool || !pool.length) return null;
  const start = ((tier - 1) * 5 + n) % pool.length;
  for (let k = 0; k < pool.length; k++) {
    const id = pool[(start + k) % pool.length];
    if (!usedInLeague || !usedInLeague.has(id)) {
      if (usedInLeague) usedInLeague.add(id);
      return id;
    }
  }
  return pool[start];
}
