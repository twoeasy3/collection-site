// Round-by-round derivations for the Nations Race tab. Everything is computed
// from RESULT.rounds[].pointsAwarded so it always agrees with the final
// standings shown on the Standings tab.

import { QUALIFIERS, SQUADS, RESULT } from './data';

const driverById = Object.fromEntries(QUALIFIERS.map(q => [q.id, q]));

// Source leagues in qualification order (e.g. SGP, HEC, RRC).
export const SOURCE_LEAGUES = QUALIFIERS.reduce((acc, q) => {
  if (!acc.some(l => l.short === q.sourceShort)) acc.push({ short: q.sourceShort, name: q.sourceLeague });
  return acc;
}, []);

// Short labels for the x axis: index 0 is the start line (everyone on 0).
export const ROUND_LABELS = ['Start', ...RESULT.rounds.map(r => r.name)];

function cumulate(perRound) {
  const out = [0];
  perRound.forEach(p => out.push(out[out.length - 1] + p));
  return out;
}

// [{ id, label, flag, series: [0, afterR1, afterR2, ...], perRound: [...], final }]
// sorted by final total (same order as RESULT.nationsStandings).
export function cumulativeByNation() {
  return RESULT.nationsStandings.map(row => {
    const perRound = RESULT.rounds.map(r =>
      SQUADS[row.country].reduce((sum, d) => sum + (r.pointsAwarded[d.id] || 0), 0));
    const series = cumulate(perRound);
    return {
      id: row.country,
      label: row.country.toUpperCase(),
      flag: row.country,
      sub: row.squad.map(d => d.name).join(' / '),
      perRound,
      series,
      final: series[series.length - 1],
    };
  });
}

// Same shape as cumulativeByNation(), one entry per qualified driver, sorted
// by final Golden Driver points.
export function cumulativeByDriver() {
  return RESULT.goldenDriverStandings.map(row => {
    const perRound = RESULT.rounds.map(r => r.pointsAwarded[row.id] || 0);
    const series = cumulate(perRound);
    return {
      id: row.id,
      label: row.name,
      flag: row.nationality,
      sub: row.sourceShort,
      perRound,
      series,
      final: series[series.length - 1],
    };
  });
}

// Standings after `roundIdx` (1-based; 0 = start) with the previous round's
// position for movement arrows. Ties keep the final-standings order.
export function standingsAt(entries, roundIdx) {
  const rank = idx => {
    const sorted = entries
      .map((e, order) => ({ e, order }))
      .sort((a, b) => b.e.series[idx] - a.e.series[idx] || a.order - b.order);
    return Object.fromEntries(sorted.map((s, i) => [s.e.id, i + 1]));
  };
  const now = rank(roundIdx);
  const prev = roundIdx > 1 ? rank(roundIdx - 1) : null;
  const rows = entries
    .map(e => ({
      ...e,
      points: e.series[roundIdx],
      roundPoints: roundIdx > 0 ? e.perRound[roundIdx - 1] : 0,
      pos: now[e.id],
      move: prev ? prev[e.id] - now[e.id] : 0,
    }))
    .sort((a, b) => a.pos - b.pos);
  const top = rows[0]?.points ?? 0;
  return rows.map(r => ({ ...r, gap: top - r.points }));
}

function leadersAt(entries, idx) {
  const max = Math.max(...entries.map(e => e.series[idx]));
  return { ids: entries.filter(e => e.series[idx] === max).map(e => e.id), points: max };
}

// Every round where the (sole or shared) leadership changed hands, compared
// with the previous round's leaders. Round 1 establishes the first leader and
// is not counted as a change.
// [{ roundIdx, roundName, from: [ids], to: [ids], margin }]
export function leadChanges(entries) {
  const changes = [];
  for (let idx = 2; idx < ROUND_LABELS.length; idx++) {
    const prev = leadersAt(entries, idx - 1);
    const cur = leadersAt(entries, idx);
    const same = prev.ids.length === cur.ids.length && prev.ids.every(id => cur.ids.includes(id));
    if (same) continue;
    const second = Math.max(...entries.filter(e => !cur.ids.includes(e.id)).map(e => e.series[idx]), 0);
    changes.push({
      roundIdx: idx,
      roundName: ROUND_LABELS[idx],
      from: prev.ids,
      to: cur.ids,
      margin: cur.ids.length > 1 ? 0 : cur.points - second,
    });
  }
  return changes;
}

// Per-nation points split by the drivers' source league, counting rounds
// 1..roundIdx (defaults to all rounds).
// [{ country, total, parts: [{ short, name, points }] }] sorted by total.
export function leagueContribution(roundIdx = RESULT.rounds.length) {
  const rounds = RESULT.rounds.slice(0, roundIdx);
  return Object.keys(SQUADS)
    .map(country => {
      const parts = SOURCE_LEAGUES.map(l => ({
        ...l,
        points: SQUADS[country]
          .filter(d => d.sourceShort === l.short)
          .reduce((sum, d) => sum + rounds.reduce((s, r) => s + (r.pointsAwarded[d.id] || 0), 0), 0),
      }));
      return { country, total: parts.reduce((s, p) => s + p.points, 0), parts, squad: SQUADS[country] };
    })
    .sort((a, b) => b.total - a.total || a.country.localeCompare(b.country));
}

export { driverById };
