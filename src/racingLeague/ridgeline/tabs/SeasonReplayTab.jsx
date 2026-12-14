import { useMemo, useState } from 'react';
import { TIERS, SURFACE_COLOR } from '../data';
import TierSwitch from '../../shared/TierSwitch';
import { positionHistory, resultMatrix, surfaceSplits, biggestMovers } from '../replay';
import '../Replay.css';

// Near-white / near-black crew colours vanish on one of the two themes, so
// those lines get a neutral casing underneath. Identity never rests on colour
// alone: every line also carries a direct label at its end.
function needsCasing(hex) {
  const n = parseInt(hex.slice(1), 16);
  const [r, g, b] = [(n >> 16) & 255, (n >> 8) & 255, n & 255].map(v => {
    const s = v / 255;
    return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
  });
  const lum = 0.2126 * r + 0.7152 * g + 0.0722 * b;
  return lum > 0.7 || lum < 0.03;
}

const surname = crew => crew.driver.split(' ').slice(-1)[0];
const fmtAvg = v => (v == null ? '—' : v.toFixed(1));

function PositionChart({ season, crewById, history, round, activeId, onHover, onPick }) {
  const rounds = season.rallies.length;
  const crewCount = season.finalStandings.length;
  const W = 720;
  const padL = 34;
  const padR = 120;
  const padT = 16;
  const padB = 34;
  const rowH = 30;
  const H = padT + (crewCount - 1) * rowH + padB;
  const x = i => padL + (i * (W - padL - padR)) / (rounds - 1);
  const y = pos => padT + (pos - 1) * rowH;

  // Draw the active crew last so it sits on top.
  const ids = season.finalStandings.map(s => s.id);
  const order = activeId ? [...ids.filter(id => id !== activeId), activeId] : ids;

  return (
    <svg className="rl-replay-svg" viewBox={`0 0 ${W} ${H}`} role="img" aria-label="Championship position after each rally" onMouseLeave={() => onHover(null)}>
      {/* selected round band */}
      <rect className="rl-replay-round-band" x={x(round - 1) - 14} y={padT - 12} width={28} height={H - padT - padB + 24} rx={6} />

      {/* position gridlines + labels */}
      {Array.from({ length: crewCount }, (_, i) => (
        <g key={i}>
          <line className="rl-replay-grid" x1={padL} x2={W - padR + 8} y1={y(i + 1)} y2={y(i + 1)} />
          <text className="rl-replay-axis" x={padL - 12} y={y(i + 1)} textAnchor="end" dominantBaseline="middle">P{i + 1}</text>
        </g>
      ))}

      {/* round labels, tick tinted by surface */}
      {season.rallies.map((rally, i) => (
        <g key={rally.round}>
          <rect x={x(i) - 10} y={H - padB + 12} width={20} height={3} rx={1.5} fill={SURFACE_COLOR[rally.surface]} />
          <text className={`rl-replay-axis${i === round - 1 ? ' rl-replay-axis-active' : ''}`} x={x(i)} y={H - 6} textAnchor="middle">R{rally.round}</text>
        </g>
      ))}

      {order.map(id => {
        const crew = crewById[id];
        const positions = history[id];
        const d = positions.map((p, i) => `${i ? 'L' : 'M'}${x(i)},${y(p)}`).join(' ');
        const dim = activeId && activeId !== id;
        const active = activeId === id;
        const color = crew.colorPrimary;
        const finalPos = positions[positions.length - 1];
        return (
          <g
            key={id}
            className={`rl-replay-line${dim ? ' is-dim' : ''}${active ? ' is-active' : ''}`}
            onMouseEnter={() => onHover(id)}
            onClick={() => onPick(id)}
          >
            <path d={d} className="rl-replay-hit" />
            {needsCasing(color) && <path d={d} className="rl-replay-casing" />}
            <path d={d} className="rl-replay-path" style={{ stroke: color }} />
            {positions.map((p, i) => (
              <circle key={i} className="rl-replay-dot" cx={x(i)} cy={y(p)} r={i === round - 1 ? 5.5 : 3.5} style={{ fill: color }}>
                <title>{`${crew.driver} — P${p} after Rally ${i + 1}`}</title>
              </circle>
            ))}
            <text className="rl-replay-end-label" x={x(rounds - 1) + 12} y={y(finalPos)} dominantBaseline="middle">
              {surname(crew)}
            </text>
          </g>
        );
      })}
    </svg>
  );
}

