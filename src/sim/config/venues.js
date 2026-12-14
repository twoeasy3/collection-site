// Venue pools per discipline (DESIGN.md §3.12 "Venues"). 16 venues each, in calendar order; the same calendar
// is used by all four tiers of a discipline (lower tiers are support races). season/calendar.js (T9) copies
// these and stamps dayIndex.
//
// - gp: the 16 static Solaris races, unchanged, plus `type` (street | high-speed | technical; GP affinity key).
// - endurance: the 8 static Horizon races (every field unchanged except `round`) plus 8 new ones; the
//   Sarthe Valley 24 Hours is the centrepiece at round 8 (last race before the mid-season break).
// - rally: the 8 static Ridgeline rallies (unchanged except `round`) plus 8 new; surface mix Gravel 8 / Tarmac 5 / Snow 3.
// - touring: 16 new, with `weather` bias ('wet' | 'dry'; touring affinity key).
// - drift: 16 new, with `style` ('high-speed' | 'technical'; drift affinity key).
// Every new venue is fictional (made-up circuit names in real regions, the static naming flavour).
//
// STATIC_ROUND_MAP[discipline][staticRound] = round in this 16-round calendar (for importing static season 0).
//
// Pure ES module; deep-frozen (copy before modifying).

const deepFreeze = (o) => {
  if (o && typeof o === 'object' && !Object.isFrozen(o)) {
    Object.freeze(o);
    for (const v of Object.values(o)) deepFreeze(v);
  }
  return o;
};

const GP = [
  { round: 1, name: 'Bahrain Grand Prix', country: 'bh', circuit: 'Ras Sakhir Circuit', laps: 57, sprint: false, date: 'Mar 8', type: 'technical' },
  { round: 2, name: 'Saudi Arabian Grand Prix', country: 'sa', circuit: 'Al-Balad Street Circuit', laps: 50, sprint: true, date: 'Mar 22', type: 'street' },
  { round: 3, name: 'Australian Grand Prix', country: 'au', circuit: 'Yarra Park Circuit', laps: 58, sprint: false, date: 'Apr 5', type: 'street' },
  { round: 4, name: 'Japanese Grand Prix', country: 'jp', circuit: 'Kurotaki Circuit', laps: 53, sprint: false, date: 'Apr 19', type: 'technical' },
  { round: 5, name: 'Chinese Grand Prix', country: 'cn', circuit: 'Jiangwan Circuit', laps: 56, sprint: true, date: 'May 3', type: 'technical' },
  { round: 6, name: 'Miami Grand Prix', country: 'us', circuit: 'Biscayne Bay Circuit', laps: 57, sprint: true, date: 'May 17', type: 'street' },
  { round: 7, name: 'Emilia Grand Prix', country: 'it', circuit: 'Santerno Circuit', laps: 63, sprint: false, date: 'May 31', type: 'technical' },
  { round: 8, name: 'Monaco Grand Prix', country: 'mc', circuit: 'Monte Carlo Street Circuit', laps: 78, sprint: false, date: 'Jun 14', type: 'street' },
  { round: 9, name: 'Canadian Grand Prix', country: 'ca', circuit: 'Rivière Circuit', laps: 70, sprint: false, date: 'Jun 28', type: 'high-speed' },
  { round: 10, name: 'Spanish Grand Prix', country: 'es', circuit: 'Costa Brava Circuit', laps: 66, sprint: false, date: 'Jul 12', type: 'technical' },
  { round: 11, name: 'Austrian Grand Prix', country: 'at', circuit: 'Steiermark Ring', laps: 71, sprint: true, date: 'Jul 26', type: 'high-speed' },
  { round: 12, name: 'British Grand Prix', country: 'gb', circuit: 'Northamptonshire Circuit', laps: 52, sprint: false, date: 'Aug 9', type: 'high-speed' },
  { round: 13, name: 'Belgian Grand Prix', country: 'be', circuit: 'Ardennes Circuit', laps: 44, sprint: true, date: 'Aug 30', type: 'high-speed' },
  { round: 14, name: 'Dutch Grand Prix', country: 'nl', circuit: 'Dune Coast Circuit', laps: 72, sprint: false, date: 'Sep 13', type: 'technical' },
  { round: 15, name: 'Italian Grand Prix', country: 'it', circuit: 'Brianza Speedway', laps: 53, sprint: false, date: 'Sep 27', type: 'high-speed' },
  { round: 16, name: 'Abu Dhabi Grand Prix', country: 'ae', circuit: 'Corniche Circuit', laps: 58, sprint: false, date: 'Nov 22', type: 'technical' },
];

