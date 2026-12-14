import { useEffect, useId, useMemo, useState } from 'react';
import './HeadToHead.css';

// Two-entrant season comparison. `compute(idA, idB)` must return the shape
// produced by compareEntrants() in ./headToHead.js. `controls` is an optional
// node rendered beside the pickers (e.g. a sprint or class toggle).

const STATS = [
  { key: 'aheadCount', label: 'Finished ahead', better: 'high' },
  { key: 'wins', label: 'Wins', better: 'high' },
  { key: 'podiums', label: 'Podiums', better: 'high' },
  { key: 'pointsFinishes', label: 'Points finishes', better: 'high' },
  { key: 'avgFinish', label: 'Average finish', better: 'low', format: v => (v == null ? '–' : v.toFixed(1)) },
  { key: 'bestFinish', label: 'Best finish', better: 'low', format: v => (v == null ? '–' : `P${v}`) },
  { key: 'points', label: 'Points scored', better: 'high' },
];

function winnerSide(stat, va, vb) {
  if (va == null || vb == null || va === vb) return null;
  if (stat.better === 'low') return va < vb ? 'a' : 'b';
  return va > vb ? 'a' : 'b';
}

function DiffLine({ points, labelA, labelB }) {
  const uid = useId().replace(/:/g, '');
  if (!points.length) return null;
  const W = 600;
  const H = 96;
  const pad = 8;
  const mid = H / 2;
  const maxAbs = Math.max(1, ...points.map(p => Math.abs(p.diff)));
  const x = i => (points.length === 1 ? W / 2 : (i / (points.length - 1)) * W);
  const y = d => mid - (d / maxAbs) * (mid - pad);
  const line = points.map((p, i) => `${x(i)},${y(p.diff)}`).join(' ');
  const area = `${x(0)},${mid} ${line} ${x(points.length - 1)},${mid}`;
  const last = points[points.length - 1];
  const leader = last.diff > 0 ? labelA : last.diff < 0 ? labelB : null;

  return (
    <div className="h2h-diff">
      <div className="h2h-diff-head">
        <span className="h2h-diff-title">Points after round</span>
        <span className="h2h-diff-summary">
          {leader ? <>{leader} ahead by <strong>{Math.abs(last.diff)}</strong> after RD {last.round}</> : <>Level on points after RD {last.round}</>}
        </span>
      </div>
      <div className="h2h-diff-plot">
        <span className="h2h-diff-axis h2h-diff-axis-top">{labelA} +{maxAbs}</span>
        <span className="h2h-diff-axis h2h-diff-axis-bottom">{labelB} +{maxAbs}</span>
        <svg
          viewBox={`0 0 ${W} ${H}`}
          preserveAspectRatio="none"
          role="img"
          aria-label={`Championship points gap per round. ${points.map(p => `RD ${p.round}: ${p.a} to ${p.b}`).join('; ')}`}
        >
          <defs>
            <clipPath id={`${uid}-top`}><rect x="0" y="0" width={W} height={mid} /></clipPath>
            <clipPath id={`${uid}-bottom`}><rect x="0" y={mid} width={W} height={mid} /></clipPath>
          </defs>
          <polygon className="h2h-diff-area-a" points={area} clipPath={`url(#${uid}-top)`} />
          <polygon className="h2h-diff-area-b" points={area} clipPath={`url(#${uid}-bottom)`} />
          <line className="h2h-diff-zero" x1="0" x2={W} y1={mid} y2={mid} vectorEffect="non-scaling-stroke" />
          <polyline className="h2h-diff-line" points={line} vectorEffect="non-scaling-stroke" />
          {points.map((p, i) => (
            <line key={p.round} className="h2h-diff-hit" x1={x(i)} x2={x(i)} y1="0" y2={H} vectorEffect="non-scaling-stroke">
              <title>{`RD ${p.round}: ${labelA} ${p.a} pts · ${labelB} ${p.b} pts (${p.diff > 0 ? '+' : ''}${p.diff})`}</title>
            </line>
          ))}
        </svg>
      </div>
      <div className="h2h-diff-ticks">
        <span>RD {points[0].round}</span>
        <span>RD {last.round}</span>
      </div>
    </div>
  );
}

