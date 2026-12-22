import { useMemo, useState } from 'react';
import 'flag-icons/css/flag-icons.min.css';
import './DriverSearch.css';
import { LEAGUES } from '../universeData';
import {
  DRIVER_INDEX, CROSS_LEAGUE_STARS, LEAGUE_ACCENT, LEAGUE_META, searchIndex, countryName,
} from './driverIndex';

const RESULT_LIMIT = 40;

const TIER_FILTERS = [
  { id: 'all', label: 'All tiers' },
  { id: 'tier1', label: 'Tier 1' },
  { id: 'tier2', label: 'Tier 2' },
];

const ordinal = (n) => {
  const s = ['th', 'st', 'nd', 'rd'];
  const v = n % 100;
  return `${n}${s[(v - 20) % 10] || s[v] || s[0]}`;
};

function accentStyle(id) {
  const [c1, c2] = LEAGUE_ACCENT[id] || ['#888', '#aaa'];
  return { '--rl-dex-c1': c1, '--rl-dex-c2': c2 };
}

function LeagueBadge({ record }) {
  return (
    <span className="rl-dex-badge" style={accentStyle(record.leagueId)} title={record.seriesName}>
      {record.seriesShort}
    </span>
  );
}

function Passport({ record, onSelectLeague }) {
  const { championsLeague: acl, worldCup: awc } = record;
  return (
    <div className="rl-dex-passport" style={accentStyle(record.leagueId)}>
      <div className="rl-dex-passport-grid">
        <div className="rl-dex-field">
          <div className="rl-dex-label">Home league</div>
          <div className="rl-dex-value">{record.seriesName}</div>
          <div className="rl-dex-sub">{LEAGUE_META[record.leagueId].short} · {record.tierLabel}</div>
        </div>
        <div className="rl-dex-field">
          <div className="rl-dex-label">{record.leagueId === 'ridgeline' ? 'Crew' : 'Team'}</div>
          <div className="rl-dex-value">
            <span className="rl-dex-swatch" style={{ background: record.teamColor }} />
            {record.teamName}
          </div>
          <div className="rl-dex-sub">
            {record.teamClass && `${record.teamClass} class`}
            {record.partner && `${record.role === 'Driver' ? 'Co-driver' : 'Driver'}: ${record.partner}`}
          </div>
        </div>
        <div className="rl-dex-field">
          <div className="rl-dex-label">Final standing</div>
          <div className="rl-dex-value">P{record.rank} <span className="rl-dex-dim">of {record.fieldSize}</span></div>
          <div className="rl-dex-sub">{record.points} pts{record.wins ? ` · ${record.wins} win${record.wins === 1 ? '' : 's'}` : ''}</div>
        </div>
        <div className="rl-dex-field">
          <div className="rl-dex-label">Promotion / relegation</div>
          <div className="rl-dex-value">
            {record.zone === 'promotion' && <span className="rl-dex-zone rl-dex-zone-up">▲ Promotion zone</span>}
            {record.zone === 'relegation' && <span className="rl-dex-zone rl-dex-zone-down">▼ Relegation zone</span>}
            {!record.zone && <span className="rl-dex-zone">Safe</span>}
          </div>
          <div className="rl-dex-sub">{record.zoneBasis}</div>
        </div>
        {acl && (
          <div className="rl-dex-field rl-dex-field-event" style={accentStyle('championsLeague')}>
            <div className="rl-dex-label">Champions League</div>
            <div className="rl-dex-value">Seed #{acl.seed}</div>
            <div className="rl-dex-sub">{acl.champion ? '🏆 Champion' : acl.exit}</div>
          </div>
        )}
        {awc && (
          <div className="rl-dex-field rl-dex-field-event" style={accentStyle('worldCup')}>
            <div className="rl-dex-label">World Cup</div>
            <div className="rl-dex-value">
              <span className={`fi fi-${awc.nation}`} style={{ marginRight: 6 }} />
              {countryName(awc.nation)}
            </div>
            <div className="rl-dex-sub">
              Golden Driver {ordinal(awc.goldenRank)} of {awc.goldenTotal} ({awc.goldenPoints} pts)
              {awc.nationRank && ` · Nation ${ordinal(awc.nationRank)} of ${awc.nationTotal}`}
            </div>
          </div>
        )}
      </div>
      <div className="rl-dex-actions">
        <button className="rl-dex-link" style={accentStyle(record.leagueId)} onClick={() => onSelectLeague(record.leagueRouteId)}>
          Open {LEAGUE_META[record.leagueId].short} →
        </button>
        {acl && (
          <button className="rl-dex-link" style={accentStyle('championsLeague')} onClick={() => onSelectLeague('championsLeague')}>
            Open {LEAGUE_META.championsLeague.short} →
          </button>
        )}
        {awc && (
          <button className="rl-dex-link" style={accentStyle('worldCup')} onClick={() => onSelectLeague('worldCup')}>
            Open {LEAGUE_META.worldCup.short} →
          </button>
        )}
      </div>
    </div>
  );
}

