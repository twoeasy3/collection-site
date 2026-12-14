import { useMemo } from 'react';
import { TierBadge, tierLabel, tierColor, TIER_LABELS } from './RatingTier';
import { genreColor } from './GenreSlider';
import { priceColor } from './PriceScale';
import {
  buildVisitLog, streaks, monthlyCounts, weekdayHistogram, topStops,
  visitWeightedAvgRating, genreMix, priceMix, newStopsThisMonth,
  overdueFavorites, todayNumber, dayKey, WEEKDAY_SHORT,
} from './visitStats';
import './StatsPanel.css';

const OVERDUE_MIN_TIER = 7; // A and up
const OVERDUE_DAYS = 30;

const plural = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;

function Tile({ label, value, sub }) {
  return (
    <div className="cr-stats-tile">
      <div className="cr-stats-tile-value">{value}</div>
      <div className="cr-stats-tile-label">{label}</div>
      {sub && <div className="cr-stats-tile-sub">{sub}</div>}
    </div>
  );
}

// Single-series vertical bars, hand-built SVG. Each bar carries a <title>
// so hovering shows the exact count.
function Bars({ data, height = 70, highlightLast = false, ariaLabel }) {
  const max = Math.max(1, ...data.map(d => d.count));
  const gap = 2, w = 100 / data.length;
  return (
    <div className="cr-stats-bars">
      <svg viewBox={`0 0 100 ${height}`} preserveAspectRatio="none" className="cr-stats-bars-svg" style={{ height }} role="img" aria-label={ariaLabel}>
        <line x1="0" x2="100" y1={height - 0.5} y2={height - 0.5} className="cr-stats-baseline" />
        {data.map((d, i) => {
          const h = d.count ? Math.max(2, (d.count / max) * (height - 4)) : 0;
          return (
            <g key={d.key}>
              <rect x={i * w} y="0" width={w} height={height} fill="transparent">
                <title>{`${d.title}: ${plural(d.count, 'visit')}`}</title>
              </rect>
              {h > 0 && (
                <rect
                  x={i * w + gap / 2} y={height - h} width={w - gap} height={h} rx="1"
                  className={`cr-stats-bar${highlightLast && i === data.length - 1 ? ' current' : ''}`}
                  pointerEvents="none"
                />
              )}
            </g>
          );
        })}
      </svg>
      <div className="cr-stats-bars-labels" style={{ gridTemplateColumns: `repeat(${data.length}, 1fr)` }}>
        {data.map(d => <span key={d.key}>{d.label}</span>)}
      </div>
    </div>
  );
}

// Horizontal share bars for a small category mix; color comes from the
// existing genre/price ramps, the label carries the identity.
function Mix({ rows, total }) {
  return (
    <div className="cr-stats-mix">
      {rows.map(r => {
        const pct = total ? Math.round((r.count / total) * 100) : 0;
        return (
          <div key={r.id} className="cr-stats-mix-row" title={`${r.label}: ${plural(r.count, 'visit')}`}>
            <span className="cr-stats-mix-label">{r.label}</span>
            <span className="cr-stats-mix-track">
              <span className="cr-stats-mix-fill" style={{ width: `${pct}%`, background: r.color }} />
            </span>
            <span className="cr-stats-mix-value">{pct}%</span>
          </div>
        );
      })}
    </div>
  );
}

function StopRow({ stop, onSelectStop, right }) {
  return (
    <button className="cr-stats-row" onClick={() => onSelectStop(stop)}>
      <TierBadge value={stop.rating} />
      <span className="cr-stats-row-name">{stop.name}</span>
      <span className="cr-stats-row-right">{right}</span>
    </button>
  );
}

