import { constructedColors, deckSizeFor, formatLabel, formatOf, libraryShareOf } from '../format';
import { copyLimitIn, deckCounts, hasType, isBasicLand, validateDeck } from '../rules';
import { createScorer } from '../scoring';
import { isLandCard, summarizeDeck } from '../summary';
import { coverageRoles, roleNeeds } from '../targets';
import type { ArenaRarity, BuildOptions, Card, Color, Deck, EngineContext, Role, Wildcards } from '../types';
import { wildcardsLeft, wildcardsNeeded, wildcardsNeededByCopies } from '../wildcards';
import { addBasics, finalTargets } from './auto';
import { planBonus, tallyDeck } from './plan';
import { COLORS, addCard, buildPool, deckCount, qtyOf, removeCard } from './pool';
import type { Candidate, Pool } from './pool';

/**
 * The build loop of the 60-card constructed formats (Standard, Alchemy, Pioneer, Historic,
 * Timeless). It shares the pool, the scorer, the targets and the mana maths with the commander
 * formats; what differs is that there is no commander and a card comes in up to four copies:
 *
 * 1. Spells, one copy at a time: each pick is the best-scoring card for the deck as it stands. A
 *    card already in the deck gets `PLAYSET_BONUS`, so the best cards are filled to their playset
 *    before the next card starts; roles at the top of their band take no more copies.
 * 2. Lands up to the target from the deck's own curve (22-26): lands that make two or more of the
 *    deck's colours first (up to four each, inside the tapland cap), then basics split by the
 *    colour sources the spells need (Karsten's numbers, `addBasics`).
 * 3. The land count is held against the finished deck's own target once more.
 *
 * Copies never pass what the options allow: with `ownedOnly`, the copies the collection holds
 * (`BuildOptions.ownedQty`; basic lands are free); with `wildcards`, each copy past the owned ones
 * costs one wildcard of the card's rarity.
 */

/** Points a card already in the deck gets for its next copy: consistency is playsets of the best cards. */
export const PLAYSET_BONUS = 6;
/** Copies of a card the build takes at most, by shape: a legendary permanent or a five-drop three, a six-drop two. */
const LEGEND_COPIES = 3;
const FIVE_DROP_COPIES = 3;
const SIX_DROP_COPIES = 2;
/** Coverage entries kept at or under the top of their band (as in the commander fill). */
const CAPPED_ROLES: readonly Role[] = ['ramp', 'draw', 'wipe', 'tutor', 'spot-removal', 'graveyard-hate', 'protection', 'recursion'];
const QUOTA_ROLES: readonly Role[] = [...CAPPED_ROLES, 'win-condition'];
/** Most nonbasic lands by number of colours (0..5), for a 99-card library; scaled to 60. */
const NONBASIC_CAP = [8, 4, 16, 22, 27, 31];
/** Nonland cards whose colours pick the deck's two colours when none were given. */
const COLOUR_SAMPLE = 40;
/** How far from its own land target the finished deck may end. */
const SETTLE_WITHIN = 1;

const finite = (n: unknown): number => (typeof n === 'number' && Number.isFinite(n) ? n : 0);

/** How many copies the options let a build hold of each card, and what is spent as copies go in. */
interface Budget {
  /** Copies of the card the deck may hold in all (the copies already in it included). */
  cap(card: Card, held: number): number;
  /**
   * Reads the wildcards left off the deck as it stands (the same count the deck page reports,
   * `wildcardsNeededByCopies`). Called before every pick, so the budget can never drift from the deck.
   */
  sync(deck: Deck): void;
}

