import { useState } from 'react';
import { BRACKET, SEEDED, CHAMPION } from '../data';
import { carImageUrl } from '../../shared/carImages';
import { ROUND_NAMES, chalkBracket, pathFor, finishFor, upsets, duelStats } from '../pathExplorer';
import '../PathExplorer.css';

function Entrant({ entrant, isWinner, isFocus }) {
  const cls = ['rl-bracket-entrant'];
  if (isWinner) cls.push('rl-winner');
  if (isFocus) cls.push('rl-path-entrant-focus');
  return (
    <div className={cls.join(' ')}>
      <img className="rl-thumb" src={carImageUrl(entrant.carImageId)} alt="" />
      <span className="rl-bracket-seed">#{entrant.seed}</span>
      <span className={`fi fi-${entrant.nationality}`} />
      <span>{entrant.name}</span>
      <span className="rl-bracket-source">{entrant.sourceShort}</span>
    </div>
  );
}

function DuelBar({ entrant, perf, pct, isWinner, isFocus }) {
  return (
    <div className="rl-path-bar-row">
      <div className="rl-path-bar-name">
        <span className="rl-bracket-seed">#{entrant.seed}</span>
        <span className={`fi fi-${entrant.nationality}`} />
        <span className={isWinner ? 'rl-path-bar-winner' : ''}>{entrant.name}</span>
      </div>
      <div className="rl-path-bar-track">
        <div
          className={`rl-path-bar-fill${isFocus ? ' rl-path-bar-fill-focus' : ''}${isWinner ? '' : ' rl-path-bar-fill-loser'}`}
          style={{ width: `${pct}%` }}
        />
      </div>
      <div className="rl-path-bar-value">{perf.toFixed(1)}</div>
    </div>
  );
}

function DuelCard({ step, focusId, isChalk }) {
  const { match, roundName } = step;
  const s = duelStats(match);
  return (
    <div className={`rl-path-duel${step.won ? ' rl-path-duel-won' : ' rl-path-duel-lost'}`}>
      <div className="rl-path-duel-head">
        <span className="rl-path-duel-round">{roundName}</span>
        <span className={`rl-path-result${step.won ? ' rl-path-result-won' : ' rl-path-result-lost'}`}>
          {step.won ? 'Won' : 'Lost'}
        </span>
        {s.isUpset && <span className="rl-path-upset-badge">Upset</span>}
      </div>
      <DuelBar entrant={match.a} perf={s.perfA} pct={s.pctA} isWinner={s.winner.id === match.a.id} isFocus={match.a.id === focusId} />
      <DuelBar entrant={match.b} perf={s.perfB} pct={s.pctB} isWinner={s.winner.id === match.b.id} isFocus={match.b.id === focusId} />
      <div className="rl-path-duel-foot">
        <span>{s.marginLabel}</span>
        <span>by {s.margin.toFixed(1)} pts{isChalk ? ' (rating gap)' : ''}</span>
      </div>
    </div>
  );
}

