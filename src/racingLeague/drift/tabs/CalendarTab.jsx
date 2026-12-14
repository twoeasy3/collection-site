import { useState } from 'react';
import { CalendarList } from '../../live/leagueTabs';
import TierSwitch from '../../shared/TierSwitch';

function CalendarTab({ league, bundle, onNavigate }) {
  const [tierId, setTierId] = useState('tier1');
  const tier = league.TIERS[tierId];
  return (
    <div>
      <TierSwitch tiers={league.TIERS} tier={tierId} onChange={setTierId} />
      <CalendarList
        league={{ ...league, SEASON: tier.season }}
        bundle={bundle}
        lede={`${league.RACES.length} rounds on high-speed and technical layouts. Click a completed round for its podium; the Battle Bracket tab has every battle.`}
        renderSub={(r) => `${r.circuit ?? ''}${r.style ? ` · ${r.style}` : ''}`}
        renderDetail={(race) => (
          <>
            <table className="rl-result-table">
              <thead><tr><th>Pos</th><th>Driver</th><th>Team</th><th>Points</th></tr></thead>
              <tbody>
                {race.finalOrder.slice(0, 8).map((id, i) => {
                  const d = tier.driverById[id];
                  return (
                    <tr key={id}>
                      <td>{i < 4 ? i + 1 : '5–8'}</td>
                      <td><span className={`fi fi-${d?.nationality}`} style={{ marginRight: 6 }} />{d?.name}</td>
                      <td>{tier.teamById[d?.teamId]?.short}</td>
                      <td>{race.points[id] ?? 0}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
            {onNavigate && <button type="button" className="lv-link-btn" style={{ marginTop: 8 }} onClick={() => onNavigate('bracket')}>See the full bracket →</button>}
          </>
        )}
      />
    </div>
  );
}

export default CalendarTab;
