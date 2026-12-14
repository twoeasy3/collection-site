// Module-singleton store for the live universe (DESIGN.md §6.1).
//
// "Hydrate then lazy-import": Universe.jsx (F2) awaits hydrateUniverse() before it
// lazy-loads the league shells, whose data.js façades call liveOr(...) at module
// evaluation time. On any failure `live.hydrated` stays false and every façade falls
// back to its static export.

import { buildLegacyModules } from '../../sim/adapters/legacy.js';
import { getUniverse } from './api';

export const LEGACY_MODULE_KEYS = ['solaris', 'horizon', 'ridgeline', 'touring', 'drift', 'championsLeague', 'worldCup'];

export const live = {
  status: null,
  universe: null,
  legacy: Object.fromEntries(LEGACY_MODULE_KEYS.map((k) => [k, null])),
  hydrated: false,
  error: null,
  loading: false,
};

// ---- subscription (for hooks; façades read `live` directly) ----
let version = 0;
const listeners = new Set();
const notify = () => { version += 1; listeners.forEach((fn) => fn()); };
export function subscribe(fn) { listeners.add(fn); return () => listeners.delete(fn); }
export const getVersion = () => version;

/** Installs an already-fetched UniversePayload. Returns true on success. */
export function setUniverse(universe) {
  try {
    const legacy = buildLegacyModules(universe);
    live.universe = universe;
    live.status = universe?.status ?? live.status;
    live.legacy = legacy;
    live.hydrated = true;
    live.error = null;
    return true;
  } catch (err) {
    live.hydrated = false;
    live.error = err;
    return false;
  } finally {
    live.loading = false;
    notify();
  }
}

/** Updates just the status (useStatus polling). */
export function setStatus(status) {
  if (!status) return;
  live.status = status;
  notify();
}

let inflight = null;

/**
 * Fetches /api/sim/universe and builds the legacy modules. Concurrent calls share one request.
 * Resolves to `live.hydrated` (never rejects).
 */
export function hydrateUniverse({ timeoutMs = 6000, force = false } = {}) {
  if (live.hydrated && !force) return Promise.resolve(true);
  if (inflight) return inflight;
  live.loading = true;
  notify();
  inflight = getUniverse({ timeoutMs })
    .then((u) => setUniverse(u))
    .catch((err) => {
      live.hydrated = false;
      live.error = err;
      live.loading = false;
      notify();
      return false;
    })
    .finally(() => { inflight = null; });
  return inflight;
}

/** Façade helper: the live export when hydrated, else the static fallback. */
export function liveOr(moduleKey, exportName, fallback) {
  if (!live.hydrated) return fallback;
  const mod = live.legacy[moduleKey];
  if (!mod || !(exportName in mod) || mod[exportName] === undefined) return fallback;
  return mod[exportName];
}
