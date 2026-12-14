// Offline mock transport for LivePreview.jsx ONLY (never used by production pages).
// Given a UniversePayload (e.g. tests/sim/fixtures/universe.sample.json) it answers the other
// /api/sim routes with SAMPLE data derived from it, so the news / profile / transfer UI can be
// eyeballed without a Worker. Every generated headline says "[sample]".
import { universeIndex } from './format';
import { mulberry32 } from '../../sim/rng.js';

const isoOf = (universe, dayIndex) => {
  const st = universe.status;
  const base = Date.parse(`${st?.nextRound?.isoDate ?? '2026-12-15'}T00:00:00Z`) - ((st?.nextRound?.dayIndex ?? 1) - 1) * 86400000;
  return new Date(base + (dayIndex - 1) * 86400000).toISOString().slice(0, 10);
};

const OUTLETS = [
  { id: 'apex-wire', name: 'The Apex Wire' }, { id: 'pit-lane-gazette', name: 'Pit Lane Gazette' },
  { id: 'door-to-door', name: 'Door to Door' }, { id: 'tyre-smoke', name: 'Tyre Smoke Daily' },
  { id: 'paddock-whispers', name: 'Paddock Whispers' }, { id: 'transfer-desk', name: 'The Transfer Desk' },
];

function winnersOf(d, c) {
  if (d === 'gp') return { person: c.raceOrder?.[0] };
  if (d === 'touring') return { person: c.race1?.order?.[0] };
  if (d === 'drift') return { person: c.finalOrder?.[0] };
  if (d === 'endurance') return { team: c.overallWinner, person: c.crews?.[c.overallWinner]?.[0] };
  return { team: c.overallOrder?.[0], person: c.lineups?.[c.overallOrder?.[0]]?.driver };
}