function SeasonReplayTab() {
  const [tierId, setTierId] = useState('tier1');
  const tier = TIERS[tierId];
  const { crews, crewById, season } = tier;
  const rounds = season.rallies.length;

  const [round, setRound] = useState(rounds);
  const [hoverId, setHoverId] = useState(null);
  const [pinnedId, setPinnedId] = useState(null);
  const activeId = hoverId ?? pinnedId;

  const history = useMemo(() => positionHistory(season), [season]);
  const matrix = useMemo(() => resultMatrix(season, crews), [season, crews]);
  const splits = useMemo(() => surfaceSplits(season, crews), [season, crews]);
  const movers = useMemo(() => biggestMovers(season), [season]);

  const changeTier = id => {
    setTierId(id);
    setRound(TIERS[id].season.rallies.length);
    setHoverId(null);
    setPinnedId(null);
  };
  const pick = id => setPinnedId(p => (p === id ? null : id));

  const rally = season.rallies[round - 1];
  const snapshot = rally.standingsAfter;
  const prevHistoryIdx = round - 2;
  const leaderPts = snapshot[0]?.points ?? 0;

  const climber = movers.reduce((a, b) => (b.net > a.net ? b : a), movers[0]);
  const faller = movers.reduce((a, b) => (b.net < a.net ? b : a), movers[0]);
  const leadChanges = season.rallies.reduce((n, r, i) => (i > 0 && r.standingsAfter[0].id !== season.rallies[i - 1].standingsAfter[0].id ? n + 1 : n), 0);
  const paidOffCount = splits.filter(s => s.paidOff).length;

  return (
    <div>
      <p className="rl-lede">
        Replay the {tier.leagueName} season round by round: how the championship order moved
        after every rally, and whether each crew's strong surface actually delivered.
        Hover a line or row to follow a crew; click to pin it.
      </p>

      <TierSwitch tiers={TIERS} tier={tierId} onChange={changeTier} />

      <div className="rl-stat-row">
        <div className="rl-stat-tile">
          <div className="rl-stat-value">{leadChanges}</div>
          <div className="rl-stat-label">Changes of championship lead</div>
        </div>
        <div className="rl-stat-tile">
          <div className="rl-stat-value">{climber.net > 0 ? `+${climber.net}` : '—'}</div>
          <div className="rl-stat-label">Biggest climber since R1{climber.net > 0 ? ` · ${crewById[climber.id].driver}` : ''}</div>
        </div>
        <div className="rl-stat-tile">
          <div className="rl-stat-value">{faller.net < 0 ? faller.net : '—'}</div>
          <div className="rl-stat-label">Biggest faller since R1{faller.net < 0 ? ` · ${crewById[faller.id].driver}` : ''}</div>
        </div>
        <div className="rl-stat-tile">
          <div className="rl-stat-value">{paidOffCount}/{crews.length}</div>
          <div className="rl-stat-label">Crews faster on their strong surface</div>
        </div>
      </div>

      <div className="rl-chart rl-replay-chart">
        <div className="rl-chart-title">Championship position after each rally</div>
        <PositionChart
          season={season}
          crewById={crewById}
          history={history}
          round={round}
          activeId={activeId}
          onHover={setHoverId}
          onPick={pick}
        />
      </div>

      <h2 className="rl-section-title">Standings snapshot</h2>
      <div className="rl-replay-slider-row">
        <label htmlFor="rl-replay-round" className="rl-replay-slider-label">
          After Rally {round} of {rounds}
        </label>
        <input
          id="rl-replay-round"
          className="rl-replay-slider"
          type="range"
          min={1}
          max={rounds}
          step={1}
          value={round}
          onChange={e => setRound(Number(e.target.value))}
        />
        <span className="rl-replay-slider-rally">
          <span className={`fi fi-${rally.country}`} style={{ marginRight: 6 }} />
          {rally.name}
          <span className="rl-sprint-badge rl-replay-surface-badge" style={{ color: SURFACE_COLOR[rally.surface], borderColor: SURFACE_COLOR[rally.surface] }}>{rally.surface.toUpperCase()}</span>
        </span>
      </div>

      <table className="rl-standings-table rl-replay-snapshot">
        <thead>
          <tr>
            <th className="rl-num">Pos</th>
            <th className="rl-num">±</th>
            <th>Crew</th>
            <th className="rl-num">Rally</th>
            <th className="rl-num">Wins</th>
            <th className="rl-num">Power stages</th>
            <th className="rl-num">Points</th>
            <th className="rl-num">Gap</th>
          </tr>
        </thead>
        <tbody>
          {snapshot.map((row, i) => {
            const crew = crewById[row.id];
            const prev = prevHistoryIdx >= 0 ? history[row.id][prevHistoryIdx] : null;
            const move = prev == null ? 0 : prev - (i + 1);
            const gained = (rally.overallPoints[row.id] ?? 0) + (rally.powerStagePoints[row.id] ?? 0);
            return (
              <tr
                key={row.id}
                className={`rl-replay-row${activeId === row.id ? ' is-active' : ''}`}
                onMouseEnter={() => setHoverId(row.id)}
                onMouseLeave={() => setHoverId(null)}
                onClick={() => pick(row.id)}
              >
                <td className="rl-num rl-pos-cell">{i + 1}</td>
                <td className={`rl-num rl-replay-move${move > 0 ? ' is-up' : move < 0 ? ' is-down' : ''}`}>
                  {move > 0 ? `▲${move}` : move < 0 ? `▼${-move}` : '–'}
                </td>
                <td>
                  <span className="rl-replay-key" style={{ background: crew.colorPrimary }} />
                  <span className={`fi fi-${crew.driverNat}`} style={{ marginRight: 6 }} />
                  {crew.driver}
                  <span className="rl-replay-team"> · {crew.team}</span>
                </td>
                <td className="rl-num rl-replay-muted">{gained ? `+${gained}` : '0'}</td>
                <td className="rl-num">{row.wins}</td>
                <td className="rl-num">{row.powerStageWins}</td>
                <td className="rl-num">{row.points}</td>
                <td className="rl-num">{i === 0 ? '—' : `-${leaderPts - row.points}`}</td>
              </tr>
            );
          })}
        </tbody>
      </table>

      <h2 className="rl-section-title">Rally-by-rally results</h2>
      <p className="rl-lede rl-replay-note">
        Overall finishing position per rally. Column headers are tinted by surface; an outlined
        cell is a rally on that crew's strong surface. <span className="rl-replay-ps rl-replay-ps-win">PS</span> won
        the Power Stage, <span className="rl-replay-ps">PS2</span>–<span className="rl-replay-ps">PS5</span> scored Power Stage points.
      </p>
      <div className="rl-replay-grid-wrap">
        <table className="rl-replay-matrix">
          <thead>
            <tr>
              <th className="rl-replay-matrix-crew">Crew</th>
              {season.rallies.map(r => (
                <th
                  key={r.round}
                  className={`rl-replay-matrix-head${r.round === round ? ' is-current' : ''}`}
                  style={{ '--surface': SURFACE_COLOR[r.surface] }}
                  title={`${r.name} · ${r.surface}`}
                  onClick={() => setRound(r.round)}
                >
                  <div>R{r.round}</div>
                  <div className="rl-replay-matrix-surface">{r.surface}</div>
                </th>
              ))}
              <th className="rl-num">Pts</th>
            </tr>
          </thead>
          <tbody>
            {matrix.map(({ crew, cells, totalPoints }) => (
              <tr
                key={crew.id}
                className={`rl-replay-row${activeId === crew.id ? ' is-active' : ''}${activeId && activeId !== crew.id ? ' is-dim' : ''}`}
                onMouseEnter={() => setHoverId(crew.id)}
                onMouseLeave={() => setHoverId(null)}
                onClick={() => pick(crew.id)}
              >
                <td className="rl-replay-matrix-crew">
                  <span className="rl-replay-key" style={{ background: crew.colorPrimary }} />
                  {crew.driver}
                  <span className="rl-replay-strong" style={{ color: SURFACE_COLOR[crew.strongSurface] }}>{crew.strongSurface}</span>
                </td>
                {cells.map(cell => (
                  <td
                    key={cell.round}
                    className={`rl-replay-cell${cell.onStrongSurface ? ' is-strong' : ''}${cell.finish === 1 ? ' is-win' : ''}${cell.points ? ' is-points' : ''}${cell.round === round ? ' is-current' : ''}`}
                    style={{ '--surface': SURFACE_COLOR[cell.surface] }}
                    title={`${crew.driver} · Rally ${cell.round}: P${cell.finish} (${cell.points} pts)${cell.powerStagePoints ? `, Power Stage P${cell.powerStagePos} (+${cell.powerStagePoints})` : ''}`}
                  >
                    <span className="rl-replay-finish">{cell.finish}</span>
                    {cell.powerStagePoints > 0 && (
                      <span className={`rl-replay-ps${cell.powerStagePos === 1 ? ' rl-replay-ps-win' : ''}`}>
                        {cell.powerStagePos === 1 ? 'PS' : `PS${cell.powerStagePos}`}
                      </span>
                    )}
                  </td>
                ))}
                <td className="rl-num rl-replay-total">{totalPoints}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      <h2 className="rl-section-title">Did the strong surface pay off?</h2>
      <p className="rl-lede rl-replay-note">
        Average overall finish on each crew's strong surface versus every other surface this season.
        Lower is better; a positive edge means the crew finished higher on its specialty.
      </p>
      <table className="rl-standings-table rl-replay-splits">
        <thead>
          <tr>
            <th>Crew</th>
            <th>Strong surface</th>
            <th className="rl-num">Avg finish (strong)</th>
            <th className="rl-num">Avg finish (other)</th>
            <th className="rl-num">Edge</th>
            <th>Verdict</th>
          </tr>
        </thead>
        <tbody>
          {splits.map(s => (
            <tr
              key={s.crew.id}
              className={`rl-replay-row${activeId === s.crew.id ? ' is-active' : ''}`}
              onMouseEnter={() => setHoverId(s.crew.id)}
              onMouseLeave={() => setHoverId(null)}
              onClick={() => pick(s.crew.id)}
            >
              <td>
                <span className="rl-replay-key" style={{ background: s.crew.colorPrimary }} />
                {s.crew.driver}
              </td>
              <td>
                <span className="rl-replay-surface-dot" style={{ background: SURFACE_COLOR[s.strongSurface] }} />
                {s.strongSurface} <span className="rl-replay-muted">({s.strongCount} {s.strongCount === 1 ? 'rally' : 'rallies'})</span>
              </td>
              <td className="rl-num">{fmtAvg(s.strongAvg)}</td>
              <td className="rl-num">{fmtAvg(s.otherAvg)}</td>
              <td className={`rl-num rl-replay-move${s.delta > 0 ? ' is-up' : s.delta < 0 ? ' is-down' : ''}`}>
                {s.delta == null ? '—' : `${s.delta > 0 ? '+' : ''}${s.delta.toFixed(1)}`}
              </td>
              <td>
                {s.delta == null
                  ? <span className="rl-replay-muted">No data</span>
                  : s.paidOff
                    ? <span className="rl-zone-tag rl-zone-tag-up rl-replay-verdict">Paid off</span>
                    : <span className="rl-zone-tag rl-zone-tag-down rl-replay-verdict">{s.delta === 0 ? 'No edge' : 'Didn’t pay'}</span>}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

export default SeasonReplayTab;
