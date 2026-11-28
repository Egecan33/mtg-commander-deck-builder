import { rateDeck } from '../rating';
import { formatOf, isLegalIn, isSixtyFormat, libraryShareOf } from '../format';
import { canLead, isBasicLand } from '../rules';
import { createScorer } from '../scoring';
import { isLandCard } from '../summary';
import type { AxisId, Bracket, BuildOptions, Card, CardDb, Color, Deck, EngineContext, Wildcards } from '../types';
import { copiesToCraft, wildcardsNeeded, wildcardsNeededByCopies } from '../wildcards';
import { autoBuild } from './auto';
import { improveDeck } from './goals';
import { applySwaps } from './improve';

/** Owned nonland cards whose scores make up a commander's pre-score. */
export const PRESCORE_TOP = 60;
/** Points per owned land that fits, and the most lands counted. */
const LAND_BONUS = 2;
const LAND_BONUS_MAX = 30;
/** Buy tiers computed for a commander; null is "no limit". */
export const BUY_TIERS: readonly number[] = [0, 5, 10, 15, 20];

const shell = (commander: string, bracket: Bracket): Deck => ({
  id: null, name: '', commanders: [commander], companion: null, chosenColor: null, main: [], targetBracket: bracket, themeWeights: null,
});
const opts = (owned: Set<string>, ownedOnly: boolean, extra: Partial<BuildOptions> = {}): BuildOptions => ({ ownedOnly, owned, maxPriceUsd: null, seed: 1, ...extra });

/** Commanders worth looking at: legal cards that can lead a deck alone in the database's format (Brawl adds planeswalkers). */
export function discoverCandidates(db: CardDb, owned: ReadonlySet<string>, ownedCommandersOnly: boolean): Card[] {
  return db.all().filter((c) => canLead(c, formatOf(db)) && (!ownedCommandersOnly || owned.has(c.oracleId)));
}

/**
 * Cheap measure of how much of a good deck the collection already holds for a commander: the sum
 * of the best `PRESCORE_TOP` card scores among owned nonland cards the commander can run, plus a
 * little for each owned land that fits. No deck is built.
 */
export function preScore(commander: Card, ownedCards: readonly Card[], ctx: EngineContext, bracket: Bracket): number {
  const scorer = createScorer(shell(commander.oracleId, bracket), ctx);
  const identity = new Set<Color>(commander.colorIdentity);
  const scores: number[] = [];
  let lands = 0;
  for (const card of ownedCards) {
    if (card.oracleId === commander.oracleId || isBasicLand(card)) continue;
    // Cheap colour check first; the scorer's own gate covers everything else.
    if (card.colorIdentity.some((c) => !identity.has(c))) continue;
    const s = scorer.score(card);
    if (s.gate) continue;
    const f = ctx.db.features(card.oracleId);
    if (f && isLandCard(f)) lands++;
    else scores.push(s.score);
  }
  scores.sort((a, b) => b - a);
  let sum = 0;
  for (let i = 0; i < Math.min(topFor(PRESCORE_TOP, ctx.db), scores.length); i++) sum += scores[i];
  return sum + LAND_BONUS * Math.min(LAND_BONUS_MAX, lands);
}

/** Owned cards counted by `quickFit`. */
const QUICK_TOP = 60;
/** How many of the best cards a ranking sums: 60 for a 99-card deck, fewer in Standard Brawl's 59. */
const topFor = (n: number, db: CardDb): number => (isSixtyFormat(formatOf(db)) ? Math.round(n * libraryShareOf(formatOf(db))) : n);

/**
 * A much cheaper stand-in for `preScore`, for ranking thousands of commanders before the real
 * scoring: each owned card the commander's colours allow counts 1, plus how strongly it plays on
 * the commander's own themes; the best `QUICK_TOP` are summed. Reads precomputed features only.
 */
