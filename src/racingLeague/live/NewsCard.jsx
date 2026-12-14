import { Fragment } from 'react';
import { disciplineNoun, leagueShortOf, shortDate, accentOf } from './format';

const escapeRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/**
 * Splits text on the names of the item's entities and turns each person mention into a
 * button (onEntity(id)). entities: [{ id, name, kind: 'person'|'team' }].
 */
function Linked({ text, entities, onEntity }) {
  const named = entities.filter((e) => e.name && e.name.length > 2).sort((a, b) => b.name.length - a.name.length);
  if (!named.length || !onEntity) return text;
  const re = new RegExp(`(${named.map((e) => escapeRe(e.name)).join('|')})`, 'g');
  const byName = Object.fromEntries(named.map((e) => [e.name, e]));
  return text.split(re).map((part, i) => {
    const e = byName[part];
    if (!e || e.kind !== 'person') return <Fragment key={i}>{part}</Fragment>;
    return (
      <button key={i} type="button" className="lv-entity-link" onClick={() => onEntity(e.id)}>{part}</button>
    );
  });
}

/**
 * One clipping. item: NewsDTO. resolve(id) → { name, kind } | null (universe index lookup).
 * compact: headline + lede only.
 */
function NewsCard({ item, resolve, onEntity, compact = false }) {
  const entities = (item.entities ?? []).map((id) => ({ id, ...(resolve?.(id) ?? {}) })).filter((e) => e.name);
  const paragraphs = String(item.body ?? '').split(/\n\n+/).filter(Boolean);
  const shown = compact ? paragraphs.slice(0, 1) : paragraphs;
  const accent = item.discipline ? accentOf(item.discipline)[0] : 'var(--tx-3)';
  return (
    <article className={`lv-news-card lv-tone-${item.tone ?? 'neutral'}${compact ? ' lv-news-compact' : ''}`} style={{ '--lv-accent': accent }}>
      <header className="lv-news-mast">
        <span className="lv-news-outlet">{item.outlet?.name ?? 'The Apex Wire'}</span>
        <span className="lv-news-meta">
          {item.discipline ? disciplineNoun(item.discipline) : 'Universe'}
          {item.leagueId ? ` · ${leagueShortOf(item.leagueId)}` : ''}
          {' · '}
          <time dateTime={item.isoDate}>{shortDate(item.isoDate)}</time>
        </span>
      </header>
      <h3 className="lv-news-headline">
        <Linked text={item.headline ?? ''} entities={entities} onEntity={onEntity} />
      </h3>
      {shown.map((p, i) => (
        <p key={i} className={i === 0 ? 'lv-news-lede' : 'lv-news-body'}>
          <Linked text={p} entities={entities} onEntity={onEntity} />
        </p>
      ))}
      {!compact && entities.some((e) => e.kind === 'person') && onEntity && (
        <div className="lv-news-tags">
          {entities.filter((e) => e.kind === 'person').map((e) => (
            <button key={e.id} type="button" className="lv-chip lv-chip-sm" onClick={() => onEntity(e.id)}>{e.name}</button>
          ))}
        </div>
      )}
    </article>
  );
}

export default NewsCard;
