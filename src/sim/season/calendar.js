// Season calendars (DESIGN.md §3.10). The same 16 venues for all four tiers of a discipline (lower tiers are
// support races); round r of season s is raced on universe day seasonStartDay(s) − 1 + CYCLE.roundDays[r − 1].
// Pure ES module.

import { CYCLE, ROUNDS_PER_SEASON, seasonStartDay } from '../config/universe.js';
import { VENUES } from '../config/venues.js';
import { venueShort } from '../world.js';

/**
 * @param {string} discipline
 * @param {number} season
 * @param {number} [startDay] first universe day of the season (default seasonStartDay(season))
 * @returns {object[]} 16 Venue objects { round, dayIndex, name, short, country, … } (plain copies)
 */
export function buildCalendar(discipline, season, startDay = seasonStartDay(season)) {
  const venues = VENUES[discipline];
  if (!venues || venues.length !== ROUNDS_PER_SEASON) throw new Error(`buildCalendar: no 16-venue pool for ${discipline}`);
  return venues.map((v, i) => {
    const out = { ...v, round: i + 1, dayIndex: startDay - 1 + CYCLE.roundDays[i] };
    delete out.date;
    out.short = venueShort(v, discipline);
    return out;
  });
}
