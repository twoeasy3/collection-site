import { useMemo, useState } from 'react';
import { RESULT } from '../data';
import {
  ROUND_LABELS,
  SOURCE_LEAGUES,
  cumulativeByNation,
  cumulativeByDriver,
  standingsAt,
  leadChanges,
  leagueContribution,
} from '../nationsRace';
import '../NationsRace.css';

// Up to eight series get a categorical hue (fixed by final rank so a line
// keeps its color while the slider moves); the rest recede to a muted gray.
const COLORED = 8;
const LAST_ROUND = RESULT.rounds.length;

const W = 720;
const H = 300;
const M = { l: 40, r: 150, t: 14, b: 30 };
const PLOT_W = W - M.l - M.r;
const PLOT_H = H - M.t - M.b;
const LABEL_GAP = 15;

function niceMax(v) {
  const step = v > 60 ? 20 : 10;
  return Math.max(step, Math.ceil(v / step) * step);
}

function surname(name) {
  const parts = name.split(' ');
  return parts[parts.length - 1];
}

// Push direct labels apart so they never overlap, then keep them in the plot.
function spreadLabels(labels) {
  const sorted = [...labels].sort((a, b) => a.y - b.y);
  if (sorted.length) sorted[0].ly = sorted[0].y;
  for (let i = 1; i < sorted.length; i++) {
    sorted[i].ly = Math.max(sorted[i].y, sorted[i - 1].ly + LABEL_GAP);
  }
  const bottom = M.t + PLOT_H + 6;
  for (let i = sorted.length - 1; i >= 0; i--) {
    const limit = i === sorted.length - 1 ? bottom : sorted[i + 1].ly - LABEL_GAP;
    if (sorted[i].ly > limit) sorted[i].ly = limit;
  }
  return sorted;
}

function RaceChart({ entries, round, isNations, hover, setHover }) {
  const maxY = niceMax(Math.max(...entries.map(e => e.final)));
  const x = i => M.l + (i * PLOT_W) / (ROUND_LABELS.length - 1);
  const y = v => M.t + PLOT_H * (1 - v / maxY);
  const ticks = [0, 0.25, 0.5, 0.75, 1].map(f => Math.round(maxY * f));

  const labelled = entries.filter((e, i) => isNations || i < COLORED);
  const labels = spreadLabels(labelled.map(e => ({ e, y: y(e.series[round]), ly: undefined })));

  // Draw muted lines first so colored ones sit on top.
  const drawOrder = entries.map((e, i) => ({ e, i })).reverse();

  return (
    <svg
      className="nr-svg"
      viewBox={`0 0 ${W} ${H}`}
      role="img"
      aria-label={`Cumulative ${isNations ? 'Nations Cup' : 'Golden Driver'} points after ${ROUND_LABELS[round]}`}
      onMouseLeave={() => setHover(null)}
    >
      {ticks.map(t => (
        <g key={t}>
          <line className="nr-grid" x1={M.l} x2={M.l + PLOT_W} y1={y(t)} y2={y(t)} />
          <text className="nr-axis" x={M.l - 8} y={y(t)} dy="0.32em" textAnchor="end">{t}</text>
        </g>
      ))}
      {ROUND_LABELS.map((label, i) => (
        <text
          key={label}
          className={`nr-axis${i === round ? ' nr-axis-active' : ''}`}
          x={x(i)}
          y={H - 8}
          textAnchor={i === 0 ? 'start' : i === ROUND_LABELS.length - 1 ? 'end' : 'middle'}
        >
          {label}
        </text>
      ))}
      <line className="nr-cursor" x1={x(round)} x2={x(round)} y1={M.t} y2={M.t + PLOT_H} />

      {drawOrder.map(({ e, i }) => {
        const colored = i < COLORED;
        const dim = hover && hover !== e.id;
        const pts = e.series.slice(0, round + 1).map((v, k) => `${x(k)},${y(v)}`).join(' ');
        return (
          <g
            key={e.id}
            className={`nr-series${colored ? ` nr-s${i + 1}` : ' nr-muted'}${dim ? ' nr-dim' : ''}${hover === e.id ? ' nr-hot' : ''}`}
            onMouseEnter={() => setHover(e.id)}
          >
            <polyline className="nr-line" points={pts} />
            <polyline className="nr-hit" points={pts} />
            {e.series.slice(0, round + 1).map((v, k) => (
              <circle key={k} className="nr-dot" cx={x(k)} cy={y(v)} r={k === round ? 4 : 2.5}>
                <title>{`${e.label} — ${ROUND_LABELS[k]}: ${v} pts`}</title>
              </circle>
            ))}
          </g>
        );
      })}

      {labels.map(({ e, y: py, ly }) => {
        const i = entries.indexOf(e);
        const dim = hover && hover !== e.id;
        const lx = x(round) + 10;
        return (
          <g
            key={e.id}
            className={`nr-label${i < COLORED ? ` nr-s${i + 1}` : ' nr-muted'}${dim ? ' nr-dim' : ''}`}
            onMouseEnter={() => setHover(e.id)}
          >
            {Math.abs(ly - py) > 2 && <line className="nr-leader" x1={x(round) + 4} y1={py} x2={lx - 1} y2={ly} />}
            <foreignObject x={lx} y={ly - 7} width="20" height="14">
              <span className={`fi fi-${e.flag} nr-flag`} />
            </foreignObject>
            <text className="nr-label-text" x={lx + 22} y={ly} dy="0.32em">
              {isNations ? e.label : surname(e.label)}
              <tspan className="nr-label-pts"> {e.series[round]}</tspan>
            </text>
          </g>
        );
      })}
    </svg>
  );
}

