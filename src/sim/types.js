// Core data shapes of the sim (DESIGN.md §3.3, §3.7, §4.1). JSDoc typedefs only — no runtime code.
// Import types in JSDoc with: /** @typedef {import('./types.js').World} World */

/** @typedef {'gp'|'endurance'|'rally'|'touring'|'drift'} Discipline */
/** @typedef {'racing'|'midseason'|'finale'|'offseason'} Phase */
/** @typedef {'FIN'|'DNF_MECH'|'DNF_CRASH'|'DNS'} EntrantStatus */
/** @typedef {'race'|'reserve'|'codriver'|'standin'} Seat */
/** @typedef {() => number} Rng   // float in [0, 1) — see rng.js */

/** @typedef {Record<string, any>} MarketState   // owned by market/* (T8); serialised inside world:meta */
/** @typedef {Record<string, any>} CrossState    // owned by cross/* (T10); serialised inside world:meta */
/** @typedef {Record<string, any>} CompactRound  // discipline-specific, §3.8 `compact` (stored verbatim in sim_rounds.result) */

/** @typedef {{ universeSeed:number, engineVersion:number, dayIndex:number, season:number, phase:Phase,
 *   people:Record<string,Person>, teams:Record<string,Team>, contracts:Record<string,Contract>,
 *   leagues:Record<string,LeagueState>, market:MarketState, cross:CrossState,
 *   newsMemory:{ recent:Record<string,string[]>, entityRecent:Record<string,Record<string,number>> },
 *   counters:{ person:number, team:number, contract:number, bid:number, saga:number, transfer:number },
 *   tierMeans: Record<string,{ pace:number, skill:number }> }} World */

/** @typedef {{ id:string, legacyId?:string, name:string, first:string, last:string, gender:'m'|'f', nationality:string,
 *   birthYear:number, role:'driver'|'codriver', primary:Discipline,
 *   skills:Partial<Record<Discipline,number>>, starts:Partial<Record<Discipline,number>>,
 *   potential:number, consistency:number,
 *   affinity:{ gp?:'street'|'high-speed'|'technical', rally?:'Gravel'|'Tarmac'|'Snow', touring?:'wet'|'dry', drift?:'high-speed'|'technical' },
 *   traits:{ ambition:number, loyalty:number, greed:number, disciplineLoyalty:number },
 *   form:number, morale:number, recentResiduals:number[],
 *   status:'active'|'free_agent'|'retired', injury:null|{ kind:'injury'|'illness', roundsOut:number },
 *   teamId:string|null, seat:Seat|null, contractId:string|null,
 *   number:number|null, note:string, seasonsUnsigned:number, bannedLeagueThisSeason:string|null }} Person
 *   potential, consistency: 0..100. traits: 0..1. recentResiduals: last 6. */

/** @typedef {{ id:string, legacyId?:string, discipline:Discipline, leagueId:string, name:string, short:string, country:string,
 *   principal:string, colors:[string,string], class?:'Prototype'|'GT', carNumber:number, carImageId:number|null,
 *   pace:number, reliability:number, prestige:number, budget:number, budgetUsed:number, scouting:number,
 *   lineup:{ race:string[], reserve:string|null, codriver?:string|null },
 *   titles:number[], nextTier?:number }} Team */

/** @typedef {{ id:string, personId:string, teamId:string, seat:Seat, salary:number,
 *   startSeason:number, endSeason:number, releaseClause:number, relegationRelease:boolean, signedDay:number }} Contract
 *   salary / releaseClause in k Cr per season; endSeason inclusive. */

/** @typedef {{ points:number, wins:number, podiums:number, starts:number, finishes:number[] }} StandingRow
 *   finishes = count per position (index 0 = P1) for countback. */

/** @typedef {{ id:string, discipline:Discipline, tier:number, season:number, calendar:Venue[], roundsDone:number,
 *   standings:{ drivers:Record<string,StandingRow>, teams:Record<string,StandingRow> },
 *   rounds: CompactRound[] }} LeagueState
 *   current season only; older seasons live in sim_rounds. */

