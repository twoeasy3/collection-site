// Universe Driver Index — a flat, searchable record of every driver and
// co-driver across all three leagues and both tiers, enriched with their
// end-of-season "career passport": final rank, promotion/relegation zone,
// and any cross-league event results (Champions League, World Cup).
//
// Read-only: everything is derived from the league and event data modules.

import { LEAGUES, CROSS_LEAGUE_EVENTS } from '../universeData';
import * as solaris from '../solaris/data';
import * as horizon from '../horizon/data';
import * as ridgeline from '../ridgeline/data';
import { SEEDED as ACL_SEEDED, BRACKET as ACL_BRACKET } from '../championsLeague/data';
import { QUALIFIERS as AWC_QUALIFIERS, RESULT as AWC_RESULT } from '../worldCup/data';

export const LEAGUE_ACCENT = Object.fromEntries(
  [...LEAGUES, ...CROSS_LEAGUE_EVENTS].map(l => [l.id, l.accent]),
);
export const LEAGUE_META = Object.fromEntries(
  [...LEAGUES, ...CROSS_LEAGUE_EVENTS].map(l => [l.id, { name: l.name, short: l.short }]),
);

export const COUNTRY_NAMES = {
  ar: 'Argentina', at: 'Austria', au: 'Australia', be: 'Belgium', br: 'Brazil', ca: 'Canada',
  ch: 'Switzerland', cz: 'Czechia', de: 'Germany', dk: 'Denmark', eg: 'Egypt', es: 'Spain',
  fi: 'Finland', fr: 'France', gb: 'Great Britain', ie: 'Ireland', in: 'India', is: 'Iceland',
  it: 'Italy', jp: 'Japan', ke: 'Kenya', kr: 'South Korea', mx: 'Mexico', nl: 'Netherlands',
  no: 'Norway', nz: 'New Zealand', pl: 'Poland', pt: 'Portugal', se: 'Sweden', us: 'United States',
  za: 'South Africa', cn: 'China', pe: 'Peru', cl: 'Chile', co: 'Colombia', hu: 'Hungary',
};
export const countryName = (code) => COUNTRY_NAMES[code] || (code || '').toUpperCase();

// --- Cross-league event lookups ----------------------------------------

const ROUND_NAMES = ['Quarter-final', 'Semi-final', 'Final'];

function championsLeagueEntry(qualifierId) {
  const seeded = ACL_SEEDED.find(q => q.id === qualifierId);
  if (!seeded) return null;
  let exit = 'Quarter-final';
  ACL_BRACKET.rounds.forEach((round, ri) => {
    round.forEach(duel => {
      if (duel.a.id !== qualifierId && duel.b.id !== qualifierId) return;
      if (duel.winner.id === qualifierId) {
        exit = ri === ACL_BRACKET.rounds.length - 1 ? 'Champion' : exit;
      } else {
        exit = ri === ACL_BRACKET.rounds.length - 1 ? 'Runner-up' : `${ROUND_NAMES[ri]} exit`;
      }
    });
  });
  return { seed: seeded.seed, exit, champion: exit === 'Champion' };
}

const awcGoldenRank = Object.fromEntries(AWC_RESULT.goldenDriverStandings.map((r, i) => [r.id, { rank: i + 1, points: r.points }]));
const awcNationRank = Object.fromEntries(AWC_RESULT.nationsStandings.map((r, i) => [r.country, { rank: i + 1, points: r.points }]));
const awcIds = new Set(AWC_QUALIFIERS.map(q => q.id));

function worldCupEntry(qualifierId, nationality) {
  if (!awcIds.has(qualifierId)) return null;
  const golden = awcGoldenRank[qualifierId];
  const nation = awcNationRank[nationality];
  return {
    nation: nationality,
    goldenRank: golden?.rank ?? null,
    goldenPoints: golden?.points ?? 0,
    goldenTotal: AWC_RESULT.goldenDriverStandings.length,
    nationRank: nation?.rank ?? null,
    nationPoints: nation?.points ?? 0,
    nationTotal: AWC_RESULT.nationsStandings.length,
  };
}

