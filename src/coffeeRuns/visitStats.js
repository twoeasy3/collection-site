// Pure helpers that turn every stop's visit_dates into a "habits" picture
// for StatsPanel. No React, no I/O.
//
// Day keys: visit dates are stored as plain 'YYYY-MM-DD' strings. They're
// parsed as *calendar days* (never through `new Date(str)`, which would read
// them as UTC midnight and shift a day in negative-offset zones), and turned
// into an integer day number via Date.UTC so arithmetic is free of DST
// jumps. "Today" is the local calendar day, matching CalendarPanel.
import { asVisitDates } from './visitDates';

const MONTH_SHORT = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
export const WEEKDAY_SHORT = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];
const DAY_RE = /^(\d{4})-(\d{2})-(\d{2})$/;
const pad = (n) => String(n).padStart(2, '0');

// 'YYYY-MM-DD' -> integer days since 1970-01-01, or null if malformed.
export function dayNumber(key) {
  const m = DAY_RE.exec(String(key ?? '').slice(0, 10));
  if (!m) return null;
  const ms = Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
  return Number.isFinite(ms) ? Math.floor(ms / 86400000) : null;
}

export function dayKey(dayNum) {
  const d = new Date(dayNum * 86400000);
  return `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}`;
}

// The local calendar day as a day number (overridable for testing).
export function todayNumber(now = new Date()) {
  return dayNumber(`${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`);
}

// 0 = Monday ... 6 = Sunday (1970-01-01 was a Thursday).
const weekdayOf = (dayNum) => (((dayNum + 3) % 7) + 7) % 7;

// One entry per (stop, day) visit, oldest first.
export function buildVisitLog(stops) {
  const log = [];
  for (const stop of stops || []) {
    const seen = new Set();
    for (const raw of asVisitDates(stop.visit_dates)) {
      const day = dayNumber(raw);
      if (day == null || seen.has(day)) continue;
      seen.add(day);
      log.push({ day, date: dayKey(day), stop });
    }
  }
  return log.sort((a, b) => a.day - b.day);
}

// Workday index: consecutive Mon-Fri days map to consecutive integers, so
// Fri -> Mon counts as "the next day". Weekend days return null.
function workdayIndex(dayNum) {
  const wd = weekdayOf(dayNum);
  if (wd > 4) return null;
  return Math.floor((dayNum - wd) / 7) * 5 + wd;
}

// Current and longest run of consecutive days with at least one visit.
// With workdaysOnly, weekend visits are ignored and weekends don't break a
// run. The current streak is still "alive" if the latest unit (today, or
// the most recent workday) has no visit yet but the one before it does.
export function streaks(log, { workdaysOnly = false, today = todayNumber() } = {}) {
  const toUnit = workdaysOnly ? workdayIndex : (d) => d;
  const units = new Set();
  for (const v of log) {
    const u = toUnit(v.day);
    if (u != null) units.add(u);
  }
  const sorted = [...units].sort((a, b) => a - b);

  let longest = 0, run = 0, prev = null;
  for (const u of sorted) {
    run = prev != null && u === prev + 1 ? run + 1 : 1;
    longest = Math.max(longest, run);
    prev = u;
  }

  // Anchor on today (or the most recent workday). A date ahead of local
  // today (e.g. logged in UTC) moves the anchor forward rather than being
  // dropped.
  let anchorDay = today;
  while (toUnit(anchorDay) == null) anchorDay -= 1;
  let anchor = toUnit(anchorDay);
  if (sorted.length && sorted[sorted.length - 1] > anchor) anchor = sorted[sorted.length - 1];
  let cursor = units.has(anchor) ? anchor : anchor - 1;
  let current = 0;
  while (units.has(cursor)) { current += 1; cursor -= 1; }

  return { current, longest };
}

