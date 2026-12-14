// Path Explorer helpers — derive per-driver routes, upsets, and a "chalk"
// (higher seed always wins) version of the Champions League bracket from the
// static simulated BRACKET in data.js. Pure functions, no state.

import { BRACKET, SEEDED } from './data';

export const ROUND_NAMES = ['Quarterfinals', 'Semifinals', 'Final'];

function loserOf(match) {
  return match.winner.id === match.a.id ? match.b : match.a;
}

function chalkMarginLabel(margin) {
  if (margin < 2) return 'Photo finish';
  if (margin < 5) return 'Close duel';
  if (margin < 10) return 'Clear win';
  return 'Dominant win';
}

// Chalk duel: no randomness — each driver performs exactly at their rating,
// and the higher seed (lower seed number) advances.
function chalkDuel(a, b) {
  const winner = a.seed < b.seed ? a : b;
  const margin = Math.abs(a.rating - b.rating);
  return { a, b, perfA: a.rating, perfB: b.rating, winner, margin, marginLabel: chalkMarginLabel(margin) };
}

let chalkCache = null;

// Re-runs the bracket with the same QF pairings (1v8, 4v5, 3v6, 2v7) but the
// higher seed advancing every time. Same shape as BRACKET.
export function chalkBracket() {
  if (chalkCache) return chalkCache;
  const bySeed = (n) => SEEDED.find(q => q.seed === n);
  const qf = [
    chalkDuel(bySeed(1), bySeed(8)),
    chalkDuel(bySeed(4), bySeed(5)),
    chalkDuel(bySeed(3), bySeed(6)),
    chalkDuel(bySeed(2), bySeed(7)),
  ];
  const sf = [chalkDuel(qf[0].winner, qf[1].winner), chalkDuel(qf[2].winner, qf[3].winner)];
  const final = chalkDuel(sf[0].winner, sf[1].winner);
  chalkCache = { rounds: [qf, sf, [final]], champion: final.winner };
  return chalkCache;
}

// Every duel the entrant drove, in order, ending with their elimination (or
// the final). Each step: { roundIndex, roundName, matchIndex, match, opponent, won }.
export function pathFor(entrantId, bracket = BRACKET) {
  const path = [];
  bracket.rounds.forEach((round, roundIndex) => {
    round.forEach((match, matchIndex) => {
      if (match.a.id !== entrantId && match.b.id !== entrantId) return;
      const opponent = match.a.id === entrantId ? match.b : match.a;
      path.push({
        roundIndex,
        roundName: ROUND_NAMES[roundIndex],
        matchIndex,
        match,
        opponent,
        won: match.winner.id === entrantId,
      });
    });
  });
  return path;
}

// Furthest stage reached, as a short label.
export function finishFor(entrantId, bracket = BRACKET) {
  const path = pathFor(entrantId, bracket);
  if (!path.length) return '—';
  const last = path[path.length - 1];
  if (last.roundIndex === 2) return last.won ? 'Champion' : 'Runner-up';
  return last.roundIndex === 1 ? 'Semifinalist' : 'Quarterfinalist';
}

// Duels won by the lower seed (higher seed number), in bracket order.
export function upsets(bracket = BRACKET) {
  const out = [];
  bracket.rounds.forEach((round, roundIndex) => {
    round.forEach((match, matchIndex) => {
      const loser = loserOf(match);
      if (match.winner.seed > loser.seed) {
        out.push({
          roundIndex,
          roundName: ROUND_NAMES[roundIndex],
          matchIndex,
          match,
          winner: match.winner,
          loser,
          seedGap: match.winner.seed - loser.seed,
        });
      }
    });
  });
  return out;
}

// Shared bar domain across both the actual and chalk brackets so bar
// lengths are comparable between every duel card and both modes.
function perfDomain() {
  const values = [];
  [BRACKET, chalkBracket()].forEach(b => b.rounds.flat().forEach(m => values.push(m.perfA, m.perfB)));
  const lo = Math.floor(Math.min(...values)) - 5;
  const hi = Math.ceil(Math.max(...values));
  return [lo, hi];
}

let domainCache = null;

export function duelStats(match) {
  if (!domainCache) domainCache = perfDomain();
  const [lo, hi] = domainCache;
  const pct = (v) => Math.max(2, Math.min(100, ((v - lo) / (hi - lo)) * 100));
  const loser = loserOf(match);
  return {
    winner: match.winner,
    loser,
    isUpset: match.winner.seed > loser.seed,
    seedGap: Math.abs(match.a.seed - match.b.seed),
    perfA: match.perfA,
    perfB: match.perfB,
    pctA: pct(match.perfA),
    pctB: pct(match.perfB),
    margin: match.margin,
    marginLabel: match.marginLabel,
    ratingEdge: match.a.rating - match.b.rating,
    domain: domainCache,
  };
}
