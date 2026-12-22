import { useEffect, useMemo, useState } from 'react';
import CountryFlags from './CountryFlags';
import ClassBadge from './ClassBadge';
import { getCarDisplayName } from '../utils/carUtils';
import { getHeroImage, FALLBACK_HERO_IMAGE } from '../utils/images';
import { STAT_FIELDS, CLASS_ORDER, CLASS_LABELS, ARCHETYPE_LABELS } from '../utils/carStats';
import { markSpotlightSeen } from '../hooks/useDailyCar';

const btn = (bg, color = '#fff', extra = {}) => ({ padding: '6px 12px', fontSize: '0.8em', fontWeight: 'bold', backgroundColor: bg, color, border: 'none', borderRadius: '4px', cursor: 'pointer', ...extra });
const selectStyle = { padding: '4px', fontSize: '0.75em', borderRadius: '4px', border: '1px solid var(--bd-3)', backgroundColor: 'var(--bg-input)', color: 'var(--tx)' };
const chip = { display: 'inline-block', padding: '2px 8px', fontSize: '0.7em', fontWeight: 'bold', borderRadius: '10px', border: '1px solid var(--bd-3)', color: 'var(--tx-2)', backgroundColor: 'var(--bg-raised)' };

// The two stats where the car ranks highest within its class, e.g.
// "Top 8% handling in B class". Skips stats with no percentile (tiny class,
// crossing of 0).
function standoutStats(stats, classPercentile) {
  if (!stats || !classPercentile) return [];
  return STAT_FIELDS
    .map(f => ({ f, p: classPercentile(stats.cl, f.key, stats[f.key]) }))
    .filter(x => x.p != null && x.p >= 50)
    .sort((a, b) => b.p - a.p)
    .slice(0, 2)
    .map(({ f, p }) => ({
      key: f.key, color: f.color,
      text: `Top ${Math.max(1, Math.round(100 - p))}% ${f.label.toLowerCase()} in ${CLASS_LABELS[stats.cl] || `${stats.cl} class`}`,
    }));
}