function ResultRow({ record, open, onToggle, onSelectLeague }) {
  return (
    <li className={`rl-dex-item${open ? ' open' : ''}`}>
      <button className="rl-dex-row" onClick={onToggle} aria-expanded={open}>
        <span className={`fi fi-${record.nationality} rl-dex-flag`} title={countryName(record.nationality)} />
        <span className="rl-dex-who">
          <span className="rl-dex-name">{record.name}</span>
          <span className="rl-dex-meta">
            {record.role} · {record.teamName}
          </span>
        </span>
        <span className="rl-dex-tags">
          {record.championsLeague && <span className="rl-dex-mini" style={accentStyle('championsLeague')} title="Champions League qualifier">ACL</span>}
          {record.worldCup && <span className="rl-dex-mini" style={accentStyle('worldCup')} title="World Cup qualifier">AWC</span>}
          <LeagueBadge record={record} />
          <span className="rl-dex-rank">P{record.rank}</span>
          <span className="rl-dex-chevron">{open ? '−' : '+'}</span>
        </span>
      </button>
      {open && <Passport record={record} onSelectLeague={onSelectLeague} />}
    </li>
  );
}

function DriverSearch({ onSelectLeague }) {
  const [query, setQuery] = useState('');
  const [league, setLeague] = useState('all');
  const [tier, setTier] = useState('all');
  const [crossOnly, setCrossOnly] = useState(false);
  const [openKey, setOpenKey] = useState(null);

  const filtersActive = league !== 'all' || tier !== 'all' || crossOnly;
  const showStars = !query.trim() && !filtersActive;

  const results = useMemo(
    () => (showStars ? CROSS_LEAGUE_STARS : searchIndex(query, { league, tier, crossOnly })),
    [showStars, query, league, tier, crossOnly],
  );
  const visible = results.slice(0, RESULT_LIMIT);

  return (
    <div className="rl-dex">
      <div className="rl-dex-controls">
        <input
          className="rl-dex-input"
          type="search"
          value={query}
          onChange={e => setQuery(e.target.value)}
          placeholder={`Search ${DRIVER_INDEX.length} drivers & co-drivers by name, team or nation…`}
          aria-label="Search drivers"
        />
        <div className="rl-dex-chips">
          <button className={`rl-dex-chip${league === 'all' ? ' active' : ''}`} onClick={() => setLeague('all')}>All leagues</button>
          {LEAGUES.map(l => (
            <button
              key={l.id}
              className={`rl-dex-chip${league === l.id ? ' active' : ''}`}
              style={accentStyle(l.id)}
              onClick={() => setLeague(league === l.id ? 'all' : l.id)}
            >
              <span className="rl-dex-dot" />{l.short}
            </button>
          ))}
          <span className="rl-dex-sep" />
          {TIER_FILTERS.map(t => (
            <button key={t.id} className={`rl-dex-chip${tier === t.id ? ' active' : ''}`} onClick={() => setTier(t.id)}>
              {t.label}
            </button>
          ))}
          <span className="rl-dex-sep" />
          <button
            className={`rl-dex-chip${crossOnly ? ' active' : ''}`}
            style={accentStyle('championsLeague')}
            onClick={() => setCrossOnly(v => !v)}
          >
            <span className="rl-dex-dot" />Cross-league qualifiers only
          </button>
        </div>
      </div>

      <div className="rl-dex-heading">
        {showStars
          ? <>Cross-league stars <span className="rl-dex-dim">— qualified for both the Champions League and the World Cup</span></>
          : <>{results.length} result{results.length === 1 ? '' : 's'}{results.length > RESULT_LIMIT && <span className="rl-dex-dim"> — showing first {RESULT_LIMIT}</span>}</>}
      </div>

      {visible.length ? (
        <ul className="rl-dex-list">
          {visible.map(r => (
            <ResultRow
              key={r.key}
              record={r}
              open={openKey === r.key}
              onToggle={() => setOpenKey(k => (k === r.key ? null : r.key))}
              onSelectLeague={onSelectLeague}
            />
          ))}
        </ul>
      ) : (
        <div className="rl-dex-empty">
          {query.trim() ? `No drivers match “${query.trim()}” with these filters.` : 'No drivers match these filters.'}
          {' '}Try a surname, a team, or a nation like “Finland” or “fi”.
        </div>
      )}
    </div>
  );
}

export default DriverSearch;
