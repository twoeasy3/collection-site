import { lazy, Suspense, useMemo, useState } from 'react';
import '../shared/League.css';
import './live.css';
import { useUniverse } from './hooks';
import { setUniverse } from './store';
import { setMockTransport } from './api';
import { buildPreviewMocks } from './previewMocks';
import { universeIndex } from './format';
import LiveBadge from './LiveBadge';
import NextRaceCountdown from './NextRaceCountdown';
import NewsFeed from './NewsFeed';
import TransfersTab from './TransfersTab';
import DriverProfile from './DriverProfile';

// Standalone harness for builders to eyeball the F1 live components. NOT routed: F2 (T15)
// decides where (if anywhere) it is mounted, e.g. temporarily at /racing-league/_live.
// "Use sample data" swaps in the hand-made fixture and an offline mock transport.
const TouringChampionship = lazy(() => import('../touring/TouringChampionship'));
const DriftChampionship = lazy(() => import('../drift/DriftChampionship'));

const VIEWS = ['components', 'touring', 'drift'];

function LivePreview() {
  const u = useUniverse();
  const [view, setView] = useState('components');
  const [personId, setPersonId] = useState(null);
  const [sample, setSample] = useState(false);
  const [sampleError, setSampleError] = useState(null);

  const useSample = async () => {
    try {
      const mod = await import('../../../tests/sim/fixtures/universe.sample.json');
      const universe = mod.default ?? mod;
      setMockTransport(buildPreviewMocks(universe));
      setUniverse(universe);
      setSample(true);
    } catch (e) {
      setSampleError(e);
    }
  };

  const firstDriver = useMemo(() => {
    const ix = universeIndex(u.universe);
    return Object.values(ix.people).find((p) => p.tier === 1 && p.seat === 'race')?.id ?? null;
  }, [u.universe]);

  if (view === 'touring' || view === 'drift') {
    const Page = view === 'touring' ? TouringChampionship : DriftChampionship;
    return (
      <Suspense fallback={<div className="lv-empty lv-empty-block">Loading…</div>}>
        <Page onBack={() => setView('components')} />
      </Suspense>
    );
  }

  return (
    <div className="rl-page">
      <div className="rl-body">
        <h1 className="rl-section-title">Live universe — component preview</h1>
        <div className="lv-filter-row">
          {VIEWS.map((v) => <button type="button" key={v} className={`lv-chip${view === v ? ' active' : ''}`} onClick={() => setView(v)}>{v}</button>)}
          {!sample && <button type="button" className="rl-toggle-btn" onClick={useSample}>Use sample data (offline)</button>}
          {sample && <span className="lv-muted">Sample fixture + mock API in use</span>}
          {u.status && <LiveBadge bundle={u.universe?.disciplines?.gp} status={u.status} />}
        </div>
        {u.loading && !sample && <div className="lv-empty">Contacting /api/sim/universe…</div>}
        {u.error && !sample && <div className="lv-empty">API unavailable ({String(u.error.message ?? u.error)}). Use the sample data to preview.</div>}
        {sampleError && <div className="lv-empty">Could not load the sample fixture: {String(sampleError.message ?? sampleError)}</div>}

        {u.hydrated && (
          <>
            <NextRaceCountdown />
            <NextRaceCountdown compact discipline="touring" />
            <div className="rl-section-title">Driver profile</div>
            <button type="button" className="rl-toggle-btn" onClick={() => setPersonId(firstDriver)} disabled={!firstDriver}>Open a tier-1 driver</button>
            {personId && <DriverProfile personId={personId} onClose={() => setPersonId(null)} onSelectPerson={setPersonId} />}
            <NewsFeed onSelectPerson={setPersonId} pageSize={12} />
            <div className="rl-section-title">Transfers</div>
            <TransfersTab onSelectPerson={setPersonId} />
          </>
        )}
      </div>
    </div>
  );
}

export default LivePreview;
