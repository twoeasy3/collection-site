// Pure "what-if" re-scoring helpers: take a season's actual finishing orders
// and award points under a different table, producing standings in the same
// { id, points, wins } shape the league data files use. Wins always count
// actual race victories and break points ties, exactly as in data.js.

export const POINTS_PRESETS = [
  { id: 'classic', label: 'Classic', description: '10-8-6-5-4-3-2-1', build: () => [10, 8, 6, 5, 4, 3, 2, 1] },
  { id: 'wta', label: 'Winner takes all', description: 'Only the winner scores', build: () => [10] },
  { id: 'top15', label: 'Top 15', description: '25-20-16-13-11-10-9-8-7-6-5-4-3-2-1', build: () => [25, 20, 16, 13, 11, 10, 9, 8, 7, 6, 5, 4, 3, 2, 1] },
  { id: 'linear', label: 'Linear', description: 'N points for P1 down to 1 for last', build: n => Array.from({ length: n }, (_, i) => n - i) },
  { id: 'custom', label: 'Custom', description: 'Set your own points per position', build: null },
];

const pointsAt = (table, idx) => (idx >= 0 && idx < table.length ? Number(table[idx]) || 0 : 0);

const toStandings = (ids, points, wins) =>
  ids
    .map(id => ({ id, points: points[id], wins: wins[id] }))
    .sort((a, b) => b.points - a.points || b.wins - a.wins);

// Solaris: drivers score race (+ optional sprint, + optional fastest-lap
// bonus when the fastest-lap driver finishes in a scoring position);
// constructors sum both of their drivers.
export function rescoreSolaris(season, drivers, driverById, { racePoints, sprintPoints = null, flBonus = 0 }) {
  const driverIds = drivers.map(d => d.id);
  const teamIds = [...new Set(drivers.map(d => d.teamId))];
  const driverPoints = Object.fromEntries(driverIds.map(id => [id, 0]));
  const driverWins = Object.fromEntries(driverIds.map(id => [id, 0]));
  const teamPoints = Object.fromEntries(teamIds.map(id => [id, 0]));
  const teamWins = Object.fromEntries(teamIds.map(id => [id, 0]));

  const award = (driverId, pts) => {
    if (!pts) return;
    driverPoints[driverId] += pts;
    teamPoints[driverById[driverId].teamId] += pts;
  };

  season.races.forEach(race => {
    if (sprintPoints && race.sprintOrder) {
      race.sprintOrder.forEach((driverId, i) => award(driverId, pointsAt(sprintPoints, i)));
    }
    race.raceOrder.forEach((driverId, i) => {
      let pts = pointsAt(racePoints, i);
      if (flBonus && driverId === race.fastestLapDriver && i < racePoints.length) pts += flBonus;
      award(driverId, pts);
    });
    const winner = race.raceOrder[0];
    driverWins[winner] += 1;
    teamWins[driverById[winner].teamId] += 1;
  });

  return {
    drivers: toStandings(driverIds, driverPoints, driverWins),
    constructors: toStandings(teamIds, teamPoints, teamWins),
  };
}

// Horizon: each class is scored independently from its class finishing order.
export function rescoreHorizon(season, teamsByClass, { racePoints }) {
  const result = {};
  Object.entries(teamsByClass).forEach(([cls, teams]) => {
    const ids = teams.map(t => t.id);
    const points = Object.fromEntries(ids.map(id => [id, 0]));
    const wins = Object.fromEntries(ids.map(id => [id, 0]));
    season.races.forEach(race => {
      const order = race.classOrders[cls] || [];
      order.forEach((teamId, i) => { points[teamId] += pointsAt(racePoints, i); });
      if (order.length) wins[order[0]] += 1;
    });
    result[cls] = toStandings(ids, points, wins);
  });
  return result;
}

// Compare two standings lists. Returned in re-scored order; delta > 0 means
// the entry climbs under the alternative system.
export function diffStandings(actual, alt) {
  const actualIdx = Object.fromEntries(actual.map((row, i) => [row.id, i]));
  return alt.map((row, i) => {
    const a = actualIdx[row.id];
    const actualPos = a === undefined ? null : a + 1;
    return {
      id: row.id,
      actualPos,
      altPos: i + 1,
      delta: actualPos === null ? 0 : actualPos - (i + 1),
      actualPts: a === undefined ? 0 : actual[a].points,
      altPts: row.points,
    };
  });
}