function HeadToHead({ entrants, defaultA, defaultB, compute, controls }) {
  const fallbackA = defaultA ?? entrants[0]?.id;
  const fallbackB = defaultB && defaultB !== fallbackA ? defaultB : entrants.find(e => e.id !== fallbackA)?.id;
  const [idA, setIdA] = useState(fallbackA);
  const [idB, setIdB] = useState(fallbackB);

  // Follow new defaults from the parent (e.g. a different driver selected).
  useEffect(() => { if (defaultA) setIdA(defaultA); }, [defaultA]);
  useEffect(() => { if (defaultB) setIdB(defaultB); }, [defaultB]);

  const byId = useMemo(() => Object.fromEntries(entrants.map(e => [e.id, e])), [entrants]);
  const a = byId[idA] ?? entrants[0];
  const b = byId[idB] && idB !== a?.id ? byId[idB] : entrants.find(e => e.id !== a?.id);
  const result = useMemo(() => (a && b ? compute(a.id, b.id) : null), [a, b, compute]);

  if (!a || !b || !result) return null;

  const pickA = (id) => { setIdA(id); if (id === b.id) setIdB(a.id); };
  const pickB = (id) => { setIdB(id); if (id === a.id) setIdA(b.id); };
  const ta = result.totals.a;
  const tb = result.totals.b;
  const maxGap = Math.max(1, ...result.rounds.map(r => (r.posA != null && r.posB != null ? Math.abs(r.posA - r.posB) : 0)));

  return (
    <div className="h2h">
      <div className="h2h-pickers">
        <label className="h2h-picker h2h-side-a">
          <span className="h2h-picker-dot" style={{ background: a.color }} />
          <select value={a.id} onChange={e => pickA(e.target.value)} aria-label="First entrant">
            {entrants.map(e => <option key={e.id} value={e.id}>{e.label}</option>)}
          </select>
        </label>
        <span className="h2h-vs">vs</span>
        <label className="h2h-picker h2h-side-b">
          <span className="h2h-picker-dot" style={{ background: b.color }} />
          <select value={b.id} onChange={e => pickB(e.target.value)} aria-label="Second entrant">
            {entrants.map(e => <option key={e.id} value={e.id}>{e.label}</option>)}
          </select>
        </label>
        {controls && <div className="h2h-controls">{controls}</div>}
      </div>

      <div className="h2h-stats">
        {STATS.map(stat => {
          const fmt = stat.format ?? (v => v);
          const win = winnerSide(stat, ta[stat.key], tb[stat.key]);
          return (
            <div className="h2h-stat-row" key={stat.key}>
              <span className={`h2h-stat-val h2h-stat-a${win === 'a' ? ' is-better' : ''}`}>{fmt(ta[stat.key])}</span>
              <span className="h2h-stat-label">{stat.label}</span>
              <span className={`h2h-stat-val h2h-stat-b${win === 'b' ? ' is-better' : ''}`}>{fmt(tb[stat.key])}</span>
            </div>
          );
        })}
      </div>

      <div className="h2h-strip" role="list" aria-label="Finishing positions per round">
        {result.rounds.map((r, i) => {
          const side = r.aheadId === a.id ? 'a' : r.aheadId === b.id ? 'b' : 'none';
          const gap = r.posA != null && r.posB != null ? Math.abs(r.posA - r.posB) : maxGap;
          const strength = side === 'none' ? 0 : 0.18 + 0.5 * (gap / maxGap);
          return (
            <div
              key={`${r.label}-${i}`}
              role="listitem"
              className={`h2h-cell h2h-cell-${side}${r.sprint ? ' is-sprint' : ''}`}
              style={{ '--h2h-strength': strength }}
              title={`${r.label}${r.sprint ? ' (sprint)' : ''}: ${a.label} ${r.posA ? `P${r.posA}` : '–'} · ${b.label} ${r.posB ? `P${r.posB}` : '–'}`}
            >
              <span className="h2h-cell-label">{r.label}</span>
              <span className={`h2h-cell-pos${side === 'a' ? ' is-ahead' : ''}`}>{r.posA ? `P${r.posA}` : '–'}</span>
              <span className={`h2h-cell-pos${side === 'b' ? ' is-ahead' : ''}`}>{r.posB ? `P${r.posB}` : '–'}</span>
            </div>
          );
        })}
      </div>

      <DiffLine points={result.pointsAfter} labelA={a.label} labelB={b.label} />
    </div>
  );
}

export default HeadToHead;
