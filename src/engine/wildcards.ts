import { isBasicLand } from './rules';
import type { ArenaRarity, Card, CardDb, Deck, Wildcards } from './types';

/** Arena rarities, cheapest first. */
export const RARITIES: readonly ArenaRarity[] = ['common', 'uncommon', 'rare', 'mythic'];
export const ZERO_WILDCARDS: Readonly<Wildcards> = { common: 0, uncommon: 0, rare: 0, mythic: 0 };

/**
 * The wildcard rarity this card costs to put in a deck: its Arena rarity when it is not owned, is
 * on Arena and is not a basic land (basics are free on Arena); null when it costs nothing (or
 * cannot be crafted at all, which legality reports).
 */
export function wildcardFor(card: Card, owned: ReadonlySet<string>): ArenaRarity | null {
  if (owned.has(card.oracleId) || isBasicLand(card)) return null;
  return card.arenaRarity ?? null;
}

/**
 * Wildcards a deck needs: one per different card that is not owned (commanders and companion
 * included), by the rarity of its cheapest Arena printing. A card with more copies (Relentless
 * Rats) counts once.
 */
export function wildcardsNeeded(deck: Deck, db: CardDb, owned: ReadonlySet<string>): Wildcards {
  const need: Wildcards = { ...ZERO_WILDCARDS };
  for (const line of toCraft(deck, db, owned)) need[line.rarity]++;
  return need;
}

export interface CraftCopies { oracleId: string; rarity: ArenaRarity; copies: number; set: string | null; number: string | null }

/**
 * The copies a deck needs beyond what the collection holds, card by card (deck order): a 60-card
 * constructed deck plays up to four of a card, and every copy past the owned ones costs one
 * wildcard of the card's Arena rarity. Basic lands are free; a card not on Arena is left to legality.
 */
export function copiesToCraft(deck: Deck, db: CardDb, ownedQty: ReadonlyMap<string, number>): CraftCopies[] {
  const want = new Map<string, number>();
  for (const id of deck.commanders) want.set(id, (want.get(id) ?? 0) + 1);
  if (deck.companion) want.set(deck.companion, (want.get(deck.companion) ?? 0) + 1);
  for (const e of deck.main) if (e.qty >= 1) want.set(e.oracleId, (want.get(e.oracleId) ?? 0) + Math.floor(e.qty));
  const out: CraftCopies[] = [];
  for (const [id, qty] of want) {
    const card = db.get(id);
    if (!card || isBasicLand(card) || !card.arenaRarity) continue;
    const copies = qty - Math.max(0, ownedQty.get(id) ?? 0);
    if (copies > 0) out.push({ oracleId: id, rarity: card.arenaRarity, copies, set: card.arenaPrinting?.set ?? null, number: card.arenaPrinting?.number ?? null });
  }
  return out;
}

/** Wildcards a deck needs counted by copies (`copiesToCraft`): the constructed formats' count. */
export function wildcardsNeededByCopies(deck: Deck, db: CardDb, ownedQty: ReadonlyMap<string, number>): Wildcards {
  const need: Wildcards = { ...ZERO_WILDCARDS };
  for (const line of copiesToCraft(deck, db, ownedQty)) need[line.rarity] += line.copies;
  return need;
}

/** What is left of `have` after `need`, never below 0. */
export function wildcardsLeft(have: Wildcards, need: Wildcards): Wildcards {
  const out: Wildcards = { ...ZERO_WILDCARDS };
  for (const r of RARITIES) out[r] = Math.max(0, (have[r] ?? 0) - (need[r] ?? 0));
  return out;
}

/** The rarities a deck needs more wildcards of than the player has. */
export function overBudget(need: Wildcards, have: Wildcards): ArenaRarity[] {
  return RARITIES.filter((r) => need[r] > (have[r] ?? 0));
}

export interface CraftLine {
  oracleId: string; rarity: ArenaRarity; set: string | null; number: string | null;
  /** Copies to craft (a constructed deck, counted by copies); absent means one. */
  copies?: number;
}

/** The deck's cards to craft, in deck order (commanders first): each with its rarity and the Arena printing to craft. */
export function toCraft(deck: Deck, db: CardDb, owned: ReadonlySet<string>): CraftLine[] {
  const out: CraftLine[] = [];
  const seen = new Set<string>();
  for (const id of [...deck.commanders, deck.companion, ...deck.main.filter((e) => e.qty >= 1).map((e) => e.oracleId)]) {
    if (!id || seen.has(id)) continue;
    seen.add(id);
    const card = db.get(id);
    const rarity = card ? wildcardFor(card, owned) : null;
    if (!card || !rarity) continue;
    out.push({ oracleId: id, rarity, set: card.arenaPrinting?.set ?? null, number: card.arenaPrinting?.number ?? null });
  }
  return out;
}