// Visits per calendar month for the last n months, oldest first.
export function monthlyCounts(log, n = 12, today = todayNumber()) {
  const t = new Date(today * 86400000);
  const endY = t.getUTCFullYear(), endM = t.getUTCMonth();
  const out = [];
  const index = {};
  for (let i = n - 1; i >= 0; i--) {
    const total = endY * 12 + endM - i;
    const y = Math.floor(total / 12), m = total % 12;
    const key = `${y}-${pad(m + 1)}`;
    index[key] = out.length;
    out.push({ key, label: MONTH_SHORT[m], year: y, count: 0 });
  }
  for (const v of log) {
    const i = index[v.date.slice(0, 7)];
    if (i != null) out[i].count += 1;
  }
  return out;
}

// Visit counts by weekday, Monday first.
export function weekdayHistogram(log) {
  const counts = [0, 0, 0, 0, 0, 0, 0];
  for (const v of log) counts[weekdayOf(v.day)] += 1;
  return counts;
}

function perStop(log) {
  const map = new Map();
  for (const v of log) {
    const e = map.get(v.stop.id) || { stop: v.stop, count: 0, first: v.day, last: v.day };
    e.count += 1;
    e.first = Math.min(e.first, v.day);
    e.last = Math.max(e.last, v.day);
    map.set(v.stop.id, e);
  }
  return [...map.values()];
}

// Most-visited stops; ties go to the more recently visited one.
export function topStops(log, n = 5) {
  return perStop(log)
    .sort((a, b) => b.count - a.count || b.last - a.last)
    .slice(0, n);
}

// Average rating across visits (rated stops only), or null. Callers show it
// as a tier, never as a number.
export function visitWeightedAvgRating(log) {
  let sum = 0, n = 0;
  for (const v of log) {
    const r = Number(v.stop.rating);
    if (r > 0) { sum += r; n += 1; }
  }
  return n ? sum / n : null;
}

export const GENRE_BUCKETS = [
  { id: 'dessert', label: 'Dessert', mid: 1.5, test: (g) => g <= 3 },
  { id: 'kopi', label: 'Kopi', mid: 5, test: (g) => g > 3 && g < 7 },
  { id: 'exotic', label: 'Exotic', mid: 8.5, test: (g) => g >= 7 },
];

export function genreMix(log) {
  const counts = GENRE_BUCKETS.map(b => ({ ...b, count: 0 }));
  for (const v of log) {
    const g = Number(v.stop.genre ?? 5);
    const b = counts.find(c => c.test(g));
    if (b) b.count += 1;
  }
  return counts.map(({ test, ...rest }) => rest);
}

// Five buckets of two price points each, labelled $ .. $$$$$ like PriceBadge.
export function priceMix(log) {
  const counts = [1, 2, 3, 4, 5].map(k => ({ id: k, label: '$'.repeat(k), mid: k * 2 - 0.5, count: 0 }));
  for (const v of log) {
    const p = Math.max(1, Math.min(10, Math.round(Number(v.stop.price ?? 5)) || 5));
    counts[Math.ceil(p / 2) - 1].count += 1;
  }
  return counts;
}

// Stops whose first-ever visit falls in the current calendar month.
export function newStopsThisMonth(log, today = todayNumber()) {
  const month = dayKey(today).slice(0, 7);
  return perStop(log)
    .filter(e => dayKey(e.first).slice(0, 7) === month)
    .sort((a, b) => b.first - a.first);
}

// Stops rated at least minTier (TIER_LABELS index; 7 = A) whose latest
// visit is more than `days` days ago. Longest-neglected first.
export function overdueFavorites(log, { minTier = 7, days = 30, today = todayNumber() } = {}) {
  return perStop(log)
    .filter(e => Number(e.stop.rating) >= minTier && today - e.last > days)
    .map(e => ({ ...e, daysSince: today - e.last }))
    .sort((a, b) => b.daysSince - a.daysSince || Number(b.stop.rating) - Number(a.stop.rating));
}
