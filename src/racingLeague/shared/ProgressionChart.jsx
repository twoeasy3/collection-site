import { useMemo, useRef, useState } from 'react';
import './ProgressionChart.css';

// Multi-series line chart of cumulative championship points after every
// round. Identity is categorical, so up to MAX_COLOURED series get a fixed
// palette slot (never team colours — teammates share them and some are
// near-black); everything else is drawn as muted grey context. Colour
// follows the entity: in Pick mode a series keeps its slot while others are
// added or removed.
const MAX_COLOURED = 6;

const W = 760;
const H = 340;
const M = { top: 18, right: 150, bottom: 34, left: 44 };
const PW = W - M.left - M.right;
const PH = H - M.top - M.bottom;
const LABEL_GAP = 13;

function niceMax(v) {
  if (v <= 0) return { max: 10, step: 2 };
  const raw = v / 5;
  const mag = 10 ** Math.floor(Math.log10(raw));
  const step = [1, 2, 2.5, 5, 10].map(f => f * mag).find(s => s >= raw);
  return { max: Math.ceil(v / step) * step, step };
}

function posText(positions, r) {
  if (!positions) return '';
  const cur = positions[r];
  if (r === 0) return `P${cur}`;
  const prev = positions[r - 1];
  return prev === cur ? `P${cur}` : `P${prev} → P${cur}`;
}

