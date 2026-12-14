// Drift engine (DESIGN.md §3.7 / §3.8): judged qualifying + Top-16 tandem knockout.
// Pure, deterministic (all randomness via the passed rng), no Worker/DOM/Node APIs.
//
//   P = 0.35*car + 0.65*eff + aff(+3 if entrant.affinity === venue.style)
//   Qualifying: 2 solo runs, score = clamp(50 + 0.6*(P − 50) + N(0, 4), 0, 100); spin p = 0.06*(1.5 − consistency/100)
//               ⇒ score = U(0, 30). Best run counts. Judges' breakdown (display only) line/angle/style.
//   Bracket: seeds 1v16, 8v9, 5v12, 4v13, 3v14, 6v11, 7v10, 2v15; empty slot ⇒ bye.
//   Battle: B = Σ over 2 runs (lead + chase) of P + N(0, 6). |ΔB| < 1 ⇒ OMT: one re-run of both runs,
//           higher re-run total wins, ties to the better qualifier.
//   Final positions: winner, runner-up, SF losers, QF losers, R16 losers; ties in a band by qualifying rank.
//   Points: POINTS.drift.final[pos−1] + qualifying top 3 (3, 2, 1). Team points = sum over its drivers.

import { POINTS } from '../config/universe.js';
import { gaussian, uniform, chance, compareIds } from '../rng.js';
import { rankByPerf, awardTable, expectedRanks, sumPoints, clamp } from './common.js';

export const META = Object.freeze({
  discipline: 'drift',
  entrantKind: 'driver',
  sessions: Object.freeze(['qualifying', 'final']),
});

/** Tunable constants (all from §3.8 unless noted). */
export const DRIFT = Object.freeze({
  CAR_W: 0.35,
  EFF_W: 0.65,
  AFFINITY: 3,
  QUALI_RUNS: 2,
  QUALI_BASE: 50,
  QUALI_K: 0.6,
  QUALI_SD: 4,
  SPIN_BASE: 0.06,
  SPIN_MAX_SCORE: 30,
  JUDGE_W: Object.freeze([0.35, 0.35, 0.30]),   // line, angle, style
  JUDGE_SD: 1,
  BATTLE_SD: 6,
  BATTLE_RUNS: 2,
  OMT_THRESHOLD: 1.0,
  BRACKET_SIZE: 16,
  SEED_PAIRS: Object.freeze([[1, 16], [8, 9], [5, 12], [4, 13], [3, 14], [6, 11], [7, 10], [2, 15]]),
  STAGES: Object.freeze(['R16', 'QF', 'SF', 'F']),
  UPSET_SEED_GAP: 8,
  PERFECT_RUN: 82,   // T9: was 95 (never reached in 20 seasons)
});

const round1 = (x) => Math.round(x * 10) / 10;

/** Noise-free drift performance P. */
export function expectedPerformance(entrant, venue /* , ctx */) {
  const aff = entrant.affinity && venue && venue.style && entrant.affinity === venue.style ? DRIFT.AFFINITY : 0;
  return DRIFT.CAR_W * entrant.car + DRIFT.EFF_W * entrant.eff + aff;
}

/** Best possible haul for one driver in one round: the win plus top qualifier. */
export function maxPointsPerRound(/* venue */) {
  return POINTS.drift.final[0] + POINTS.drift.qualifying[0];
}

/** One solo qualifying run. Consumes 1 draw for the spin check, then 1 (spin) or 2 (gaussian) draws. */
function qualifyingRun(P, consistency, rng) {
  const pSpin = clamp(DRIFT.SPIN_BASE * (1.5 - consistency / 100), 0, 1);
  if (chance(rng, pSpin)) return { score: uniform(rng, 0, DRIFT.SPIN_MAX_SCORE), spin: true };
  const score = clamp(DRIFT.QUALI_BASE + DRIFT.QUALI_K * (P - DRIFT.QUALI_BASE) + gaussian(rng, DRIFT.QUALI_SD), 0, 100);
  return { score, spin: false };
}

/** Judges' breakdown [line, angle, style], jittered by N(0, 1) and renormalised so it sums to the score. */
function judgesBreakdown(score, rng) {
  const raw = DRIFT.JUDGE_W.map((w) => Math.max(0, score * w + gaussian(rng, DRIFT.JUDGE_SD)));
  const sum = raw[0] + raw[1] + raw[2];
  const parts = sum > 0 ? raw.map((x) => (x / sum) * score) : DRIFT.JUDGE_W.map((w) => score * w);
  const r = parts.map(round1);
  // Make the rounded parts add up to the rounded total (absorb the rounding residue into "style").
  r[2] = round1(round1(score) - r[0] - r[1]);
  return r;
}