/** @typedef {{ round:number, dayIndex:number, name:string, country:string, circuit?:string, laps?:number, sprint?:boolean,
 *   hours?:number, surface?:'Gravel'|'Tarmac'|'Snow', stages?:number, style?:string, type?:string,
 *   weather?:'wet'|'dry' }} Venue
 *   type: gp affinity key; weather: touring; style: drift. */

/** @typedef {{ id:string, day:number, type:string, leagueId?:string, discipline?:Discipline, tier?:number,
 *   importance:number, entities:string[], data:Record<string,any> }} SimEvent
 *   data = pre-resolved slot values for news (§4.3). */

/** @typedef {{ id:string, dayIndex:number, season:number, discipline:Discipline|null, leagueId:string|null, tier:number|null,
 *   eventType:string, tone:string, outletId:string, importance:number,
 *   headline:string, body:string, entities:string[], templateIds:string[] }} NewsItem */

/** @typedef {{ world:World, events:SimEvent[], news:NewsItem[], records:{ rounds:any[], results:any[], personSeasons:any[],
 *   transfers:any[], bids:any[], contractsEnded:any[], seasons:any[], cross:any[] }, log:any[] }} StepOutput */

// ---------------------------------------------------------------- engine interface (§3.7)

/** @typedef {{ discipline:Discipline, entrantKind:'driver'|'car'|'crew', sessions:string[] }} EngineMeta */

/** @typedef {{ entrantId:string, personId:string, teamId:string, eff:number, consistency:number,
 *   affinity?:string, car:number, reliability:number }} DriverEntrant      // gp / touring / drift: entrantId === personId */

/** @typedef {{ entrantId:string, teamId:string, class:'Prototype'|'GT',
 *   drivers:{ personId:string, eff:number, consistency:number }[], car:number, reliability:number }} CarEntrant   // endurance: entrantId === teamId */

/** @typedef {{ entrantId:string, teamId:string,
 *   driver:{ personId:string, eff:number, consistency:number, affinity?:string },
 *   codriver:{ personId:string, eff:number }, car:number, reliability:number }} CrewEntrant   // rally: entrantId === teamId */

/** @typedef {DriverEntrant|CarEntrant|CrewEntrant} Entrant
 *   eff = effectiveSkill(person, discipline). car = team pace. Engines never touch Person objects. */

/** @typedef {{ leagueId:string, discipline:Discipline, tier:number, season:number, round:number, venue:Venue, dayIndex:number,
 *   isFinalRound:boolean,
 *   standingsBefore:{ drivers:{ id:string, points:number, wins:number }[], teams:{ id:string, points:number, wins:number }[] },
 *   entrants:Entrant[] }} RoundInput
 *   standingsBefore rows are sorted (leader first). */

/** @typedef {{ id:string, kind:string, order:string[], status:Record<string,EntrantStatus>,
 *   points:Record<string,number>, grid?:string[] }} Session */

/** @typedef {{ type:string, importance:number, entities:string[], data:Record<string,any> }} Highlight
 *   SimEvent-like object without id/day; the orchestrator adds those. */

/** @typedef {{ sessions:Session[],
 *   personPoints:Record<string,number>, teamPoints:Record<string,number>,
 *   classified:Record<string,{ rank:number|null, expectedRank:number, fieldSize:number, status:EntrantStatus }>,
 *   winners:Record<string,string>, highlights:Highlight[], compact:CompactRound }} RoundResult
 *   winners.main = entrantId of the main-session winner; one key per session id as well. */

/** @typedef {{ META:EngineMeta,
 *   expectedPerformance:(entrant:Entrant, venue:Venue, ctx?:any) => number,
 *   simulateRound:(input:RoundInput, rng:Rng) => RoundResult,
 *   maxPointsPerRound:(venue:Venue) => number }} Engine */

export {};