export function quickFit(commander: Card, ownedCards: readonly Card[], db: CardDb): number {
  const identity = new Set<Color>(commander.colorIdentity);
  const themes = Object.entries(db.features(commander.oracleId)?.axes ?? {}).map(([axis, w]) => [axis, Math.min(1, w.e + w.p)] as const);
  const fits: number[] = [];
  for (const card of ownedCards) {
    if (card.oracleId === commander.oracleId || isBasicLand(card) || !isLegalIn(card, db)) continue;
    if (card.colorIdentity.some((c) => !identity.has(c))) continue;
    const axes = db.features(card.oracleId)?.axes as Record<string, { e: number; p: number }> | undefined;
    let fit = 1;
    if (axes) for (const [axis, weight] of themes) if (axes[axis]) fit += weight * (axes[axis].e + axes[axis].p);
    fits.push(fit);
  }
  fits.sort((a, b) => b - a);
  let sum = 0;
  for (let i = 0; i < Math.min(topFor(QUICK_TOP, db), fits.length); i++) sum += fits[i];
  return sum;
}

/** The cards of a deck that would have to be bought: not owned and not a basic land (commander included). */
export function buysOf(deck: Deck, owned: ReadonlySet<string>, db: CardDb): string[] {
  const out: string[] = [];
  for (const id of [...deck.commanders, ...deck.main.map((e) => e.oracleId)]) {
    const card = db.get(id);
    if (!card || owned.has(id) || isBasicLand(card) || out.includes(id)) continue;
    out.push(id);
  }
  return out;
}

export interface TierDeck {
  /** Most cards to buy besides what is owned; null = no limit. */
  cap: number | null; deck: Deck; rating: number; buys: string[];
  /** Brawl tiers: owned cards only, within the wildcards ('crafted'), or the whole Arena pool ('unlimited'). */
  kind?: 'owned' | 'crafted' | 'unlimited';
  /** Brawl tiers: the wildcards the deck needs, per rarity. */
  wildcards?: Wildcards;
}

const tier = (cap: number | null, deck: Deck, ctx: EngineContext, owned: ReadonlySet<string>): TierDeck => ({
  cap, deck, rating: rateDeck(deck, ctx).rating, buys: buysOf(deck, owned, ctx.db),
});

/** The best deck from owned cards only (basic lands are free), and the best deck with no limit. */
export function eagerTiers(commander: string, ctx: EngineContext, owned: Set<string>, bracket: Bracket): { owned: TierDeck; unlimited: TierDeck } {
  const base = autoBuild(shell(commander, bracket), ctx, opts(owned, true));
  const free = autoBuild(shell(commander, bracket), ctx, opts(owned, false));
  return { owned: tier(0, base, ctx, owned), unlimited: tier(null, free, ctx, owned) };
}

/**
 * Best from collection on MTG Arena (`ctx.db` a Brawl database): the best deck from owned cards
 * only, the best deck within the wildcards the player has ("Only what I can craft"), and the best
 * deck from the whole Arena pool. Each says the wildcards it needs per rarity.
 */
export function wildcardTiers(
  commander: string, ctx: EngineContext, owned: Set<string>, bracket: Bracket, wildcards: Wildcards,
): { owned: TierDeck; crafted: TierDeck; unlimited: TierDeck } {
  const make = (kind: 'owned' | 'crafted' | 'unlimited', deck: Deck): TierDeck => ({
    ...tier(kind === 'owned' ? 0 : null, deck, ctx, owned), kind, wildcards: wildcardsNeeded(deck, ctx.db, owned),
  });
  // Each build is greedy, so a looser tier's own build can rate below a tighter one; then the
  // tighter tier's deck (which the looser limits also allow) is the looser tier's best. On a tie
  // the tighter deck stays too: no wildcards spent for no gain.
  const atLeast = (kind: 'crafted' | 'unlimited', built: Deck, floor: TierDeck): TierDeck => {
    const t = make(kind, built);
    return t.rating > floor.rating ? t : { ...floor, cap: null, kind };
  };
  const ownedTier = make('owned', autoBuild(shell(commander, bracket), ctx, opts(owned, true)));
  const crafted = atLeast('crafted', autoBuild(shell(commander, bracket), ctx, opts(owned, false, { wildcards })), ownedTier);
  const unlimited = atLeast('unlimited', autoBuild(shell(commander, bracket), ctx, opts(owned, false)), crafted);
  return { owned: ownedTier, crafted, unlimited };
}

