// Generic tab building blocks for the live-only leagues (Touring Car, Drift). They read the
// legacy-shaped module built by src/sim/adapters/legacy.js (legacyTouring / legacyDrift):
// { TIERS: { tierN: { teams, drivers, teamById, driverById, driversByTeam, season, leagueName, leagueShort } }, … }.
import { useState } from 'react';
import TierSwitch from '../shared/TierSwitch';
import BarChart from '../shared/BarChart';
import ProgressionChart from '../shared/ProgressionChart';
import { carImageUrl } from '../shared/carImages';
import { fromStandingsAfter, roundsFromRaces, leadChanges, settledIndex, remainingMaxByRound } from '../shared/progression';

export function CarImage({ id, alt = '', className = 'rl-team-card-image' }) {
  if (id == null) return <div className={`${className} lv-car-mystery`} role="img" aria-label={alt || 'Car to be revealed'}>?</div>;
  return <img className={className} src={carImageUrl(id)} alt={alt} loading="lazy" />;
}

/** Promotion/relegation zone for a team-standings row index in a 4-tier ladder. */
export function zoneFor(tierId, index, length, count) {
  const tierNo = Number(String(tierId).replace('tier', ''));
  if (tierNo > 1 && index < count) return 'up';
  if (tierNo < 4 && index >= length - count) return 'down';
  return null;
}

export function useTier(initial = 'tier1') {
  return useState(initial);
}

function DriverButton({ driver, onSelectPerson, children }) {
  if (!onSelectPerson) return children;
  return <button type="button" className="lv-entity-link" onClick={() => onSelectPerson(driver.id)}>{children}</button>;
}