function LeadCallout({ entries, changes }) {
  const byId = Object.fromEntries(entries.map(e => [e.id, e]));
  const name = ids => ids.map(id => byId[id].label).join(' & ');
  const firstLeaders = (() => {
    const max = Math.max(...entries.map(e => e.series[1]));
    return entries.filter(e => e.series[1] === max).map(e => e.id);
  })();
  const winner = entries[0];

  return (
    <div className="nr-callout">
      <div className="nr-callout-count">
        <span className="nr-callout-num">{changes.length}</span>
        <span className="nr-callout-label">lead change{changes.length === 1 ? '' : 's'}</span>
      </div>
      <ul className="nr-callout-list">
        <li>
          <strong>{ROUND_LABELS[1]}:</strong> {name(firstLeaders)} {firstLeaders.length > 1 ? 'share' : 'takes'} the early lead.
        </li>
        {changes.map(c => (
          <li key={c.roundIdx}>
            <strong>{c.roundName}:</strong>{' '}
            {c.to.length > 1
              ? `${name(c.to)} level on points at the top.`
              : `${name(c.to)} ${c.from.includes(c.to[0]) ? 'breaks the tie' : `takes over from ${name(c.from)}`} (+${c.margin}).`}
          </li>
        ))}
        {changes.length === 0 && (
          <li>{winner.label} led wire-to-wire.</li>
        )}
      </ul>
    </div>
  );
}

function LeagueSplit({ round }) {
  const rows = leagueContribution(round);
  const max = Math.max(1, ...leagueContribution().map(r => r.total));

  return (
    <div className="rl-chart nr-split">
      <div className="rl-chart-title">Where each nation's points came from — after {ROUND_LABELS[round]}</div>
      <div className="nr-legend">
        {SOURCE_LEAGUES.map((l, i) => (
          <span key={l.short} className={`nr-legend-item nr-l${i + 1}`}>
            <span className="nr-swatch" />{l.short} <span className="nr-legend-sub">{l.name}</span>
          </span>
        ))}
      </div>
      {rows.map(row => (
        <div className="nr-split-row" key={row.country}>
          <div className="nr-split-label">
            <span className={`fi fi-${row.country}`} />
            {row.country.toUpperCase()}
          </div>
          <div className="nr-split-track">
            {row.parts.map((p, i) =>
              p.points > 0 ? (
                <div
                  key={p.short}
                  className={`nr-split-seg nr-l${i + 1}`}
                  style={{ width: `${(p.points / max) * 100}%` }}
                  title={`${row.country.toUpperCase()} — ${p.short}: ${p.points} pts`}
                />
              ) : null,
            )}
            <span className="nr-split-total">{row.total}</span>
          </div>
        </div>
      ))}
    </div>
  );
}