/**
 * "With up to N buys": the owned-only deck improved with the whole pool open, taking the improve
 * run's swaps in order and skipping every swap whose incoming card would be buy number N + 1. A
 * commander that is not owned is itself one buy and comes off each budget.
 */
export function buyTiers(base: Deck, ctx: EngineContext, owned: Set<string>, caps: readonly number[] = BUY_TIERS): TierDeck[] {
  const { db } = ctx;
  const most = Math.max(0, ...caps);
  const swaps = most > 0 ? improveDeck(base, ctx, opts(owned, false, { goals: { maxSwaps: 40 } })) : [];
  const fixed = buysOf(base, owned, db).length; // an unowned commander
  return caps.map((cap) => {
    let deck = base;
    let bought = fixed;
    for (const s of swaps) {
      const card = db.get(s.in);
      const buy = !!card && !owned.has(s.in) && !isBasicLand(card);
      if (buy && bought >= cap) continue;
      const next = applySwaps(deck, [s]);
      if (next === deck) continue;
      deck = next;
      if (buy) bought++;
    }
    return tier(cap, deck, ctx, owned);
  });
}

// ---- 60-card constructed formats: archetypes in place of commanders ------------------------------

const COLOR_ORDER: readonly Color[] = ['W', 'U', 'B', 'R', 'G'];
const COLOR_WORD: Record<Color, string> = { W: 'White', U: 'Blue', B: 'Black', R: 'Red', G: 'Green' };
/** Owned nonland copies in an archetype's colours (at most four of a card) under which it is not listed: it could not fill a deck's 36 spell slots. */
export const ARCHETYPE_MIN_COPIES = 24;
/** ...and each of its colours must bring at least this many copies of its own (colourless cards alone are not a red deck). */
export const ARCHETYPE_MIN_PER_COLOUR = 8;
/** Owned copies on a theme (strength 0.5 or more) from which the archetype is built around it. */
export const ARCHETYPE_THEME_COPIES = 12;

/** A deck to look for in a constructed format: one or two colours and, when the collection supports one, a theme. */
export interface Archetype {
  /** Stable id: the colours, e.g. 'R' or 'RG'. */
  key: string;
  colors: Color[];
  /** 'Mono-Red', 'Red-Green'. */
  title: string;
  /** The theme the owned cards of those colours support best, or null. */
  theme: AxisId | null;
  /** Owned nonland copies in the colours (at most four of a card). */
  copies: number;
}

/**
 * The archetypes a collection can field in the database's constructed format: each of the five
 * mono-colour and ten two-colour combinations whose owned, legal nonland cards come to at least
 * `ARCHETYPE_MIN_COPIES` copies (and `ARCHETYPE_MIN_PER_COLOUR` of each colour's own cards), with the theme most of those copies share. Colourless cards count for every archetype.
 */
