// Tier 3/4 daily digests (DESIGN.md §4.1 step 2): one `tier_roundup` per league per day, listing the winners.
// Pure ES module: no Worker, DOM or Node APIs.

import { compareIds } from '../rng.js';
import { familyOf, MARKET_FAMILIES } from './tone.js';
import { listJoin, flattenSlots } from './render.js';

/** Event types whose lead person counts as a winner in a digest. */
export const DIGEST_WIN_TYPES = Object.freeze([
  'race_win', 'dominant_win', 'close_win', 'maiden_win', 'home_win', 'comeback_win', 'win_streak', 'back_to_back',
  'endurance_class_win', 'endurance_24h_win', 'touring_reverse_grid_win', 'touring_ballast_leader_win', 'touring_double',
]);

/** Tier 3/4 non-market events are reported only through digests. */
export function isDigestEvent(event) {
  return event.tier != null && event.tier >= 3 && !MARKET_FAMILIES.includes(familyOf(event.type));
}

function winnerLabel(flat) {
  const who = flat['driver.name'] || flat['team.name'];
  if (!who) return null;
  const extra = [];
  if (flat['driver.name'] && flat['team.name']) extra.push(flat['team.name']);
  if (flat.cls) extra.push(flat.cls);
  if (flat.race != null && flat['driver.name']) extra.push(`Race ${flat.race}`);
  return extra.length ? `${who} (${extra.join(', ')})` : who;
}

/**
 * Build one tier_roundup event per tier 3/4 league from that league's events of the day.
 * A sim-provided `tier_roundup` for a league is used as-is (first by id). Leagues without winners get no digest.
 * @param {import('../types.js').SimEvent[]} events
 * @returns {import('../types.js').SimEvent[]} digest events, sorted by league id
 */
export function buildDigests(events) {
  const groups = new Map();
  for (const ev of events) {
    if (!isDigestEvent(ev) || !ev.leagueId) continue;
    if (!groups.has(ev.leagueId)) groups.set(ev.leagueId, []);
    groups.get(ev.leagueId).push(ev);
  }
  const out = [];
  for (const leagueId of [...groups.keys()].sort(compareIds)) {
    const evs = groups.get(leagueId).slice().sort((a, b) => compareIds(String(a.id), String(b.id)));
    const provided = evs.find((e) => e.type === 'tier_roundup');
    if (provided) { out.push(provided); continue; }
    const wins = evs.filter((e) => DIGEST_WIN_TYPES.includes(e.type));
    if (!wins.length) continue;
    const labels = [];
    const seen = new Set();
    const entities = [];
    for (const w of wins) {
      const flat = flattenSlots(w.data || {});
      const lab = winnerLabel(flat);
      const key = `${flat['driver.name'] || flat['team.name']}|${flat.cls ?? ''}|${flat.race ?? ''}`;
      if (!lab || seen.has(key)) continue;
      seen.add(key);
      labels.push(lab);
      for (const id of w.entities || []) if (!entities.includes(id)) entities.push(id);
    }
    if (!labels.length) continue;
    const first = wins[0];
    const baseData = first.data || {};
    const data = {
      ...baseData,
      winners: { list: listJoin(labels), count: labels.length },
    };
    out.push({
      id: `${first.id}:roundup`,
      day: first.day,
      type: 'tier_roundup',
      leagueId,
      discipline: first.discipline,
      tier: first.tier,
      importance: Math.max(20, ...evs.map((e) => e.importance || 0)),
      entities,
      data,
    });
  }
  return out;
}
