// Thin client for the autonomous-universe Worker API (DESIGN.md §5.2). Relative URLs:
// Vite dev already proxies /api to the deployed Worker.
//
// A preview harness (LivePreview.jsx) can install a mock transport so every hook works
// offline against the sample fixture; production never sets one.

const BASE = '/api/sim';

export class ApiError extends Error {
  constructor(message, { status = 0, path = '' } = {}) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
    this.path = path;
  }
}

let mockTransport = null;

/** Install (fn: (path) => Promise<json>) or remove (null) a mock transport. */
export function setMockTransport(fn) {
  mockTransport = typeof fn === 'function' ? fn : null;
}

export const hasMockTransport = () => mockTransport !== null;

/** Builds `?a=1&b=2`, dropping null / undefined / '' values. */
export function queryString(params = {}) {
  const sp = new URLSearchParams();
  for (const [k, v] of Object.entries(params)) {
    if (v === null || v === undefined || v === '') continue;
    sp.set(k, String(v));
  }
  const s = sp.toString();
  return s ? `?${s}` : '';
}

/**
 * GET `${BASE}${path}` and parse JSON.
 * @param {string} path  e.g. '/universe'
 * @param {{ signal?: AbortSignal, timeoutMs?: number }} [opts]
 */
export async function fetchJSON(path, { signal, timeoutMs } = {}) {
  if (mockTransport) return mockTransport(path);
  const ctrl = new AbortController();
  const onAbort = () => ctrl.abort(signal?.reason);
  if (signal) {
    if (signal.aborted) ctrl.abort(signal.reason);
    else signal.addEventListener('abort', onAbort, { once: true });
  }
  const timer = timeoutMs ? setTimeout(() => ctrl.abort(new ApiError('Request timed out', { path })), timeoutMs) : null;
  try {
    const res = await fetch(`${BASE}${path}`, { signal: ctrl.signal, headers: { Accept: 'application/json' } });
    if (!res.ok) throw new ApiError(`HTTP ${res.status} for ${path}`, { status: res.status, path });
    const type = res.headers.get('content-type') || '';
    if (!type.includes('json')) throw new ApiError(`Unexpected content type for ${path}`, { status: res.status, path });
    return await res.json();
  } finally {
    if (timer) clearTimeout(timer);
    if (signal) signal.removeEventListener('abort', onAbort);
  }
}

export const getUniverse = (opts) => fetchJSON('/universe', opts);
export const getStatus = (opts) => fetchJSON('/status', opts);
export const getDiscipline = (d, season, opts) => fetchJSON(`/discipline/${encodeURIComponent(d)}${queryString({ season })}`, opts);
export const getLeagueHistory = (leagueId, opts) => fetchJSON(`/league/${encodeURIComponent(leagueId)}/history`, opts);
/** params: { discipline, league, entity, type, before, limit } */
export const getNews = (params = {}, opts) => fetchJSON(`/news${queryString({ limit: 30, ...params })}`, opts);
export const getPerson = (id, opts) => fetchJSON(`/person/${encodeURIComponent(id)}`, opts);
export const getTeam = (id, opts) => fetchJSON(`/team/${encodeURIComponent(id)}`, opts);
/** params: { season, discipline, type, limit } */
export const getTransfers = (params = {}, opts) => fetchJSON(`/transfers${queryString({ limit: 50, ...params })}`, opts);
export const getMarket = (opts) => fetchJSON('/market', opts);
export const getPeople = (params = {}, opts) => fetchJSON(`/people${queryString(params)}`, opts);
export const getCross = (eventId, season, opts) => fetchJSON(`/cross/${encodeURIComponent(eventId)}${queryString({ season })}`, opts);