/** Sum of BATTLE_RUNS runs of P + N(0, BATTLE_SD). */
function battleTotal(P, rng) {
  let t = 0;
  for (let i = 0; i < DRIFT.BATTLE_RUNS; i++) t += P + gaussian(rng, DRIFT.BATTLE_SD);
  return t;
}

function marginLabel(gap, omt) {
  if (omt && gap < DRIFT.OMT_THRESHOLD) return 'photo';
  if (gap < 4) return 'close';
  if (gap < 10) return 'clear';
  return 'dominant';
}

/**
 * @param {import('../types.js').RoundInput} input
 * @param {() => number} rng
 * @returns {import('../types.js').RoundResult}
 */
export function simulateRound(input, rng) {
  const venue = input.venue || {};
  const entrants = input.entrants.slice().sort((a, b) => compareIds(a.entrantId, b.entrantId));
  const byId = {};
  const P = {};
  for (const e of entrants) {
    byId[e.entrantId] = e;
    P[e.entrantId] = expectedPerformance(e, venue);
  }

  // ---------------------------------------------------------------- qualifying
  const quali = {};
  for (const e of entrants) {
    const runs = [];
    for (let i = 0; i < DRIFT.QUALI_RUNS; i++) runs.push(qualifyingRun(P[e.entrantId], e.consistency ?? 60, rng));
    const best = runs.reduce((a, b) => (b.score > a.score ? b : a));
    quali[e.entrantId] = { best: best.score, runs };
  }
  // Rank by best score; tie-break on the other run, then id.
  const qualiOrder = entrants
    .map((e) => e.entrantId)
    .sort((a, b) => {
      const qa = quali[a];
      const qb = quali[b];
      if (qb.best !== qa.best) return qb.best - qa.best;
      const sa = qa.runs.reduce((s, r) => s + r.score, 0);
      const sb = qb.runs.reduce((s, r) => s + r.score, 0);
      return (sb - sa) || compareIds(a, b);
    });
  const qualiRank = {};
  qualiOrder.forEach((id, i) => { qualiRank[id] = i + 1; });
  const scores = {};
  const breakdown = {};
  for (const id of qualiOrder) {
    scores[id] = round1(quali[id].best);
    breakdown[id] = judgesBreakdown(quali[id].best, rng);
  }
  const qualiPoints = awardTable(qualiOrder, null, POINTS.drift.qualifying);

  // ---------------------------------------------------------------- bracket
  const seeded = qualiOrder.slice(0, DRIFT.BRACKET_SIZE);   // seed s ⇒ seeded[s−1]
  const seedOf = (id) => qualiRank[id];
  let slots = [];
  for (const [sa, sb] of DRIFT.SEED_PAIRS) {
    slots.push(seeded[sa - 1] ?? null, seeded[sb - 1] ?? null);
  }

  const bracket = [];
  const eliminatedIn = {};   // id → stage index where eliminated
  const highlights = [];
  let champion = null;
  for (let stage = 0; stage < DRIFT.STAGES.length; stage++) {
    const matches = [];
    const next = [];
    for (let m = 0; m < slots.length; m += 2) {
      const a = slots[m];
      const b = slots[m + 1];
      const match = { a, b, winner: null, scoreA: null, scoreB: null, omt: false };
      if (a && b) {
        let tA = battleTotal(P[a], rng);
        let tB = battleTotal(P[b], rng);
        if (Math.abs(tA - tB) < DRIFT.OMT_THRESHOLD) {
          match.omt = true;
          match.firstA = round1(tA);
          match.firstB = round1(tB);
          tA = battleTotal(P[a], rng);
          tB = battleTotal(P[b], rng);
        }
        const winner = tA > tB ? a : tB > tA ? b : (seedOf(a) < seedOf(b) ? a : b);
        const loser = winner === a ? b : a;
        match.winner = winner;
        match.scoreA = round1(tA);
        match.scoreB = round1(tB);
        eliminatedIn[loser] = stage;
        const gap = Math.abs(tA - tB);
        const common = {
          driverId: winner, rivalId: loser,
          teamId: byId[winner].teamId, rivalTeamId: byId[loser].teamId,
          stage: DRIFT.STAGES[stage], round: input.round,
          winnerSeed: seedOf(winner), loserSeed: seedOf(loser),
          gap: `${round1(gap).toFixed(1)} judging points`, margin: marginLabel(gap, match.omt),
        };
        if (match.omt) {
          highlights.push({ type: 'drift_omt', importance: 40 + 10 * stage, entities: [winner, loser], data: { ...common } });
        }
        if (seedOf(winner) - seedOf(loser) >= DRIFT.UPSET_SEED_GAP) {
          highlights.push({ type: 'drift_upset_battle', importance: 45 + 10 * stage, entities: [winner, loser], data: { ...common, seedGap: seedOf(winner) - seedOf(loser) } });
        }
      } else if (a || b) {
        match.winner = a || b;
        match.bye = true;
      }
      matches.push(match);
      next.push(match.winner);
    }
    bracket.push(matches);
    if (stage === DRIFT.STAGES.length - 1) champion = next[0];
    slots = next;
  }

  // ---------------------------------------------------------------- final classification
  const finalOrder = [];
  if (champion) finalOrder.push(champion);
  for (let stage = DRIFT.STAGES.length - 1; stage >= 0; stage--) {
    const band = seeded.filter((id) => eliminatedIn[id] === stage).sort((x, y) => qualiRank[x] - qualiRank[y]);
    finalOrder.push(...band);
  }
  // Non-qualifiers for the Top 16 (only if the field exceeds 16) follow in qualifying order.
  for (const id of qualiOrder.slice(DRIFT.BRACKET_SIZE)) finalOrder.push(id);
  const finalPoints = awardTable(finalOrder, null, POINTS.drift.final);

  // ---------------------------------------------------------------- aggregate
  const status = {};
  for (const id of qualiOrder) status[id] = 'FIN';
  const personPoints = sumPoints(finalPoints, qualiPoints);
  const teamAcc = {};
  for (const e of entrants) teamAcc[e.teamId] = (teamAcc[e.teamId] || 0) + (personPoints[e.personId] || 0);
  const teamPoints = sumPoints(teamAcc);

  const exp = expectedRanks(entrants, (e) => P[e.entrantId]);
  const classified = {};
  finalOrder.forEach((id, i) => {
    classified[byId[id].personId] = { rank: i + 1, expectedRank: exp[id], fieldSize: entrants.length, status: 'FIN' };
  });

  const winners = {};
  if (champion) { winners.main = champion; winners.final = champion; }
  if (qualiOrder.length) winners.qualifying = qualiOrder[0];

  // Qualifying highlights.
  if (qualiOrder.length) {
    const top = qualiOrder[0];
    const second = qualiOrder[1] ?? null;
    highlights.push({
      type: 'drift_qualifying_top', importance: 30,
      entities: second ? [top, second] : [top],
      data: {
        driverId: top, rivalId: second, teamId: byId[top].teamId, round: input.round,
        score: scores[top].toFixed(1),
        gap: second ? `${round1(quali[top].best - quali[second].best).toFixed(1)} judging points` : null,
        breakdown: breakdown[top],
      },
    });
  }
  for (const id of qualiOrder) {
    if (quali[id].best >= DRIFT.PERFECT_RUN) {
      highlights.push({
        type: 'drift_perfect_run', importance: 55, entities: [id],
        data: { driverId: id, teamId: byId[id].teamId, round: input.round, score: scores[id].toFixed(1), breakdown: breakdown[id], qualiRank: qualiRank[id] },
      });
    }
  }

  const sessions = [
    { id: 'qualifying', kind: 'qualifying', order: qualiOrder, status: { ...status }, points: qualiPoints },
    { id: 'final', kind: 'final', order: finalOrder, status: { ...status }, points: finalPoints, grid: seeded },
  ];

  const compact = {
    round: input.round,
    qualifying: { order: qualiOrder, scores, breakdown, points: qualiPoints },
    bracket,
    finalOrder,
    points: personPoints,
    finalPoints,
  };

  return { sessions, personPoints, teamPoints, classified, winners, highlights, compact };
}

// Exposed for tests / tooling (not part of the §3.7 contract).
export const _internal = Object.freeze({ qualifyingRun, judgesBreakdown, battleTotal, marginLabel });
