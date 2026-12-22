// Pure helpers that turn per-round cumulative standings into chart series
// for ProgressionChart. Every series carries `values` (cumulative points
// after each round) and `positions` (1-based championship position after
// each round) so the chart tooltip can show movement like "P3 → P1".

function seriesFromSnapshots(snapshots) {
  // snapshots: one sorted [{id, points, wins}] array per round.
  const byId = new Map();
  snapshots.forEach((rows, r) => {
    rows.forEach((row, i) => {
      if (!byId.has(row.id)) {
        byId.set(row.id, {
          id: row.id,
          values: new Array(snapshots.length).fill(0),
          positions: new Array(snapshots.length).fill(rows.length),
          wins: new Array(snapshots.length).fill(0),
        });
      }
      const s = byId.get(row.id);
      s.values[r] = row.points;
      s.positions[r] = i + 1;
      s.wins[r] = row.wins ?? 0;
    });
  });
  const last = snapshots.length - 1;
  return [...byId.values()].sort((a, b) => a.positions[last] - b.positions[last]);
}

// Solaris: key is 'driverStandingsAfter' or 'teamStandingsAfter'.
export function fromStandingsAfter(races, key) {
  return seriesFromSnapshots(races.map(r => r[key] ?? []));
}

// Horizon: cumulative per-class standings, cls = 'Prototype' | 'GT'.
export function fromClassStandings(races, cls) {
  return seriesFromSnapshots(races.map(r => r.standingsAfter?.[cls] ?? []));
}

export function roundsFromRaces(races, shorten = name => name) {
  return races.map(r => ({ round: r.round, label: shorten(r.name) }));
}

// Rounds (0-based index) where the championship leader changed, comparing the
// leader after each round with the leader after the previous one.
export function leadChanges(series) {
  if (!series.length) return [];
  const n = series[0].values.length;
  const leaderAt = r => series.find(s => s.positions[r] === 1);
  const changes = [];
  for (let r = 1; r < n; r++) {
    const prev = leaderAt(r - 1);
    const cur = leaderAt(r);
    if (prev && cur && prev.id !== cur.id) changes.push({ index: r, fromId: prev.id, toId: cur.id, points: cur.values[r], margin: cur.values[r] - prev.values[r] });
  }
  return changes;
}

// The first round (0-based index) after which the split between the top `k`
// and the rest can no longer change: the k-th placed entry leads the (k+1)-th
// by more than the maximum points still available to one entry.
// remainingMax[r] = most points one entry can still score after round r.
// k = 1 → title decided; k = n - zone → relegation zone settled; k = zone →
// promotion zone settled. Strict ">" so count-back ties are never assumed.
// Returns -1 if the split was only fixed at the final round (or never).
export function settledIndex(series, k, remainingMax) {
  if (!series.length || k <= 0 || k >= series.length) return -1;
  const n = series[0].values.length;
  for (let r = 0; r < n - 1; r++) {
    const pts = series.map(s => s.values[r]).sort((a, b) => b - a);
    if (pts[k - 1] - pts[k] > remainingMax[r]) return r;
  }
  return -1;
}

// remainingMax helper: perRoundMax(race) = most one entry can score that round.
export function remainingMaxByRound(races, perRoundMax) {
  const per = races.map(perRoundMax);
  return per.map((_, r) => per.slice(r + 1).reduce((a, b) => a + b, 0));
}
