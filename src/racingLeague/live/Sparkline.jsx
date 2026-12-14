import { useState } from 'react';

// Single-series inline-SVG sparkline (one hue — magnitude over rounds, not identity).
// points: [[round, value], ...]; x domain is 1..xMax (16 rounds per season), y domain [min, max].
// A dashed reference line marks `baseline` (form 0, morale neutral 55). Hovering shows the
// nearest round's value; the last point carries a direct label.
function Sparkline({ points = [], min, max, baseline, xMax = 16, width = 220, height = 56, label, format = (v) => v, ariaLabel }) {
  const [hover, setHover] = useState(null);
  const pad = { l: 4, r: 34, t: 6, b: 6 };
  const pw = width - pad.l - pad.r;
  const ph = height - pad.t - pad.b;
  const lo = min ?? Math.min(...points.map((p) => p[1]), baseline ?? 0);
  const hi = max ?? Math.max(...points.map((p) => p[1]), baseline ?? 1);
  const span = hi - lo || 1;
  const x = (r) => pad.l + ((r - 1) / Math.max(1, xMax - 1)) * pw;
  const y = (v) => pad.t + (1 - (Math.min(hi, Math.max(lo, v)) - lo) / span) * ph;
  const sorted = [...points].sort((a, b) => a[0] - b[0]);
  const d = sorted.map(([r, v], i) => `${i ? 'L' : 'M'}${x(r).toFixed(1)},${y(v).toFixed(1)}`).join(' ');
  const last = sorted[sorted.length - 1];

  const onMove = (e) => {
    if (!sorted.length) return;
    const rect = e.currentTarget.getBoundingClientRect();
    const px = ((e.clientX - rect.left) / rect.width) * width;
    let best = sorted[0];
    for (const p of sorted) if (Math.abs(x(p[0]) - px) < Math.abs(x(best[0]) - px)) best = p;
    setHover(best);
  };

  return (
    <div className="lv-spark">
      {label && (
        <div className="lv-spark-label">
          <span>{label}</span>
          <span className="lv-spark-value">{hover ? `R${hover[0]}: ${format(hover[1])}` : last ? format(last[1]) : '—'}</span>
        </div>
      )}
      <svg
        viewBox={`0 0 ${width} ${height}`}
        width="100%"
        height={height}
        role="img"
        aria-label={ariaLabel ?? `${label ?? 'Trend'}: ${sorted.map(([r, v]) => `round ${r} ${format(v)}`).join(', ')}`}
        onMouseMove={onMove}
        onMouseLeave={() => setHover(null)}
        preserveAspectRatio="none"
      >
        <rect x="0" y="0" width={width} height={height} fill="transparent" />
        {baseline != null && (
          <line x1={pad.l} x2={pad.l + pw} y1={y(baseline)} y2={y(baseline)} className="lv-spark-base" />
        )}
        {sorted.length > 1 && <path d={d} className="lv-spark-line" />}
        {hover && (
          <>
            <line x1={x(hover[0])} x2={x(hover[0])} y1={pad.t} y2={pad.t + ph} className="lv-spark-cross" />
            <circle cx={x(hover[0])} cy={y(hover[1])} r="4" className="lv-spark-dot" />
          </>
        )}
        {!hover && last && <circle cx={x(last[0])} cy={y(last[1])} r="4" className="lv-spark-dot" />}
        {last && (
          <text x={x(last[0]) + 7} y={y(last[1]) + 4} className="lv-spark-end">{format(last[1])}</text>
        )}
        {!sorted.length && <text x={width / 2} y={height / 2 + 4} textAnchor="middle" className="lv-spark-empty">No starts yet</text>}
      </svg>
    </div>
  );
}

export default Sparkline;
