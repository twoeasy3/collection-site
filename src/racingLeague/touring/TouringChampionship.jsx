import LiveLeague, { withLeagueData } from '../live/LiveLeague';
import NewsFeed from '../live/NewsFeed';
import TransfersTab from '../live/TransfersTab';
import OverviewTab from './tabs/OverviewTab';
import TeamsTab from './tabs/TeamsTab';
import CalendarTab from './tabs/CalendarTab';
import StandingsTab from './tabs/StandingsTab';
import ProgressionTab from './tabs/ProgressionTab';

// World Touring Car Championship (and its three feeder tiers). Live-only: there is no static
// data.js, so every tab reads the hydrated universe through useDiscipline('touring').
// Not routed yet — Universe.jsx wiring happens in the F2 migration (T15).
const tabs = [
  { id: 'overview', label: 'Overview', Component: withLeagueData(OverviewTab) },
  { id: 'teams', label: 'Teams & Drivers', Component: withLeagueData(TeamsTab) },
  { id: 'calendar', label: 'Calendar', Component: withLeagueData(CalendarTab) },
  { id: 'standings', label: 'Standings', Component: withLeagueData(StandingsTab) },
  { id: 'progression', label: 'Progression', Component: withLeagueData(ProgressionTab) },
  { id: 'news', label: 'News', Component: () => <NewsFeed title="Touring car news" /> },
  { id: 'transfers', label: 'Transfers', Component: () => <TransfersTab /> },
];

function TouringChampionship({ onBack }) {
  return (
    <LiveLeague
      discipline="touring"
      tabs={tabs}
      tagline="Two sprint races a round, a reversed grid, and ballast for the leaders."
      onBack={onBack}
    />
  );
}

export default TouringChampionship;