function withEvents(record, qualifierId) {
  const championsLeague = qualifierId ? championsLeagueEntry(qualifierId) : null;
  const worldCup = qualifierId ? worldCupEntry(qualifierId, record.nationality) : null;
  return {
    ...record,
    qualifierId: qualifierId || null,
    championsLeague,
    worldCup,
    crossLeague: Boolean(championsLeague || worldCup),
    bothEvents: Boolean(championsLeague && worldCup),
  };
}

// zone: 'promotion' | 'relegation' | null
function zoneFor(tierId, rank, total, count) {
  if (tierId === 'tier1' && rank > total - count) return 'relegation';
  if (tierId === 'tier2' && rank <= count) return 'promotion';
  return null;
}

// --- Solaris (drivers; promotion/relegation by constructor) ------------

function buildSolaris() {
  const count = solaris.PROMOTION_RELEGATION.count;
  return Object.values(solaris.TIERS).flatMap(tier => {
    const standings = tier.season.finalDriverStandings;
    const teamStandings = tier.season.finalTeamStandings;
    return tier.drivers.map(driver => {
      const idx = standings.findIndex(r => r.id === driver.id);
      const row = standings[idx];
      const team = tier.teamById[driver.teamId];
      const teamRank = teamStandings.findIndex(r => r.id === team.id) + 1;
      return withEvents({
        key: `solaris-${tier.id}-${driver.id}`,
        name: driver.name,
        role: 'Driver',
        nationality: driver.nationality,
        leagueId: 'solaris',
        leagueRouteId: 'solaris',
        tierId: tier.id,
        tierLabel: tier.label,
        seriesName: tier.leagueName,
        seriesShort: tier.leagueShort,
        teamName: team.name,
        teamColor: team.colorPrimary,
        rank: idx + 1,
        fieldSize: standings.length,
        points: row ? row.points : 0,
        wins: row ? row.wins : 0,
        zone: zoneFor(tier.id, teamRank, teamStandings.length, count),
        zoneBasis: `${team.name} finished P${teamRank} of ${teamStandings.length} constructors`,
      }, tier.id === 'tier1' ? `solaris-${driver.id}` : null);
    });
  });
}

// --- Horizon (driver points; promotion/relegation per class) ----------

function buildHorizon() {
  const perClass = horizon.PROMOTION_RELEGATION.countPerClass;
  return Object.values(horizon.TIERS).flatMap(tier => {
    const sorted = Object.entries(tier.season.finalDriverPoints)
      .map(([id, points]) => ({ id, points }))
      .sort((a, b) => b.points - a.points);
    return tier.drivers.map(driver => {
      const idx = sorted.findIndex(r => r.id === driver.id);
      const team = tier.teamById[driver.teamId];
      const classStandings = tier.season.finalStandings[team.class] || [];
      const classRank = classStandings.findIndex(r => r.id === team.id) + 1;
      return withEvents({
        key: `horizon-${tier.id}-${driver.id}`,
        name: driver.name,
        role: 'Driver',
        nationality: driver.nationality,
        leagueId: 'horizon',
        leagueRouteId: 'horizon',
        tierId: tier.id,
        tierLabel: tier.label,
        seriesName: tier.leagueName,
        seriesShort: tier.leagueShort,
        teamName: team.name,
        teamColor: team.colorPrimary,
        teamClass: team.class,
        rank: idx + 1,
        fieldSize: sorted.length,
        points: sorted[idx] ? sorted[idx].points : 0,
        zone: zoneFor(tier.id, classRank, classStandings.length, perClass),
        zoneBasis: `${team.name} finished P${classRank} of ${classStandings.length} in ${team.class}`,
      }, tier.id === 'tier1' ? `horizon-${driver.id}` : null);
    });
  });
}

