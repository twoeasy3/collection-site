import { useEffect, useMemo, useState } from 'react';
import './Insights.css';
import { MAKE_COUNTRY, getCountryName } from '../constants';
import { toAppCar, parseArr, getCarDisplayName, isUnnamedCar } from '../utils/carUtils';
import { CLASS_COLORS, CLASS_TEXT, ARCHETYPE_ORDER, ARCHETYPE_LABELS, fmtStat } from '../utils/carStats';
import {
  makeStatsLookup, byDecade, topN, byCountry, byCategory, classDistribution,
  archetypeMixByClass, recordHolders, headlineCounts,
} from './insightsData';
import { BarList, ColumnChart, carHref } from './BarChart';

const ARCHETYPE_COLORS = {
  speed: '#3b82f6', nitro: '#f28c1c', grip: '#2bb3a8', launch: '#e03a3a', brawler: '#8c4fd6', balanced: '#8a8f98',
};

const getJson = (url) => fetch(url, { cache: 'no-cache' }).then((r) => (r.ok ? r.json() : null)).catch(() => null);

function Card({ title, subtitle, wide, children }) {
  return (
    <section className={`ins-card${wide ? ' ins-card-wide' : ''}`}>
      <div className="ins-card-head">
        <h2>{title}</h2>
        {subtitle && <span className="ins-card-sub">{subtitle}</span>}
      </div>
      {children}
    </section>
  );
}

function Stat({ label, value, href, hint }) {
  const inner = (
    <>
      <div className="ins-stat-value">{value}</div>
      <div className="ins-stat-label">{label}</div>
      {hint && <div className="ins-stat-hint">{hint}</div>}
    </>
  );
  return href ? <a className="ins-stat" href={href}>{inner}</a> : <div className="ins-stat">{inner}</div>;
}

function ClassChip({ cl }) {
  return <span className="ins-class-chip" style={{ background: CLASS_COLORS[cl], color: CLASS_TEXT[cl] }}>{cl}</span>;
}

function ArchetypeMix({ mix }) {
  return (
    <div className="ins-mix">
      {mix.map(({ cl, total, parts }) => (
        <div key={cl} className="ins-mix-row">
          <ClassChip cl={cl} />
          <div className="ins-mix-track">
            {total === 0 ? <span className="ins-mix-none">—</span> : parts.map((p) => (
              <span
                key={p.ar}
                className="ins-mix-seg"
                style={{ flexGrow: p.value, background: ARCHETYPE_COLORS[p.ar] }}
                title={`${cl} class · ${ARCHETYPE_LABELS[p.ar]}: ${p.value} (${Math.round((p.value / total) * 100)}%)`}
              />
            ))}
          </div>
          <span className="ins-bar-value">{total}</span>
        </div>
      ))}
      <div className="ins-legend">
        {ARCHETYPE_ORDER.map((ar) => (
          <span key={ar}><i style={{ background: ARCHETYPE_COLORS[ar] }} />{ARCHETYPE_LABELS[ar]}</span>
        ))}
      </div>
    </div>
  );
}

function RecordRow({ badge, car, value, sub }) {
  return (
    <a className="ins-record" href={carHref(car.ID)}>
      <span className="ins-record-badge">{badge}</span>
      <span className="ins-record-name">
        {getCarDisplayName(car)}
        {sub && <span className="ins-record-sub">{sub}</span>}
      </span>
      <span className="ins-record-value">{value}</span>
    </a>
  );
}

