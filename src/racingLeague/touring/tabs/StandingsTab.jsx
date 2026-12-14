import { StandingsTable } from '../../live/leagueTabs';
import { nextRoundBallast } from '../ballast';

function StandingsTab({ league, bundle, onSelectPerson }) {
  const nextRound = bundle.roundsDone + 1;
  return (
    <StandingsTable
      league={league}
      onSelectPerson={onSelectPerson}
      lede={(tier) => `${tier.leagueName} standings after round ${tier.season.races.length} of ${bundle.roundsTotal}. Ballast is what each driver carries into round ${nextRound}${nextRound >= bundle.roundsTotal ? ' — none, it is the ballast-free finale' : ''}.`}
      extra={{
        header: 'Ballast',
        cell: (row, i, tier) => {
          const kg = nextRoundBallast(tier.season.finalDriverStandings, nextRound, bundle.roundsTotal)[row.id];
          return kg ? `${kg} kg` : '—';
        },
      }}
    />
  );
}

export default StandingsTab;
