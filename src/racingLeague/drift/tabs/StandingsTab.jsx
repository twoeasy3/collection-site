import { StandingsTable } from '../../live/leagueTabs';

function StandingsTab({ league, bundle, onSelectPerson }) {
  return (
    <StandingsTable
      league={league}
      onSelectPerson={onSelectPerson}
      lede={(tier) => `${tier.leagueName} standings after round ${tier.season.races.length} of ${bundle.roundsTotal}. Points come from the final bracket position plus a qualifying bonus for the top three.`}
      extra={{
        header: 'Best',
        cell: (row, i, tier) => {
          const best = Math.min(...tier.season.races.map((r) => { const p = r.finalOrder.indexOf(row.id); return p === -1 ? Infinity : p + 1; }));
          return Number.isFinite(best) ? `P${best}` : '—';
        },
      }}
    />
  );
}

export default StandingsTab;
