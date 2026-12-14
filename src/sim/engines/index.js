// Engine registry (DESIGN.md §3.7): { gp, endurance, rally, touring, drift }.
// Each engine module exports META, expectedPerformance, simulateRound, maxPointsPerRound.
//
// NOTE: this module statically imports the five engine files owned by T1–T5, so it only
// loads once all five exist. Until then, code against `STUB_ENGINES` from './_stub.js'
// (same shape) or accept an injected `engines` map.

import * as gp from './gp.js';
import * as endurance from './endurance.js';
import * as rally from './rally.js';
import * as touring from './touring.js';
import * as drift from './drift.js';

/** @type {Readonly<Record<import('../types.js').Discipline, import('../types.js').Engine>>} */
export const ENGINES = Object.freeze({ gp, endurance, rally, touring, drift });

/** @param {import('../types.js').Discipline} discipline @returns {import('../types.js').Engine} */
export function getEngine(discipline) {
  const e = ENGINES[discipline];
  if (!e) throw new Error(`Unknown discipline: ${discipline}`);
  return e;
}
