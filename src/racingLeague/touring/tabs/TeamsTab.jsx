import { TeamsGrid } from '../../live/leagueTabs';

function TeamsTab({ league, onSelectPerson }) {
  return (
    <TeamsGrid
      league={league}
      onSelectPerson={onSelectPerson}
      intro={(tier) => `${tier.leagueName} fields ${tier.teams.length} teams with two cars each and a reserve on standby. Pace rates the car; click a driver for their profile.`}
    />
  );
}

export default TeamsTab;