// Static Horizon races keep every field (including `date`); only `round` is re-sequenced. New races have no date.
const ENDURANCE = [
  { round: 1, name: 'Cortez 4 Hours', country: 'us', circuit: 'Cortez Raceway', hours: 4, date: 'Jan 25' },
  { round: 2, name: 'Serra Alta 6 Hours', country: 'pt', circuit: 'Serra Alta Circuit', hours: 6, date: 'Mar 15' },
  { round: 3, name: 'Tasman Shore 6 Hours', country: 'nz', circuit: 'Tasman Shore Raceway', hours: 6 },
  { round: 4, name: 'Lago Maggiore 6 Hours', country: 'it', circuit: 'Lago Maggiore Circuit', hours: 6, date: 'Apr 20' },
  { round: 5, name: 'Highvale 12 Hours', country: 'za', circuit: 'Highvale Circuit', hours: 12 },
  { round: 6, name: 'Ardennes 6 Hours', country: 'be', circuit: 'Ardennes Circuit', hours: 6, date: 'May 10' },
  { round: 7, name: 'Rheinhöhe 8 Hours', country: 'de', circuit: 'Rheinhöhe Circuit', hours: 8 },
  { round: 8, name: 'Sarthe Valley 24 Hours', country: 'fr', circuit: 'Sarthe Valley Circuit', hours: 24, date: 'Jun 14' },
  { round: 9, name: 'Kurotaki 6 Hours', country: 'jp', circuit: 'Kurotaki Circuit', hours: 6, date: 'Aug 2' },
  { round: 10, name: 'Lakeshore 6 Hours', country: 'ca', circuit: 'Lakeshore Ring', hours: 6 },
  { round: 11, name: 'Serra Negra 6 Hours', country: 'br', circuit: 'Serra Negra Circuit', hours: 6, date: 'Sep 6' },
  { round: 12, name: 'Red Centre 12 Hours', country: 'au', circuit: 'Red Centre Raceway', hours: 12 },
  { round: 13, name: 'Jiangwan 6 Hours', country: 'cn', circuit: 'Jiangwan Circuit', hours: 6 },
  { round: 14, name: 'Costa Brava 4 Hours', country: 'es', circuit: 'Costa Brava Circuit', hours: 4 },
  { round: 15, name: 'Steiermark 6 Hours', country: 'at', circuit: 'Steiermark Ring', hours: 6 },
  { round: 16, name: 'Ras Sakhir 8 Hours', country: 'bh', circuit: 'Ras Sakhir Circuit', hours: 8, date: 'Nov 8' },
];

const RALLY = [
  { round: 1, name: 'Arctic Circle Rally', country: 'fi', surface: 'Snow', stages: 20, date: 'Jan 18' },
  { round: 2, name: 'Taiga Frost Rally', country: 'no', surface: 'Snow', stages: 18 },
  { round: 3, name: 'Rally Sierra Nevada', country: 'es', surface: 'Tarmac', stages: 18, date: 'Feb 22' },
  { round: 4, name: 'Baltic Forest Rally', country: 'ee', surface: 'Gravel', stages: 20 },
  { round: 5, name: 'Highland Gravel Rally', country: 'gb', surface: 'Gravel', stages: 16, date: 'Apr 3' },
  { round: 6, name: 'Rally do Minho', country: 'pt', surface: 'Tarmac', stages: 17, date: 'May 8' },
  { round: 7, name: 'Atlas Mountains Rally', country: 'ma', surface: 'Gravel', stages: 17 },
  { round: 8, name: 'Savanna Rally', country: 'za', surface: 'Gravel', stages: 19, date: 'Jun 19' },
  { round: 9, name: 'Rallye des Vosges', country: 'fr', surface: 'Tarmac', stages: 17 },
  { round: 10, name: 'Emerald Isle Rally', country: 'ie', surface: 'Tarmac', stages: 15, date: 'Jul 24' },
  { round: 11, name: 'Mazury Lakes Rally', country: 'pl', surface: 'Gravel', stages: 16 },
  { round: 12, name: 'Southern Alps Rally', country: 'nz', surface: 'Gravel', stages: 18, date: 'Sep 11' },
  { round: 13, name: 'Dolomiti Rally', country: 'it', surface: 'Tarmac', stages: 16 },
  { round: 14, name: 'Outback Dust Rally', country: 'au', surface: 'Gravel', stages: 18 },
  { round: 15, name: 'Northern Lights Rally', country: 'se', surface: 'Snow', stages: 19 },
  { round: 16, name: 'Patagonia Rally', country: 'ar', surface: 'Gravel', stages: 21, date: 'Nov 6' },
];

