// Fictional news outlets and outlet selection (DESIGN.md §4.4). Data owned by T11.
// Pure ES module: no Worker, DOM or Node APIs.

import { weightedPick } from '../rng.js';
import { familyOf } from './tone.js';

/**
 * focus: an outlet matches an event when ANY listed criterion matches.
 *   all: true | families | types | disciplines | tiers | tier1Families (family AND tier 1) | flags (event.data[flag] === true)
 * alsoVoices: extra tones treated as a voice match for weighting (Paddock Whispers is wry/speculative).
 */
export const OUTLETS = Object.freeze([
  { id: 'apex-wire', name: 'The Apex Wire', voice: 'neutral', focus: { all: true } },
  { id: 'taf-bulletin', name: 'TAF Official Bulletin', voice: 'neutral',
    focus: { types: ['window_open', 'window_close', 'deadline_day', 'promotion_clinched', 'relegation_confirmed', 'season_preview'], families: ['cross'] } },
  { id: 'pit-lane-gazette', name: 'Pit Lane Gazette', voice: 'hype', focus: { disciplines: ['gp'] } },
  { id: 'night-stint', name: 'Night Stint Journal', voice: 'neutral', focus: { disciplines: ['endurance'] } },
  { id: 'pace-notes', name: 'Pace Notes Weekly', voice: 'dramatic', focus: { disciplines: ['rally'] } },
  { id: 'door-to-door', name: 'Door to Door', voice: 'hype', focus: { disciplines: ['touring'] } },
  { id: 'tyre-smoke', name: 'Tyre Smoke Daily', voice: 'hype', focus: { disciplines: ['drift'] } },
  { id: 'paddock-whispers', name: 'Paddock Whispers', voice: 'wry', alsoVoices: ['speculative'], focus: { families: ['rumour', 'transfer'] } },
  { id: 'transfer-desk', name: 'The Transfer Desk', voice: 'neutral', focus: { families: ['transfer'] } },
  { id: 'red-flag-review', name: 'Red Flag Review', voice: 'critical', focus: { families: ['misfortune'], types: ['sacking'] } },
  { id: 'chequered-times', name: 'The Chequered Times', voice: 'dramatic', focus: { tier1Families: ['arc'] } },
  { id: 'grassroots-grid', name: 'Grassroots Grid', voice: 'neutral', focus: { tiers: [3, 4] } },
  { id: 'academy-report', name: 'The Academy Report', voice: 'hype', focus: { tiers: [4], types: ['rookie_signing'] } },
  { id: 'crosswind', name: 'Crosswind', voice: 'wry', focus: { types: ['signing_cross_discipline'], families: ['cross'], flags: ['crossDiscipline'] } },
]);

export const OUTLET_BY_ID = Object.freeze(Object.fromEntries(OUTLETS.map((o) => [o.id, o])));

/** Does the outlet's focus cover this event? 'all' outlets return 'general'. */
export function focusMatch(outlet, event) {
  const f = outlet.focus;
  if (f.all) return 'general';
  const fam = familyOf(event.type);
  const data = event.data || {};
  if (f.types && f.types.includes(event.type)) return 'specific';
  if (f.families && f.families.includes(fam)) return 'specific';
  if (f.disciplines && event.discipline && f.disciplines.includes(event.discipline)) return 'specific';
  if (f.tiers && event.tier != null && f.tiers.includes(event.tier)) return 'specific';
  if (f.tier1Families && event.tier === 1 && f.tier1Families.includes(fam)) return 'specific';
  if (f.flags && f.flags.some((k) => data[k] === true)) return 'specific';
  return null;
}

/** Selection weight per §4.4: specific focus ×4 (general 'all' outlet ×2, no match 0), voice = tone ×2. */
export function outletWeight(outlet, event, tone) {
  const m = focusMatch(outlet, event);
  if (!m) return 0;
  const voiceMatch = outlet.voice === tone || (outlet.alsoVoices || []).includes(tone);
  return (m === 'specific' ? 4 : 2) * (voiceMatch ? 2 : 1);
}

/** Seeded weighted pick of an outlet for an event. One rng draw. */
export function pickOutlet(event, tone, rng) {
  return weightedPick(rng, OUTLETS, (o) => outletWeight(o, event, tone));
}
