// Shared engine helpers (DESIGN.md §3.7). Pure, deterministic, no Worker/DOM/Node APIs.

import { compareIds } from '../rng.js';

/**
 * rows [{ id, perf }] → ids sorted by perf desc; ties broken by id ascending (code-unit order).
 * @param {{ id:string, perf:number }[]} rows
 * @returns {string[]}
 */
export function rankByPerf(rows) {
  return rows
    .slice()
    .sort((a, b) => (b.perf - a.perf) || compareIds(a.id, b.id))
    .map((r) => r.id);
}

/**
 * One DNF roll. Consumes exactly ONE rng draw.
 *   mechanical p = base      * (1.6 − reliability/100)
 *   crash      p = crashBase * (1.5 − consistency/100)
 * Each p is clamped to [0, 1]; u < pMech ⇒ 'DNF_MECH', else u < pMech + pCrash ⇒ 'DNF_CRASH', else null.
 * e.g. GP race: rollDnf(rng, { base: 0.03, crashBase: 0.015, reliability, consistency }); halve both for the sprint.
 * Missing base/crashBase default to 0; missing reliability/consistency default to 100.
 * @returns {'DNF_MECH'|'DNF_CRASH'|null}
 */
export function rollDnf(rng, { base = 0, reliability = 100, consistency = 100, crashBase = 0 } = {}) {
  const pMech = clamp(base * (1.6 - reliability / 100), 0, 1);
  const pCrash = clamp(crashBase * (1.5 - consistency / 100), 0, 1);
  const u = rng();
  if (u < pMech) return 'DNF_MECH';
  if (u < pMech + pCrash) return 'DNF_CRASH';
  return null;
}

/**
 * Award a points table to classified finishers: the i-th entrant in `order` whose status is 'FIN'
 * gets table[i] (i counts FIN entrants only). Entrants missing from statusMap (or a null statusMap)
 * count as 'FIN'. Only scoring entrants (pts > 0) appear in the result.
 * @param {string[]} order
 * @param {Record<string,string>|null|undefined} statusMap
 * @param {number[]} table
 * @returns {Record<string,number>}
 */
export function awardTable(order, statusMap, table) {
  const out = {};
  let i = 0;
  for (const id of order) {
    if (i >= table.length) break;
    const st = statusMap ? statusMap[id] : undefined;
    if (st !== undefined && st !== 'FIN') continue;
    const pts = table[i++];
    if (pts > 0) out[id] = (out[id] || 0) + pts;
  }
  return out;
}

/**
 * Noise-free ranks: { [entrantId]: 1-based rank } by perfFn(entrant) desc, ties by entrantId.
 * @param {{ entrantId:string }[]} entrants
 * @param {(entrant:any) => number} perfFn
 * @returns {Record<string,number>}
 */
export function expectedRanks(entrants, perfFn) {
  const ids = rankByPerf(entrants.map((e) => ({ id: e.entrantId, perf: perfFn(e) })));
  const out = {};
  ids.forEach((id, i) => { out[id] = i + 1; });
  return out;
}

/**
 * Sum any number of { id: points } maps (null/undefined maps are skipped).
 * Result keys are in sorted id order for determinism.
 * @returns {Record<string,number>}
 */
export function sumPoints(...maps) {
  const acc = {};
  for (const m of maps) {
    if (!m) continue;
    for (const [id, v] of Object.entries(m)) acc[id] = (acc[id] || 0) + v;
  }
  const out = {};
  for (const id of Object.keys(acc).sort(compareIds)) out[id] = acc[id];
  return out;
}

/** Clamp x to [lo, hi]. */
export function clamp(x, lo, hi) {
  return x < lo ? lo : x > hi ? hi : x;
}

/**
 * Person ids represented by an entrant, for any entrant kind:
 * driver → [personId]; car → drivers' personIds; crew → [driver.personId, codriver.personId].
 * @returns {string[]}
 */
export function entrantPersonIds(entrant) {
  if (entrant.personId) return [entrant.personId];
  if (Array.isArray(entrant.drivers)) return entrant.drivers.map((d) => d.personId);
  const ids = [];
  if (entrant.driver) ids.push(entrant.driver.personId);
  if (entrant.codriver) ids.push(entrant.codriver.personId);
  return ids;
}
