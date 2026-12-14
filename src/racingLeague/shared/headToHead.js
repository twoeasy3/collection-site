// Pure head-to-head maths shared by the Solaris and Horizon Teams tabs.
// A "race" here is any session object with a finishing order; adapters
// below turn each league's season data into that shape.

const PODIUM = 3;
const POINTS_POSITIONS = 10;

function emptyTotals() {
  return { aheadCount: 0, wins: 0, podiums: 0, pointsFinishes: 0, avgFinish: null, bestFinish: null, points: 0, starts: 0 };
}

function addFinish(totals, pos, pts) {
  if (pos == null) return;
  totals.starts += 1;
  totals.posSum = (totals.posSum ?? 0) + pos;
  if (pos === 1) totals.wins += 1;
  if (pos <= PODIUM) totals.podiums += 1;
  if (pts != null ? pts > 0 : pos <= POINTS_POSITIONS) totals.pointsFinishes += 1;
  totals.bestFinish = totals.bestFinish == null ? pos : Math.min(totals.bestFinish, pos);
  totals.points += pts ?? 0;
}

function finalise(totals) {
  const { posSum, ...rest } = totals;
  return { ...rest, avgFinish: rest.starts ? posSum / rest.starts : null };
}

// races: session list; getOrder(race) -> array of entrant ids, best first.
// opts.getPoints(race, id) -> points scored in that session (optional).
// opts.getStandings(race) -> [{ id, points }] championship table after it (optional).
// opts.getLabel(race) -> short cell label (defaults to `RD n`).
export function compareEntrants(races, getOrder, idA, idB, opts = {}) {
  const { getPoints, getStandings, getLabel } = opts;
  const a = emptyTotals();
  const b = emptyTotals();
  const rounds = [];
  const pointsAfter = [];

  races.forEach((race, i) => {
    const order = getOrder(race) || [];
    const ia = order.indexOf(idA);
    const ib = order.indexOf(idB);
    const posA = ia === -1 ? null : ia + 1;
    const posB = ib === -1 ? null : ib + 1;
    let aheadId = null;
    if (posA != null && (posB == null || posA < posB)) aheadId = idA;
    else if (posB != null && (posA == null || posB < posA)) aheadId = idB;
    if (aheadId === idA) a.aheadCount += 1;
    if (aheadId === idB) b.aheadCount += 1;

    addFinish(a, posA, getPoints ? getPoints(race, idA) : null);
    addFinish(b, posB, getPoints ? getPoints(race, idB) : null);

    rounds.push({
      round: race.round,
      label: getLabel ? getLabel(race) : `RD ${race.round}`,
      sprint: !!race.sprint,
      posA,
      posB,
      aheadId,
    });

    // Championship points line: one point per calendar round (the last
    // session of a round carries that round's standings).
    const next = races[i + 1];
    if (getStandings && (!next || next.round !== race.round)) {
      const table = getStandings(race) || [];
      const pa = table.find(r => r.id === idA)?.points ?? 0;
      const pb = table.find(r => r.id === idB)?.points ?? 0;
      pointsAfter.push({ round: race.round, a: pa, b: pb, diff: pa - pb });
    }
  });

  return { idA, idB, rounds, totals: { [idA]: finalise(a), [idB]: finalise(b), a: finalise(a), b: finalise(b) }, pointsAfter };
}

// Solaris: flattens the calendar into sessions. With includeSprints the
// sprint of a sprint weekend precedes its grand prix as its own cell.
export function solarisOrders(races, includeSprints = false) {
  const sessions = [];
  races.forEach(race => {
    if (includeSprints && race.sprintOrder) {
      sessions.push({ round: race.round, sprint: true, order: race.sprintOrder, points: race.sprintPoints || {}, race });
    }
    sessions.push({ round: race.round, sprint: false, order: race.raceOrder, points: race.racePoints || {}, race });
  });
  return {
    races: sessions,
    getOrder: s => s.order,
    getPoints: (s, id) => s.points[id] ?? 0,
    getStandings: s => s.race.driverStandingsAfter,
    getLabel: s => (s.sprint ? `RD ${s.round} S` : `RD ${s.round}`),
  };
}

// Horizon: compares cars (team ids) within one class.
export function horizonClassOrder(cls) {
  return {
    getOrder: race => race.classOrders[cls],
    getPoints: (race, id) => race.classPoints[cls]?.[id] ?? 0,
    getStandings: race => race.standingsAfter[cls],
  };
}
