import { useState } from 'react';
import { TIERS, CLASSES, PROMOTION_RELEGATION, RACE_POINTS } from '../data';
import TierSwitch from '../../shared/TierSwitch';
import ProgressionChart from '../../shared/ProgressionChart';
import { fromClassStandings, roundsFromRaces, leadChanges, settledIndex, remainingMaxByRound } from '../../shared/progression';

// Each team fields one car per class, so a round is worth at most a win.
const teamRoundMax = () => RACE_POINTS[0];

function ProgressionTab() {
  const [tierId, setTierId] = useState('tier1');
  const [cls, setCls] = useState(CLASSES[0]);
  const tier = TIERS[tierId];
  const { season, teamById } = tier;
  const races = season.races;
  const zone = PROMOTION_RELEGATION.countPerClass;

  const nameOf = id => teamById[id]?.name ?? id;
  const series = fromClassStandings(races, cls).map(s => ({ ...s, label: nameOf(s.id) }));
  const rounds = roundsFromRaces(races);
  const remaining = remainingMaxByRound(races, teamRoundMax);
  const last = races.length - 1;

  const titleIdx = settledIndex(series, 1, remaining);
  const markers = [];
  let highlightIds = [];
  let zoneLabel = '';
  let zoneIdx = -1;
  if (tierId === 'tier1') {
    if (titleIdx >= 0) markers.push({ index: titleIdx, label: 'Title decided' });
    highlightIds = series.slice(-zone * 2).map(s => s.id);
    zoneLabel = 'Relegation battle';
    zoneIdx = settledIndex(series, series.length - zone, remaining);
    if (zoneIdx >= 0) markers.push({ index: zoneIdx, label: 'Relegation settled' });
  } else if (titleIdx >= 0) {
    // In Tier 2 the class title is also the promotion place.
    markers.push({ index: titleIdx, label: 'Title & promotion decided' });
  }

  const describeSettled = (idx, what, verb = 'was') => (idx >= 0
    ? `${what} ${verb} settled after Round ${races[idx].round} (${races[idx].name}), with ${last - idx} round${last - idx === 1 ? '' : 's'} to spare.`
    : `${what} went down to the final round.`);

  const champion = series[0];
  const changes = leadChanges(series);
  const firstLeader = series.find(s => s.positions[0] === 1);

  const note = tierId === 'tier1'
    ? [describeSettled(titleIdx, `${champion?.label}'s class title`), describeSettled(zoneIdx, 'The relegation place')].join(' ')
    : `${describeSettled(titleIdx, `${champion?.label}'s class title and promotion`, 'were')}`;

  return (
    <div>
      <p className="rl-lede">
        Cumulative team points after every round of the {tier.leagueName} season, class by class — when each title was won and when the {tierId === 'tier1' ? 'relegation' : 'promotion'} place was settled. Hover the chart for each round's points and position changes.
      </p>

      <TierSwitch tiers={TIERS} tier={tierId} onChange={setTierId} />

      <div className="rl-toggle-row">
        {CLASSES.map(c => (
          <button key={c} className={`rl-toggle-btn${cls === c ? ' active' : ''}`} onClick={() => setCls(c)}>{c}</button>
        ))}
      </div>

      {tierId === 'tier2' && (
        <p className="rl-lede" style={{ fontSize: 12.5, marginTop: -4 }}>
          Note: Tier 2 runs only {series.length} cars per class, so each class chart is a two-way fight.
        </p>
      )}

      <ProgressionChart
        key={`${tierId}-${cls}`}
        title={`${cls} class — team points after each round`}
        rounds={rounds}
        series={series}
        highlightIds={tierId === 'tier1' && series.length > 2 ? highlightIds : []}
        zoneLabel={zoneLabel}
        markers={markers}
        note={note}
      />

      <h3 className="rl-section-title">Lead changes</h3>
      <ul className="pc-events">
        {firstLeader && (
          <li>
            <span className="pc-events-round">R{races[0].round}</span>
            <span><strong>{firstLeader.label}</strong> leads after the opening round, the {races[0].name}.</span>
            <span className="pc-events-meta">{firstLeader.values[0]} pts</span>
          </li>
        )}
        {changes.map(c => (
          <li key={c.index}>
            <span className="pc-events-round">R{races[c.index].round}</span>
            <span><strong>{nameOf(c.toId)}</strong> takes the lead from {nameOf(c.fromId)} at the {races[c.index].name}.</span>
            <span className="pc-events-meta">{c.points} pts · {c.margin === 0 ? 'level on points' : `+${c.margin}`}</span>
          </li>
        ))}
        {changes.length === 0 && firstLeader && (
          <li>
            <span className="pc-events-round">—</span>
            <span>No lead changes: <strong>{firstLeader.label}</strong> led from the first round to the last.</span>
            <span className="pc-events-meta" />
          </li>
        )}
      </ul>
    </div>
  );
}

export default ProgressionTab;
