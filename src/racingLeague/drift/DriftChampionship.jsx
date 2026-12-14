import LiveLeague, { withLeagueData } from '../live/LiveLeague';
import NewsFeed from '../live/NewsFeed';
import TransfersTab from '../live/TransfersTab';
import OverviewTab from './tabs/OverviewTab';
import TeamsTab from './tabs/TeamsTab';
import CalendarTab from './tabs/CalendarTab';
import BracketTab from './tabs/BracketTab';
import StandingsTab from './tabs/StandingsTab';

// World Drift Championship (and its three feeder tiers). Live-only: every tab reads the
// hydrated universe through useDiscipline('drift'). Not routed yet — wired in F2 (T15).
const tabs = [
  { id: 'overview', label: 'Overview', Component: withLeagueData(OverviewTab) },
  { id: 'teams', label: 'Teams', Component: withLeagueData(TeamsTab) },
  { id: 'calendar', label: 'Calendar', Component: withLeagueData(CalendarTab) },
  { id: 'bracket', label: 'Battle Bracket', Component: withLeagueData(BracketTab) },
  { id: 'standings', label: 'Standings', Component: withLeagueData(StandingsTab) },
  { id: 'news', label: 'News', Component: () => <NewsFeed title="Drift news" /> },
  { id: 'transfers', label: 'Transfers', Component: () => <TransfersTab /> },
];

function DriftChampionship({ onBack }) {
  return (
    <LiveLeague
      discipline="drift"
      tabs={tabs}
      tagline="Judged runs, tandem battles, and one more time when it is too close to call."
      onBack={onBack}
    />
  );
}

export default DriftChampionship;
