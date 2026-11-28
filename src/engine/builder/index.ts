export { autoBuild, autoBuildReport, fillRest, fillRestReport } from './auto';
export type { BuildReport } from './auto';
export { MAX_PROPOSALS, applySwaps, suggestSwaps } from './improve';
export { ADD_ONE_ROLES, MAX_GOAL_SWAPS, addOne, goalDeck, improveDeck, replaceCard, swapIn } from './goals';
export { fixDeck, isRatingKey } from './fix';
export { OVERLAP_BONUS, completePackage, fallNote, overlapKey, rankPackage } from './package';
export type { PackagePick } from './package';
export { mulberry32 } from './pool';
export {
  BUY_TIERS, archetypeShell, buyTiers, buysOf, constructedArchetypes, constructedTier, craftsOf, discoverCandidates, eagerTiers, preScore, quickFit,
  tierAtLeast, wildcardTiers,
} from './discover';
export type { Archetype, TierDeck } from './discover';
