import { TeamsGrid } from '../../live/leagueTabs';

function TeamsTab({ league, onSelectPerson }) {
  return (
    <TeamsGrid
      league={league}
      onSelectPerson={onSelectPerson}
      intro={(tier) => `${tier.leagueName} runs ${tier.teams.length} teams of two — exactly sixteen drivers, so every round fills a Top-16 bracket. Click a driver for their profile.`}
    />
  );
}

export default TeamsTab;
