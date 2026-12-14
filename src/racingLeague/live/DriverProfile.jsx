import './live.css';
import { useEffect, useMemo, useState } from 'react';
import Sparkline from './Sparkline';
import NewsCard from './NewsCard';
import { usePerson, useLiveStore } from './hooks';
import { useEntityResolver } from './NewsFeed';
import { DISCIPLINES, disciplineNoun, leagueShortOf, money, ordinal, shortDate, TRANSFER_TYPE_LABELS, accentOf } from './format';
import { carImageUrl } from '../shared/carImages';

const teamName = (t) => (t && typeof t === 'object' ? t.name : t) ?? '—';
const teamColor = (t) => (t && typeof t === 'object' ? t.colorPrimary : null) ?? 'var(--bd-2)';
const signed = (v) => (v > 0 ? `+${v.toFixed(1)}` : v.toFixed(1));

function SkillBars({ skills, primary }) {
  const rows = DISCIPLINES.filter((d) => skills?.[d] != null);
  if (!rows.length) return null;
  return (
    <div className="rl-chart lv-skill-chart">
      <div className="rl-chart-title">Skill by discipline</div>
      {rows.map((d) => {
        const v = Math.round(skills[d]);
        return (
          <div className="rl-bar-row" key={d} data-tip={`${disciplineNoun(d)}: ${v}${d === primary ? ' (primary)' : ''}`}>
            <div className="rl-bar-label">{disciplineNoun(d)}{d === primary ? ' ★' : ''}</div>
            <div className="rl-bar-track">
              <div className="rl-bar-fill" style={{ width: `${Math.max(2, v)}%` }}>
                <span className="rl-bar-value">{v}</span>
              </div>
            </div>
          </div>
        );
      })}
    </div>
  );
}

function ContractCard({ contract, season }) {
  if (!contract) {
    return (
      <div className="lv-card">
        <div className="rl-leader-kicker">Contract</div>
        <div className="rl-leader-sub">No active seat — on the free-agent market.</div>
      </div>
    );
  }
  const yearsLeft = season != null && contract.endSeason != null ? Math.max(0, contract.endSeason - season + 1) : null;
  return (
    <div className="lv-card lv-contract" style={{ '--lv-accent': teamColor(contract.team) }}>
      <div className="rl-leader-kicker">Contract</div>
      <div className="rl-leader-name">{teamName(contract.team)}</div>
      <div className="lv-kv">
        <div><span>Seat</span><strong>{contract.seat === 'race' ? 'Race seat' : contract.seat === 'codriver' ? 'Co-driver' : contract.seat === 'standin' ? 'Stand-in' : 'Reserve'}</strong></div>
        <div><span>Salary</span><strong>{money(contract.salary)} / season</strong></div>
        <div><span>Runs to</span><strong>Season {contract.endSeason}{yearsLeft != null ? ` (${yearsLeft} ${yearsLeft === 1 ? 'season' : 'seasons'} left)` : ''}</strong></div>
        <div><span>Release clause</span><strong>{contract.releaseClause ? money(contract.releaseClause) : 'None'}</strong></div>
      </div>
    </div>
  );
}

