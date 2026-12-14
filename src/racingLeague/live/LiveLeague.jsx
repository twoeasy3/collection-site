import { useMemo, useState } from 'react';
import LeagueShell from '../shared/LeagueShell';
import DriverProfile from './DriverProfile';
import LiveBadge from './LiveBadge';
import { DisciplineContext, useDiscipline, useDisciplineContext } from './hooks';
import { DISCIPLINE_META } from '../../sim/config/universe.js';
import './live.css';

/**
 * Shell for a live-only league page (Touring Car, Drift): reads useDiscipline(d), provides
 * { discipline, bundle, legacy, status, onSelectPerson } through DisciplineContext to the tab
 * components (LeagueShell renders tabs without props), and hosts the driver-profile dialog.
 * tabs: [{ id, label, Component }] — wrap data-reading tabs with withLeagueData().
 */
function LiveLeague({ discipline, tabs, tagline, footerNote, onBack }) {
  const d = useDiscipline(discipline);
  const [personId, setPersonId] = useState(null);
  const cfg = DISCIPLINE_META[discipline];
  const name = d.legacy?.LEAGUE_NAME ?? cfg.tiers[1][0];
  const meta = {
    name,
    short: d.legacy?.LEAGUE_SHORT ?? cfg.tiers[1][1],
    seasonLabel: d.bundle?.seasonLabel ?? (d.loading ? 'Loading season…' : 'Season data unavailable'),
    tagline,
    accent: cfg.accent,
    footerNote: footerNote ?? `${name} and every team, driver and venue are fictional. Results are produced daily by the autonomous universe simulation.`,
  };
  const value = useMemo(() => ({
    discipline, bundle: d.bundle, legacy: d.legacy, status: d.status,
    loading: d.loading, error: d.error, retry: d.retry, onSelectPerson: setPersonId,
  }), [discipline, d.bundle, d.legacy, d.status, d.loading, d.error, d.retry]);

  return (
    <DisciplineContext.Provider value={value}>
      <LeagueShell meta={meta} tabs={tabs} onBack={onBack} />
      {personId && <DriverProfile personId={personId} asDialog onClose={() => setPersonId(null)} onSelectPerson={setPersonId} />}
    </DisciplineContext.Provider>
  );
}

/** Wraps a tab so it only renders once the legacy-shaped data exists; shows loading / error otherwise. */
export function withLeagueData(Component) {
  function Guarded(props) {
    const ctx = useDisciplineContext();
    if (ctx?.legacy && ctx.bundle) {
      return (
        <>
          <div className="lv-tab-badge"><LiveBadge bundle={ctx.bundle} status={ctx.status} /></div>
          <Component {...props} league={ctx.legacy} bundle={ctx.bundle} onSelectPerson={ctx.onSelectPerson} />
        </>
      );
    }
    if (ctx?.error) {
      return (
        <div className="lv-empty lv-empty-block">
          Live results for this championship could not be loaded.{' '}
          <button type="button" className="lv-link-btn" onClick={ctx.retry}>Try again</button>
        </div>
      );
    }
    return <div className="lv-empty lv-empty-block">Loading the live season…</div>;
  }
  Guarded.displayName = `withLeagueData(${Component.displayName || Component.name || 'Tab'})`;
  return Guarded;
}

export default LiveLeague;