function PathExplorerTab() {
  const [focusId, setFocusId] = useState(CHAMPION.id);
  const [mode, setMode] = useState('actual');
  const isChalk = mode === 'chalk';
  const bracket = isChalk ? chalkBracket() : BRACKET;
  const chalk = chalkBracket();

  const focus = SEEDED.find(q => q.id === focusId);
  const path = focusId ? pathFor(focusId, bracket) : [];
  const pathMatches = new Set(path.map(p => `${p.roundIndex}-${p.matchIndex}`));
  const upsetList = upsets(bracket);
  const actualFinish = focusId ? finishFor(focusId, BRACKET) : null;
  const chalkFinish = focusId ? finishFor(focusId, chalk) : null;

  return (
    <div>
      <p className="rl-lede">
        Pick a driver to trace their route through the bracket. Their duels light up, every
        other match fades back. Each duel card shows both drivers' performance scores on the
        day, and an <strong>Upset</strong> badge marks a win by the lower seed. Switch to
        Chalk to see how the bracket would have gone if the higher seed always won.
      </p>

      <div className="rl-toggle-row">
        <button className={`rl-toggle-btn${!isChalk ? ' active' : ''}`} onClick={() => setMode('actual')}>Actual</button>
        <button className={`rl-toggle-btn${isChalk ? ' active' : ''}`} onClick={() => setMode('chalk')}>Chalk (seeds hold)</button>
      </div>

      <div className="rl-path-chips" role="group" aria-label="Choose a driver">
        {SEEDED.map(q => (
          <button
            key={q.id}
            className={`rl-path-chip${q.id === focusId ? ' active' : ''}`}
            onClick={() => setFocusId(q.id === focusId ? null : q.id)}
            aria-pressed={q.id === focusId}
          >
            <span className="rl-path-chip-swatch" style={{ background: q.teamColor }} />
            <span className="rl-bracket-seed">#{q.seed}</span>
            <span className={`fi fi-${q.nationality}`} />
            <span className="rl-path-chip-name">{q.name}</span>
            <span className="rl-path-chip-source">{q.sourceShort}</span>
          </button>
        ))}
      </div>

      {focus && (
        <div className="rl-path-summary">
          <div>
            <div className="rl-path-summary-name">#{focus.seed} {focus.name}</div>
            <div className="rl-path-summary-sub">
              {focus.teamName} · {focus.sourceShort} P{focus.leagueRank} ({focus.leaguePoints} pts) · rating {focus.rating.toFixed(1)}
            </div>
          </div>
          <div className="rl-path-compare">
            <div className={`rl-path-compare-item${!isChalk ? ' active' : ''}`}>
              <div className="rl-path-compare-label">Actual</div>
              <div className="rl-path-compare-value">{actualFinish}</div>
            </div>
            <div className={`rl-path-compare-item${isChalk ? ' active' : ''}`}>
              <div className="rl-path-compare-label">Chalk</div>
              <div className="rl-path-compare-value">{chalkFinish}</div>
            </div>
          </div>
        </div>
      )}

      <div className={`rl-bracket rl-path-bracket${focusId ? ' rl-path-has-focus' : ''}`}>
        {bracket.rounds.map((round, ri) => (
          <div className="rl-bracket-round" key={ri}>
            <div className="rl-bracket-round-title">{ROUND_NAMES[ri]}</div>
            {round.map((match, mi) => {
              const onPath = pathMatches.has(`${ri}-${mi}`);
              const upset = duelStats(match).isUpset;
              return (
                <div className={`rl-bracket-match rl-path-match${onPath ? ' rl-path-match-on' : ''}`} key={mi}>
                  <Entrant entrant={match.a} isWinner={match.winner.id === match.a.id} isFocus={match.a.id === focusId} />
                  <Entrant entrant={match.b} isWinner={match.winner.id === match.b.id} isFocus={match.b.id === focusId} />
                  <div className="rl-bracket-margin">
                    {match.marginLabel}
                    {upset && <span className="rl-path-upset-badge rl-path-upset-badge-sm">Upset</span>}
                  </div>
                </div>
              );
            })}
          </div>
        ))}
      </div>

      {focus && (
        <>
          <h3 className="rl-section-title">{focus.name}'s duels{isChalk ? ' (chalk)' : ''}</h3>
          <div className="rl-path-duels">
            {path.map(step => (
              <DuelCard key={`${step.roundIndex}-${step.matchIndex}`} step={step} focusId={focusId} isChalk={isChalk} />
            ))}
          </div>
        </>
      )}

      <h3 className="rl-section-title">Upsets{isChalk ? ' (chalk)' : ''}</h3>
      {upsetList.length === 0 ? (
        <p className="rl-path-empty">
          {isChalk ? 'None by definition — in the chalk bracket every higher seed advances.' : 'No upsets: every higher seed won their duel.'}
        </p>
      ) : (
        <div className="rl-path-upsets">
          {upsetList.map(u => (
            <button
              key={`${u.roundIndex}-${u.matchIndex}`}
              className={`rl-path-upset-row${u.winner.id === focusId ? ' active' : ''}`}
              onClick={() => setFocusId(u.winner.id)}
            >
              <span className="rl-path-upset-round">{u.roundName}</span>
              <span className="rl-path-upset-text">
                <span className={`fi fi-${u.winner.nationality}`} /> <strong>#{u.winner.seed} {u.winner.name}</strong>
                {' beat '}
                <span className={`fi fi-${u.loser.nationality}`} /> #{u.loser.seed} {u.loser.name}
              </span>
              <span className="rl-path-upset-meta">{u.match.marginLabel} · {u.match.margin.toFixed(1)} pts · seed gap {u.seedGap}</span>
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

export default PathExplorerTab;
