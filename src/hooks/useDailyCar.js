import { useCallback, useMemo, useState } from 'react';
import { isUnnamedCar } from '../utils/carUtils';

// Local copy of mulberry32 (the one in utils/carStats is not exported):
// a tiny seeded PRNG returning floats in [0, 1).
function mulberry32(a) {
  return function () {
    a |= 0; a = (a + 0x6D2B79F5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// Local calendar date as YYYYMMDD, e.g. 20261214. Same seed for every visitor
// on the same local day.
export const todaySeed = (d = new Date()) => d.getFullYear() * 10000 + (d.getMonth() + 1) * 100 + d.getDate();

const SEEN_KEY = 'dailySpotlightSeen';
// Whether the spotlight has not yet been shown today on this device.
export const shouldAutoOpenSpotlight = () => {
  try { return localStorage.getItem(SEEN_KEY) !== String(todaySeed()); } catch { return false; }
};
export const markSpotlightSeen = () => {
  try { localStorage.setItem(SEEN_KEY, String(todaySeed())); } catch { /* storage unavailable */ }
};

// "1987" -> "1980s"; null when the year is missing or not a number.
export const decadeOf = (car) => {
  const y = parseInt(car.Year, 10);
  return Number.isFinite(y) && y > 1800 ? `${Math.floor(y / 10) * 10}s` : null;
};

// Cars worth spotlighting: no broken image, no UNNAMED_CAR placeholder, and
// enough of a name to show. Sorted by ID so the pick doesn't depend on the
// order the list arrived in.
const isEligible = (c) => c && c.Broken_image !== 'TRUE' && !isUnnamedCar(c) && String(c.Model || '').trim() && String(c.Make || '').trim();

// Car of the Day + "Surprise me".
//   dailyCar        - today's deterministic pick (prefers cars with stats)
//   randomCar(f)    - a random eligible car matching { cls, decade }, or null
//   reroll(f)       - pick a random car into `spotlightCar` (returns it)
//   spotlightCar    - what the spotlight currently shows (reroll or daily)
//   showToday()     - go back to the daily pick
export function useDailyCar(cars, getStats) {
  const [rolledId, setRolledId] = useState(null);
  const seed = todaySeed();

  const pool = useMemo(() => {
    const eligible = (cars || []).filter(isEligible).sort((a, b) => Number(a.ID) - Number(b.ID));
    if (!getStats) return eligible;
    const withStats = eligible.filter(c => getStats(c));
    return withStats.length ? withStats : eligible;
  }, [cars, getStats]);

  const dailyCar = useMemo(() => {
    if (!pool.length) return null;
    const rnd = mulberry32(seed);
    rnd(); // discard the first draw: adjacent seeds start close together
    return pool[Math.floor(rnd() * pool.length)];
  }, [pool, seed]);

  const randomCar = useCallback((filters = {}) => {
    const { cls, decade, excludeId } = filters;
    let matches = pool.filter(c =>
      (!cls || getStats?.(c)?.cl === cls) && (!decade || decadeOf(c) === decade));
    if (matches.length > 1 && excludeId != null) matches = matches.filter(c => c.ID !== excludeId);
    return matches.length ? matches[Math.floor(Math.random() * matches.length)] : null;
  }, [pool, getStats]);

  const reroll = useCallback((filters = {}) => {
    const car = randomCar(filters);
    if (car) setRolledId(car.ID);
    return car;
  }, [randomCar]);

  const showToday = useCallback(() => setRolledId(null), []);

  const rolled = rolledId != null ? pool.find(c => c.ID === rolledId) : null;
  const spotlightCar = rolled || dailyCar;

  const decades = useMemo(() => [...new Set(pool.map(decadeOf).filter(Boolean))].sort(), [pool]);

  return { dailyCar, randomCar, reroll, showToday, spotlightCar, isDaily: !rolled, decades };
}