// --- Ridgeline (crews = driver + co-driver) ---------------------------

function buildRidgeline() {
  const count = ridgeline.PROMOTION_RELEGATION.count;
  return Object.values(ridgeline.TIERS).flatMap(tier => {
    const standings = tier.season.finalStandings;
    return tier.crews.flatMap(crew => {
      const idx = standings.findIndex(r => r.id === crew.id);
      const row = standings[idx];
      const base = {
        leagueId: 'ridgeline',
        leagueRouteId: 'ridgeline',
        tierId: tier.id,
        tierLabel: tier.label,
        seriesName: tier.leagueName,
        seriesShort: tier.leagueShort,
        teamName: crew.team,
        teamColor: crew.colorPrimary,
        rank: idx + 1,
        fieldSize: standings.length,
        points: row ? row.points : 0,
        wins: row ? row.wins : 0,
        zone: zoneFor(tier.id, idx + 1, standings.length, count),
        zoneBasis: `Crew finished P${idx + 1} of ${standings.length}`,
      };
      // Only the crew's driver is carried into cross-league events.
      const qualifierId = tier.id === 'tier1' ? `ridgeline-${crew.id}` : null;
      return [
        withEvents({
          ...base,
          key: `ridgeline-${tier.id}-${crew.id}-driver`,
          name: crew.driver,
          role: 'Driver',
          nationality: crew.driverNat,
          partner: crew.coDriver,
        }, qualifierId),
        withEvents({
          ...base,
          key: `ridgeline-${tier.id}-${crew.id}-co`,
          name: crew.coDriver,
          role: 'Co-driver',
          nationality: crew.coDriverNat,
          partner: crew.driver,
        }, null),
      ];
    });
  });
}

export const DRIVER_INDEX = [...buildSolaris(), ...buildHorizon(), ...buildRidgeline()];

// Drivers who qualified for both the Champions League and the World Cup,
// best Champions League seed first.
export const CROSS_LEAGUE_STARS = DRIVER_INDEX
  .filter(r => r.bothEvents)
  .sort((a, b) => a.championsLeague.seed - b.championsLeague.seed);

const normalize = (s) => (s || '')
  .toString()
  .normalize('NFD')
  .replace(/[̀-ͯ]/g, '')
  .toLowerCase();

const haystacks = new Map(DRIVER_INDEX.map(r => {
  const text = normalize([
    r.name, r.teamName, r.nationality, countryName(r.nationality), r.seriesName, r.seriesShort, r.role,
  ].join(' | '));
  return [r.key, { text, words: text.split(/[^a-z0-9]+/).filter(Boolean) }];
}));

// filters: { league: 'all' | leagueId, tier: 'all' | 'tier1' | 'tier2', crossOnly: boolean }
export function searchIndex(query, filters = {}) {
  const { league = 'all', tier = 'all', crossOnly = false } = filters;
  const terms = normalize(query).split(/\s+/).filter(Boolean);
  return DRIVER_INDEX
    .filter(r => league === 'all' || r.leagueId === league)
    .filter(r => tier === 'all' || r.tierId === tier)
    .filter(r => !crossOnly || r.crossLeague)
    .filter(r => {
      if (!terms.length) return true;
      const { text, words } = haystacks.get(r.key);
      // Short terms (e.g. nation codes like "it") match word starts only, so
      // they don't hit every name containing those letters.
      return terms.every(t => (t.length <= 2 ? words.some(w => w.startsWith(t)) : text.includes(t)));
    })
    .sort((a, b) => {
      if (terms.length) {
        const q = terms.join(' ');
        const aStart = normalize(a.name).startsWith(q) ? 0 : 1;
        const bStart = normalize(b.name).startsWith(q) ? 0 : 1;
        if (aStart !== bStart) return aStart - bStart;
      }
      return a.tierId.localeCompare(b.tierId) || a.rank - b.rank || a.name.localeCompare(b.name);
    });
}