function Insights() {
  const [theme, setTheme] = useState(() => localStorage.getItem('theme') || 'dark');
  const [data, setData] = useState(null); // { cars, statsByKey }
  const [error, setError] = useState(false);

  useEffect(() => { document.title = 'Collection Insights'; }, []);

  useEffect(() => {
    document.documentElement.dataset.theme = theme;
    localStorage.setItem('theme', theme);
  }, [theme]);

  useEffect(() => {
    let cancelled = false;
    Promise.all([getJson('/api/cars/public'), getJson('/api/makes'), getJson('/car_stats.json')]).then(([rows, makes, stats]) => {
      if (cancelled) return;
      if (!Array.isArray(rows)) { setError(true); return; }
      // Same make -> country refresh the main app does on load.
      if (Array.isArray(makes)) makes.forEach((m) => MAKE_COUNTRY.set(m.name, parseArr(m.countries)));
      const cars = rows.map(toAppCar).filter((c) => !isUnnamedCar(c));
      setData({ cars, statsByKey: stats && stats.byKey && typeof stats.byKey === 'object' ? stats.byKey : null });
    });
    return () => { cancelled = true; };
  }, []);

  const view = useMemo(() => {
    if (!data) return null;
    const { cars, statsByKey } = data;
    const getStats = makeStatsLookup(statsByKey);
    return {
      head: headlineCounts(cars),
      decades: byDecade(cars, getStats),
      makes: topN(cars, 'Make', Infinity, getStats),
      brands: topN(cars, 'Brand', Infinity, getStats),
      series: topN(cars, 'Series', Infinity, getStats),
      countries: byCountry(cars, getStats).map((r) => ({ ...r, label: getCountryName(r.key) })),
      categories: byCategory(cars, getStats),
      hasStats: !!statsByKey,
      classes: statsByKey ? classDistribution(cars, getStats).map((r) => ({ ...r, label: `${r.key} class`, color: CLASS_COLORS[r.key] })) : [],
      mix: statsByKey ? archetypeMixByClass(cars, getStats) : [],
      records: statsByKey ? recordHolders(cars, getStats) : null,
    };
  }, [data]);

  return (
    <div className="ins-page">
      <header className="ins-header">
        <div className="ins-header-top">
          <nav className="ins-back-links">
            <a className="ins-back-link" href="/display">← Car Collection</a>
            <a className="ins-back-link" href="/coffee">Coffee Runs →</a>
          </nav>
          <button className="ins-theme-toggle" onClick={() => setTheme((t) => (t === 'dark' ? 'light' : 'dark'))}>
            {theme === 'dark' ? '☀ Light' : '● Dark'}
          </button>
        </div>
        <h1 className="ins-title">Collection Insights</h1>
        <p className="ins-subtitle">What's in the garage, by the numbers. Click any bar or record to see an example car.</p>
      </header>

      <main className="ins-body">
        {error && <div className="ins-status">Couldn't load the collection. Try again later.</div>}
        {!error && !view && <div className="ins-status">Loading the collection…</div>}
        {view && (
          <>
            <div className="ins-stats">
              <Stat label="Cars" value={view.head.cars.toLocaleString()} />
              <Stat label="Makes" value={view.head.makes.toLocaleString()} />
              <Stat label="Countries" value={view.head.countries.toLocaleString()} />
              {view.head.oldest && <Stat label="Oldest year" value={view.head.oldest.year} href={carHref(view.head.oldest.car.ID)} hint={getCarDisplayName(view.head.oldest.car)} />}
              {view.head.newest && <Stat label="Newest year" value={view.head.newest.year} href={carHref(view.head.newest.car.ID)} hint={getCarDisplayName(view.head.newest.car)} />}
            </div>

            <div className="ins-grid">
              <Card title="Cars per decade" wide>
                <ColumnChart rows={view.decades} />
              </Card>

              {view.hasStats && (
                <Card title="Class distribution" subtitle="E → X">
                  <BarList rows={view.classes} initial={view.classes.length} />
                </Card>
              )}
              {view.hasStats && (
                <Card title="Archetype mix by class">
                  <ArchetypeMix mix={view.mix} />
                </Card>
              )}

              {view.records && (
                <Card title="Record holders" wide>
                  <div className="ins-records">
                    {view.records.fastest && (
                      <RecordRow
                        badge="⚡"
                        car={view.records.fastest.car}
                        value={`${fmtStat(view.records.fastest.value)} km/h`}
                        sub="Fastest top speed"
                      />
                    )}
                    {view.records.bestByClass.map((r) => (
                      <RecordRow
                        key={r.cl}
                        badge={<ClassChip cl={r.cl} />}
                        car={r.car}
                        value={r.value.toLocaleString()}
                        sub={`Highest rating in ${r.cl} class`}
                      />
                    ))}
                  </div>
                </Card>
              )}

              <Card title="Top makes" subtitle={`${view.makes.length} total`}>
                <BarList rows={view.makes} />
              </Card>
              <Card title="Countries" subtitle={`${view.countries.length} total`}>
                <BarList rows={view.countries} color="#3b82f6" />
              </Card>
              <Card title="Top brands" subtitle={`${view.brands.length} total`}>
                <BarList rows={view.brands} color="#f28c1c" />
              </Card>
              <Card title="Top series" subtitle={`${view.series.length} total`}>
                <BarList rows={view.series} color="#8c4fd6" />
              </Card>
              <Card title="Top categories" subtitle="a car can sit in several" wide>
                <BarList rows={view.categories} color="#2bb3a8" initial={12} />
              </Card>
            </div>
          </>
        )}
      </main>
    </div>
  );
}

export default Insights;
