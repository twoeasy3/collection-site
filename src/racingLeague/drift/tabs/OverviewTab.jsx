import NextRaceCountdown from '../../live/NextRaceCountdown';
import { DISCIPLINE_META } from '../../../sim/config/universe.js';

function OverviewTab({ league, bundle, onNavigate }) {
  const t1 = league.TIERS.tier1;
  const s = t1.season;
  const lead = s.finalDriverStandings[0];
  const driver = lead && t1.driverById[lead.id];
  const team = driver && t1.teamById[driver.teamId];
  const last = s.races[s.races.length - 1];
  const lastWinner = last && t1.driverById[last.finalOrder[0]];
  const omts = s.races.reduce((a, r) => a + r.bracket.flat().filter((b) => b.omt).length, 0);
  const trophy = DISCIPLINE_META.drift.trophy;

  return (
    <div>
      <p className="rl-lede">
        {league.LEAGUE_NAME} is judged, not timed. Sixteen drivers qualify on solo runs, then settle it in
        tandem battles — lead, chase, swap — until one is left. Points from the final bracket position build
        toward the {trophy}.
      </p>

      <NextRaceCountdown discipline="drift" />

      <div className="rl-stat-row">
        <div className="rl-stat-tile"><div className="rl-stat-value">{t1.teams.length}</div><div className="rl-stat-label">Teams</div></div>
        <div className="rl-stat-tile"><div className="rl-stat-value">16</div><div className="rl-stat-label">Bracket</div></div>
        <div className="rl-stat-tile"><div className="rl-stat-value">{bundle.roundsDone}/{bundle.roundsTotal}</div><div className="rl-stat-label">Rounds run</div></div>
        <div className="rl-stat-tile"><div className="rl-stat-value">{omts}</div><div className="rl-stat-label">OMT battles</div></div>
      </div>

      {lead && lead.points > 0 && (
        <>
          <div className="rl-section-title">Leaders</div>
          <div className="rl-leader-row">
            <button type="button" className="rl-leader-card" onClick={() => onNavigate('standings')} style={{ cursor: 'pointer', border: '1px solid var(--bd)', textAlign: 'left', font: 'inherit', color: 'inherit' }}>
              <span className="rl-swatch" style={{ background: team?.colorPrimary }} />
              <div>
                <div className="rl-leader-kicker">Championship</div>
                <div className="rl-leader-name">{driver?.name}</div>
                <div className="rl-leader-sub">{team?.name} · {lead.points} pts · {lead.wins} win{lead.wins === 1 ? '' : 's'}</div>
              </div>
            </button>
            {lastWinner && (
              <button type="button" className="rl-leader-card" onClick={() => onNavigate('bracket')} style={{ cursor: 'pointer', border: '1px solid var(--bd)', textAlign: 'left', font: 'inherit', color: 'inherit' }}>
                <span className="rl-swatch" style={{ background: t1.teamById[lastWinner.teamId]?.colorPrimary }} />
                <div>
                  <div className="rl-leader-kicker">Latest winner · round {last.round}</div>
                  <div className="rl-leader-name">{lastWinner.name}</div>
                  <div className="rl-leader-sub">{last.name}</div>
                </div>
              </button>
            )}
          </div>
        </>
      )}

      <div className="rl-section-title">Scoring</div>
      <div className="rl-leader-row">
        <div className="rl-leader-card" style={{ display: 'block' }}>
          <div className="rl-leader-kicker">Qualifying</div>
          <div className="rl-leader-sub">Best of two solo runs, scored out of 100 on line, angle and style. The top three earn {league.QUALIFYING_POINTS.join('-')} bonus points.</div>
        </div>
        <div className="rl-leader-card" style={{ display: 'block' }}>
          <div className="rl-leader-kicker">Battles</div>
          <div className="rl-leader-sub">Seeded 1 v 16, 8 v 9 and so on. Too close to call means OMT: both runs again.</div>
        </div>
        <div className="rl-leader-card" style={{ display: 'block' }}>
          <div className="rl-leader-kicker">Points</div>
          <div className="rl-leader-sub">Winner {league.FINAL_POINTS[0]}, runner-up {league.FINAL_POINTS[1]}, down to 1 point for every Top 16 exit. {league.PROMOTION_RELEGATION.note}</div>
        </div>
      </div>
    </div>
  );
}

export default OverviewTab;
