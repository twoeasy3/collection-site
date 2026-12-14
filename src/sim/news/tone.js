// Event taxonomy, tone rules and quote sentiments for the news engine (DESIGN.md §4.2, §4.4).
// Pure ES module: no Worker, DOM or Node APIs.

export const TONES = Object.freeze(['neutral', 'hype', 'dramatic', 'critical', 'wry', 'somber', 'speculative']);
export const SENTIMENTS = Object.freeze(['elated', 'satisfied', 'frustrated', 'defiant', 'gutted', 'diplomatic', 'ominous']);
export const SPEAKERS = Object.freeze(['driver', 'principal', 'rival', 'steward']);

/** The 81 event types: type → [family, frequency]. Mirrors `events` in templates/_schema.json (a test keeps them equal). */
export const EVENT_TAXONOMY = Object.freeze({
  // race/
  race_win: ['race', 'H'], dominant_win: ['race', 'H'], close_win: ['race', 'H'], maiden_win: ['race', 'M'],
  home_win: ['race', 'M'], comeback_win: ['race', 'M'], podium_surprise: ['race', 'H'], win_streak: ['race', 'M'],
  back_to_back: ['race', 'M'], pole_position: ['race', 'H'], team_one_two: ['race', 'M'], first_points: ['race', 'M'],
  tier_roundup: ['race', 'H'],
  // discipline/
  gp_sprint_win: ['discipline', 'M'], gp_sprint_double: ['discipline', 'L'], endurance_class_win: ['discipline', 'H'],
  endurance_24h_win: ['discipline', 'L'], endurance_crew_hero: ['discipline', 'M'], rally_power_stage: ['discipline', 'H'],
  rally_stage_domination: ['discipline', 'M'], rally_puncture: ['discipline', 'M'], touring_reverse_grid_win: ['discipline', 'H'],
  touring_ballast_leader_win: ['discipline', 'M'], touring_double: ['discipline', 'M'], drift_omt: ['discipline', 'H'],
  drift_upset_battle: ['discipline', 'H'], drift_perfect_run: ['discipline', 'M'], drift_qualifying_top: ['discipline', 'H'],
  // misfortune/
  dnf_mechanical: ['misfortune', 'H'], dnf_crash: ['misfortune', 'H'], injury: ['misfortune', 'M'], illness: ['misfortune', 'M'],
  return_from_injury: ['misfortune', 'M'], standin_debut: ['misfortune', 'M'], reserve_debut: ['misfortune', 'M'],
  form_slump: ['misfortune', 'M'], form_surge: ['misfortune', 'M'], morale_crisis: ['misfortune', 'M'],
  // arc/
  leader_change: ['arc', 'H'], title_clinch: ['arc', 'L'], title_decider_preview: ['arc', 'L'], title_won_final_round: ['arc', 'L'],
  promotion_clinched: ['arc', 'M'], relegation_confirmed: ['arc', 'M'], relegation_battle: ['arc', 'M'],
  midseason_report: ['arc', 'M'], season_preview: ['arc', 'M'], season_recap: ['arc', 'M'], record_broken: ['arc', 'L'],
  milestone: ['arc', 'M'], rivalry_flashpoint: ['arc', 'M'],
  // transfer/
  signing: ['transfer', 'H'], signing_cross_discipline: ['transfer', 'M'], renewal: ['transfer', 'H'], release: ['transfer', 'M'],
  sacking: ['transfer', 'M'], demotion_to_reserve: ['transfer', 'M'], promotion_to_race: ['transfer', 'M'],
  rookie_signing: ['transfer', 'H'], retirement: ['transfer', 'M'], buyout: ['transfer', 'M'], window_open: ['transfer', 'L'],
  window_close: ['transfer', 'L'], deadline_day: ['transfer', 'L'], unsigned_veteran: ['transfer', 'M'],
  // rumour/
  rumour_linked: ['rumour', 'H'], bid_made: ['rumour', 'H'], bid_rejected: ['rumour', 'H'], counter_offer: ['rumour', 'M'],
  saga_update: ['rumour', 'H'], saga_end_moves: ['rumour', 'M'], saga_end_stays: ['rumour', 'M'], contract_rebel: ['rumour', 'M'],
  // cross/
  cl_qualifiers: ['cross', 'L'], cl_duel: ['cross', 'M'], cl_upset: ['cross', 'M'], cl_champion: ['cross', 'L'],
  wc_squads: ['cross', 'L'], wc_round: ['cross', 'M'], wc_nation_champion: ['cross', 'L'], wc_golden_driver: ['cross', 'L'],
});

export const MARKET_FAMILIES = Object.freeze(['transfer', 'rumour']);

/** Event type → family ('misc' for unknown types). */
export function familyOf(type) {
  const row = EVENT_TAXONOMY[type];
  return row ? row[0] : 'misc';
}

const HYPE_TYPES = new Set(['dominant_win', 'record_broken', 'win_streak', 'back_to_back', 'gp_sprint_double',
  'rally_stage_domination', 'touring_double', 'drift_perfect_run', 'endurance_24h_win', 'title_clinch', 'form_surge']);