/** Team cards with race drivers (click → profile). driverMeta(driver, tier) → right-hand text. */
export function TeamsGrid({ league, onSelectPerson, intro, driverMeta }) {
  const [tierId, setTierId] = useTier();
  const tier = league.TIERS[tierId];
  const pointsOf = (id) => tier.season.finalDriverStandings.find((r) => r.id === id)?.points ?? 0;
  const reserves = tier.reserves ?? [];
  return (
    <div>
      <p className="rl-lede">{intro(tier)}</p>
      <TierSwitch tiers={league.TIERS} tier={tierId} onChange={setTierId} />
      <div className="rl-team-grid">
        {tier.teams.map((team) => {
          const drivers = tier.driversByTeam[team.id] ?? [];
          const reserve = reserves.find((p) => p.id === team.lineup?.reserve);
          return (
            <div className="rl-team-card" key={team.id}>
              <CarImage id={team.carImageId} alt={team.name} />
              <div className="rl-team-card-bar" style={{ background: `linear-gradient(90deg, ${team.colorPrimary}, ${team.colorSecondary})` }} />
              <div className="rl-team-card-body">
                <div className="rl-team-card-head">
                  <div>
                    <div className="rl-team-name">{team.name}</div>
                    <div className="rl-team-principal"><span className={`fi fi-${team.country}`} style={{ marginRight: 6 }} />{team.principal}</div>
                  </div>
                  <span className="lv-muted">{team.short}</span>
                </div>
                <div className="rl-meter"><div className="rl-meter-fill" style={{ width: `${Math.min(100, team.pace)}%`, background: team.colorPrimary }} /></div>
                <div className="rl-meter-label"><span>Car pace</span><span>{team.pace}</span></div>
                {drivers.map((d) => (
                  <div className="rl-driver-row" key={d.id} style={{ cursor: 'default' }}>
                    <span className="rl-driver-num">{d.number ?? ''}</span>
                    <span className="rl-driver-name">
                      <span className={`fi fi-${d.nationality}`} style={{ marginRight: 6 }} />
                      <DriverButton driver={d} onSelectPerson={onSelectPerson}>{d.name}</DriverButton>
                      {d.injured && <span className="rl-zone-tag rl-zone-tag-down">Injured</span>}
                    </span>
                    <span className="rl-driver-pts">{driverMeta ? driverMeta(d, tier) : `${pointsOf(d.id)} pts`}</span>
                  </div>
                ))}
                {reserve && (
                  <div className="rl-driver-row" style={{ cursor: 'default' }}>
                    <span className="rl-driver-num">R</span>
                    <span className="rl-driver-name lv-muted">
                      <DriverButton driver={reserve} onSelectPerson={onSelectPerson}>{reserve.name}</DriverButton> · reserve
                    </span>
                  </div>
                )}
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
}

/**
 * Drivers / teams standings with zones and an optional extra driver column:
 * extra = { header, cell(row, index, tier) }.
 */
export function StandingsTable({ league, onSelectPerson, teamNoun = 'Team', extra, lede }) {
  const [tierId, setTierId] = useTier();
  const [view, setView] = useState('drivers');
  const tier = league.TIERS[tierId];
  const isDrivers = view === 'drivers';
  const { season, driverById, teamById } = tier;
  const rows = isDrivers ? season.finalDriverStandings : season.finalTeamStandings;
  const leader = rows[0]?.points ?? 0;
  const zone = league.PROMOTION_RELEGATION.count;
  const chartItems = rows.slice(0, 8).map((r) => ({ id: r.id, label: isDrivers ? driverById[r.id]?.name : teamById[r.id]?.name, value: r.points }));
  return (
    <div>
      <p className="rl-lede">{lede(tier)}</p>
      <TierSwitch tiers={league.TIERS} tier={tierId} onChange={setTierId} />
      <div className="rl-toggle-row">
        <button type="button" className={`rl-toggle-btn${isDrivers ? ' active' : ''}`} onClick={() => setView('drivers')}>Drivers</button>
        <button type="button" className={`rl-toggle-btn${!isDrivers ? ' active' : ''}`} onClick={() => setView('teams')}>{teamNoun}s</button>
      </div>
      <BarChart title={isDrivers ? "Top 8 — drivers' points" : `Top 8 — ${teamNoun.toLowerCase()}s' points`} items={chartItems} />
      {!isDrivers && <p className="rl-lede" style={{ fontSize: 12.5, marginTop: -10 }}>Shaded rows are in the promotion or relegation places ({zone} each way).</p>}
      <div className="lv-table-wrap">
        <table className="rl-standings-table">
          <thead>
            <tr>
              <th className="rl-num">Pos</th>
              <th>{isDrivers ? 'Driver' : teamNoun}</th>
              {isDrivers && <th>Team</th>}
              {isDrivers && extra && <th className="rl-num">{extra.header}</th>}
              <th className="rl-num">Wins</th>
              <th className="rl-num">Points</th>
              <th className="rl-num">Gap</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((row, i) => {
              const driver = isDrivers ? driverById[row.id] : null;
              const team = isDrivers ? teamById[driver?.teamId] : teamById[row.id];
              const z = isDrivers ? null : zoneFor(tierId, i, rows.length, zone);
              return (
                <tr key={row.id} className={z ? `rl-zone-row rl-zone-${z}` : ''}>
                  <td className="rl-num rl-pos-cell">{i + 1}</td>
                  <td>
                    <CarImage id={team?.carImageId} className="rl-thumb" />
                    {isDrivers && <span className={`fi fi-${driver?.nationality}`} style={{ marginRight: 6 }} />}
                    {isDrivers
                      ? <DriverButton driver={driver} onSelectPerson={onSelectPerson}>{driver?.name}</DriverButton>
                      : team?.name}
                    {z === 'down' && <span className="rl-zone-tag rl-zone-tag-down">Relegation</span>}
                    {z === 'up' && <span className="rl-zone-tag rl-zone-tag-up">Promotion</span>}
                  </td>
                  {isDrivers && <td>{team?.short}</td>}
                  {isDrivers && extra && <td className="rl-num">{extra.cell(row, i, tier)}</td>}
                  <td className="rl-num">{row.wins}</td>
                  <td className="rl-num">{row.points}</td>
                  <td className="rl-num">{i === 0 ? '—' : `-${leader - row.points}`}</td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </div>
  );
}

/** Progression chart over the completed rounds. driverRoundMax / teamRoundMax: (race) → max points. */
export function ProgressionView({ league, driverRoundMax, teamRoundMax, teamNoun = 'Team' }) {
  const [tierId, setTierId] = useTier();
  const [view, setView] = useState('drivers');
  const tier = league.TIERS[tierId];
  const isDrivers = view === 'drivers';
  const races = tier.season.races;
  const nameOf = (id) => (isDrivers ? tier.driverById[id]?.name : tier.teamById[id]?.name) ?? id;
  if (!races.length) {
    return (
      <div>
        <TierSwitch tiers={league.TIERS} tier={tierId} onChange={setTierId} />
        <div className="lv-empty">The season has not started yet — the chart fills in after round 1.</div>
      </div>
    );
  }
  const series = fromStandingsAfter(races, isDrivers ? 'driverStandingsAfter' : 'teamStandingsAfter').map((s) => ({ ...s, label: nameOf(s.id) }));
  // Remaining max counts the rounds still to run in the full 16-round calendar.
  const future = league.RACES.filter((r) => r.round > races[races.length - 1].round);
  const all = [...races, ...future];
  const perRound = isDrivers ? driverRoundMax : teamRoundMax;
  const remaining = remainingMaxByRound(all, perRound).slice(0, races.length);
  const markers = [];
  const titleIdx = settledIndex(series, 1, remaining);
  if (titleIdx >= 0) markers.push({ index: titleIdx, label: 'Title decided' });
  const changes = leadChanges(series);
  return (
    <div>
      <p className="rl-lede">Cumulative points after every completed round of the {tier.leagueName} season. Hover the chart for each round's points and position changes.</p>
      <TierSwitch tiers={league.TIERS} tier={tierId} onChange={setTierId} />
      <div className="rl-toggle-row">
        <button type="button" className={`rl-toggle-btn${isDrivers ? ' active' : ''}`} onClick={() => setView('drivers')}>Drivers</button>
        <button type="button" className={`rl-toggle-btn${!isDrivers ? ' active' : ''}`} onClick={() => setView('teams')}>{teamNoun}s</button>
      </div>
      <ProgressionChart
        key={`${tierId}-${view}`}
        title={isDrivers ? "Drivers' standings — points after each round" : `${teamNoun}s' standings — points after each round`}
        rounds={roundsFromRaces(races)}
        series={series}
        markers={markers}
        note={titleIdx >= 0 ? `The title was settled after round ${races[titleIdx].round}.` : `${16 - races.length} round${16 - races.length === 1 ? '' : 's'} still to run.`}
      />
      <h3 className="rl-section-title">Lead changes</h3>
      {changes.length === 0
        ? <div className="lv-empty">{series[0]?.label} has led since round {races[0].round}.</div>
        : (
          <ul className="lv-plain-list">
            {changes.map((c) => <li key={c.index}>R{races[c.index].round}: <strong>{nameOf(c.toId)}</strong> takes the lead from {nameOf(c.fromId)} ({c.points} pts).</li>)}
          </ul>
        )}
    </div>
  );
}

/** Calendar list shell: full 16-round calendar; completed rounds expand to renderDetail(race, round index). */
export function CalendarList({ league, bundle, renderBadge, renderSub, renderDetail, lede }) {
  const [open, setOpen] = useState(null);
  const done = new Map(league.SEASON.races.map((r) => [r.round, r]));
  return (
    <div>
      <p className="rl-lede">{lede}</p>
      <div className="rl-calendar">
        {league.RACES.map((race) => {
          const result = done.get(race.round);
          const status = race.status ?? (result ? 'done' : 'upcoming');
          const isOpen = open === race.round && result;
          return (
            <div key={race.round}>
              <button type="button" className={`rl-race-row${isOpen ? ' active' : ''}${!result ? ' lv-race-upcoming' : ''}`} onClick={() => result && setOpen(isOpen ? null : race.round)} aria-expanded={Boolean(isOpen)} disabled={!result}>
                <div className="rl-race-row-head">
                  <div className="rl-race-round">RD {race.round}</div>
                  <span className={`fi fi-${race.country}`} />
                  <div className="rl-race-name">{race.name}</div>
                  <div className="rl-race-circuit">{renderSub(race)}</div>
                  {renderBadge?.(race)}
                  {status === 'next' && <span className="lv-badge lv-badge-live">Next</span>}
                  <div className="rl-race-date">{race.date}</div>
                </div>
              </button>
              {isOpen && <div className="rl-race-detail">{renderDetail(result, bundle)}</div>}
            </div>
          );
        })}
      </div>
    </div>
  );
}
