import type { Card, CardDb, Color, ConstructedFormat, Deck, Format, FormatLegality, Violation } from './types';

/** On MTG Arena (some printing is) and legal in Arena's 100-card Brawl. */
export function brawlPlayable(card: Card): boolean {
  return (card.arenaRarity ?? null) !== null && card.brawlLegality === 'legal';
}

/** On MTG Arena and legal in Arena's 60-card Standard Brawl. */
export function standardBrawlPlayable(card: Card): boolean {
  return (card.arenaRarity ?? null) !== null && card.standardBrawlLegality === 'legal';
}

/** MTG Arena's 60-card constructed formats, in the order menus list them. */
export const CONSTRUCTED_FORMATS: readonly ConstructedFormat[] = ['standard', 'alchemy', 'pioneer', 'historic', 'timeless'];

/** A 60-card constructed format: no commander, up to four copies of a card, no colour identity rule. */
export const isConstructedFormat = (format: Format | string | undefined | null): format is ConstructedFormat =>
  typeof format === 'string' && (CONSTRUCTED_FORMATS as readonly string[]).includes(format);

/** Scryfall's word on the card in a constructed format; absent data reads as 'not_legal'. */
export const constructedLegality = (card: Card, format: ConstructedFormat): FormatLegality => card.legalities?.[format] ?? 'not_legal';

/** On MTG Arena and legal (or restricted to one copy) in the constructed format. */
export function constructedPlayable(card: Card, format: ConstructedFormat): boolean {
  if ((card.arenaRarity ?? null) === null) return false;
  const status = constructedLegality(card, format);
  return status === 'legal' || status === 'restricted';
}

/** The format a card database answers for ('commander' unless it is a `formatCardDb` view). */
export const formatOf = (db: CardDb): Format => db.format ?? 'commander';

/** MTG Arena's two Brawl formats: one commander, no companion, Arena cards only. */
export const isBrawlFormat = (format: Format): boolean => format === 'brawl' || format === 'standardbrawl';

/** Every format played on MTG Arena: Arena cards only, wildcards instead of prices. */
export const isArenaFormat = (format: Format): boolean => isBrawlFormat(format) || isConstructedFormat(format);

/**
 * The 60-card formats (Standard Brawl and the constructed ones): tuned for one opponent, with no
 * brackets, no Game Changer limits and no EDHREC data.
 */
export const isSixtyFormat = (format: Format): boolean => format === 'standardbrawl' || isConstructedFormat(format);

/** Cards in a finished deck, commander included: 60 in Standard Brawl and constructed (a minimum there), 100 everywhere else. */
export const deckSizeOf = (format: Format): number => (isSixtyFormat(format) ? 60 : 100);

/**
 * Cards of a finished deck besides the commander, as a share of Commander's 99: what the 100-card
 * counts (role bands, land caps, creature targets) are scaled by. 59/99 in Standard Brawl; a
 * constructed deck has no commander, so all 60 of its cards count.
 */
export const librarySizeOf = (format: Format): number => deckSizeOf(format) - (isConstructedFormat(format) ? 0 : 1);
export const libraryShareOf = (format: Format): number => (isSixtyFormat(format) ? librarySizeOf(format) / 99 : 1);

/** `deckSizeOf` for the format a database answers for. */
export const deckSizeFor = (db: CardDb): number => deckSizeOf(formatOf(db));

/** The format's own name in messages. */
const FORMAT_LABEL: Record<Format, string> = {
  commander: 'Commander', brawl: 'Brawl', standardbrawl: 'Standard Brawl',
  standard: 'Standard', alchemy: 'Alchemy', pioneer: 'Pioneer', historic: 'Historic', timeless: 'Timeless',
};
export const formatLabel = (format: Format): string => FORMAT_LABEL[format] ?? 'Commander';

/**
 * Copies of one card a deck of this format may hold: Commander and Brawl follow the card
 * (`cardLimit`: one, or what its text allows); a constructed deck holds up to four, one of a
 * restricted card, and any number of a basic land or an "any number of cards named" card.
 */
export function formatCopyLimit(card: Card, format: Format, cardLimit: number): number {
  if (!isConstructedFormat(format)) return cardLimit;
  if (cardLimit > 1) return cardLimit;
  return constructedLegality(card, format) === 'restricted' ? 1 : 4;
}

const COLOR_ORDER: readonly Color[] = ['W', 'U', 'B', 'R', 'G'];
/**
 * The colours a constructed deck is built in: `deck.colors` when set, else the colours of the
 * cards in it (Scryfall's colour identity, lands left out so a utility land does not add one).
 * `known` is false for a deck with neither: nothing says yet what it will be.
 */
export function constructedColors(deck: Deck, db: CardDb): { colors: Color[]; known: boolean } {
  if (Array.isArray(deck.colors)) return { colors: COLOR_ORDER.filter((c) => deck.colors!.includes(c)), known: true };
  const set = new Set<Color>();
  let any = false;
  for (const e of deck.main) {
    if (!(e.qty >= 1)) continue;
    const card = db.get(e.oracleId);
    if (!card || /\bLand\b/.test(card.frontTypeLine ?? card.typeLine ?? '')) continue;
    any = true;
    for (const c of card.colorIdentity) set.add(c);
  }
  return { colors: COLOR_ORDER.filter((c) => set.has(c)), known: any };
}