function makeBudget(start: Deck, ctx: EngineContext, opts: BuildOptions): Budget {
  const { db } = ctx;
  const ownedQty = opts.ownedQty ?? null;
  const owned = opts.owned ?? new Set<string>();
  // Without copy counts an owned card counts as owned in any number (the caller knows no better).
  const ownedCopies = (id: string): number => (ownedQty ? Math.max(0, ownedQty.get(id) ?? 0) : owned.has(id) ? Infinity : 0);
  const shape = (card: Card): number => {
    if (hasType(card, 'Land')) return hasType(card, 'Legendary') ? 1 : 4;
    const legend = hasType(card, 'Legendary') && !hasType(card, 'Instant') && !hasType(card, 'Sorcery');
    if (card.cmc >= 6) return SIX_DROP_COPIES;
    if (card.cmc >= 5) return legend ? SIX_DROP_COPIES : FIVE_DROP_COPIES;
    return legend ? LEGEND_COPIES : 4;
  };
  let left: Wildcards | null = null;
  if (opts.wildcards && !opts.ownedOnly) {
    const need = ownedQty ? wildcardsNeededByCopies(start, db, ownedQty) : wildcardsNeeded(start, db, owned);
    left = wildcardsLeft(opts.wildcards, need);
  }
  const rarityOf = (card: Card): ArenaRarity | null => card.arenaRarity ?? null;
  return {
    cap(card, held) {
      const limit = copyLimitIn(card, db);
      if (isBasicLand(card)) return limit;
      let cap = Math.min(limit, Number.isFinite(limit) && limit > 4 ? limit : shape(card));
      const have = ownedCopies(card.oracleId);
      if (opts.ownedOnly) cap = Math.min(cap, have);
      else if (left) {
        const r = rarityOf(card);
        // Owned copies are free; each copy past them needs a wildcard still in hand.
        const free = Math.max(have, held);
        cap = Math.min(cap, free + (r ? left[r] : 0));
      }
      return cap;
    },
    sync(deck) {
      if (!left || !opts.wildcards) return;
      left = wildcardsLeft(opts.wildcards, ownedQty ? wildcardsNeededByCopies(deck, db, ownedQty) : wildcardsNeeded(deck, db, owned));
    },
  };
}

/** The two colours most of the pool's best spells share, for a deck that was given none. */
function pickColours(pool: Pool): Color[] {
  const weight: Record<Color, number> = { W: 0, U: 0, B: 0, R: 0, G: 0 };
  for (const c of pool.nonland.slice(0, COLOUR_SAMPLE)) for (const k of c.card.colorIdentity) weight[k] += c.base;
  const ranked = [...COLORS].sort((a, b) => weight[b] - weight[a] || COLORS.indexOf(a) - COLORS.indexOf(b)).filter((c) => weight[c] > 0);
  const top = ranked.slice(0, 2);
  return COLORS.filter((c) => top.includes(c));
}

function fillSpells(start: Deck, ctx: EngineContext, pool: Pool, budget: Budget, slots: number, strict: boolean): Deck {
  let deck = start;
  const keys = new Map<string, Role[]>();
  const keysOf = (c: Candidate): Role[] => {
    let hit = keys.get(c.card.oracleId);
    if (!hit) keys.set(c.card.oracleId, (hit = coverageRoles(c.card, c.f, ctx.db.tagSlugs?.(c.card.oracleId) ?? [], pool.plan.bracket)));
    return hit;
  };
  const cands = pool.nonland;
  for (let i = 0; i < slots && cands.length > 0; i++) {
    const counts = deckCounts(deck);
    budget.sync(deck);
    const scorer = createScorer(deck, ctx);
    const summary = summarizeDeck(deck, ctx.db);
    const targets = finalTargets(deck, ctx, pool);
    const under = new Set<Role>();
    const full = new Set<Role>();
    let owed = 0;
    for (const n of roleNeeds(deck, ctx, { summary, targets })) {
      if (!QUOTA_ROLES.includes(n.role)) continue;
      if (n.count < n.band.lo) { owed += n.band.lo - n.count; under.add(n.role); }
      if (n.count >= n.band.hi && CAPPED_ROLES.includes(n.role)) full.add(n.role);
    }
    const mustFill = under.size > 0 && owed >= slots - i;
    const tally = tallyDeck(deck, ctx, pool.plan);
    // Not a lasting filter: a copy the deck gives back later (the land settle) frees its wildcard again.
    const open = cands.filter((c) => (counts.get(c.card.oracleId) ?? 0) < budget.cap(c.card, counts.get(c.card.oracleId) ?? 0));
    const pick = (strictness: 0 | 1 | 2): Candidate | null => {
      let best: Candidate | null = null;
      let bestScore = -Infinity;
      for (const c of open) {
        if (strictness === 2 && mustFill && !keysOf(c).some((r) => under.has(r))) continue;
        if (strictness >= 1 && keysOf(c).some((r) => full.has(r))) continue;
        const bonus = planBonus(c.kind, tally, pool.plan);
        if (bonus === null) continue;
        const s = scorer.score(c.card);
        if (s.gate) continue;
        const held = counts.get(c.card.oracleId) ?? 0;
        const v = s.score + c.jitter + c.adjust + bonus + (held > 0 ? PLAYSET_BONUS : 0);
        if (v > bestScore || (v === bestScore && best !== null && c.card.oracleId < best.card.oracleId)) { bestScore = v; best = c; }
      }
      return best;
    };
    const chosen = pick(2) ?? pick(1) ?? (strict ? null : pick(0));
    if (!chosen) break;
    deck = addCard(deck, chosen.card.oracleId);
  }
  return deck;
}

