import './live.css';
import { useEffect, useMemo, useRef, useState } from 'react';
import NewsCard from './NewsCard';
import { useNews, useLiveStore, useDisciplineContext } from './hooks';
import { DISCIPLINES, disciplineNoun, familyOf, FAMILY_LABELS, NEWS_FAMILIES, universeIndex } from './format';

/** Universe-wide id → { name, kind } resolver, memoised on the hydrated payload. */
export function useEntityResolver() {
  const s = useLiveStore();
  return useMemo(() => {
    const ix = universeIndex(s.universe);
    return (id) => {
      if (ix.people[id]) return { name: ix.people[id].name, kind: 'person' };
      if (ix.teams[id]) return { name: ix.teams[id].name, kind: 'team' };
      return null;
    };
  }, [s.universe]);
}

/**
 * News feed with filters (discipline chips, tier, family) and an infinite list.
 * Props: discipline (fixes the discipline; else read from DisciplineContext, else chips),
 *        entity (only clippings mentioning this id), onSelectPerson(id), pageSize.
 */
function NewsFeed({ discipline: fixedProp, entity, onSelectPerson, pageSize = 30, title = 'Paddock news' }) {
  const ctx = useDisciplineContext();
  const fixed = fixedProp ?? ctx?.discipline ?? null;
  const onEntity = onSelectPerson ?? ctx?.onSelectPerson ?? null;
  const [disc, setDisc] = useState(fixed);
  const [tier, setTier] = useState(null);
  const [family, setFamily] = useState('');
  useEffect(() => { setDisc(fixed); }, [fixed]);

  const filter = useMemo(() => ({
    discipline: disc || undefined,
    league: disc && tier ? `${disc}-${tier}` : undefined,
    entity: entity || undefined,
    limit: pageSize,
  }), [disc, tier, entity, pageSize]);
  const { items, loading, error, hasMore, loadMore, reload } = useNews(filter);
  const resolve = useEntityResolver();

  // Tier without a discipline and family are filtered client-side (the API has no such params).
  const shown = items.filter((n) => (!tier || n.tier === tier) && (!family || familyOf(n.eventType) === family));

  const sentinel = useRef(null);
  useEffect(() => {
    const el = sentinel.current;
    if (!el || typeof IntersectionObserver === 'undefined') return undefined;
    const io = new IntersectionObserver((entries) => { if (entries.some((e) => e.isIntersecting)) loadMore(); }, { rootMargin: '400px' });
    io.observe(el);
    return () => io.disconnect();
  }, [loadMore]);

  return (
    <div className="lv-news-feed">
      {title && <div className="rl-section-title">{title}</div>}
      <div className="lv-filter-row">
        {!fixed && (
          <div className="lv-chip-group" role="group" aria-label="Discipline">
            <button type="button" className={`lv-chip${!disc ? ' active' : ''}`} onClick={() => setDisc(null)}>All</button>
            {DISCIPLINES.map((d) => (
              <button type="button" key={d} className={`lv-chip${disc === d ? ' active' : ''}`} onClick={() => setDisc(d)}>{disciplineNoun(d)}</button>
            ))}
          </div>
        )}
        <div className="lv-chip-group" role="group" aria-label="Tier">
          <button type="button" className={`lv-chip${!tier ? ' active' : ''}`} onClick={() => setTier(null)}>All tiers</button>
          {[1, 2, 3, 4].map((t) => (
            <button type="button" key={t} className={`lv-chip${tier === t ? ' active' : ''}`} onClick={() => setTier(t)}>T{t}</button>
          ))}
        </div>
        <select className="lv-select" value={family} onChange={(e) => setFamily(e.target.value)} aria-label="Story type">
          <option value="">All stories</option>
          {Object.keys(NEWS_FAMILIES).map((f) => <option key={f} value={f}>{FAMILY_LABELS[f]}</option>)}
        </select>
      </div>

      {error && !items.length && (
        <div className="lv-empty">
          The news wire is unreachable right now. <button type="button" className="lv-link-btn" onClick={reload}>Try again</button>
        </div>
      )}
      {!error && !loading && !shown.length && <div className="lv-empty">No stories match these filters yet.</div>}

      <div className="lv-news-list">
        {shown.map((item) => <NewsCard key={item.id} item={item} resolve={resolve} onEntity={onEntity} />)}
      </div>

      <div ref={sentinel} />
      {loading && <div className="lv-empty">Loading stories…</div>}
      {hasMore && !loading && (
        <div className="lv-more-row"><button type="button" className="rl-toggle-btn" onClick={loadMore}>Load more</button></div>
      )}
    </div>
  );
}

export default NewsFeed;