function NationsRaceTab() {
  const [view, setView] = useState('nations');
  const [round, setRound] = useState(LAST_ROUND);
  const [hover, setHover] = useState(null);
  const isNations = view === 'nations';

  const entries = useMemo(() => (isNations ? cumulativeByNation() : cumulativeByDriver()), [isNations]);
  const changes = useMemo(() => leadChanges(entries), [entries]);
  const table = standingsAt(entries, round);
  const shownRows = isNations ? table : table.slice(0, 8);
  const roundMeta = RESULT.rounds[round - 1];

  const switchView = v => {
    setView(v);
    setHover(null);
  };

  return (
    <div>
      <p className="rl-lede">
        How the points piled up, round by round. Drag the slider to replay the event — the chart,
        the standings and the league split all rewind to that point.
      </p>

      <div className="rl-toggle-row">
        <button className={`rl-toggle-btn${isNations ? ' active' : ''}`} onClick={() => switchView('nations')}>Nations</button>
        <button className={`rl-toggle-btn${!isNations ? ' active' : ''}`} onClick={() => switchView('drivers')}>Golden Driver</button>
      </div>

      <div className="rl-chart nr-chart">
        <div className="rl-chart-title">
          Cumulative {isNations ? 'Nations Cup' : 'Golden Driver'} points
          {!isNations && <span className="nr-chart-note"> · top {COLORED} labelled, hover any line</span>}
        </div>
        <RaceChart entries={entries} round={round} isNations={isNations} hover={hover} setHover={setHover} />

        <div className="nr-slider">
          <label className="nr-slider-label" htmlFor="nr-round">
            After <strong>{ROUND_LABELS[round]}</strong>
            {roundMeta && <span className="nr-slider-sub"> · inspired by {roundMeta.inspiredBy}</span>}
          </label>
          <input
            id="nr-round"
            type="range"
            min={1}
            max={LAST_ROUND}
            step={1}
            value={round}
            onChange={e => setRound(Number(e.target.value))}
          />
          <div className="nr-slider-ticks">
            {RESULT.rounds.map((r, i) => (
              <button
                key={r.id}
                className={`nr-slider-tick${i + 1 === round ? ' active' : ''}`}
                onClick={() => setRound(i + 1)}
              >
                R{i + 1}
              </button>
            ))}
          </div>
        </div>
      </div>

      <div className="nr-grid-2">
        <div>
          <div className="rl-section-title">Standings after {ROUND_LABELS[round]}</div>
          <table className="rl-standings-table nr-table">
            <thead>
              <tr>
                <th className="rl-num">Pos</th>
                <th>{isNations ? 'Nation' : 'Driver'}</th>
                <th className="rl-num">+/-</th>
                <th className="rl-num">Round</th>
                <th className="rl-num">Total</th>
                <th className="rl-num">Gap</th>
              </tr>
            </thead>
            <tbody>
              {shownRows.map(row => (
                <tr
                  key={row.id}
                  className={hover === row.id ? 'nr-row-hot' : undefined}
                  onMouseEnter={() => setHover(row.id)}
                  onMouseLeave={() => setHover(null)}
                >
                  <td className="rl-num rl-pos-cell">{row.pos}</td>
                  <td>
                    <span className={`fi fi-${row.flag}`} style={{ marginRight: 6 }} />
                    {row.label}
                    {!isNations && <span className="nr-sub"> {row.sub}</span>}
                  </td>
                  <td className="rl-num">
                    {row.move > 0 && <span className="nr-up">▲{row.move}</span>}
                    {row.move < 0 && <span className="nr-down">▼{-row.move}</span>}
                    {row.move === 0 && <span className="nr-same">–</span>}
                  </td>
                  <td className="rl-num">{row.roundPoints ? `+${row.roundPoints}` : '0'}</td>
                  <td className="rl-num"><strong>{row.points}</strong></td>
                  <td className="rl-num nr-gap">{row.gap === 0 ? '—' : `-${row.gap}`}</td>
                </tr>
              ))}
            </tbody>
          </table>
          {!isNations && <div className="nr-table-note">Top 8 shown — full table on the Standings tab.</div>}
        </div>
        <div>
          <div className="rl-section-title">Lead changes</div>
          <LeadCallout entries={entries} changes={changes} />
        </div>
      </div>

      <div className="rl-section-title">Points by source league</div>
      <LeagueSplit round={round} />
    </div>
  );
}

export default NationsRaceTab;