/** Lands up to `slots`: fixing lands of the deck's colours (inside the tapland and nonbasic caps), then basics. */
function fillManaBase(start: Deck, ctx: EngineContext, pool: Pool, budget: Budget, slots: number): Deck {
  let deck = start;
  if (slots <= 0) return deck;
  const nColors = pool.identity.length;
  const hasBasics = (nColors === 0 ? [pool.basics.C] : pool.identity.map((c) => pool.basics[c])).some((b) => b !== undefined);
  const share = libraryShareOf(formatOf(ctx.db));
  const nonbasicCap = Math.round(NONBASIC_CAP[Math.min(5, nColors)]! * share);
  // Every colour keeps a few basics: they are free, untapped and what the split below works with.
  const reserve = hasBasics ? Math.min(slots, nColors * 2) : 0;
  const room = hasBasics ? Math.max(0, Math.min(nonbasicCap, slots - reserve)) : slots;
  const tapCap = finalTargets(deck, ctx, pool).taplandCap;
  let taplands = finite(summarizeDeck(deck, ctx.db).taplands);
  let picked = 0;
  if (nColors >= 2) {
    const scorer = createScorer(deck, ctx);
    for (const c of pool.fixers) {
      if (picked >= room) break;
      if (scorer.score(c.card).gate) continue;
      const tap = finite(c.f.taplandWeight);
      for (;;) {
        budget.sync(deck);
        const held = deckCounts(deck).get(c.card.oracleId) ?? 0;
        if (picked >= room || held >= budget.cap(c.card, held)) break;
        if (tap > 0 && taplands + tap > tapCap) break;
        deck = addCard(deck, c.card.oracleId);
        taplands += tap;
        picked++;
      }
    }
  }
  return addBasics(deck, ctx, pool, slots - picked);
}

/** The unlocked main-deck card the scorer likes least among those `pick` accepts (one copy of it goes). */
function weakest(deck: Deck, ctx: EngineContext, keep: ReadonlySet<string>, pick: (card: Card, land: boolean) => boolean): string | null {
  const scorer = createScorer(deck, ctx);
  let worst: string | null = null;
  let worstScore = Infinity;
  for (const e of deck.main) {
    if (e.locked || keep.has(e.oracleId) || qtyOf(e) < 1) continue;
    const card = ctx.db.get(e.oracleId);
    const f = card ? ctx.db.features(e.oracleId) : undefined;
    if (!card || !f || !pick(card, isLandCard(f))) continue;
    const s = scorer.score(card).score;
    if (s < worstScore || (s === worstScore && worst !== null && e.oracleId < worst)) { worstScore = s; worst = e.oracleId; }
  }
  return worst;
}

