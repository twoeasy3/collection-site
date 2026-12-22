import { useMemo, useState } from 'react';
import { getSideImage, getHeroImage } from '../utils/images';
import { AI_FIELD_TO_APP_FIELD, getCarDisplayName } from '../utils/carUtils';

const PAGE_SIZE = 20;
const FIELD_ORDER = ['make', 'model', 'brand', 'year', 'series', 'category', 'country', 'description'];
const fieldRank = (f) => { const i = FIELD_ORDER.indexOf(f); return i === -1 ? FIELD_ORDER.length : i; };

const chip = (active) => ({
  flexShrink: 0, padding: '8px 12px', fontSize: '0.8em', fontWeight: 'bold', borderRadius: '16px', cursor: 'pointer',
  border: '1px solid var(--ai-badge-bg)', backgroundColor: active ? 'var(--ai-badge-bg)' : 'transparent',
  color: active ? 'var(--ai-badge-tx)' : 'var(--ai-badge-bg)', whiteSpace: 'nowrap',
});
const roundBtn = (bg) => ({
  width: '44px', height: '44px', flexShrink: 0, borderRadius: '8px', border: 'none', backgroundColor: bg,
  color: '#fff', fontSize: '1.2em', fontWeight: 'bold', cursor: 'pointer',
});
const wideBtn = (bg, color = '#fff', border = 'none') => ({
  flex: 1, minHeight: '44px', borderRadius: '8px', border, backgroundColor: bg, color, fontSize: '0.9em', fontWeight: 'bold', cursor: 'pointer',
});
const confidenceColor = (c) => (c >= 0.8 ? '#28a745' : c >= 0.6 ? '#d39e00' : '#dc3545');

// One car with everything the AI guessed for it. The photo switches between
// the side shot and the larger hero shot on tap, so a guess can be checked
// against the model without leaving the list.
function ReviewCard({ car, fields, imageUpdates, onApprove, onReject, onApproveAll, onEditCar }) {
  const [showHero, setShowHero] = useState(false);
  const src = showHero ? getHeroImage(car, imageUpdates) : getSideImage(car, imageUpdates);
  const subtitle = [car.Brand, car.Series].filter(Boolean).join(' · ');

  return (
    <div style={{ backgroundColor: 'var(--bg-card)', border: '1px solid var(--bd)', borderRadius: '10px', overflow: 'hidden', marginBottom: '12px' }}>
      <button
        onClick={() => setShowHero(h => !h)}
        title={showHero ? 'Show side photo' : 'Show hero photo'}
        style={{ display: 'block', width: '100%', padding: 0, border: 'none', backgroundColor: '#fff', cursor: 'pointer', aspectRatio: showHero ? '4 / 3' : '8 / 3' }}
      >
        <img src={src} alt={car.Model} loading="lazy" decoding="async" style={{ width: '100%', height: '100%', objectFit: 'contain', display: 'block' }} />
      </button>
      <div style={{ padding: '8px 10px 10px' }}>
        <div style={{ fontWeight: 'bold', color: 'var(--tx)', lineHeight: 1.25 }}>
          <span style={{ color: 'var(--tx-3)', marginRight: '6px' }}>#{car.ID}</span>
          {getCarDisplayName(car) || 'Unnamed'}
        </div>
        {subtitle && <div style={{ fontSize: '0.8em', color: 'var(--tx-3)', marginTop: '2px' }}>{subtitle}</div>}

        {fields.map(({ field, confidence }) => {
          const value = car[AI_FIELD_TO_APP_FIELD[field]];
          const text = Array.isArray(value) ? value.join(', ') : value;
          return (
            <div key={field} style={{ display: 'flex', alignItems: 'center', gap: '8px', padding: '8px 0', borderTop: '1px solid var(--bd)', marginTop: '8px' }}>
              <div style={{ flex: 1, minWidth: 0 }}>
                <div style={{ fontSize: '0.7em', fontWeight: 'bold', textTransform: 'uppercase', letterSpacing: '0.04em', color: 'var(--tx-3)' }}>
                  {field}
                  <span style={{ marginLeft: '6px', color: confidenceColor(confidence) }}>{Math.round(confidence * 100)}%</span>
                </div>
                <div style={{ color: 'var(--ai-year-color)', fontSize: field === 'description' ? '0.85em' : '1em', lineHeight: 1.3, overflowWrap: 'anywhere' }}>
                  {text || <span style={{ color: 'var(--tx-3)' }}>(empty)</span>}
                </div>
              </div>
              <button aria-label={`Approve ${field}`} onClick={() => onApprove(car, field)} style={roundBtn('#28a745')}>✓</button>
              <button aria-label={`Reject ${field}`} onClick={() => onReject(car, field)} style={roundBtn('#dc3545')}>✕</button>
            </div>
          );
        })}

        <div style={{ display: 'flex', gap: '8px', marginTop: '6px' }}>
          <button onClick={() => onEditCar(car)} style={wideBtn('transparent', 'var(--tx-2)', '1px solid var(--bd-3)')}>Edit</button>
          {fields.length > 1 && (
            <button onClick={() => onApproveAll(car)} style={{ ...wideBtn('#28a745'), flex: 2 }}>Approve all {fields.length}</button>
          )}
        </div>
      </div>
    </div>
  );
}

