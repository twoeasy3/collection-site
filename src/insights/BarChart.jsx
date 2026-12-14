import { useState } from 'react';
import 'flag-icons/css/flag-icons.min.css';

export const carHref = (id) => (id != null ? `/display?car=${encodeURIComponent(id)}` : null);

// A row's link wrapper: an <a> when the row has an example car, else a <div>.
const RowShell = ({ href, className, title, children, style }) =>
  href
    ? <a className={className} href={href} title={title} style={style}>{children}</a>
    : <div className={className} title={title} style={style}>{children}</div>;

// Horizontal bar list. rows: [{ key, label, value, carId?, flag?, color? }].
// Bars scale to the largest value; `initial` rows show until "Show more".
export function BarList({ rows, color = 'var(--accent)', initial = 10, step = 15, unit = '', format = (v) => v.toLocaleString() }) {
  const [shown, setShown] = useState(initial);
  if (!rows.length) return <div className="ins-empty">No data</div>;
  const max = Math.max(...rows.map((r) => r.value), 1);
  const visible = rows.slice(0, shown);
  return (
    <div className="ins-barlist">
      {visible.map((r) => {
        const href = carHref(r.carId);
        return (
          <RowShell
            key={r.key}
            href={href}
            className="ins-bar-row"
            title={href ? `${r.label}: ${format(r.value)}${unit} — open an example car` : `${r.label}: ${format(r.value)}${unit}`}
          >
            <span className="ins-bar-label">
              {r.flag && <span className={`fi fi-${String(r.flag).toLowerCase()} ins-flag`} />}
              <span className="ins-bar-text">{r.label}</span>
            </span>
            <span className="ins-bar-track">
              <span className="ins-bar-fill" style={{ width: `${(r.value / max) * 100}%`, background: r.color || color }} />
            </span>
            <span className="ins-bar-value">{format(r.value)}{unit}</span>
          </RowShell>
        );
      })}
      {rows.length > initial && (
        <div className="ins-more">
          {shown < rows.length && (
            <button type="button" onClick={() => setShown((s) => s + step)}>
              Show more ({rows.length - shown} left)
            </button>
          )}
          {shown > initial && <button type="button" onClick={() => setShown(initial)}>Show less</button>}
        </div>
      )}
    </div>
  );
}

// Vertical column chart (used for decades). Hand-built SVG so it scales to
// its container; each column links to its example car.
export function ColumnChart({ rows, color = 'var(--accent)', height = 200 }) {
  if (!rows.length) return <div className="ins-empty">No data</div>;
  const max = Math.max(...rows.map((r) => r.value), 1);
  const colW = 36, gap = 10, top = 18, bottom = 22;
  const width = rows.length * (colW + gap) + gap;
  const plotH = height - top - bottom;
  return (
    <div className="ins-columns">
      <svg viewBox={`0 0 ${width} ${height}`} width="100%" height={height} preserveAspectRatio="xMidYMid meet" role="img" aria-label="Cars per decade">
        <line x1={0} x2={width} y1={top + plotH} y2={top + plotH} className="ins-axis" />
        {rows.map((r, i) => {
          const h = Math.max(2, (r.value / max) * plotH);
          const x = gap + i * (colW + gap);
          const y = top + plotH - h;
          const href = carHref(r.carId);
          const body = (
            <g className="ins-col">
              <title>{`${r.label}: ${r.value.toLocaleString()} cars`}</title>
              <rect x={x} y={y} width={colW} height={h} rx={3} fill={r.color || color} />
              <text x={x + colW / 2} y={y - 4} textAnchor="middle" className="ins-col-value">{r.value}</text>
              <text x={x + colW / 2} y={height - 6} textAnchor="middle" className="ins-col-label">{r.label}</text>
            </g>
          );
          return href ? <a key={r.key} href={href}>{body}</a> : <g key={r.key}>{body}</g>;
        })}
      </svg>
    </div>
  );
}

export default BarList;