/**
 * Builds or fills a 60-card constructed deck (see the file comment). `keep` holds the cards that
 * must stay (the locked ones, or every card of a deck being filled). Returns the deck with its
 * colours set; `notes` gets what had to give.
 */
export function buildConstructed(start0: Deck, keep: Set<string>, ctx: EngineContext, opts: BuildOptions, notes: string[]): Deck {
  const { db } = ctx;
  const label = formatLabel(formatOf(db));
  const size = deckSizeFor(db);
  let start: Deck = { ...start0 };
  if (start.companion) {
    notes.push(`${db.get(start.companion)?.name ?? 'The companion'} was dropped as companion: companions are not supported for ${label} decks in this version.`);
    start = { ...start, companion: null };
  }
  if (start.commanders.length > 0) {
    notes.push(`A ${label} deck has no commander: ${start.commanders.map((id) => db.get(id)?.name ?? 'the commander').join(' and ')} was left out of the command zone.`);
    start = { ...start, commanders: [] };
  }
  if (!constructedColors(start, db).known) {
    const colours = pickColours(buildPool(start, ctx, opts));
    start = { ...start, colors: colours };
    notes.push(colours.length > 0
      ? `No colours were set, so the deck was built in the two the best cards share (${colours.join('')}).`
      : 'No colours were set and no coloured card is available, so the deck is colourless.');
  } else if (!Array.isArray(start.colors)) {
    start = { ...start, colors: constructedColors(start, db).colors };
  }
  if (deckCount(start) >= size) return start;

  const pool = buildPool(start, ctx, opts);
  const budget = makeBudget(start, ctx, opts);
  const free = (d: Deck) => size - deckCount(d);
  const landSlots = (d: Deck) => Math.min(free(d), Math.max(0, Math.round(finalTargets(d, ctx, pool).lands - summarizeDeck(d, db).landsEffective)));

  let deck = start;
  // Spells in two passes, so the land target is read again from the cards chosen.
  deck = fillSpells(deck, ctx, pool, budget, Math.max(0, free(deck) - landSlots(deck) - 4), true);
  deck = fillSpells(deck, ctx, pool, budget, Math.max(0, free(deck) - landSlots(deck)), true);
  // A thin pool (owned cards only) can run out of cards the role bands still take: any card then.
  if (free(deck) - landSlots(deck) > 0) deck = fillSpells(deck, ctx, pool, budget, free(deck) - landSlots(deck), false);
  deck = fillManaBase(deck, ctx, pool, budget, landSlots(deck));
  if (free(deck) > 0) deck = fillSpells(deck, ctx, pool, budget, free(deck), false);
  if (free(deck) > 0) deck = addBasics(deck, ctx, pool, free(deck));

  // The land target follows the curve of the spells that went in: one more look.
  for (let round = 0; round < 3 && free(deck) === 0; round++) {
    const s = summarizeDeck(deck, db);
    const gap = finalTargets(deck, ctx, pool).lands - s.landsEffective;
    if (Math.abs(gap) <= SETTLE_WITHIN) break;
    const out = weakest(deck, ctx, keep, (card, land) => (gap > 0 ? !land : land && isBasicLand(card)));
    if (!out) break;
    const without = removeCard(deck, out);
    const next = gap > 0 ? addBasics(without, ctx, pool, 1) : fillSpells(without, ctx, pool, budget, 1, false);
    if (deckCount(next) !== size) break;
    deck = next;
  }

  const short = size - deckCount(deck);
  if (short > 0) {
    notes.push(opts.ownedOnly
      ? `The collection holds too few ${label}-legal cards in ${pool.identity.join('') || 'these colours'} to reach ${size}: the deck is ${short} short.`
      : `The pool holds too few cards in ${pool.identity.join('') || 'these colours'} to reach ${size}: the deck is ${short} short.`);
  }
  const broken = validateDeck(deck, db).filter((v) => v.code !== 'size');
  for (const v of broken) notes.push(v.message);
  return deck;
}