function StatsPanel({ stops, onSelectStop }) {
  const stats = useMemo(() => {
    const today = todayNumber();
    const log = buildVisitLog(stops);
    return {
      total: log.length,
      cal: streaks(log, { today }),
      work: streaks(log, { workdaysOnly: true, today }),
      months: monthlyCounts(log, 12, today).map(m => ({ ...m, title: `${m.label} ${m.year}`, label: m.label[0] })),
      weekdays: weekdayHistogram(log).map((count, i) => ({ key: WEEKDAY_SHORT[i], label: WEEKDAY_SHORT[i].slice(0, 2), title: WEEKDAY_SHORT[i], count })),
      top: topStops(log, 5),
      avg: visitWeightedAvgRating(log),
      genre: genreMix(log).map(g => ({ ...g, color: genreColor(g.mid) })),
      price: priceMix(log).map(p => ({ ...p, color: priceColor(p.mid) })),
      fresh: newStopsThisMonth(log, today),
      overdue: overdueFavorites(log, { minTier: OVERDUE_MIN_TIER, days: OVERDUE_DAYS, today }),
    };
  }, [stops]);

  if (!stats.total) {
    return (
      <div className="cr-stats">
        <div className="cr-stats-empty">No visits logged yet — habits show up here once you start logging visits.</div>
      </div>
    );
  }

  const avgTier = stats.avg == null ? null : Math.round(stats.avg);
  const thisMonth = stats.months[stats.months.length - 1];

  return (
    <div className="cr-stats">
      <div className="cr-stats-tiles">
        <Tile label="Workday streak" value={stats.work.current} sub={`best ${stats.work.longest}`} />
        <Tile label="Day streak" value={stats.cal.current} sub={`best ${stats.cal.longest}`} />
        <Tile label="This month" value={thisMonth.count} sub={plural(stats.fresh.length, 'new stop')} />
        <Tile
          label="Avg visit"
          value={avgTier == null ? '–' : <span style={{ color: tierColor(avgTier) }}>{tierLabel(avgTier)}</span>}
          sub={plural(stats.total, 'visit')}
        />
      </div>

      <section className="cr-stats-section">
        <h3 className="cr-stats-heading">Visits per month</h3>
        <Bars data={stats.months} highlightLast ariaLabel="Visits per month, last 12 months" />
      </section>

      <section className="cr-stats-section">
        <h3 className="cr-stats-heading">By weekday</h3>
        <Bars data={stats.weekdays} height={50} ariaLabel="Visits by weekday" />
      </section>

      <section className="cr-stats-section">
        <h3 className="cr-stats-heading">Favourites</h3>
        {stats.top.map(e => (
          <StopRow key={e.stop.id} stop={e.stop} onSelectStop={onSelectStop} right={`${e.count}×`} />
        ))}
      </section>

      <section className="cr-stats-section">
        <h3 className="cr-stats-heading">Overdue favourites</h3>
        <div className="cr-stats-hint">{TIER_LABELS[OVERDUE_MIN_TIER]} or better, not visited in {OVERDUE_DAYS}+ days</div>
        {stats.overdue.length ? stats.overdue.slice(0, 5).map(e => (
          <StopRow key={e.stop.id} stop={e.stop} onSelectStop={onSelectStop} right={`${e.daysSince}d ago`} />
        )) : <div className="cr-stats-none">Nothing overdue — nice.</div>}
      </section>

      {stats.fresh.length > 0 && (
        <section className="cr-stats-section">
          <h3 className="cr-stats-heading">New this month</h3>
          {stats.fresh.map(e => (
            <StopRow key={e.stop.id} stop={e.stop} onSelectStop={onSelectStop} right={dayKey(e.first).slice(5)} />
          ))}
        </section>
      )}

      <section className="cr-stats-section">
        <h3 className="cr-stats-heading">Genre mix</h3>
        <Mix rows={stats.genre} total={stats.total} />
      </section>

      <section className="cr-stats-section">
        <h3 className="cr-stats-heading">Price mix</h3>
        <Mix rows={stats.price} total={stats.total} />
      </section>
    </div>
  );
}

export default StatsPanel;
