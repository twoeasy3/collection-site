import './live.css';
import { useMemo, useState } from 'react';
import { useTransfers, useMarket, useDisciplineContext, useLiveStore } from './hooks';
import { useEntityResolver } from './NewsFeed';
import NewsCard from './NewsCard';
import { DISCIPLINES, disciplineNoun, money, shortDate, TRANSFER_TYPE_LABELS, isMarketDay } from './format';

const TYPE_GROUPS = {
  all: null,
  signings: ['signing', 'rookie', 'buyout', 'standin'],
  renewals: ['renewal'],
  exits: ['release', 'sacking', 'retirement'],
  seats: ['promotion_to_race', 'demotion_to_reserve'],
};
const GROUP_LABELS = { all: 'All moves', signings: 'Signings', renewals: 'Renewals', exits: 'Exits', seats: 'Seat changes' };

const teamCell = (t) => (t ? (
  <span className="lv-team-cell">
    <span className="lv-team-dot" style={{ background: t.colorPrimary ?? 'var(--bd-2)' }} />
    {t.short ?? t.name}
  </span>
) : <span className="lv-muted">—</span>);

function SagaPanel({ market, onSelectPerson }) {
  const resolve = useEntityResolver();
  const sagas = market?.sagas ?? [];
  return (
    <div>
      <div className="rl-section-title">Open sagas</div>
      {!sagas.length && <div className="lv-empty">No open transfer sagas today.</div>}
      <div className="lv-saga-grid">
        {sagas.map((sg) => (
          <div key={sg.sagaId} className="lv-card lv-saga">
            <div className="rl-leader-kicker">Saga · {sg.status}</div>
            <button type="button" className="lv-entity-link lv-saga-name" onClick={() => onSelectPerson?.(sg.person?.id)}>
              {sg.person?.nationality && <span className={`fi fi-${sg.person.nationality}`} />} {sg.person?.name ?? 'Unknown'}
            </button>
            <div className="rl-leader-sub">Bidders: {(sg.bidders ?? []).map((b) => b.short ?? b.name ?? b).join(', ') || '—'}</div>
            <ol className="lv-timeline lv-timeline-tight">
              {(sg.history ?? []).map((b) => (
                <li key={b.id} className="lv-timeline-item">
                  <time className="lv-timeline-date" dateTime={b.isoDate}>{shortDate(b.isoDate)}</time>
                  <div>
                    {b.team?.short ?? b.team?.name ?? b.teamId}: {money(b.salary)} × {b.years}y{b.fee ? ` + ${money(b.fee)} fee` : ''}
                    {' '}<span className={`lv-bid-status lv-bid-${b.status}`}>{b.status}</span>
                  </div>
                </li>
              ))}
            </ol>
          </div>
        ))}
      </div>
      {market?.rumours?.length > 0 && (
        <>
          <div className="rl-section-title">Paddock whispers</div>
          <div className="lv-news-list">
            {market.rumours.slice(0, 6).map((n) => <NewsCard key={n.id} item={n} resolve={resolve} onEntity={onSelectPerson} compact />)}
          </div>
        </>
      )}
    </div>
  );
}

/**
 * Completed moves + (during the window) open sagas. Props: discipline (else DisciplineContext,
 * else a chip row), onSelectPerson.
 */
function TransfersTab({ discipline: fixedProp, onSelectPerson: selProp }) {
  const ctx = useDisciplineContext();
  const fixed = fixedProp ?? ctx?.discipline ?? null;
  const onSelectPerson = selProp ?? ctx?.onSelectPerson ?? null;
  const s = useLiveStore();
  const [disc, setDisc] = useState(fixed);
  const [group, setGroup] = useState('all');
  const [crossOnly, setCrossOnly] = useState(false);
  const discipline = fixed ?? disc;

  const filter = useMemo(() => ({ discipline: discipline || undefined, limit: 100 }), [discipline]);
  const { data, loading, error, reload } = useTransfers(filter);
  const windowOpen = isMarketDay(s.status?.cycleDay) || s.status?.cycleDay === 9;
  const market = useMarket({ enabled: true });

  const types = TYPE_GROUPS[group];
  const rows = (data?.items ?? []).filter((t) => (!types || types.includes(t.type)) && (!crossOnly || t.crossDiscipline));

  return (
    <div>
      <p className="rl-lede">
        Every contract move in the universe: the off-season window runs from the finale to deadline day, with a
        mid-season window for reserves and free agents. Cross-discipline moves are flagged.
      </p>
      <div className="lv-filter-row">
        {!fixed && (
          <div className="lv-chip-group" role="group" aria-label="Discipline">
            <button type="button" className={`lv-chip${!disc ? ' active' : ''}`} onClick={() => setDisc(null)}>All</button>
            {DISCIPLINES.map((d) => (
              <button type="button" key={d} className={`lv-chip${disc === d ? ' active' : ''}`} onClick={() => setDisc(d)}>{disciplineNoun(d)}</button>
            ))}
          </div>
        )}
        <div className="lv-chip-group" role="group" aria-label="Move type">
          {Object.keys(TYPE_GROUPS).map((g) => (
            <button type="button" key={g} className={`lv-chip${group === g ? ' active' : ''}`} onClick={() => setGroup(g)}>{GROUP_LABELS[g]}</button>
          ))}
        </div>
        <label className="lv-check"><input type="checkbox" checked={crossOnly} onChange={(e) => setCrossOnly(e.target.checked)} /> Cross-discipline only</label>
      </div>

      {(windowOpen || market.data?.open) && <SagaPanel market={market.data} onSelectPerson={onSelectPerson} />}

      <div className="rl-section-title">Completed moves</div>
      {error && <div className="lv-empty">Transfer records are unavailable. <button type="button" className="lv-link-btn" onClick={reload}>Retry</button></div>}
      {loading && !data && <div className="lv-empty">Loading moves…</div>}
      {!loading && !error && !rows.length && <div className="lv-empty">No moves match these filters.</div>}
      {rows.length > 0 && (
        <div className="lv-table-wrap">
          <table className="rl-standings-table lv-transfer-table">
            <thead>
              <tr>
                <th>Date</th><th>Move</th><th>Person</th><th>From</th><th>To</th>
                <th className="rl-num">Fee</th><th className="rl-num">Salary</th><th className="rl-num">Years</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((t) => (
                <tr key={t.id}>
                  <td>{shortDate(t.isoDate)}</td>
                  <td>
                    {TRANSFER_TYPE_LABELS[t.type] ?? t.type}
                    {t.crossDiscipline && <span className="lv-x-badge" title="Moved between disciplines">Cross</span>}
                  </td>
                  <td>
                    {t.person?.nationality && <span className={`fi fi-${t.person.nationality}`} style={{ marginRight: 6 }} />}
                    {onSelectPerson
                      ? <button type="button" className="lv-entity-link" onClick={() => onSelectPerson(t.person?.id)}>{t.person?.name}</button>
                      : t.person?.name}
                  </td>
                  <td>{teamCell(t.from)}</td>
                  <td>{teamCell(t.to)}</td>
                  <td className="rl-num">{t.fee ? money(t.fee) : '—'}</td>
                  <td className="rl-num">{t.salary ? money(t.salary) : '—'}</td>
                  <td className="rl-num">{t.years || '—'}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}

export default TransfersTab;
