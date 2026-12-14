import './live.css';
import { useStatus, useCountdown, useLiveStore } from './hooks';
import { DISCIPLINES, disciplineNoun, hms, nextEventLabel, accentOf } from './format';

/**
 * Countdown to the next universe tick (status.nextRunAt) and what it brings: the next round's
 * venue for each discipline on race days, or the off-season milestone (CL Final, deadline day…).
 * Props: discipline (only that discipline's venue), compact (one line), pollMs.
 */
function NextRaceCountdown({ discipline, compact = false, pollMs = 300_000 }) {
  const { status } = useStatus({ pollMs });
  const s = useLiveStore();
  const { ms, done } = useCountdown(status?.nextRunAt);
  if (!status) return null;

  const next = nextEventLabel(status.cycleDay);
  const round = status.nextRound?.round ?? (next.kind === 'round' ? next.round : null);
  const disciplines = discipline ? [discipline] : DISCIPLINES;
  const venues = next.kind === 'round' && round
    ? disciplines.map((d) => ({ d, v: s.universe?.disciplines?.[d]?.calendar?.find((x) => x.round === round) })).filter((x) => x.v)
    : [];

  const when = status.paused ? 'paused' : status.stalled ? 'delayed' : done ? 'any moment now' : `in ${hms(ms)}`;
  const headline = next.kind === 'round' ? `Round ${round} of 16` : next.label;

  if (compact) {
    return (
      <div className="lv-countdown lv-countdown-compact" role="status">
        <span className="lv-countdown-what">{headline}</span>
        {venues.length === 1 && <span className="lv-muted"> · {venues[0].v.name}</span>}
        <span className="lv-countdown-time"> {when}</span>
      </div>
    );
  }

  return (
    <div className="lv-card lv-countdown" role="status">
      <div className="lv-countdown-head">
        <div>
          <div className="rl-leader-kicker">Next up · Season {status.season}, day {next.cycleDay} of 28</div>
          <div className="rl-leader-name">{headline}</div>
        </div>
        <div className="lv-countdown-clock" aria-label={`Next update ${when}`}>{status.paused ? 'Paused' : done ? 'Now' : hms(ms)}</div>
      </div>
      {status.stalled && <div className="rl-leader-sub">The race office is running late; results will follow shortly.</div>}
      {venues.length > 0 && (
        <ul className="lv-venue-list">
          {venues.map(({ d, v }) => (
            <li key={d} style={{ '--lv-accent': accentOf(d)[0] }}>
              <span className="lv-venue-disc">{disciplineNoun(d)}</span>
              <span className={`fi fi-${v.country}`} />
              <span className="lv-venue-name">{v.name}</span>
              <span className="lv-muted">
                {v.sprint ? 'Sprint weekend' : v.hours ? `${v.hours} hours` : v.surface ? `${v.surface} · ${v.stages} stages` : v.weather ? `${v.weather === 'wet' ? 'Wet' : 'Dry'}-weather track` : v.style ? `${v.style} layout` : v.circuit ?? ''}
              </span>
            </li>
          ))}
        </ul>
      )}
      {next.kind !== 'round' && (
        <div className="rl-leader-sub">
          {next.kind === 'deadline' ? 'Last call for the transfer market, then the season rolls over.'
            : next.kind === 'finale' ? 'Champions crowned, promotion and relegation confirmed.'
              : next.kind === 'midseason' ? 'No racing: the mid-season window opens for reserves and free agents.'
                : 'The transfer window is open alongside the cross-league events.'}
        </div>
      )}
    </div>
  );
}

export default NextRaceCountdown;