export function constructedArchetypes(db: CardDb, ownedQty: ReadonlyMap<string, number>): Archetype[] {
  const cards: { card: Card; qty: number; axes: [AxisId, number][] }[] = [];
  for (const [id, qty] of ownedQty) {
    const card = db.get(id);
    const f = card ? db.features(id) : undefined;
    if (!card || !f || qty < 1 || !isLegalIn(card, db) || isLandCard(f)) continue;
    const axes: [AxisId, number][] = [];
    for (const [axis, a] of Object.entries(f.axes)) if (axis !== 'typal' && Math.max(a.e, a.p) >= 0.5) axes.push([axis, Math.max(a.e, a.p)]);
    cards.push({ card, qty: Math.min(4, Math.floor(qty)), axes });
  }
  const combos: Color[][] = [];
  for (let i = 0; i < COLOR_ORDER.length; i++) {
    combos.push([COLOR_ORDER[i]!]);
    for (let j = i + 1; j < COLOR_ORDER.length; j++) combos.push([COLOR_ORDER[i]!, COLOR_ORDER[j]!]);
  }
  const out: Archetype[] = [];
  for (const colors of combos) {
    let copies = 0;
    const own: Record<string, number> = {};
    const themes = new Map<AxisId, number>();
    for (const { card, qty, axes } of cards) {
      if (card.colorIdentity.some((c) => !colors.includes(c))) continue;
      copies += qty;
      for (const c of card.colorIdentity) own[c] = (own[c] ?? 0) + qty;
      for (const [axis, strength] of axes) themes.set(axis, (themes.get(axis) ?? 0) + qty * strength);
    }
    if (copies < ARCHETYPE_MIN_COPIES) continue;
    if (colors.some((c) => (own[c] ?? 0) < ARCHETYPE_MIN_PER_COLOUR)) continue;
    const best = [...themes].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))[0];
    out.push({
      key: colors.join(''), colors,
      title: colors.length === 1 ? `Mono-${COLOR_WORD[colors[0]!]}` : colors.map((c) => COLOR_WORD[c]).join('-'),
      theme: best && best[1] >= ARCHETYPE_THEME_COPIES ? best[0] : null,
      copies,
    });
  }
  return out;
}

/** The empty deck an archetype is built from: its colours and, with `themed`, its theme at full weight. */
export function archetypeShell(a: Archetype, format: Deck['arenaFormat'], themed: boolean): Deck {
  const theme: Record<AxisId, number> | null = themed && a.theme
    ? { [a.theme]: 1, ...(a.theme.startsWith('typal:') ? { typal: 0.8 } : {}) }
    : null;
  return {
    id: null, name: '', commanders: [], companion: null, chosenColor: null, main: [], targetBracket: 3, themeWeights: theme,
    colors: [...a.colors], ...(format ? { arenaFormat: format } : {}),
  };
}

/** The cards of a constructed deck that need crafting: more copies in the deck than the collection holds (basic lands are free). */
export function craftsOf(deck: Deck, ownedQty: ReadonlyMap<string, number>, db: CardDb): string[] {
  return copiesToCraft(deck, db, ownedQty).map((l) => l.oracleId);
}

/**
 * One tier of an archetype, as in `wildcardTiers`: 'owned' uses only the copies the collection
 * holds, 'crafted' adds copies within the wildcards, 'unlimited' draws on the whole pool. Wildcards
 * are counted by copies.
 */
export function constructedTier(
  kind: 'owned' | 'crafted' | 'unlimited', shellDeck: Deck, ctx: EngineContext, ownedQty: ReadonlyMap<string, number>, wildcards: Wildcards,
): TierDeck {
  const owned = new Set(ownedQty.keys());
  const deck = autoBuild(shellDeck, ctx, {
    ownedOnly: kind === 'owned', owned, ownedQty, maxPriceUsd: null, seed: 1, ...(kind === 'crafted' ? { wildcards } : {}),
  });
  return {
    cap: kind === 'owned' ? 0 : null, deck, rating: rateDeck(deck, ctx).rating, buys: craftsOf(deck, ownedQty, ctx.db), kind,
    wildcards: wildcardsNeededByCopies(deck, ctx.db, ownedQty),
  };
}

/** A looser tier never rates below the tighter one: its own greedy build is kept only when it is better. */
export function tierAtLeast(built: TierDeck, floor: TierDeck): TierDeck {
  return built.rating > floor.rating ? built : { ...floor, cap: null, kind: built.kind };
}
