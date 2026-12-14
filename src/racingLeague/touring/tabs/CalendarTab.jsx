import { useState } from 'react';
import { CalendarList } from '../../live/leagueTabs';
import TierSwitch from '../../shared/TierSwitch';

function RaceTable({ title, race, tier, ballast, showGrid }) {
  const { driverById, teamById } = tier;
  return (
    <div className="lv-race-block">
      <div className="rl-leader-kicker" style={{ marginTop: 12 }}>{title}</div>
      <div className="lv-table-wrap">
        <table className="rl-result-table">
          <thead>
            <tr><th>Pos</th><th>Driver</th><th>Team</th>{showGrid && <th>Grid</th>}<th>Ballast</th><th>Points</th></tr>
          </thead>
          <tbody>
            {race.order.map((id, i) => {
              const d = driverById[id];
              const t = teamById[d?.teamId];
              const dnf = race.dnf?.[id];
              return (
                <tr key={id} className={dnf ? 'lv-dnf-row' : ''}>
                  <td>{dnf ? 'DNF' : i + 1}</td>
                  <td>
                    <span className={`fi fi-${d?.nationality}`} style={{ marginRight: 6 }} />
                    {d?.name}
                    {race.fastestLap === id && <span className="rl-fl-star" title="Fastest lap">● FL</span>}
                    {dnf && <span className="lv-muted"> · {dnf === 'crash' ? 'contact' : 'mechanical'}</span>}
                  </td>
                  <td>{t?.short}</td>
                  {showGrid && <td>{race.grid.indexOf(id) + 1}</td>}
                  <td>{ballast[id] ? `${ballast[id]} kg` : '—'}</td>
                  <td>{race.points[id] ?? 0}</td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </div>
  );
}

function CalendarTab({ league, bundle }) {
  const [tierId, setTierId] = useState('tier1');
  const tier = league.TIERS[tierId];
  const view = { ...league, SEASON: tier.season };
  return (
    <div>
      <TierSwitch tiers={league.TIERS} tier={tierId} onChange={setTierId} />
      <CalendarList
        league={view}
        bundle={bundle}
        lede={`${league.RACES.length} rounds, two races each. Every round is a support race for all four tiers; the ${tier.leagueShort} results are shown. Click a completed round for both races and their grids.`}
        renderSub={(r) => `${r.circuit ?? ''}${r.laps ? ` · ${r.laps} laps` : ''}`}
        renderBadge={(r) => (r.weather === 'wet' ? <span className="rl-sprint-badge lv-wet-badge">WET</span> : null)}
        renderDetail={(race) => {
          const pole = tier.driverById[race.polePerson];
          return (
            <>
              <div className="rl-leader-sub" style={{ marginTop: 8 }}>Pole: <strong>{pole?.name ?? '—'}</strong> (+{league.POLE_POINT} pt)</div>
              <RaceTable title="Race 1" race={race.race1} tier={tier} ballast={race.ballast} showGrid />
              <RaceTable title={`Race 2 · top ${league.REVERSE_GRID_TOP} reversed`} race={race.race2} tier={tier} ballast={race.ballast} showGrid />
            </>
          );
        }}
      />
    </div>
  );
}

export default CalendarTab;