function Timeline({ transfers = [], bids = [] }) {
  const rows = [
    ...transfers.map((t) => ({ key: `x${t.id}`, day: t.dayIndex, iso: t.isoDate, kind: 'move', t })),
    ...bids.map((b) => ({ key: `b${b.id}`, day: b.dayIndex, iso: b.isoDate, kind: 'bid', b })),
  ].sort((a, b) => (b.day ?? 0) - (a.day ?? 0) || (a.key < b.key ? -1 : 1));
  if (!rows.length) return <div className="lv-empty">No transfers or bids on record.</div>;
  return (
    <ol className="lv-timeline">
      {rows.map((r) => (
        <li key={r.key} className={`lv-timeline-item lv-timeline-${r.kind}`}>
          <time className="lv-timeline-date" dateTime={r.iso}>{shortDate(r.iso)}</time>
          {r.kind === 'move' ? (
            <div>
              <strong>{TRANSFER_TYPE_LABELS[r.t.type] ?? r.t.type}</strong>
              {' '}
              {r.t.from ? teamName(r.t.from) : 'Free agency'} → {r.t.to ? teamName(r.t.to) : 'Free agency'}
              <div className="lv-timeline-sub">
                {r.t.fee ? `Fee ${money(r.t.fee)} · ` : ''}{r.t.salary ? `${money(r.t.salary)}/season` : ''}{r.t.years ? ` · ${r.t.years}y` : ''}
                {r.t.crossDiscipline && <span className="lv-x-badge">Cross-discipline</span>}
              </div>
            </div>
          ) : (
            <div>
              <strong>Bid</strong> from {teamName(r.b.team ?? r.b.teamName ?? r.b.teamId)}
              {' '}<span className={`lv-bid-status lv-bid-${r.b.status}`}>{r.b.status}</span>
              {r.b.isCounter ? ' (counter-offer)' : ''}
              <div className="lv-timeline-sub">
                {money(r.b.salary)}/season · {r.b.years}y{r.b.fee ? ` · fee ${money(r.b.fee)}` : ''}
              </div>
            </div>
          )}
        </li>
      ))}
    </ol>
  );
}

/**
 * Driver profile: header, skills, form & morale sparklines per season, contract, transfer/bid
 * history and news mentions. Props: personId, onClose?, onSelectPerson?, asDialog?.
 */
