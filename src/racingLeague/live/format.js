// Small pure formatting / lookup helpers shared by the live components.
import { DISCIPLINE_META, DISCIPLINES, CYCLE, LEAGUE_BY_ID } from '../../sim/config/universe.js';

export { DISCIPLINES, DISCIPLINE_META };

export const disciplineNoun = (d) => DISCIPLINE_META[d]?.noun ?? d;
export const leagueShortOf = (leagueId) => LEAGUE_BY_ID[leagueId]?.short ?? leagueId ?? '';
export const leagueNameOf = (leagueId) => LEAGUE_BY_ID[leagueId]?.name ?? leagueId ?? '';
export const accentOf = (d) => DISCIPLINE_META[d]?.accent ?? ['#6b7280', '#9ca3af'];

const ORD = ['th', 'st', 'nd', 'rd'];
export function ordinal(n) {
  if (n == null) return '—';
  const v = n % 100;
  return `${n}${ORD[(v - 20) % 10] || ORD[v] || ORD[0]}`;
}

/** k Cr → '3.4m Cr' / '850k Cr' */
export function money(k) {
  if (k == null || Number.isNaN(k)) return '—';
  if (k === 0) return '—';
  if (Math.abs(k) >= 1000) return `${(k / 1000).toFixed(k >= 10000 ? 0 : 1)}m Cr`;
  return `${Math.round(k * 10) / 10}k Cr`;
}

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
/** '2026-12-15' → 'Dec 15' */
export function shortDate(iso) {
  if (!iso) return '';
  const [y, m, d] = iso.slice(0, 10).split('-').map(Number);
  if (!y || !m || !d) return iso;
  return `${MONTHS[m - 1]} ${d}`;
}

/** milliseconds → '2d 04:05:09' / '04:05:09' */
export function hms(ms) {
  if (ms == null) return '—';
  const s = Math.max(0, Math.floor(ms / 1000));
  const d = Math.floor(s / 86400);
  const h = Math.floor((s % 86400) / 3600);
  const m = Math.floor((s % 3600) / 60);
  const sec = s % 60;
  const pad = (x) => String(x).padStart(2, '0');
  return `${d ? `${d}d ` : ''}${pad(h)}:${pad(m)}:${pad(sec)}`;
}

/** What the NEXT processed cycle day brings (status.cycleDay is the last processed day). */
export function nextEventLabel(cycleDay) {
  const next = cycleDay == null ? 1 : (cycleDay % CYCLE.length) + 1;
  const r = CYCLE.roundDays.indexOf(next);
  if (r !== -1) return { kind: 'round', round: r + 1, label: `Round ${r + 1}`, cycleDay: next };
  if (next === CYCLE.midseasonDay) return { kind: 'midseason', label: 'Mid-season window', cycleDay: next };
  if (next === CYCLE.finaleDay) return { kind: 'finale', label: 'Season finale', cycleDay: next };
  const cl = CYCLE.championsLeagueDays.indexOf(next);
  if (cl !== -1) return { kind: 'cl', label: `Champions League ${['quarter-finals', 'semi-finals', 'Final'][cl]}`, cycleDay: next };
  const wc = CYCLE.worldCupDays.indexOf(next);
  if (wc !== -1) {
    const label = wc < DISCIPLINES.length ? `World Cup ${disciplineNoun(DISCIPLINES[wc])} Trial` : 'World Cup Grand Final';
    return { kind: 'wc', label, cycleDay: next };
  }
  if (next === CYCLE.deadlineDay) return { kind: 'deadline', label: 'Deadline day', cycleDay: next };
  return { kind: 'day', label: `Day ${next}`, cycleDay: next };
}

export const isMarketDay = (cycleDay) => CYCLE.marketDays.includes(cycleDay) || cycleDay === CYCLE.deadlineDay;

/**
 * Universe-wide person / team index from a UniversePayload:
 * { people: {id: {...PersonDTO, discipline, tier, leagueId}}, teams: {id: {...TeamDTO, discipline, tier, leagueId}} }
 */
export function universeIndex(universe) {
  const people = {}; const teams = {};
  for (const [d, bundle] of Object.entries(universe?.disciplines ?? {})) {
    for (const tb of Object.values(bundle?.tiers ?? {})) {
      for (const t of tb.teams ?? []) teams[t.id] ??= { ...t, discipline: d, tier: tb.tier, leagueId: tb.leagueId };
      for (const list of [tb.drivers, tb.reserves, tb.codrivers]) {
        for (const p of list ?? []) people[p.id] ??= { ...p, discipline: d, tier: tb.tier, leagueId: tb.leagueId };
      }
    }
  }
  return { people, teams };
}

/** Event-type → news family (§4.2), for client-side family filtering. */
export const NEWS_FAMILIES = {
  race: ['race_win', 'dominant_win', 'close_win', 'maiden_win', 'home_win', 'comeback_win', 'podium_surprise', 'win_streak', 'back_to_back', 'pole_position', 'team_one_two', 'first_points', 'tier_roundup'],
  discipline: ['gp_sprint_win', 'gp_sprint_double', 'endurance_class_win', 'endurance_24h_win', 'endurance_crew_hero', 'rally_power_stage', 'rally_stage_domination', 'rally_puncture', 'touring_reverse_grid_win', 'touring_ballast_leader_win', 'touring_double', 'drift_omt', 'drift_upset_battle', 'drift_perfect_run', 'drift_qualifying_top'],
  misfortune: ['dnf_mechanical', 'dnf_crash', 'injury', 'illness', 'return_from_injury', 'standin_debut', 'reserve_debut', 'form_slump', 'form_surge', 'morale_crisis'],
  arc: ['leader_change', 'title_clinch', 'title_decider_preview', 'title_won_final_round', 'promotion_clinched', 'relegation_confirmed', 'relegation_battle', 'midseason_report', 'season_preview', 'season_recap', 'record_broken', 'milestone', 'rivalry_flashpoint'],
  transfer: ['signing', 'signing_cross_discipline', 'renewal', 'release', 'sacking', 'demotion_to_reserve', 'promotion_to_race', 'rookie_signing', 'retirement', 'buyout', 'window_open', 'window_close', 'deadline_day', 'unsigned_veteran'],
  rumour: ['rumour_linked', 'bid_made', 'bid_rejected', 'counter_offer', 'saga_update', 'saga_end_moves', 'saga_end_stays', 'contract_rebel'],
  cross: ['cl_qualifiers', 'cl_duel', 'cl_upset', 'cl_champion', 'wc_squads', 'wc_round', 'wc_nation_champion', 'wc_golden_driver'],
};
export const FAMILY_LABELS = { race: 'Race reports', discipline: 'Format specials', misfortune: 'Misfortune', arc: 'Title race', transfer: 'Transfers', rumour: 'Rumours', cross: 'Cross-league' };
const FAMILY_OF = Object.fromEntries(Object.entries(NEWS_FAMILIES).flatMap(([f, types]) => types.map((t) => [t, f])));
export const familyOf = (eventType) => FAMILY_OF[eventType] ?? 'other';

export const TRANSFER_TYPE_LABELS = {
  signing: 'Signing', renewal: 'Renewal', release: 'Release', sacking: 'Sacked', buyout: 'Buy-out', retirement: 'Retirement',
  rookie: 'Rookie', standin: 'Stand-in', promotion_to_race: 'Promoted to race seat', demotion_to_reserve: 'Demoted to reserve',
};
