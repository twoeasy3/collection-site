// Pure aggregators for the Collection Insights page. Every function takes the
// app-shaped car list (see toAppCar) plus, where relevant, a `getStats(car)`
// lookup into car_stats.json, and returns plain rows:
//   { key, label, value, carId }   carId = the "best example" car to link to.
import { statsKeyFor, CLASS_ORDER, ARCHETYPE_ORDER } from '../utils/carStats';
import { resolveCountries, makeCountriesFor } from '../components/CountryFlags';

export const parseYear = (car) => {
  const y = parseInt(car.Year, 10);
  return !isNaN(y) && y >= 1000 && y <= 9999 ? y : null;
};

// Stats lookup over the raw car_stats.json `byKey` object.
export const makeStatsLookup = (byKey) => (car) => (byKey ? byKey[statsKeyFor(car)] || null : null);

// Best example of a group: highest rating, then a cover car, then lowest ID.
const exampleScore = (car, getStats) => {
  const s = getStats ? getStats(car) : null;
  return [s ? Number(s.r) || 0 : -1, car.Cover ? 1 : 0, -(parseInt(car.ID, 10) || 0)];
};
export const pickBest = (cars, getStats) => {
  let best = null, bestScore = null;
  for (const c of cars) {
    const sc = exampleScore(c, getStats);
    if (!best || sc[0] > bestScore[0] || (sc[0] === bestScore[0] && (sc[1] > bestScore[1] || (sc[1] === bestScore[1] && sc[2] > bestScore[2])))) {
      best = c; bestScore = sc;
    }
  }
  return best;
};

// Group cars by one or more keys per car; returns rows sorted by count desc.
const groupRows = (cars, keysFor, getStats) => {
  const groups = new Map();
  for (const car of cars) {
    for (const k of new Set(keysFor(car))) {
      if (!k) continue;
      if (!groups.has(k)) groups.set(k, []);
      groups.get(k).push(car);
    }
  }
  return [...groups.entries()]
    .map(([key, list]) => ({ key, label: key, value: list.length, carId: pickBest(list, getStats)?.ID ?? null }))
    .sort((a, b) => b.value - a.value || String(a.label).localeCompare(String(b.label)));
};

// Cars per decade, chronological (no "Unknown" bucket).
export const byDecade = (cars, getStats) =>
  groupRows(cars, (c) => { const y = parseYear(c); return y ? [`${Math.floor(y / 10) * 10}s`] : []; }, getStats)
    .sort((a, b) => parseInt(a.key, 10) - parseInt(b.key, 10));

// Top values of a single string field (Make, Brand, Series...).
export const topN = (cars, field, n = Infinity, getStats) =>
  groupRows(cars, (c) => [String(c[field] || '').trim()], getStats).slice(0, n);

// Countries (car override/additive resolved against the make), '~' ignored.
export const carCountries = (car) =>
  resolveCountries(car.Country, makeCountriesFor(car.Make)).filter((c) => c && c !== '~').map((c) => String(c).toUpperCase());

export const byCountry = (cars, getStats) =>
  groupRows(cars, carCountries, getStats).map((r) => ({ ...r, flag: r.key }));

// Categories are multi-valued: a car counts once in each of its categories.
export const byCategory = (cars, getStats) =>
  groupRows(cars, (c) => (Array.isArray(c.Category) ? c.Category.map((x) => String(x).trim()) : []), getStats);

// Rated classes E..X (U = unrated is left out).
export const RATED_CLASSES = CLASS_ORDER.filter((c) => c !== 'U');

export const classDistribution = (cars, getStats) => {
  const groups = Object.fromEntries(RATED_CLASSES.map((cl) => [cl, []]));
  for (const car of cars) {
    const s = getStats(car);
    if (s && groups[s.cl]) groups[s.cl].push(car);
  }
  return RATED_CLASSES.map((cl) => ({ key: cl, label: cl, value: groups[cl].length, carId: pickBest(groups[cl], getStats)?.ID ?? null }));
};

// For each class: counts per archetype, in ARCHETYPE_ORDER.
export const archetypeMixByClass = (cars, getStats) => {
  const mix = Object.fromEntries(RATED_CLASSES.map((cl) => [cl, Object.fromEntries(ARCHETYPE_ORDER.map((a) => [a, 0]))]));
  for (const car of cars) {
    const s = getStats(car);
    if (!s || !mix[s.cl]) continue;
    const ar = ARCHETYPE_ORDER.includes(s.ar) ? s.ar : 'balanced';
    mix[s.cl][ar] += 1;
  }
  return RATED_CLASSES.map((cl) => {
    const total = Object.values(mix[cl]).reduce((a, b) => a + b, 0);
    return { cl, total, parts: ARCHETYPE_ORDER.map((ar) => ({ ar, value: mix[cl][ar] })).filter((p) => p.value > 0) };
  });
};

// Fastest top speed overall plus the highest-rated car in each class.
export const recordHolders = (cars, getStats) => {
  let fastest = null;
  const bestByClass = {};
  for (const car of cars) {
    const s = getStats(car);
    if (!s) continue;
    const ts = Number(s.ts) || 0;
    if (!fastest || ts > fastest.value) fastest = { car, value: ts, stats: s };
    const r = Number(s.r) || 0;
    if (RATED_CLASSES.includes(s.cl) && (!bestByClass[s.cl] || r > bestByClass[s.cl].value)) bestByClass[s.cl] = { car, value: r, stats: s };
  }
  return { fastest, bestByClass: RATED_CLASSES.filter((cl) => bestByClass[cl]).map((cl) => ({ cl, ...bestByClass[cl] })) };
};

export const headlineCounts = (cars) => {
  const makes = new Set(), countries = new Set();
  let oldest = null, newest = null;
  for (const car of cars) {
    const m = String(car.Make || '').trim();
    if (m) makes.add(m.toLowerCase());
    for (const c of carCountries(car)) countries.add(c);
    const y = parseYear(car);
    if (y) {
      if (!oldest || y < oldest.year) oldest = { year: y, car };
      if (!newest || y > newest.year) newest = { year: y, car };
    }
  }
  return { cars: cars.length, makes: makes.size, countries: countries.size, oldest, newest };
};