function ProgressionChart({ title, rounds, series, highlightIds = [], zoneLabel = 'Promotion & relegation zone', markers = [], note }) {
  const [mode, setMode] = useState('top');
  const [picks, setPicks] = useState({}); // id -> slot
  const [hover, setHover] = useState(null);
  const svgRef = useRef(null);

  const n = rounds.length;
  const hasZone = highlightIds.length > 0;

  // id -> palette slot for the coloured set in the current mode.
  const slots = useMemo(() => {
    if (mode === 'pick') return picks;
    const ids = mode === 'zone' && hasZone ? highlightIds : series.slice(0, MAX_COLOURED).map(s => s.id);
    return Object.fromEntries(ids.slice(0, MAX_COLOURED).map((id, i) => [id, i]));
  }, [mode, picks, series, highlightIds, hasZone]);

  const switchMode = next => {
    if (next === 'pick' && mode !== 'pick') setPicks(slots); // carry colours over
    setMode(next);
  };

  const togglePick = id => {
    setPicks(prev => {
      if (id in prev) {
        const { [id]: _, ...rest } = prev;
        return rest;
      }
      const used = new Set(Object.values(prev));
      const free = [...Array(MAX_COLOURED).keys()].find(s => !used.has(s));
      return free === undefined ? prev : { ...prev, [id]: free };
    });
  };

  const { max: yMax, step: yStep } = niceMax(Math.max(1, ...series.flatMap(s => s.values)));
  const x = i => M.left + (n <= 1 ? PW / 2 : (i * PW) / (n - 1));
  const y = v => M.top + PH * (1 - v / yMax);
  const yTicks = [];
  for (let v = 0; v <= yMax + 1e-9; v += yStep) yTicks.push(v);

  const coloured = series.filter(s => s.id in slots);
  const muted = series.filter(s => !(s.id in slots));

  // End-of-line labels: sort by final y, then push apart to avoid overlap.
  const endLabels = useMemo(() => {
    const items = coloured
      .map(s => ({ s, y0: y(s.values[n - 1]) }))
      .sort((a, b) => a.y0 - b.y0);
    let last = -Infinity;
    items.forEach(it => {
      it.y = Math.max(it.y0, last + LABEL_GAP);
      last = it.y;
    });
    const overflow = last - (M.top + PH + 4);
    if (overflow > 0) {
      items.forEach(it => { it.y -= overflow; });
      for (let i = items.length - 2; i >= 0; i--) items[i].y = Math.min(items[i].y, items[i + 1].y - LABEL_GAP);
    }
    return items;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [coloured.map(s => s.id).join(), series, n, yMax]);

  const onMove = e => {
    const svg = svgRef.current;
    if (!svg || n === 0) return;
    const rect = svg.getBoundingClientRect();
    const sx = ((e.clientX - rect.left) / rect.width) * W;
    const i = Math.round(((sx - M.left) / PW) * (n - 1));
    setHover(Math.max(0, Math.min(n - 1, i)));
  };

  const pathFor = s => s.values.map((v, i) => `${i ? 'L' : 'M'}${x(i).toFixed(1)},${y(v).toFixed(1)}`).join('');

  const tipRows = hover === null ? [] : [...coloured].sort((a, b) => b.values[hover] - a.values[hover]);
  const tipLeftPct = hover === null ? 0 : (x(hover) / W) * 100;
  const tipFlip = tipLeftPct > 55;

  return (
    <div className="rl-chart pc-chart">
      <div className="pc-head">
        <div className="rl-chart-title">{title}</div>
        <div className="pc-modes" role="group" aria-label="Highlighted series">
          <button className={`pc-mode${mode === 'top' ? ' active' : ''}`} onClick={() => switchMode('top')}>{series.length <= MAX_COLOURED ? 'All' : `Top ${MAX_COLOURED}`}</button>
          {hasZone && (
            <button className={`pc-mode${mode === 'zone' ? ' active' : ''}`} onClick={() => switchMode('zone')}>{zoneLabel}</button>
          )}
          <button className={`pc-mode${mode === 'pick' ? ' active' : ''}`} onClick={() => switchMode('pick')}>Pick</button>
        </div>
      </div>

      {mode === 'pick' && (
        <div className="pc-picks">
          {series.map(s => {
            const on = s.id in slots;
            const full = !on && Object.keys(slots).length >= MAX_COLOURED;
            return (
              <button key={s.id} className={`pc-chip${on ? ' on' : ''}`} disabled={full} onClick={() => togglePick(s.id)} aria-pressed={on}>
                <span className={`pc-swatch${on ? ` pc-s${slots[s.id] + 1}` : ''}`} />
                {s.label}
              </button>
            );
          })}
          <span className="pc-picks-hint">Up to {MAX_COLOURED} highlighted; the rest stay grey.</span>
        </div>
      )}

      <div className="pc-plot" onMouseLeave={() => setHover(null)}>
        <svg ref={svgRef} viewBox={`0 0 ${W} ${H}`} className="pc-svg" role="img" aria-label={title} onMouseMove={onMove}>
          {yTicks.map(v => (
            <g key={v}>
              <line className="pc-grid" x1={M.left} x2={M.left + PW} y1={y(v)} y2={y(v)} />
              <text className="pc-axis" x={M.left - 8} y={y(v)} dy="0.32em" textAnchor="end">{v}</text>
            </g>
          ))}
          {rounds.map((r, i) => (
            <text key={r.round} className="pc-axis" x={x(i)} y={M.top + PH + 18} textAnchor="middle">R{r.round}</text>
          ))}

          {markers.filter(m => m.index >= 0 && m.index < n).map((m, k) => (
            <g key={`${m.label}-${k}`} className="pc-marker">
              <line x1={x(m.index)} x2={x(m.index)} y1={M.top} y2={M.top + PH} />
              <text x={x(m.index) + 4} y={M.top + 10 + k * 13}>{m.label}</text>
            </g>
          ))}

          {muted.map(s => <path key={s.id} className="pc-line pc-muted" d={pathFor(s)} />)}
          {coloured.map(s => <path key={s.id} className={`pc-line pc-s${slots[s.id] + 1}`} d={pathFor(s)} />)}

          {endLabels.map(({ s, y0, y: ly }) => (
            <g key={s.id}>
              {Math.abs(ly - y0) > 1 && <line className="pc-leader" x1={x(n - 1) + 3} y1={y0} x2={x(n - 1) + 10} y2={ly} />}
              <circle className={`pc-dot pc-s${slots[s.id] + 1}`} cx={x(n - 1) + 15} cy={ly} r={4} />
              <text className="pc-end-label" x={x(n - 1) + 23} y={ly} dy="0.32em">
                {s.label} <tspan className="pc-end-pts">{s.values[n - 1]}</tspan>
              </text>
            </g>
          ))}

          {hover !== null && (
            <g>
              <line className="pc-crosshair" x1={x(hover)} x2={x(hover)} y1={M.top} y2={M.top + PH} />
              {coloured.map(s => (
                <circle key={s.id} className={`pc-dot pc-ring pc-s${slots[s.id] + 1}`} cx={x(hover)} cy={y(s.values[hover])} r={4.5} />
              ))}
            </g>
          )}
          <rect className="pc-hit" x={M.left - 10} y={M.top} width={PW + 20} height={PH} />
        </svg>

        {hover !== null && (
          <div className={`pc-tip${tipFlip ? ' flip' : ''}`} style={{ left: `${tipLeftPct}%` }}>
            <div className="pc-tip-head">R{rounds[hover].round} · {rounds[hover].label}</div>
            {tipRows.length === 0 && <div className="pc-tip-empty">No highlighted series — pick some above.</div>}
            {tipRows.map(s => {
              const gained = hover > 0 ? s.values[hover] - s.values[hover - 1] : s.values[hover];
              return (
                <div className="pc-tip-row" key={s.id}>
                  <span className={`pc-swatch pc-s${slots[s.id] + 1}`} />
                  <span className="pc-tip-name">{s.label}</span>
                  <span className="pc-tip-pos">{posText(s.positions, hover)}</span>
                  <span className="pc-tip-pts">{s.values[hover]}<span className="pc-tip-gain">{gained > 0 ? ` +${gained}` : ''}</span></span>
                </div>
              );
            })}
          </div>
        )}
      </div>

      {note && <div className="pc-note">{note}</div>}

      <details className="pc-table-wrap">
        <summary>Table view</summary>
        <div className="pc-table-scroll">
          <table className="pc-table">
            <thead>
              <tr>
                <th>{series.length ? 'Name' : ''}</th>
                {rounds.map(r => <th key={r.round} className="rl-num" title={r.label}>R{r.round}</th>)}
              </tr>
            </thead>
            <tbody>
              {series.map(s => (
                <tr key={s.id} className={s.id in slots ? '' : 'pc-row-muted'}>
                  <td>
                    <span className={`pc-swatch${s.id in slots ? ` pc-s${slots[s.id] + 1}` : ''}`} />
                    {s.label}
                  </td>
                  {s.values.map((v, i) => <td key={i} className="rl-num">{v}</td>)}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </details>
    </div>
  );
}

export default ProgressionChart;
