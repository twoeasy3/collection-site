// "LIVE · Round 7/16" pill. Pass a DisciplineBundle (preferred) or just a status.
function LiveBadge({ bundle, status }) {
  const total = bundle?.roundsTotal ?? 16;
  const done = bundle?.roundsDone ?? null;
  const phase = status?.phase;
  let text;
  let kind;
  if (bundle && bundle.isLive && done != null && done < total) {
    text = `Live · Round ${done}/${total}`;
    kind = 'live';
  } else if (bundle && done === total) {
    text = `Final · ${total}/${total}`;
    kind = 'final';
  } else if (phase === 'offseason' || phase === 'finale') {
    text = 'Off-season';
    kind = 'off';
  } else if (status?.paused) {
    text = 'Paused';
    kind = 'off';
  } else if (phase) {
    text = 'Live';
    kind = 'live';
  } else {
    return null;
  }
  return (
    <span className={`lv-badge lv-badge-${kind}`}>
      {kind === 'live' && <span className="lv-badge-dot" aria-hidden="true" />}
      {text}
    </span>
  );
}

export default LiveBadge;
