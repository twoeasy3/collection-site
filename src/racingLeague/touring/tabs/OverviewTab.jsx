import NextRaceCountdown from '../../live/NextRaceCountdown';
import { DISCIPLINE_META } from '../../../sim/config/universe.js';

function LeaderCard({ kicker, name, sub, color, onClick }) {
  return (
    <button type="button" className="rl-leader-card" onClick={onClick} style={{ cursor: 'pointer', border: '1px solid var(--bd)', textAlign: 'left', font: 'inherit', color: 'inherit' }}>
      <span className="rl-swatch" style={{ background: color }} />
      <div>
        <div className="rl-leader-kicker">{kicker}</div>
        <div className="rl-leader-name">{name}</div>
        <div className="rl-leader-sub">{sub}</div>
      </div>
    </button>
  );
}

function OverviewTab({ league, bundle, onNavigate }) {
  const t1 = league.TIERS.tier1;
  const s = t1.season;
  const dLead = s.finalDriverStandings[0];
  const tLead = s.finalTeamStandings[0];
  const dDriver = dLead && t1.driverById[dLead.id];
  const dTeam = dDriver && t1.teamById[dDriver.teamId];
  const lTeam = tLead && t1.teamById[tLead.id];
  const wet = league.RACES.filter((r) => r.weather === 'wet').length;
  const trophy = DISCIPLINE_META.touring.trophy;

  return (
    <div>
      <p className="rl-lede">
        {league.LEAGUE_NAME} is door-to-door sprint racing in production-based saloons: {t1.teams.length} teams,
        two cars each, and two short races every round. Race 2 starts from a reversed grid, and the
        championship leaders carry success ballast, so nobody runs away with the {trophy}.
      </p>

      <NextRaceCountdown discipline="touring" />

      <div className="rl-stat-row">
        <div className="rl-stat-tile"><div className="rl-stat-value">{t1.teams.length}</div><div className="rl-stat-label">Teams</div></div>
        <div className="rl-stat-tile"><div className="rl-stat-value">{t1.teams.length * 2}</div><div className="rl-stat-label">Drivers</div></div>
        <div className="rl-stat-tile"><div className="rl-stat-value">{bundle.roundsDone}/{bundle.roundsTotal}</div><div className="rl-stat-label">Rounds run</div></div>
        <div className="rl-stat-tile"><div className="rl-stat-value">{bundle.roundsTotal * 2}</div><div className="rl-stat-label">Races</div></div>
        <div className="rl-stat-tile"><div className="rl-stat-value">{wet}</div><div className="rl-stat-label">Wet-biased tracks</div></div>
      </div>

      {dLead && dLead.points > 0 && (
        <>
          <div className="rl-section-title">Championship leaders</div>
          <div className="rl-leader-row">
            <LeaderCard kicker="Drivers' standings" name={dDriver?.name} color={dTeam?.colorPrimary} onClick={() => onNavigate('standings')}
              sub={`${dTeam?.name ?? ''} · ${dLead.points} pts · ${dLead.wins} win${dLead.wins === 1 ? '' : 's'}`} />
            <LeaderCard kicker="Teams' standings" name={lTeam?.name} color={lTeam?.colorPrimary} onClick={() => onNavigate('standings')}
              sub={`${tLead.points} pts · ${tLead.wins} win${tLead.wins === 1 ? '' : 's'}`} />
          </div>
        </>
      )}

      <div className="rl-section-title">Four tiers, one ladder</div>
      <div className="rl-leader-row">
        {Object.values(league.TIERS).slice(1).map((t) => {
          const lead = t.season.finalTeamStandings[0];
          const team = lead && t.teamById[lead.id];
          return (
            <div className="rl-leader-card" key={t.id}>
              <span className="rl-swatch" style={{ background: team?.colorPrimary ?? 'var(--bd-2)' }} />
              <div>
                <div className="rl-leader-kicker">{t.leagueShort} · {t.label}</div>
                <div className="rl-leader-name">{t.leagueName}</div>
                <div className="rl-leader-sub">{team ? `${team.name} lead with ${lead.points} pts` : `${t.teams.length} teams`}</div>
              </div>
            </div>
          );
        })}
      </div>
      <p className="rl-lede" style={{ fontSize: 13 }}>{league.PROMOTION_RELEGATION.note}</p>

      <div className="rl-section-title">How a round works</div>
      <div className="rl-leader-row">
        <div className="rl-leader-card" style={{ display: 'block' }}>
          <div className="rl-leader-kicker">Qualifying</div>
          <div className="rl-leader-sub">Sets the Race 1 grid. Pole position is worth {league.POLE_POINT} point.</div>
        </div>
        <div className="rl-leader-card" style={{ display: 'block' }}>
          <div className="rl-leader-kicker">Race 1 and the reversed grid</div>
          <div className="rl-leader-sub">Race 1 pays the top 15 ({league.RACE_POINTS.join('-')}). Race 2 lines up with Race 1's top {league.REVERSE_GRID_TOP} reversed.</div>
        </div>
        <div className="rl-leader-card" style={{ display: 'block' }}>
          <div className="rl-leader-kicker">Success ballast</div>
          <div className="rl-leader-sub">The standings leader carries 51 kg, P2 45 kg, down to 3 kg for P9. The final round runs ballast-free. Each race also pays {league.FASTEST_LAP_POINT} point for the fastest lap.</div>
        </div>
      </div>
    </div>
  );
}

export default OverviewTab;
