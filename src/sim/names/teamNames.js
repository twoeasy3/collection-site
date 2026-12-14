// Generated team names (DESIGN.md §3.12 "Team names"): [Place | Nature | Material word] + [discipline suffix].
// Every word is a generic English place / nature / material word chosen to avoid real team or sponsor names.
// Uniqueness: names are universe-unique (checked against `takenNames`), short codes are unique per league.
//
// Pure ES module; all randomness through the passed rng.

import { pick, randInt } from '../rng.js';
import { BANNED_SHORT_CODES } from '../config/universe.js';

const L = (s) => s.split(',').map((x) => x.trim()).filter(Boolean);

/** Place-, nature- and material-flavoured words. */
export const TEAM_WORDS = L(`Larchmont, Sable, Cobalt, Tidewater, Granite, Halyard, Wrenfield, Ashcombe, Brackenridge, Cinderford,
  Dunmore, Elmstead, Gallowmere, Harrowgate, Ivybridge, Juniper, Kingsmere, Lindale, Marlowe, Netherby, Oakhurst, Pinecrest,
  Quarrystone, Rookwood, Saltmarsh, Thornbury, Umberfield, Vellum, Wolfram, Yarrow, Zephyr, Argent, Bramble, Corvid,
  Driftwood, Ember, Flint, Gale, Heron, Jade, Kite, Lumen, Magpie, Nimbus, Onyx, Peregrine, Quartz, Raven, Slate, Tundra,
  Umber, Vireo, Willow, Alder, Birch, Cedar, Dune, Estuary, Fjord, Harbor, Inlet, Mesa, Northwind, Oriole, Pewter,
  Ridgeback, Summit, Tamarack, Westmarch, Bronze, Carbon, Copper, Ferrite, Graphite, Indigo, Kaolin, Lodestone, Marble,
  Pumice, Rhodium, Silica, Tungsten, Vermilion, Zinc, Starling, Swift, Osprey, Condor, Albatross, Cormorant, Gannet,
  Lapwing, Plover, Shrike, Tern, Moorland, Heathcote, Bracken, Coldwater, Stonebridge, Highmoor, Saltash, Blackwater,
  Redfern, Greywater, Silverbirch, Foxglove, Thistle, Hawthorn, Rowan, Sorrel, Aspen, Hollowell, Cairn, Torrent, Cascade,
  Monsoon, Squall, Equinox, Kestrelmoor, Basilisk, Bellwether, Copperhead, Duskfall, Emberly, Fernhill, Glenmore,
  Hartwell, Ironvale, Kelpie, Lowmoor, Mirefield, Northfold, Oxbow, Pikestaff, Quillon, Rushmere, Sandpiper, Tallowmere,
  Upland, Vantor, Whinmoor, Yewdale`);

/** Discipline suffixes (endurance GT cars use the GT list). */
export const TEAM_SUFFIXES = Object.freeze({
  gp: ['Racing', 'Grand Prix', 'Motorsport'],
  endurance: ['Endurance', 'Prototypes'],
  enduranceGT: ['Endurance', 'GT Racing'],
  rally: ['Rally Team', 'Motorsport'],
  touring: ['Touring', 'Racing'],
  drift: ['Drift Works', 'Slide Co.', 'Drift Team'],
});

const has = (set, v) => !!set && set.has(v);

/**
 * Draws a universe-unique team name. Does not register it (callers add it to their taken set).
 * @param {() => number} rng
 * @param {string} discipline
 * @param {{ cls?: string, takenNames?: Set<string> }} [opts]
 */
export function generateTeamName(rng, discipline, { cls, takenNames } = {}) {
  const suffixes = discipline === 'endurance' && cls === 'GT' ? TEAM_SUFFIXES.enduranceGT : (TEAM_SUFFIXES[discipline] ?? TEAM_SUFFIXES.gp);
  for (let attempt = 0; attempt < 40; attempt++) {
    const name = `${pick(rng, TEAM_WORDS)} ${pick(rng, suffixes)}`;
    if (!has(takenNames, name)) return name;
  }
  // Deterministic sweep fallback (practically unreachable: ~150 words × 2–3 suffixes).
  const start = randInt(rng, 0, TEAM_WORDS.length - 1);
  for (let k = 0; k < TEAM_WORDS.length; k++) {
    for (const s of suffixes) {
      const name = `${TEAM_WORDS[(start + k) % TEAM_WORDS.length]} ${s}`;
      if (!has(takenNames, name)) return name;
    }
  }
  throw new Error(`generateTeamName: no free name for ${discipline}`);
}

const LETTERS = (s) => s.normalize('NFD').replace(/[^A-Za-z]/g, '').toUpperCase();

/**
 * 3-letter short code, unique within `takenShorts` (one league) and never a banned real-world acronym.
 * Tries first-three letters, then first letter + later letter pairs of the first word, then of the full name.
 */
export function shortCode(name, takenShorts) {
  const banned = new Set(BANNED_SHORT_CODES);
  const ok = (c) => c.length === 3 && !banned.has(c) && !has(takenShorts, c);
  const words = String(name).split(/\s+/).map(LETTERS).filter(Boolean);
  const first = words[0] ?? 'XXX';
  const all = words.join('');
  const initials = words.map((w) => w[0]).join('');
  const candidates = [first.slice(0, 3)];
  if (initials.length >= 3) candidates.push(initials.slice(0, 3));
  for (const src of [first, all]) {
    for (let i = 1; i < src.length; i++) for (let j = i + 1; j < src.length; j++) candidates.push(src[0] + src[i] + src[j]);
  }
  for (const c of candidates) if (ok(c)) return c;
  for (let n = 0; n < 26 * 26; n++) {
    const c = first[0] + String.fromCharCode(65 + Math.floor(n / 26)) + String.fromCharCode(65 + (n % 26));
    if (ok(c)) return c;
  }
  throw new Error(`shortCode: no free code for ${name}`);
}
