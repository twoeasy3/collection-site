import { ProgressionView } from '../../live/leagueTabs';

function ProgressionTab({ league }) {
  // A driver can take pole plus two wins with fastest laps; a team can add a one-two in both races.
  const r = league.RACE_POINTS;
  const fl = league.FASTEST_LAP_POINT;
  const driverRoundMax = () => league.POLE_POINT + 2 * (r[0] + fl);
  const teamRoundMax = () => league.POLE_POINT + 2 * (r[0] + r[1] + fl);
  return <ProgressionView league={league} driverRoundMax={driverRoundMax} teamRoundMax={teamRoundMax} />;
}

export default ProgressionTab;