const DRAMATIC_TYPES = new Set(['title_won_final_round', 'title_decider_preview', 'podium_surprise', 'cl_upset',
  'drift_upset_battle', 'drift_omt', 'comeback_win', 'close_win', 'rivalry_flashpoint', 'deadline_day']);
const CRITICAL_TYPES = new Set(['sacking', 'demotion_to_reserve', 'relegation_confirmed', 'morale_crisis', 'form_slump']);
const SOMBER_TYPES = new Set(['injury', 'illness']);
const SPECULATIVE_TYPES = new Set(['rumour_linked', 'bid_made', 'bid_rejected', 'counter_offer', 'saga_update', 'contract_rebel']);

/**
 * Base tone for an event (§4.2). The outlet may later switch it to its own voice (outlets.js / engine.js).
 * Order: somber > critical > dramatic > hype > speculative > neutral.
 */
export function toneFor(event) {
  const type = event.type;
  const d = event.data || {};
  if (SOMBER_TYPES.has(type)) return 'somber';
  if (CRITICAL_TYPES.has(type)) return 'critical';
  if (type === 'dnf_crash' && d.atFault !== false) return 'critical';
  if (DRAMATIC_TYPES.has(type)) return 'dramatic';
  if (d.upset === true || d.omt === true || d.margin === 'photo') return 'dramatic';
  if (d.isFinalRound === true && familyOf(type) !== 'transfer' && familyOf(type) !== 'rumour') return 'dramatic';
  if (HYPE_TYPES.has(type) || d.margin === 'dominant' || d.record === true) return 'hype';
  if (SPECULATIVE_TYPES.has(type)) return 'speculative';
  return 'neutral';
}

const WIN_LIKE = new Set(['race_win', 'dominant_win', 'close_win', 'maiden_win', 'home_win', 'comeback_win', 'win_streak',
  'back_to_back', 'team_one_two', 'gp_sprint_win', 'gp_sprint_double', 'endurance_class_win', 'endurance_24h_win',
  'rally_power_stage', 'rally_stage_domination', 'touring_reverse_grid_win', 'touring_ballast_leader_win', 'touring_double',
  'drift_upset_battle', 'drift_perfect_run', 'drift_qualifying_top', 'drift_omt', 'title_clinch', 'title_won_final_round',
  'promotion_clinched', 'cl_champion', 'wc_nation_champion', 'wc_golden_driver', 'cl_upset', 'record_broken', 'milestone',
  'podium_surprise', 'pole_position', 'first_points', 'form_surge', 'return_from_injury', 'endurance_crew_hero']);
const BAD_LUCK = new Set(['dnf_mechanical', 'dnf_crash', 'injury', 'illness', 'rally_puncture', 'form_slump', 'morale_crisis',
  'relegation_confirmed', 'relegation_battle']);

/**
 * Sentiments a speaker may use for an event, most fitting first.
 * @param {{type:string}} event @param {'driver'|'principal'|'rival'|'steward'} speaker
 */
export function sentimentsFor(event, speaker) {
  const type = event.type;
  const fam = familyOf(type);
  if (speaker === 'steward') return ['diplomatic', 'ominous'];
  if (type === 'sacking' || type === 'demotion_to_reserve') return speaker === 'principal' ? ['diplomatic', 'ominous'] : ['defiant', 'gutted', 'frustrated'];
  if (type === 'retirement') return ['satisfied', 'diplomatic', 'elated'];
  if (WIN_LIKE.has(type)) {
    if (speaker === 'rival') return ['frustrated', 'diplomatic', 'defiant', 'ominous'];
    return ['elated', 'satisfied'];
  }
  if (BAD_LUCK.has(type)) {
    if (speaker === 'rival') return ['diplomatic', 'ominous'];
    if (speaker === 'principal') return ['frustrated', 'diplomatic', 'defiant'];
    return ['gutted', 'frustrated', 'defiant'];
  }
  if (fam === 'rumour') return speaker === 'principal' ? ['diplomatic', 'ominous'] : ['diplomatic', 'defiant', 'ominous'];
  if (fam === 'transfer') return speaker === 'rival' ? ['diplomatic', 'ominous'] : ['satisfied', 'elated', 'diplomatic'];
  if (type === 'leader_change') return speaker === 'rival' ? ['defiant', 'ominous', 'frustrated'] : ['satisfied', 'elated', 'ominous'];
  return ['diplomatic', 'satisfied'];
}

/** Candidate speakers for an event's quote, given the flat slot map. */
export function speakersFor(event, slots) {
  const out = [];
  if (slots['driver.name']) out.push('driver');
  if (slots['team.principal']) out.push('principal');
  if (slots['rival.name'] && familyOf(event.type) !== 'transfer') out.push('rival');
  if (event.type === 'dnf_crash' || event.type === 'rivalry_flashpoint' || event.type === 'drift_omt') out.push('steward');
  return out;
}