// Phone layout for reviewing AI guesses: one card per car instead of one
// table row per field.
function AiReviewCards({ pendingAiSuggestions, imageUpdates, onApprove, onReject, onApproveAll, onEditCar }) {
  const [fieldFilter, setFieldFilter] = useState('all');
  const [lowFirst, setLowFirst] = useState(false);
  const [shown, setShown] = useState(PAGE_SIZE);

  const fieldCounts = useMemo(() => {
    const counts = {};
    pendingAiSuggestions.forEach(({ field }) => { counts[field] = (counts[field] || 0) + 1; });
    return Object.entries(counts).sort((a, b) => fieldRank(a[0]) - fieldRank(b[0]));
  }, [pendingAiSuggestions]);

  const groups = useMemo(() => {
    const byCar = new Map();
    pendingAiSuggestions.forEach(({ car, field, confidence }) => {
      if (fieldFilter !== 'all' && field !== fieldFilter) return;
      if (!byCar.has(car.ID)) byCar.set(car.ID, { car, fields: [] });
      byCar.get(car.ID).fields.push({ field, confidence });
    });
    const list = [...byCar.values()];
    list.forEach(g => g.fields.sort((a, b) => fieldRank(a.field) - fieldRank(b.field)));
    if (lowFirst) {
      const lowest = (g) => Math.min(...g.fields.map(f => f.confidence));
      list.sort((a, b) => lowest(a) - lowest(b));
    }
    return list;
  }, [pendingAiSuggestions, fieldFilter, lowFirst]);

  const fieldTotal = groups.reduce((n, g) => n + g.fields.length, 0);
  const selectFilter = (f) => { setFieldFilter(f); setShown(PAGE_SIZE); };

  return (
    <div style={{ flexGrow: 1, overflow: 'auto', padding: '0 10px 12px' }}>
      <div style={{ position: 'sticky', top: 0, zIndex: 2, backgroundColor: 'var(--bg)', padding: '8px 0', marginBottom: '4px' }}>
        <div style={{ display: 'flex', gap: '6px', overflowX: 'auto', paddingBottom: '6px' }}>
          <button onClick={() => selectFilter('all')} style={chip(fieldFilter === 'all')}>All {pendingAiSuggestions.length}</button>
          {fieldCounts.map(([field, count]) => (
            <button key={field} onClick={() => selectFilter(field)} style={chip(fieldFilter === field)}>{field} {count}</button>
          ))}
        </div>
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', fontSize: '0.8em', color: 'var(--tx-3)' }}>
          <span>{groups.length} cars · {fieldTotal} guesses to review</span>
          <button onClick={() => setLowFirst(v => !v)} style={{ padding: '6px 10px', fontSize: '1em', fontWeight: 'bold', borderRadius: '6px', cursor: 'pointer', border: '1px solid var(--bd-3)', backgroundColor: lowFirst ? 'var(--bg-card-sel)' : 'transparent', color: 'var(--tx-2)' }}>
            {lowFirst ? 'Least sure first' : 'In ID order'}
          </button>
        </div>
      </div>

      {groups.slice(0, shown).map(({ car, fields }) => (
        <ReviewCard key={car.ID} car={car} fields={fields} imageUpdates={imageUpdates} onApprove={onApprove} onReject={onReject} onApproveAll={onApproveAll} onEditCar={onEditCar} />
      ))}

      {groups.length === 0 && (
        <div style={{ textAlign: 'center', color: '#28a745', fontWeight: 'bold', padding: '40px 10px' }}>No AI guesses left to review!</div>
      )}
      {groups.length > shown && (
        <button onClick={() => setShown(n => n + PAGE_SIZE)} style={{ ...wideBtn('var(--bg-card-sel)', 'var(--tx)', '1px solid var(--bd-3)'), width: '100%' }}>
          Show {Math.min(PAGE_SIZE, groups.length - shown)} more ({groups.length - shown} left)
        </button>
      )}
    </div>
  );
}

export default AiReviewCards;
