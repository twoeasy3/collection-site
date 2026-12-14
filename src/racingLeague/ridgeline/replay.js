// Pure helpers for the Season Replay tab. Everything here is derived from
// the seeded season in data.js (overall order, Power Stage order and the
// per-round standings snapshot) — no per-stage timings exist, so none are
// invented.

// { [crewId]: [position after R1, position after R2, ...] } (1-based)
export function positionHistory(season) {
  const history = {};
  season.rallies.forEach((rally, roundIdx) => {
    rally.standingsAfter.forEach((row, i) => {
      (history[row.id] ??= [])[roundIdx] = i + 1;
    });
  });
  return history;
}

// One row per crew (in final-standings order), one cell per rally.
// cell: { finish, points, powerStagePos, powerStagePoints, onStrongSurface }
export function resultMatrix(season, crews) {
  const crewById = Object.fromEntries(crews.map(c => [c.id, c]));
  return season.finalStandings.map(standing => {
    const crew = crewById[standing.id];
    const cells = season.rallies.map(rally => {
      const psIdx = rally.powerStageOrder.indexOf(crew.id);
      return {
        round: rally.round,
        surface: rally.surface,
        finish: rally.overallOrder.indexOf(crew.id) + 1,
        points: rally.overallPoints[crew.id] ?? 0,
        powerStagePos: psIdx + 1,
        powerStagePoints: rally.powerStagePoints[crew.id] ?? 0,
        onStrongSurface: rally.surface === crew.strongSurface,
      };
    });
    return { crew, cells, totalPoints: standing.points };
  });
}

const avg = xs => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : null);

// Average overall finish on the crew's strongSurface vs every other surface.
// delta > 0 means the crew finished that many places higher on its
// strong surface (i.e. the specialty paid off).
export function surfaceSplits(season, crews) {
  return crews.map(crew => {
    const strong = [];
    const other = [];
    season.rallies.forEach(rally => {
      const finish = rally.overallOrder.indexOf(crew.id) + 1;
      (rally.surface === crew.strongSurface ? strong : other).push(finish);
    });
    const strongAvg = avg(strong);
    const otherAvg = avg(other);
    const delta = strongAvg != null && otherAvg != null ? otherAvg - strongAvg : null;
    return {
      crew,
      strongSurface: crew.strongSurface,
      strongCount: strong.length,
      strongAvg,
      otherCount: other.length,
      otherAvg,
      delta,
      paidOff: delta != null && delta > 0,
    };
  }).sort((a, b) => (b.delta ?? -Infinity) - (a.delta ?? -Infinity));
}

// Net championship-position change from after Rally 1 to the final round,
// plus the single biggest round-to-round jump for each crew.
export function biggestMovers(season) {
  const history = positionHistory(season);
  return Object.entries(history).map(([id, positions]) => {
    let bestJump = { gain: 0, round: null };
    for (let i = 1; i < positions.length; i++) {
      const gain = positions[i - 1] - positions[i];
      if (Math.abs(gain) > Math.abs(bestJump.gain)) bestJump = { gain, round: i + 1 };
    }
    const start = positions[0];
    const end = positions[positions.length - 1];
    return {
      id,
      start,
      end,
      net: start - end,
      best: Math.min(...positions),
      worst: Math.max(...positions),
      bestJump,
    };
  }).sort((a, b) => Math.abs(b.net) - Math.abs(a.net) || b.net - a.net);
}