function DriverProfile({ personId, onClose, onSelectPerson, asDialog = false }) {
  const { data, loading, error, reload } = usePerson(personId);
  const s = useLiveStore();
  const resolve = useEntityResolver();
  const seasons = useMemo(() => [...(data?.seasons ?? [])].sort((a, b) => b.season - a.season || (a.leagueId < b.leagueId ? -1 : 1)), [data]);
  const [seasonKey, setSeasonKey] = useState(null);
  useEffect(() => { setSeasonKey(null); }, [personId]);
  const current = seasons.find((x) => `${x.season}:${x.leagueId}` === seasonKey) ?? seasons[0] ?? null;

  useEffect(() => {
    if (!asDialog || !onClose) return undefined;
    const onKey = (e) => { if (e.key === 'Escape') onClose(); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [asDialog, onClose]);

  let body;
  if (loading && !data) body = <div className="lv-empty">Loading profile…</div>;
  else if (error) body = <div className="lv-empty">Could not load this profile. <button type="button" className="lv-link-btn" onClick={reload}>Retry</button></div>;
  else if (!data) body = null;
  else {
    const p = data.person;
    const team = data.contract?.team ?? null;
    const accent = accentOf(p.primary)[0];
    body = (
      <>
        <header className="lv-profile-head" style={{ '--lv-accent': teamColor(team) }}>
          <div className="lv-profile-livery" aria-hidden="true">
            <span style={{ background: team?.colorPrimary ?? accent }} />
            <span style={{ background: team?.colorSecondary ?? 'var(--bd-2)' }} />
          </div>
          {team?.carImageId != null && <img className="lv-profile-car" src={carImageUrl(team.carImageId)} alt="" />}
          <div className="lv-profile-id">
            <div className="rl-leader-kicker">
              {p.role === 'codriver' ? 'Co-driver' : 'Driver'} · {disciplineNoun(p.primary)}
              {p.injured && <span className="rl-zone-tag rl-zone-tag-down">Injured</span>}
              {p.status === 'free_agent' && <span className="rl-zone-tag">Free agent</span>}
              {p.status === 'retired' && <span className="rl-zone-tag">Retired</span>}
            </div>
            <h2 className="lv-profile-name">
              <span className={`fi fi-${p.nationality}`} />{' '}
              {p.number != null && <span className="lv-profile-num">#{p.number}</span>} {p.name}
            </h2>
            <div className="rl-leader-sub">
              {teamName(team)}{p.age != null ? ` · age ${p.age}` : ''}{p.value != null ? ` · market value ${Math.round(p.value)}` : ''}
              {p.traitsPublic ? ` · ambition ${p.traitsPublic.ambition}` : ''}
            </div>
            {p.note && <div className="rl-leader-sub">{p.note}</div>}
          </div>
          {onClose && <button type="button" className="rl-detail-close" onClick={onClose} aria-label="Close profile">×</button>}
        </header>

        <div className="rl-stat-row">
          <div className="rl-stat-tile"><div className="rl-stat-value">{signed(p.form ?? 0)}</div><div className="rl-stat-label">Form</div></div>
          <div className="rl-stat-tile"><div className="rl-stat-value">{Math.round(p.morale ?? 0)}</div><div className="rl-stat-label">Morale</div></div>
          <div className="rl-stat-tile"><div className="rl-stat-value">{Math.round(p.skill ?? 0)}</div><div className="rl-stat-label">Skill</div></div>
          <div className="rl-stat-tile"><div className="rl-stat-value">{data.titles?.length ?? 0}</div><div className="rl-stat-label">Titles</div></div>
        </div>

        <div className="lv-profile-grid">
          <div>
            <div className="lv-season-head">
              <div className="rl-section-title" style={{ margin: 0 }}>Form &amp; morale</div>
              {seasons.length > 1 && (
                <select className="lv-select" value={current ? `${current.season}:${current.leagueId}` : ''} onChange={(e) => setSeasonKey(e.target.value)} aria-label="Season">
                  {seasons.map((x) => <option key={`${x.season}:${x.leagueId}`} value={`${x.season}:${x.leagueId}`}>{x.label} · {x.leagueShort ?? leagueShortOf(x.leagueId)}</option>)}
                </select>
              )}
            </div>
            {current ? (
              <div className="rl-chart lv-spark-card">
                <div className="rl-chart-title">{current.label} · {current.leagueShort ?? leagueShortOf(current.leagueId)} · {teamName(current.team)}</div>
                <Sparkline label="Form" points={current.formSeries ?? []} min={-10} max={10} baseline={0} format={(v) => signed(v)} />
                <Sparkline label="Morale" points={current.moraleSeries ?? []} min={5} max={95} baseline={55} format={(v) => String(Math.round(v))} />
                <div className="lv-kv lv-kv-row">
                  <div><span>Starts</span><strong>{current.starts}</strong></div>
                  <div><span>Wins</span><strong>{current.wins}</strong></div>
                  <div><span>Podiums</span><strong>{current.podiums}</strong></div>
                  <div><span>Points</span><strong>{current.points}</strong></div>
                  <div><span>Final</span><strong>{current.finalRank ? ordinal(current.finalRank) : '—'}</strong></div>
                </div>
              </div>
            ) : <div className="lv-empty">No seasons on record yet.</div>}
            <SkillBars skills={p.skills} primary={p.primary} />
          </div>
          <div>
            <ContractCard contract={data.contract} season={s.status?.season} />
            {data.titles?.length > 0 && (
              <div className="lv-card">
                <div className="rl-leader-kicker">Titles</div>
                {data.titles.map((t) => <div key={`${t.season}:${t.leagueId}`} className="rl-leader-sub">Season {t.season} · {leagueShortOf(t.leagueId)}</div>)}
              </div>
            )}
            <div className="rl-section-title">Transfer &amp; bid history</div>
            <Timeline transfers={data.transfers} bids={data.bids} />
          </div>
        </div>

        <div className="rl-section-title">In the news</div>
        {data.news?.length ? (
          <div className="lv-news-list">
            {data.news.slice(0, 20).map((n) => <NewsCard key={n.id} item={n} resolve={resolve} onEntity={onSelectPerson} compact />)}
          </div>
        ) : <div className="lv-empty">No recent coverage.</div>}
      </>
    );
  }

  if (!asDialog) return <section className="lv-profile">{body}</section>;
  return (
    <div className="lv-dialog-backdrop" onClick={onClose} role="presentation">
      <section className="lv-profile lv-dialog" role="dialog" aria-modal="true" aria-label="Driver profile" onClick={(e) => e.stopPropagation()}>
        {body}
      </section>
    </div>
  );
}

export default DriverProfile;
