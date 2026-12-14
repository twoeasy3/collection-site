// Success ballast, as the touring engine applies it (DESIGN.md §3.8): the driver in standings
// position pos (1-based) carries max(0, 57 − 6·pos) kg — 51 kg for the leader down to 3 kg for
// P9 — provided they have scored. No ballast in the final round.
export const ballastForPosition = (pos) => Math.max(0, 57 - 6 * pos);

/** { personId: kg } for the round after the given standings; {} when that round is the last. */
export function nextRoundBallast(driverStandings, nextRound, roundsTotal = 16) {
  if (!nextRound || nextRound >= roundsTotal) return {};
  const out = {};
  driverStandings.forEach((row, i) => {
    const kg = row.points > 0 ? ballastForPosition(i + 1) : 0;
    if (kg > 0) out[row.id] = kg;
  });
  return out;
}
