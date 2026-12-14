import { useState } from 'react';
import TierSwitch from '../../shared/TierSwitch';

const ROUND_NAMES = ['Top 16', 'Great 8', 'Semi-finals', 'Final'];

function Entrant({ id, score, seedOf, tier, isWinner, onSelectPerson }) {
  if (!id) return <div className="rl-bracket-entrant lv-muted"><span className="rl-bracket-seed">—</span>Bye</div>;
  const d = tier.driverById[id];
  const t = tier.teamById[d?.teamId];
  return (
    <div className={`rl-bracket-entrant${isWinner ? ' rl-winner' : ''}`}>
      <span className="rl-bracket-seed">{seedOf[id] ?? ''}</span>
      <span className={`fi fi-${d?.nationality}`} />
      {onSelectPerson ? <button type="button" className="lv-entity-link" onClick={() => onSelectPerson(id)}>{d?.name ?? id}</button> : d?.name}
      <span className="rl-bracket-source">{t?.short}{score != null ? ` · ${Number(score).toFixed(1)}` : ''}</span>
    </div>
  );
}

function Battle({ b, seedOf, tier, onSelectPerson }) {
  const seedGap = b.a && b.b ? Math.abs((seedOf[b.a] ?? 0) - (seedOf[b.b] ?? 0)) : 0;
  const winnerSeed = seedOf[b.winner];
  const loserSeed = seedOf[b.winner === b.a ? b.b : b.a];
  const upset = winnerSeed != null && loserSeed != null && winnerSeed > loserSeed && seedGap >= 8;
  return (
    <div className="rl-bracket-match">
      <Entrant id={b.a} score={b.scoreA} seedOf={seedOf} tier={tier} isWinner={b.winner === b.a} onSelectPerson={onSelectPerson} />
      <Entrant id={b.b} score={b.scoreB} seedOf={seedOf} tier={tier} isWinner={b.winner === b.b} onSelectPerson={onSelectPerson} />
      {(b.omt || upset) && (
        <div className="rl-bracket-margin">
          {b.omt && <span className="lv-omt" title="One more time: the judges could not split them, so the battle was re-run">OMT</span>}
          {upset && <span className="lv-upset">Upset</span>}
        </div>
      )}
    </div>
  );
}

function JudgesTable({ race, tier, points }) {
  const q = race.qualifying;
  const max = Math.max(1, ...q.order.map((id) => q.scores[id] ?? 0));
  return (
    <div className="lv-table-wrap">
      <table className="rl-result-table lv-judges">
        <thead>
          <tr><th>Seed</th><th>Driver</th><th className="rl-num">Line</th><th className="rl-num">Angle</th><th className="rl-num">Style</th><th>Best run</th><th className="rl-num">Quali pts</th></tr>
        </thead>
        <tbody>
          {q.order.map((id, i) => {
            const d = tier.driverById[id];
            const [line, angle, style] = q.breakdown?.[id] ?? [];
            const score = q.scores[id] ?? 0;
            return (
              <tr key={id}>
                <td>{i + 1}</td>
                <td><span className={`fi fi-${d?.nationality}`} style={{ marginRight: 6 }} />{d?.name}</td>
                <td className="rl-num">{line != null ? line.toFixed(1) : '—'}</td>
                <td className="rl-num">{angle != null ? angle.toFixed(1) : '—'}</td>
                <td className="rl-num">{style != null ? style.toFixed(1) : '—'}</td>
                <td>
                  <div className="lv-score-bar" title={`${score.toFixed(1)} / 100`}>
                    <div className="lv-score-fill" style={{ width: `${(score / max) * 100}%` }} />
                    <span>{score.toFixed(1)}</span>
                  </div>
                </td>
                <td className="rl-num">{points[i] ?? 0}</td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}

function BracketTab({ league, onSelectPerson }) {
  const [tierId, setTierId] = useState('tier1');
  const tier = league.TIERS[tierId];
  const races = tier.season.races;
  const [round, setRound] = useState(null);
  const race = races.find((r) => r.round === round) ?? races[races.length - 1];

  if (!race) {
    return (
      <div>
        <TierSwitch tiers={league.TIERS} tier={tierId} onChange={setTierId} />
        <div className="lv-empty">No rounds have run yet this season.</div>
      </div>
    );
  }
  const seedOf = Object.fromEntries(race.qualifying.order.map((id, i) => [id, i + 1]));
  const champ = tier.driverById[race.finalOrder[0]];
  const omts = race.bracket.flat().filter((b) => b.omt).length;

  return (
    <div>
      <p className="rl-lede">
        Two solo qualifying runs seed the Top 16; then it is tandem battles, lead and chase, judged on line, angle and
        style. When the judges cannot split a pair they call OMT, one more time.
      </p>
      <TierSwitch tiers={league.TIERS} tier={tierId} onChange={(id) => { setTierId(id); setRound(null); }} />
      <div className="lv-filter-row">
        <select className="lv-select" value={race.round} onChange={(e) => setRound(Number(e.target.value))} aria-label="Round">
          {races.map((r) => <option key={r.round} value={r.round}>Round {r.round} · {r.name}</option>)}
        </select>
        <span className="lv-muted">Winner: <strong>{champ?.name}</strong> · {omts} OMT{omts === 1 ? '' : 's'}</span>
      </div>

      <div className="rl-bracket">
        {race.bracket.map((col, ri) => (
          <div className="rl-bracket-round" key={ri}>
            <div className="rl-bracket-round-title">{ROUND_NAMES[ri] ?? `Round ${ri + 1}`}</div>
            {col.map((b, i) => <Battle key={i} b={b} seedOf={seedOf} tier={tier} onSelectPerson={onSelectPerson} />)}
          </div>
        ))}
      </div>

      <div className="rl-section-title">Qualifying — judges' breakdown</div>
      <JudgesTable race={race} tier={tier} points={league.QUALIFYING_POINTS} />
    </div>
  );
}

export default BracketTab;