/**
 * The bracket the engine tunes and gates for. Standard Brawl has no brackets and no Game Changer
 * limits, so it always reads as the middle one and `bracketGate` lets everything through there.
 */
export const bracketOf = (deck: { targetBracket: number }, db: CardDb): number =>
  isSixtyFormat(formatOf(db)) ? 3 : deck.targetBracket;

/** The bracket the rules gate for: Standard Brawl gates nothing, which reads as Bracket 5 (nothing is gated there). */
export const gateBracketOf = (deck: { targetBracket: number }, db: CardDb): number =>
  isSixtyFormat(formatOf(db)) ? 5 : Math.min(5, Math.max(1, Math.round(Number(deck.targetBracket) || 3)));

/**
 * The weights with one part dropped and its share spread over the others in proportion, in whole
 * numbers that still add up to the same total (largest remainders). Standard Brawl drops the
 * bracket part of the rating and of the card score this way.
 */
export function spreadWeights<K extends string>(weights: Readonly<Record<K, number>>, drop: K): Record<K, number> {
  const keys = (Object.keys(weights) as K[]).filter((k) => k !== drop);
  const total = (Object.values(weights) as number[]).reduce((a, b) => a + b, 0);
  const kept = keys.reduce((a, k) => a + weights[k], 0);
  const exact = keys.map((k) => ({ k, v: (weights[k] * total) / kept }));
  const out = {} as Record<K, number>;
  let left = total;
  for (const { k, v } of exact) { out[k] = Math.floor(v); left -= out[k]; }
  for (const { k } of [...exact].sort((a, b) => (b.v - Math.floor(b.v)) - (a.v - Math.floor(a.v)) || (a.k < b.k ? -1 : 1))) {
    if (left <= 0) break;
    out[k] += 1;
    left--;
  }
  out[drop] = 0;
  return out;
}

/** Fewest cards a package (a themed group of cards) needs in this format: 8 in 99 cards, 5 in 59. */
export const packageMinimum = (format: Format): number => Math.round((8 * (isSixtyFormat(format) ? 59 : 99)) / 99);

/** Whether the card may be in a deck of the database's format (meld results never). */
export function isLegalIn(card: Card, db: CardDb): boolean {
  if (card.isMeldResult) return false;
  const format = formatOf(db);
  if (format === 'standardbrawl') return standardBrawlPlayable(card);
  if (isConstructedFormat(format)) return constructedPlayable(card, format);
  return format === 'brawl' ? brawlPlayable(card) : card.legality === 'legal';
}

/** The violation for a card that `isLegalIn` refuses for legality (not for being a meld result). */
export function legalityViolation(card: Card, db: CardDb): Violation {
  const format = formatOf(db);
  if (!isArenaFormat(format)) return { code: 'banned', message: `${card.name} is banned in Commander.`, oracleIds: [card.oracleId] };
  if ((card.arenaRarity ?? null) === null) return { code: 'not-on-arena', message: `${card.name} is not on MTG Arena.`, oracleIds: [card.oracleId] };
  const status = isConstructedFormat(format) ? constructedLegality(card, format) : format === 'standardbrawl' ? card.standardBrawlLegality : card.brawlLegality;
  const label = formatLabel(format);
  return {
    code: 'banned',
    message: status === 'banned' ? `${card.name} is banned in ${label}.` : `${card.name} is not legal in ${label}.`,
    oracleIds: [card.oracleId],
  };
}

/**
 * The database seen under a format. 'commander' is the database itself. 'brawl' and 'standardbrawl'
 * are views over the same cards whose `all()` is that format's pool (every stored card on Arena and
 * legal in it, Commander-banned ones included) and whose cards report its playability in `legality`, so every
 * pool, legality check and scorer gate that reads the database follows Brawl. `cards` is every
 * stored card (`all()` of the base leaves banned ones out).
 */
export function formatCardDb<T extends CardDb>(base: T, cards: readonly Card[], format: Format): T {
  if (format === 'commander') return base;
  const playable = isConstructedFormat(format)
    ? (c: Card) => constructedPlayable(c, format)
    : format === 'standardbrawl' ? standardBrawlPlayable : brawlPlayable;
  const seen = new Map<string, Card>();
  const view = (c: Card): Card => {
    let v = seen.get(c.oracleId);
    if (!v) {
      v = { ...c, legality: playable(c) ? 'legal' : 'banned' };
      seen.set(c.oracleId, v);
    }
    return v;
  };
  const pool: readonly Card[] = cards.filter((c) => playable(c) && !c.isMeldResult).map(view);
  return {
    ...base,
    format,
    get: (oracleId: string) => {
      const c = base.get(oracleId);
      return c ? view(c) : undefined;
    },
    byName: (name: string) => {
      const c = base.byName(name);
      return c ? view(c) : undefined;
    },
    all: () => pool,
  };
}