const TOURING = [
  { round: 1, name: 'Kentmere Touring Race', country: 'gb', circuit: 'Kentmere Park', laps: 24, weather: 'wet' },
  { round: 2, name: 'Moselle Touring Race', country: 'de', circuit: 'Moselle Ring', laps: 20, weather: 'wet' },
  { round: 3, name: 'Österlen Touring Race', country: 'se', circuit: 'Österlen Raceway', laps: 22, weather: 'wet' },
  { round: 4, name: 'Pampa Alta Touring Race', country: 'ar', circuit: 'Autódromo Pampa Alta', laps: 26, weather: 'dry' },
  { round: 5, name: 'Coral Sea Touring Race', country: 'au', circuit: 'Coral Sea Raceway', laps: 25, weather: 'dry' },
  { round: 6, name: 'Yangtze Delta Touring Race', country: 'cn', circuit: 'Yangtze Delta Circuit', laps: 21, weather: 'dry' },
  { round: 7, name: 'Ardennes Touring Race', country: 'be', circuit: 'Ardennes Circuit', laps: 14, weather: 'wet' },
  { round: 8, name: 'Douro Valley Touring Race', country: 'pt', circuit: 'Douro Circuit', laps: 23, weather: 'dry' },
  { round: 9, name: 'Balaton Touring Race', country: 'hu', circuit: 'Balaton Ring', laps: 24, weather: 'dry' },
  { round: 10, name: 'Charnwood Touring Race', country: 'gb', circuit: 'Charnwood Circuit', laps: 26, weather: 'wet' },
  { round: 11, name: 'Rioja Touring Race', country: 'es', circuit: 'Rioja Raceway', laps: 22, weather: 'dry' },
  { round: 12, name: 'Cascade Touring Race', country: 'us', circuit: 'Cascade Raceway', laps: 24, weather: 'wet' },
  { round: 13, name: 'Zao Highlands Touring Race', country: 'jp', circuit: 'Zao Highlands Circuit', laps: 20, weather: 'wet' },
  { round: 14, name: 'Canterbury Plains Touring Race', country: 'nz', circuit: 'Canterbury Plains Raceway', laps: 27, weather: 'wet' },
  { round: 15, name: 'Sabana Touring Race', country: 'co', circuit: 'Autódromo de la Sabana', laps: 25, weather: 'dry' },
  { round: 16, name: 'Isar Touring Finale', country: 'de', circuit: 'Isar Ring', laps: 22, weather: 'dry' },
];

const DRIFT = [
  { round: 1, name: 'Kuroyama Drift', country: 'jp', circuit: 'Kuroyama Speedland', style: 'technical' },
  { round: 2, name: 'Harborline Slide', country: 'us', circuit: 'Harborline Speedway', style: 'high-speed' },
  { round: 3, name: 'Liffey Docks Drift', country: 'ie', circuit: 'Liffey Docklands Circuit', style: 'technical' },
  { round: 4, name: 'Waitemata Drift', country: 'nz', circuit: 'Harbour Ridge Raceway', style: 'high-speed' },
  { round: 5, name: 'Vistula Drift', country: 'pl', circuit: 'Vistula Arena', style: 'technical' },
  { round: 6, name: 'Neris Valley Drift', country: 'lt', circuit: 'Neris Valley Circuit', style: 'high-speed' },
  { round: 7, name: 'Desert Bowl Drift', country: 'us', circuit: 'Mojave Bowl', style: 'high-speed' },
  { round: 8, name: 'Kansai Night Drift', country: 'jp', circuit: 'Yodogawa Docks', style: 'technical' },
  { round: 9, name: 'Ruhr Steel Drift', country: 'de', circuit: 'Zeche Arena', style: 'technical' },
  { round: 10, name: 'Daugava Drift', country: 'lv', circuit: 'Daugava Riverside Circuit', style: 'high-speed' },
  { round: 11, name: 'Coomera Drift', country: 'au', circuit: 'Coomera Speedway', style: 'high-speed' },
  { round: 12, name: 'Fjordline Drift', country: 'no', circuit: 'Fjordline Arena', style: 'technical' },
  { round: 13, name: 'Han River Night Drift', country: 'kr', circuit: 'Han River Circuit', style: 'technical' },
  { round: 14, name: 'Prairie Twister Drift', country: 'us', circuit: 'Prairie Speedway', style: 'high-speed' },
  { round: 15, name: 'Ironbridge Drift', country: 'gb', circuit: 'Ironbridge Drift Park', style: 'technical' },
  { round: 16, name: 'Bayfront Drift Finale', country: 'jp', circuit: 'Bayfront Arena', style: 'high-speed' },
];

/** VENUES[discipline] → 16 Venue templates (no dayIndex), in calendar order (round 1..16). */
export const VENUES = deepFreeze({ gp: GP, endurance: ENDURANCE, rally: RALLY, touring: TOURING, drift: DRIFT });

/** STATIC_ROUND_MAP[discipline][staticRound] → round in the 16-round calendar (gp is the identity). */
export const STATIC_ROUND_MAP = deepFreeze({
  gp: Object.fromEntries(GP.map((v) => [v.round, v.round])),
  endurance: { 1: 1, 2: 2, 3: 4, 4: 6, 5: 8, 6: 9, 7: 11, 8: 16 },
  rally: { 1: 1, 2: 3, 3: 5, 4: 6, 5: 8, 6: 10, 7: 12, 8: 16 },
});

/** Affinity values per discipline (the venue key each engine compares against person.affinity[d]). */
export const VENUE_AFFINITY = deepFreeze({
  gp: { key: 'type', values: ['street', 'high-speed', 'technical'] },
  rally: { key: 'surface', values: ['Gravel', 'Tarmac', 'Snow'] },
  touring: { key: 'weather', values: ['wet', 'dry'] },
  drift: { key: 'style', values: ['high-speed', 'technical'] },
});

/** Copy of the venue for (discipline, round) — round 1..16. */
export function venueFor(discipline, round) {
  const v = VENUES[discipline]?.[round - 1];
  return v ? { ...v } : null;
}