// "Car of the Day" modal: today's spotlight car (same for every visitor) with
// a "Surprise me" re-roll (optional class/decade filters) and a jump to the
// car in the gallery.
function DailyCarSpotlight({ daily, imageUpdates, getStats, classPercentile, statsAvailable, onViewInGallery, onClose }) {
  const { spotlightCar: car, isDaily, reroll, showToday, decades } = daily;
  const [cls, setCls] = useState('');
  const [decade, setDecade] = useState('');
  const [noMatch, setNoMatch] = useState(false);

  useEffect(() => { markSpotlightSeen(); }, []);
  useEffect(() => {
    const onKey = (e) => { if (e.key === 'Escape') onClose(); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  const stats = car && getStats ? getStats(car) : null;
  const standouts = useMemo(() => standoutStats(stats, classPercentile), [stats, classPercentile]);

  if (!car) return null;
  const name = getCarDisplayName(car);
  const heroSrc = getHeroImage(car, imageUpdates);
  const categories = Array.isArray(car.Category) ? car.Category : [];
  const archetype = stats?.ar ? ARCHETYPE_LABELS[stats.ar] || stats.ar : null;

  const surprise = () => {
    const picked = reroll({ cls: cls || undefined, decade: decade || undefined, excludeId: car.ID });
    setNoMatch(!picked);
  };

  return (
    <div onClick={onClose} style={{ position: 'fixed', inset: 0, backgroundColor: 'rgba(0,0,0,0.8)', zIndex: 10000, display: 'flex', alignItems: 'center', justifyContent: 'center', padding: '12px', boxSizing: 'border-box' }}>
      <div onClick={(e) => e.stopPropagation()} role="dialog" aria-label="Car of the Day" style={{ width: 'min(720px, 100%)', maxHeight: '100%', overflowY: 'auto', backgroundColor: 'var(--bg-surface)', color: 'var(--tx)', border: '1px solid var(--bd-2)', borderRadius: '10px', boxShadow: '0 12px 40px rgba(0,0,0,0.6)' }}>
        <div style={{ display: 'flex', alignItems: 'center', padding: '8px 12px', borderBottom: '1px solid var(--bd)' }}>
          <span style={{ fontWeight: 800, letterSpacing: '0.06em', fontSize: '0.85em', color: isDaily ? '#f0a500' : 'var(--accent)' }}>
            {isDaily ? '★ CAR OF THE DAY' : '🎲 SURPRISE PICK'}
          </span>
          <button onClick={onClose} aria-label="Close" style={{ marginLeft: 'auto', background: 'transparent', border: 'none', color: 'var(--tx-3)', fontSize: '1.2em', cursor: 'pointer', lineHeight: 1 }}>✕</button>
        </div>

        <div style={{ backgroundColor: '#000', display: 'flex', justifyContent: 'center' }}>
          <img
            key={heroSrc}
            src={heroSrc}
            alt={name}
            onError={(e) => { e.target.onerror = null; e.target.src = FALLBACK_HERO_IMAGE; }}
            style={{ width: '100%', maxHeight: '50vh', objectFit: 'contain', display: 'block' }}
          />
        </div>

        <div style={{ padding: '12px' }}>
          <h2 style={{ margin: '0 0 6px 0', display: 'flex', alignItems: 'center', flexWrap: 'wrap', gap: '4px', fontSize: '1.3em' }}>
            {name}
            <CountryFlags make={car.Make} carCountry={car.Country} style={{ fontSize: '0.9em' }} />
            {stats && <ClassBadge cls={stats.cl} rating={stats.r} style={{ marginLeft: '6px', fontSize: '0.6em' }} />}
          </h2>

          {(categories.length > 0 || archetype) && (
            <div style={{ display: 'flex', flexWrap: 'wrap', gap: '4px', marginBottom: '8px' }}>
              {archetype && <span style={{ ...chip, borderColor: '#f0a500', color: '#f0a500' }}>{archetype}</span>}
              {categories.map(cat => <span key={cat} style={chip}>{cat}</span>)}
            </div>
          )}

          {standouts.length > 0 && (
            <ul style={{ listStyle: 'none', margin: '0 0 10px 0', padding: 0, display: 'flex', flexDirection: 'column', gap: '4px' }}>
              {standouts.map(s => (
                <li key={s.key} style={{ fontSize: '0.85em', fontWeight: 'bold', color: 'var(--tx-2)', display: 'flex', alignItems: 'center', gap: '6px' }}>
                  <span style={{ width: '10px', height: '10px', borderRadius: '2px', backgroundColor: s.color, flexShrink: 0 }} />
                  {s.text}
                </li>
              ))}
            </ul>
          )}

          <div style={{ display: 'flex', flexWrap: 'wrap', gap: '6px', alignItems: 'center' }}>
            <button onClick={() => { showToday(); setNoMatch(false); }} disabled={isDaily} style={btn('transparent', isDaily ? 'var(--tx-3)' : '#f0a500', { border: `1px solid ${isDaily ? 'var(--bd-3)' : '#f0a500'}`, cursor: isDaily ? 'default' : 'pointer' })}>★ Today</button>
            <button onClick={surprise} style={btn('#6f42c1')}>🎲 Surprise me</button>
            <button onClick={() => onViewInGallery(car)} style={btn('#cc2200', '#fff', { marginLeft: 'auto' })}>View in gallery →</button>
          </div>

          <div style={{ display: 'flex', flexWrap: 'wrap', gap: '6px', alignItems: 'center', marginTop: '8px', fontSize: '0.85em', color: 'var(--tx-3)' }}>
            <span>Surprise filters:</span>
            {statsAvailable && (
              <select value={cls} onChange={(e) => { setCls(e.target.value); setNoMatch(false); }} style={selectStyle} aria-label="Class filter">
                <option value="">Any class</option>
                {CLASS_ORDER.map(c => <option key={c} value={c}>{CLASS_LABELS[c] || c}</option>)}
              </select>
            )}
            <select value={decade} onChange={(e) => { setDecade(e.target.value); setNoMatch(false); }} style={selectStyle} aria-label="Decade filter">
              <option value="">Any decade</option>
              {decades.map(d => <option key={d} value={d}>{d}</option>)}
            </select>
            {noMatch && <span style={{ color: 'var(--accent)', fontWeight: 'bold' }}>No cars match those filters.</span>}
          </div>
        </div>
      </div>
    </div>
  );
}

export default DailyCarSpotlight;
