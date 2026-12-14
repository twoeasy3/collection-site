import { useState } from 'react';
import { TIERS, PROMOTION_RELEGATION, RACE_POINTS, SPRINT_POINTS, FASTEST_LAP_POINT } from '../data';
import TierSwitch from '../../shared/TierSwitch';
import ProgressionChart from '../../shared/ProgressionChart';
import { fromStandingsAfter, roundsFromRaces, leadChanges, settledIndex, remainingMaxByRound } from '../../shared/progression';

const shortRace = name => name.replace(' Grand Prix', ' GP');

// Most points one entry can still score in a round: a driver can win the
// sprint, the race and the fastest-lap point; a constructor can add a 1-2.
const driverRoundMax = race => RACE_POINTS[0] + FASTEST_LAP_POINT + (race.sprint ? SPRINT_POINTS[0] : 0);
const teamRoundMax = race => RACE_POINTS[0] + RACE_POINTS[1] + FASTEST_LAP_POINT + (race.sprint ? SPRINT_POINTS[0] + SPRINT_POINTS[1] : 0);

function ProgressionTab() {
  const [tierId, setTierId] = useState('tier1');
  const [view, setView] = useState('drivers');
  const isDrivers = view === 'drivers';
  const tier = TIERS[tierId];
  const { season, driverById, teamById } = tier;
  const races = season.races;
  const zone = PROMOTION_RELEGATION.count;

  const nameOf = id => (isDrivers ? driverById[id]?.name : teamById[id]?.name) ?? id;
  const series = fromStandingsAfter(races, isDrivers ? 'driverStandingsAfter' : 'teamStandingsAfter')
    .map(s => ({ ...s, label: nameOf(s.id) }));
  const rounds = roundsFromRaces(races, shortRace);
  const remaining = remainingMaxByRound(races, isDrivers ? driverRoundMax : teamRoundMax);

  const titleIdx = settledIndex(series, 1, remaining);
  const markers = [];
  if (titleIdx >= 0) markers.push({ index: titleIdx, label: 'Title decided' });

  // Constructors only: promotion/relegation applies to teams.
  let highlightIds = [];
  let zoneLabel = '';
  let zoneIdx = -1;
  let zoneText = '';
  if (!isDrivers) {
    if (tierId === 'tier1') {
      highlightIds = series.slice(-zone * 2).map(s => s.id);
      zoneLabel = 'Relegation battle';
      zoneIdx = settledIndex(series, series.length - zone, remaining);
      zoneText = 'relegation places';
    } else {
      highlightIds = series.slice(0, zone * 2).map(s => s.id);
      zoneLabel = 'Promotion battle';
      zoneIdx = settledIndex(series, zone, remaining);
      zoneText = 'promotion places';
    }
    if (zoneIdx >= 0) markers.push({ index: zoneIdx, label: tierId === 'tier1' ? 'Relegation settled' : 'Promotion settled' });
  }

  const changes = leadChanges(series);
  const firstLeader = series.find(s => s.positions[0] === 1);
  const champion = series[0];
  const last = races.length - 1;

  const describeSettled = (idx, what, verb = 'was') => (idx >= 0
    ? `${what} ${verb} settled after Round ${races[idx].round} (${shortRace(races[idx].name)}), with ${last - idx} round${last - idx === 1 ? '' : 's'} to spare.`
    : `${what} went down to the final round.`);

  return (
    <div>
      <p className="rl-lede">
        Cumulative points after every round of the {tier.leagueName} season — when the title was won, who came back, and when the {tierId === 'tier1' ? 'relegation' : 'promotion'} places were settled. Hover the chart for each round's points and position changes.
      </p>

      <TierSwitch tiers={TIERS} tier={tierId} onChange={setTierId} />

      <div className="rl-toggle-row">
        <button className={`rl-toggle-btn${isDrivers ? ' active' : ''}`} onClick={() => setView('drivers')}>Drivers</button>
        <button className={`rl-toggle-btn${!isDrivers ? ' active' : ''}`} onClick={() => setView('constructors')}>Constructors</button>
      </div>

      <ProgressionChart
        key={`${tierId}-${view}`}
        title={isDrivers ? "Drivers' Championship — points after each round" : "Constructors' Championship — points after each round"}
        rounds={rounds}
        series={series}
        highlightIds={highlightIds}
        zoneLabel={zoneLabel}
        markers={markers}
        note={[
          describeSettled(titleIdx, `${champion?.label}'s title`),
          !isDrivers ? describeSettled(zoneIdx, `The ${zoneText}`, 'were') : null,
        ].filter(Boolean).join(' ')}
      />

      <h3 className="rl-section-title">Lead changes</h3>
      <ul className="pc-events">
        {firstLeader && (
          <li>
            <span className="pc-events-round">R{races[0].round}</span>
            <span><strong>{firstLeader.label}</strong> leads after the opening round, {shortRace(races[0].name)}.</span>
            <span className="pc-events-meta">{firstLeader.values[0]} pts</span>
          </li>
        )}
        {changes.map(c => (
          <li key={c.index}>
            <span className="pc-events-round">R{races[c.index].round}</span>
            <span><strong>{nameOf(c.toId)}</strong> takes the lead from {nameOf(c.fromId)} at the {shortRace(races[c.index].name)}.</span>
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
