// React hooks over the live store and the /api/sim endpoints (DESIGN.md §6.1).
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { live, subscribe, getVersion, hydrateUniverse, setStatus } from './store';
import { getNews, getPerson, getTransfers, getMarket, getStatus } from './api';
import { LEGACY_KEYS } from '../../sim/adapters/legacy.js';

/** Re-renders on every store change; returns the `live` singleton. */
export function useLiveStore() {
  useSyncExternalStore(subscribe, getVersion, getVersion);
  return live;
}

/** Ensures hydration was attempted; returns { universe, legacy, status, hydrated, loading, error, retry }. */
export function useUniverse() {
  const s = useLiveStore();
  useEffect(() => {
    if (!live.hydrated && !live.loading && !live.error) hydrateUniverse();
  }, []);
  const retry = useCallback(() => { live.error = null; hydrateUniverse({ force: true }); }, []);
  return { universe: s.universe, legacy: s.legacy, status: s.status, hydrated: s.hydrated, loading: s.loading || (!s.hydrated && !s.error), error: s.error, retry };
}

/** DisciplineBundle + its legacy-shaped module for discipline d. */
export function useDiscipline(d) {
  const u = useUniverse();
  const bundle = u.universe?.disciplines?.[d] ?? null;
  const legacy = u.legacy?.[LEGACY_KEYS[d]] ?? null;
  return { ...u, bundle, legacy };
}

/**
 * League pages (touring/drift, and F2 shells) provide their discipline here so tab components,
 * which LeagueShell renders with no props, can read it.
 */
export const DisciplineContext = createContext(null);
export const useDisciplineContext = () => useContext(DisciplineContext);

/** Generic fetch-on-key hook. fetcher(signal) → Promise. */
function useFetch(key, fetcher, enabled = true) {
  const [state, setState] = useState({ data: null, loading: enabled, error: null });
  const [nonce, setNonce] = useState(0);
  useEffect(() => {
    if (!enabled) { setState({ data: null, loading: false, error: null }); return undefined; }
    const ctrl = new AbortController();
    setState((s) => ({ data: s.data, loading: true, error: null }));
    fetcher(ctrl.signal)
      .then((data) => { if (!ctrl.signal.aborted) setState({ data, loading: false, error: null }); })
      .catch((error) => { if (!ctrl.signal.aborted) setState({ data: null, loading: false, error }); });
    return () => ctrl.abort();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key, enabled, nonce]);
  const reload = useCallback(() => setNonce((n) => n + 1), []);
  return { ...state, reload };
}

/**
 * Paged news feed. filter: { discipline, league, entity, type, limit }.
 * Returns { items, loading, error, hasMore, loadMore, reload }.
 */
export function useNews(filter = {}) {
  const key = JSON.stringify(filter);
  const [items, setItems] = useState([]);
  const [next, setNext] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(null);
  const [nonce, setNonce] = useState(0);
  const ctrlRef = useRef(null);

  const fetchPage = useCallback((before, replace) => {
    ctrlRef.current?.abort();
    const ctrl = new AbortController();
    ctrlRef.current = ctrl;
    setLoading(true);
    setError(null);
    getNews({ ...JSON.parse(key), before }, { signal: ctrl.signal })
      .then((res) => {
        if (ctrl.signal.aborted) return;
        const got = res?.items ?? [];
        setItems((prev) => {
          if (replace) return got;
          const seen = new Set(prev.map((x) => x.id));
          return prev.concat(got.filter((x) => !seen.has(x.id)));
        });
        setNext(res?.next ?? null);
        setLoading(false);
      })
      .catch((err) => { if (!ctrl.signal.aborted) { setError(err); setLoading(false); } });
  }, [key]);

  useEffect(() => {
    setItems([]);
    setNext(null);
    fetchPage(undefined, true);
    return () => ctrlRef.current?.abort();
  }, [fetchPage, nonce]);

  const loadMore = useCallback(() => { if (next && !loading) fetchPage(next, false); }, [next, loading, fetchPage]);
  const reload = useCallback(() => setNonce((n) => n + 1), []);
  return { items, loading, error, hasMore: Boolean(next), loadMore, reload };
}

/** PersonProfile for id (null id ⇒ idle). */
export function usePerson(id) {
  return useFetch(`person:${id}`, (signal) => getPerson(id, { signal }), Boolean(id));
}

/** filter: { season, discipline, type, limit } → { data: { items }, loading, error, reload } */
export function useTransfers(filter = {}) {
  const key = JSON.stringify(filter);
  return useFetch(`transfers:${key}`, (signal) => getTransfers(JSON.parse(key), { signal }));
}

export function useMarket({ enabled = true } = {}) {
  return useFetch('market', (signal) => getMarket({ signal }), enabled);
}

/**
 * Ticks every second until isoTarget; cleared on unmount.
 * → { ms, done } (ms null when there is no target)
 */
export function useCountdown(isoTarget) {
  const target = isoTarget ? Date.parse(isoTarget) : NaN;
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (Number.isNaN(target)) return undefined;
    setNow(Date.now());
    const id = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(id);
  }, [target]);
  if (Number.isNaN(target)) return { ms: null, done: false };
  const ms = Math.max(0, target - now);
  return { ms, done: ms === 0 };
}

/** Polls /api/sim/status (default every 5 min); seeds from the hydrated payload. */
export function useStatus({ pollMs = 300_000 } = {}) {
  const s = useLiveStore();
  const [error, setError] = useState(null);
  useEffect(() => {
    let alive = true;
    const ctrl = new AbortController();
    const tick = () => getStatus({ signal: ctrl.signal })
      .then((st) => { if (alive) { setStatus(st); setError(null); } })
      .catch((e) => { if (alive && !ctrl.signal.aborted) setError(e); });
    tick();
    const id = pollMs ? setInterval(tick, pollMs) : null;
    return () => { alive = false; ctrl.abort(); if (id) clearInterval(id); };
  }, [pollMs]);
  return useMemo(() => ({ status: s.status, error }), [s.status, error]);
}
