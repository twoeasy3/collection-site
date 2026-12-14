// Morale model (DESIGN.md §3.6). 5..95, neutral 55; enters effectiveSkill as MORALE_W·(morale − 50).

import { clamp } from '../engines/common.js';

export const MORALE = Object.freeze({
  NEUTRAL: 55, REVERT: 0.05, MIN: 5, MAX: 95,
  WIN: 3, PODIUM: 1.5, RESIDUAL_K: 0.4, BEAT_TEAMMATE: 1, LOST_TO_TEAMMATE: -1, DNF_MECH: -2, DNF_CRASH: -4,
  NEW_CONTRACT: 8, RENEWED: 5, DEMOTED: -15, SACKED: -20, PROMOTED_TEAM: 10, RELEGATED_TEAM: -10,
  BID_REJECTED_BY_CLUB: -6, INJURED: -5,
});

/**
 * Sum of the applicable per-round terms.
 * ctx = { rank?: number|null, status?: 'FIN'|'DNF_MECH'|'DNF_CRASH'|'DNS', residual?: number|null,
 *         teammate?: 'beat'|'lost'|null }   (or the booleans beatTeammate / lostToTeammate)
 * A win gets WIN (not also PODIUM); P2–P3 get PODIUM. Only FIN results earn WIN/PODIUM.
 */
export function roundMoraleDelta(ctx = {}) {
  const { rank = null, status = 'FIN', residual = null } = ctx;
  let d = 0;
  if (status === 'FIN' && rank != null) {
    if (rank === 1) d += MORALE.WIN;
    else if (rank <= 3) d += MORALE.PODIUM;
  }
  if (typeof residual === 'number') d += MORALE.RESIDUAL_K * residual;
  const beat = ctx.teammate === 'beat' || ctx.beatTeammate === true;
  const lost = ctx.teammate === 'lost' || ctx.lostToTeammate === true;
  if (beat) d += MORALE.BEAT_TEAMMATE;
  else if (lost) d += MORALE.LOST_TO_TEAMMATE;
  if (status === 'DNF_MECH') d += MORALE.DNF_MECH;
  if (status === 'DNF_CRASH') d += MORALE.DNF_CRASH;
  return d;
}

/** clamp(m + delta − REVERT·(m − NEUTRAL), MIN, MAX) — the per-round update (with reversion). */
export function applyMorale(m, delta) {
  return clamp(m + delta - MORALE.REVERT * (m - MORALE.NEUTRAL), MORALE.MIN, MORALE.MAX);
}

/** clamp(m + delta, MIN, MAX) — a one-off shock (signing, sacking, injury…) without reversion. */
export function bumpMorale(m, delta) {
  return clamp(m + delta, MORALE.MIN, MORALE.MAX);
}