export function buildPreviewMocks(universe) {
  const ix = universeIndex(universe);
  const rng = mulberry32(7);
  const news = [];
  let seq = 0;
  for (const [d, bundle] of Object.entries(universe.disciplines ?? {})) {
    for (const tb of Object.values(bundle.tiers ?? {})) {
      for (const c of tb.rounds ?? []) {
        const venue = bundle.calendar.find((v) => v.round === c.round);
        const w = winnersOf(d, c);
        const p = ix.people[w.person];
        if (!p) continue;
        const team = ix.teams[p.teamId];
        seq += 1;
        news.push({
          id: `n${String(venue.dayIndex).padStart(6, '0')}-${String(seq).padStart(3, '0')}`,
          dayIndex: venue.dayIndex, isoDate: isoOf(universe, venue.dayIndex), discipline: d, leagueId: tb.leagueId, tier: tb.tier,
          eventType: tb.tier >= 3 ? 'tier_roundup' : 'race_win', tone: tb.tier === 1 ? 'hype' : 'neutral',
          outlet: OUTLETS[seq % 4], importance: 80 - tb.tier * 15,
          headline: `[sample] ${p.name.split(' ').slice(-1)[0]} wins at ${venue.name}`,
          body: `${p.name} (${team?.name ?? 'privateer'}) won round ${c.round} of the ${tb.leagueName} at ${venue.name}.\n\nThis is generated preview text, not the news engine.`,
          entities: [p.id, ...(team ? [team.id] : [])],
        });
      }
    }
  }
  news.sort((a, b) => b.dayIndex - a.dayIndex || b.importance - a.importance || (a.id < b.id ? -1 : 1));

  const people = Object.values(ix.people);
  const lite = (p) => p && { id: p.id, name: p.name, nationality: p.nationality, primary: p.primary };
  const teamLite = (t) => t && { id: t.id, name: t.name, short: t.short, colorPrimary: t.colorPrimary, colorSecondary: t.colorSecondary, carImageId: t.carImageId };
  const transfers = people.filter((p) => p.seat === 'reserve').slice(0, 24).map((p, i) => {
    const to = ix.teams[p.teamId];
    const from = i % 3 === 0 ? null : Object.values(ix.teams)[(i * 7) % Object.keys(ix.teams).length];
    return {
      id: `x${String(i + 1).padStart(6, '0')}`, dayIndex: 0, isoDate: isoOf(universe, 0), type: from ? 'signing' : 'rookie',
      person: lite(p), from: teamLite(from), to: teamLite(to), fee: from ? Math.round(rng() * 900) : 0,
      salary: Math.round(10 * (1 + rng() * 30)) / 10, years: 1 + (i % 3), crossDiscipline: Boolean(from && from.discipline !== to?.discipline), sagaId: null,
    };
  });

  const profile = (id) => {
    const p = ix.people[id];
    if (!p) throw new Error(`unknown person ${id}`);
    const team = ix.teams[p.teamId];
    const done = universe.disciplines[p.discipline]?.roundsDone ?? 0;
    const series = (base, sd, lo, hi) => Array.from({ length: done }, (_, i) => [i + 1, Math.max(lo, Math.min(hi, Math.round((base + (rng() - 0.5) * sd) * 10) / 10))]);
    const skills = { [p.primary]: p.skill };
    for (const d of Object.keys(universe.disciplines)) if (d !== p.primary) skills[d] = Math.max(20, Math.round(p.skill - 8 - rng() * 20));
    return {
      person: { ...p, skills, starts: { [p.primary]: done }, birthYear: 2032 - (p.age ?? 25), traitsPublic: { ambition: 'mid', loyalty: 'high' } },
      contract: team ? { team: teamLite(team), seat: p.seat ?? 'race', salary: 12.5, endSeason: (universe.status?.season ?? 1) + 1, releaseClause: 37.5 } : null,
      seasons: [
        { season: universe.status?.season ?? 1, label: universe.disciplines[p.discipline]?.seasonLabel, leagueId: p.leagueId, leagueShort: p.leagueId, team: teamLite(team), starts: done, wins: 0, podiums: 1, points: 30, finalRank: null, formSeries: series(p.form ?? 0, 6, -10, 10), moraleSeries: series(p.morale ?? 55, 14, 5, 95) },
        { season: (universe.status?.season ?? 1) - 1, label: '[sample] previous season', leagueId: p.leagueId, leagueShort: p.leagueId, team: teamLite(team), starts: 16, wins: 2, podiums: 5, points: 180, finalRank: 4, formSeries: Array.from({ length: 16 }, (_, i) => [i + 1, Math.round(Math.sin(i / 3) * 40) / 10]), moraleSeries: Array.from({ length: 16 }, (_, i) => [i + 1, 50 + Math.round(Math.cos(i / 4) * 20)]) },
      ],
      transfers: transfers.filter((t) => t.person.id === id).concat(team ? [{ id: 'x-sample', dayIndex: 0, isoDate: isoOf(universe, 0), type: 'renewal', person: lite(p), from: teamLite(team), to: teamLite(team), fee: 0, salary: 12.5, years: 2, crossDiscipline: false, sagaId: null }] : []),
      bids: team ? [{ id: 'b-sample', dayIndex: -3, isoDate: isoOf(universe, -3), team: teamLite(Object.values(ix.teams)[3]), seat: 'race', salary: 15, years: 2, fee: 37.5, status: 'rejected', isCounter: false, sagaId: 's00001' }] : [],
      news: news.filter((n) => n.entities.includes(id)),
      titles: [],
    };
  };

  const saga = people.find((p) => p.tier === 1 && p.seat === 'race');
  const market = {
    open: true, day: universe.status?.dayIndex ?? 0,
    sagas: saga ? [{
      sagaId: 's00001', person: lite(saga), status: 'open',
      bidders: Object.values(ix.teams).slice(0, 2).map(teamLite),
      history: [{ id: 'b000001', dayIndex: 1, isoDate: isoOf(universe, 1), team: teamLite(Object.values(ix.teams)[0]), salary: 20, years: 2, fee: 60, status: 'rejected' }],
    }] : [],
    rumours: news.slice(0, 2).map((n) => ({ ...n, id: `${n.id}-r`, eventType: 'rumour_linked', tone: 'speculative', outlet: OUTLETS[4], headline: `[sample] Rumour: ${n.headline.replace('[sample] ', '')}?` })),
  };

  return async function transport(path) {
    const [route, qs = ''] = path.split('?');
    const q = Object.fromEntries(new URLSearchParams(qs));
    if (route === '/universe') return universe;
    if (route === '/status') return universe.status;
    if (route === '/market') return market;
    if (route.startsWith('/person/')) return profile(decodeURIComponent(route.slice(8)));
    if (route === '/transfers') return { items: transfers.filter((t) => !q.discipline || ix.teams[t.to?.id]?.discipline === q.discipline) };
    if (route === '/news') {
      let items = news.filter((n) => (!q.discipline || n.discipline === q.discipline) && (!q.league || n.leagueId === q.league) && (!q.entity || n.entities.includes(q.entity)));
      if (q.before) items = items.slice(items.findIndex((n) => n.id === q.before) + 1);
      const limit = Number(q.limit ?? 30);
      return { items: items.slice(0, limit), next: items.length > limit ? items[limit - 1].id : null };
    }
    throw new Error(`preview mock: no route for ${path}`);
  };
}
