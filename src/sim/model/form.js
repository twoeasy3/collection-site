// Form model (DESIGN.md §3.6). Form is an EWMA of rank residuals: positive = over-performing.

import { clamp } from '../engines/common.js';

export const FORM = Object.freeze({ ALPHA: 0.25, RESIDUAL_SCALE: 20, CLAMP: 10, CRASH_RESIDUAL: -6, RECENT_N: 6 });

/**
 * residual = clamp((expectedRank − actualRank) / fieldSize · RESIDUAL_SCALE, ±CLAMP).
 * DNF_MECH / DNS (or no rank) ⇒ null (no form update). DNF_CRASH ⇒ CRASH_RESIDUAL.
 * @returns {number|null}
 */
export function residual({ expectedRank, actualRank, fieldSize, status = 'FIN' }) {
  if (status === 'DNF_CRASH') return FORM.CRASH_RESIDUAL;
  if (status === 'DNF_MECH' || status === 'DNS') return null;
  if (actualRank == null || expectedRank == null || !(fieldSize > 0)) return null;
  return clamp(((expectedRank - actualRank) / fieldSize) * FORM.RESIDUAL_SCALE, -FORM.CLAMP, FORM.CLAMP);
}

/** 0.75·form + 0.25·residual. A null residual leaves form unchanged. */
export function updateForm(form, r) {
  if (r == null) return form;
  return (1 - FORM.ALPHA) * form + FORM.ALPHA * r;
}

/**
 * Convenience for the orchestrator: residual from an engine `classified` entry
 * ({ rank, expectedRank, fieldSize, status }), applied to person.form and person.recentResiduals
 * (last RECENT_N kept). Mutates person; returns the residual (null when not applicable).
 */
export function applyClassified(person, entry) {
  const r = residual({ expectedRank: entry.expectedRank, actualRank: entry.rank, fieldSize: entry.fieldSize, status: entry.status });
  person.form = updateForm(typeof person.form === 'number' ? person.form : 0, r);
  if (r != null) pushResidual(person, r);
  return r;
}

/** Append a residual to person.recentResiduals, keeping the last RECENT_N. Mutates person. */
export function pushResidual(person, r) {
  const list = Array.isArray(person.recentResiduals) ? person.recentResiduals.slice() : [];
  list.push(r);
  while (list.length > FORM.RECENT_N) list.shift();
  person.recentResiduals = list;
  return list;
}

/** Mean of recentResiduals (0 when empty). */
export function meanResidual(person) {
  const list = person.recentResiduals || [];
  return list.length ? list.reduce((a, b) => a + b, 0) / list.length : 0;
}
