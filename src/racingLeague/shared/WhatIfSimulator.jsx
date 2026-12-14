import { useMemo, useState } from 'react';
import { POINTS_PRESETS, diffStandings } from './rescoring';
import './WhatIfSimulator.css';

const NO_TOGGLES = [];
const NO_CUSTOM = [];

// Generic what-if points simulator. The league supplies:
//   actual        — real final standings ([{ id, points, wins }], sorted)
//   rescore(cfg)  — returns re-scored standings for cfg = { racePoints, toggles }
//   labelFor(id)  — display name for a standings entry
//   fieldSize     — number of finishers per race (sizes Linear/Custom tables)
//   defaultCustom — starting values for the Custom table (usually the real one)
//   toggles       — optional [{ id, label, defaultOn }] extra scoring switches
//   zone          — optional { count, edge: 'top' | 'bottom', label } to flag
//                   whether a promotion/relegation group would change
//   entityLabel   — column heading, e.g. "Driver"
function WhatIfSimulator({ actual, rescore, labelFor, fieldSize, defaultCustom = NO_CUSTOM, toggles = NO_TOGGLES, zone = null, entityLabel = 'Entry' }) {
  const [presetId, setPresetId] = useState('classic');
  const [custom, setCustom] = useState(() => defaultCustom.slice());
  const [toggleState, setToggleState] = useState(() =>
    Object.fromEntries(toggles.map(t => [t.id, t.defaultOn ?? true])));

  const customTable = useMemo(
    () => Array.from({ length: fieldSize }, (_, i) => Math.max(0, Number(custom[i]) || 0)),
    [custom, fieldSize],
  );

  const racePoints = useMemo(() => {
    if (presetId === 'custom') return customTable;
    return POINTS_PRESETS.find(p => p.id === presetId).build(fieldSize).slice(0, fieldSize);
  }, [presetId, customTable, fieldSize]);

  const activeToggles = useMemo(
    () => Object.fromEntries(toggles.map(t => [t.id, toggleState[t.id] ?? t.defaultOn ?? true])),
    [toggles, toggleState],
  );

  const alt = useMemo(() => rescore({ racePoints, toggles: activeToggles }), [rescore, racePoints, activeToggles]);
  const diff = useMemo(() => diffStandings(actual, alt), [actual, alt]);

  const pickPreset = (id) => {
    if (id === 'custom' && presetId !== 'custom') {
      // Seed the editor with whatever table is currently shown.
      setCustom(Array.from({ length: fieldSize }, (_, i) => racePoints[i] ?? 0));
    }
    setPresetId(id);
  };

  const setCustomAt = (i, value) => {
    setCustom(prev => {
      const next = Array.from({ length: fieldSize }, (_, j) => prev[j] ?? 0);
      next[i] = value === '' ? '' : Math.max(0, Math.min(999, Math.floor(Number(value) || 0)));
      return next;
    });
  };

  const realChamp = actual[0]?.id;
  const altChamp = alt[0]?.id;
  const titleChanges = realChamp !== altChamp;

  let zoneInfo = null;
  if (zone && zone.count > 0 && actual.length > zone.count) {
    const pick = list => (zone.edge === 'top' ? list.slice(0, zone.count) : list.slice(-zone.count)).map(r => r.id);
    const realZone = pick(actual);
    const altZone = pick(alt);
    const out = realZone.filter(id => !altZone.includes(id));
    const into = altZone.filter(id => !realZone.includes(id));
    zoneInfo = { realZone, altZone, out, into, changed: out.length > 0 };
  }

  const preset = POINTS_PRESETS.find(p => p.id === presetId);
  const scoringRows = racePoints.filter(p => p > 0).length;

  return (
    <div className="rl-calc-card rl-whatif">
      <p className="rl-lede" style={{ marginBottom: 0 }}>
        Re-score this season's actual finishing orders under a different points system and see how the
        final table would have looked. Wins are unchanged and still break ties.
      </p>

      <div className="rl-whatif-presets">
        {POINTS_PRESETS.map(p => (
          <button
            key={p.id}
            className={`rl-toggle-btn${presetId === p.id ? ' active' : ''}`}
            onClick={() => pickPreset(p.id)}
            title={p.description}
          >
            {p.label}
          </button>
        ))}
      </div>

      {presetId === 'custom' ? (
        <div className="rl-whatif-custom">
          {customTable.map((_, i) => (
            <label key={i} className="rl-whatif-custom-cell">
              <span>P{i + 1}</span>
              <input
                type="number"
                min="0"
                max="999"
                inputMode="numeric"
                value={custom[i] ?? 0}
                onChange={e => setCustomAt(i, e.target.value)}
              />
            </label>
          ))}
        </div>
      ) : (
        <div className="rl-whatif-scale">
          <span className="rl-whatif-scale-label">{preset.description}:</span>{' '}
          {racePoints.map((p, i) => <span key={i} className="rl-whatif-chip">P{i + 1} {p}</span>)}
        </div>
      )}

      {toggles.length > 0 && (
        <div className="rl-whatif-toggles">
          {toggles.map(t => (
            <label key={t.id} className="rl-whatif-check">
              <input
                type="checkbox"
                checked={activeToggles[t.id]}
                onChange={e => setToggleState(prev => ({ ...prev, [t.id]: e.target.checked }))}
              />
              {t.label}
            </label>
          ))}
        </div>
      )}

      <div className={`rl-whatif-banner ${titleChanges ? 'rl-whatif-banner-change' : 'rl-whatif-banner-same'}`}>
        {titleChanges ? (
          <><strong>Title changes hands</strong> — {labelFor(altChamp)} would beat real champion {labelFor(realChamp)}.</>
        ) : (
          <><strong>Same champion</strong> — {labelFor(realChamp)} still takes the title.</>
        )}
      </div>

      {zoneInfo && (
        <div className={`rl-whatif-banner ${zoneInfo.changed ? 'rl-whatif-banner-change' : 'rl-whatif-banner-same'}`}>
          {zoneInfo.changed ? (
            <>
              <strong>{zone.label} {zone.count === 2 ? 'pair' : 'group'} changes</strong> — {zoneInfo.into.map(labelFor).join(', ')}{' '}
              {zoneInfo.into.length === 1 ? 'takes' : 'take'} the place of {zoneInfo.out.map(labelFor).join(', ')}.
            </>
          ) : (
            <><strong>{zone.label} {zone.count === 2 ? 'pair' : 'group'} unchanged</strong> — {zoneInfo.realZone.map(labelFor).join(', ')}.</>
          )}
        </div>
      )}

      {scoringRows === 0 && (
        <p className="rl-lede" style={{ fontSize: 12.5 }}>No position scores any race points in this table — only bonus points (if enabled) and wins separate the field.</p>
      )}

      <div className="rl-whatif-table-wrap">
        <table className="rl-standings-table rl-whatif-table">
          <thead>
            <tr>
              <th className="rl-num">Pos</th>
              <th>Real — {entityLabel}</th>
              <th className="rl-num">Pts</th>
              <th className="rl-whatif-divider">What-if — {entityLabel}</th>
              <th className="rl-num">Pts</th>
              <th className="rl-num">Δ</th>
            </tr>
          </thead>
          <tbody>
            {diff.map((row, i) => {
              const realRow = actual[i];
              const inZone = zoneInfo && (zoneInfo.altZone.includes(row.id));
              return (
                <tr key={row.id} className={inZone ? `rl-zone-row ${zone.edge === 'top' ? 'rl-zone-up' : 'rl-zone-down'}` : ''}>
                  <td className="rl-num rl-pos-cell">{i + 1}</td>
                  <td>{realRow ? labelFor(realRow.id) : '—'}</td>
                  <td className="rl-num">{realRow ? realRow.points : ''}</td>
                  <td className="rl-whatif-divider">{labelFor(row.id)}</td>
                  <td className="rl-num">{row.altPts}</td>
                  <td className="rl-num">
                    {row.delta > 0 && <span className="rl-whatif-up">▲{row.delta}</span>}
                    {row.delta < 0 && <span className="rl-whatif-down">▼{-row.delta}</span>}
                    {row.delta === 0 && <span className="rl-whatif-same">–</span>}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </div>
  );
}

export default WhatIfSimulator;
