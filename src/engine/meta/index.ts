import { isLegalIn } from '../format';
import { isBasicLand } from '../rules';
import type { ArenaRarity, CardDb, ConstructedFormat, Deck, DeckEntry, Wildcards } from '../types';
import { RARITIES, ZERO_WILDCARDS, copiesToCraft, overBudget } from '../wildcards';

/**
 * The metagame of a 60-card constructed format: the archetypes players win with, each with one
 * full main-deck list and its share of the field. Pure: the pages are fetched by the ingest step
 * (`src/ingest/meta.ts`) and parsed here; what the collection holds of each list and which cards
 * are worth crafting are computed here too.
 *
 * Source: MTGTop8 (mtgtop8.com), whose robots.txt allows fetching with a crawl delay of 5 seconds.
 * Its lists are tournament lists (mostly best-of-three, MTG Online and paper), not Arena best-of-one
 * ladder lists: only the main deck is read, and a card that is not on Arena is reported.
 */

/** The formats MTGTop8 tracks among Arena's constructed ones, with its own format code. Timeless is not tracked there. */
export const META_FORMAT_CODE: Partial<Record<ConstructedFormat, string>> = { standard: 'ST', pioneer: 'PI', historic: 'HI', alchemy: 'ALCH' };
export const META_SOURCE = 'MTGTop8';
export const META_SOURCE_URL = 'https://www.mtgtop8.com';
/** Seconds between two requests: the crawl delay the source's robots.txt asks for. */
export const META_CRAWL_DELAY_S = 5;

export interface MetaArchetypeRef {
  /** The source's archetype id. */
  id: string;
  /** The metagame period id the share was read for. */
  meta: string;
  name: string;
  /** Share of the field in percent (the source rounds to whole percents). */
  share: number;
}
export interface MetaFormatPage {
  /** The period the shares cover, as the page names it ("Last 2 Weeks"); null when the page does not say. */
  period: string | null;
  /** Decks the shares were counted over; null when the page does not say. */
  decks: number | null;
  /** Archetypes in page order (the source lists them by family, largest first within each). */
  archetypes: MetaArchetypeRef[];
}

const unescape = (s: string): string =>
  s.replace(/&amp;/g, '&').replace(/&#0?39;|&apos;/g, "'").replace(/&quot;/g, '"').replace(/&nbsp;/g, ' ').replace(/\s+/g, ' ').trim();

/**
 * Reads a format's metagame page (`/format?f=PI`): every archetype link with the percentage shown
 * under it. An archetype listed twice keeps its first entry; one without a readable share is skipped.
 */
export function parseMetaFormatPage(html: string): MetaFormatPage {
  const archetypes: MetaArchetypeRef[] = [];
  const seen = new Set<string>();
  const link = /<a href=["']?\/?archetype\?a=(\d+)&(?:amp;)?meta=(\d+)&(?:amp;)?f=[A-Z]+["']?>([^<]+)<\/a>/g;
  for (let m = link.exec(html); m; m = link.exec(html)) {
    const [, id, meta, rawName] = m;
    if (seen.has(id!)) continue;
    // The share sits in the block right after the link, before the next archetype's link.
    const rest = html.slice(link.lastIndex, link.lastIndex + 600);
    const next = rest.search(/archetype\?a=\d+/);
    // The text of an element (">10 %<"), not a width in a style attribute ("width:48%").
    const share = />\s*(\d+(?:\.\d+)?)\s*%\s*</.exec(next >= 0 ? rest.slice(0, next) : rest);
    if (!share) continue;
    seen.add(id!);
    archetypes.push({ id: id!, meta: meta!, name: unescape(rawName!), share: Number(share[1]) });
  }
  const decks = /(\d[\d,]*)\s+decks\b/.exec(html);
  const period = /onclick="ToggleMetaList\(\);"><div[^>]*>([^<]+)<\/div>/.exec(html);
  return {
    period: period ? unescape(period[1]!) : null,
    decks: decks ? Number(decks[1]!.replace(/,/g, '')) : null,
    archetypes,
  };
}

export interface MetaDeckRef { event: string; deck: string; name: string; date: string | null }

/** Reads an archetype page (`/archetype?a=981&meta=194&f=PI`): its decks, most recent first as the page lists them. */
export function parseMetaArchetypePage(html: string): MetaDeckRef[] {
  const out: MetaDeckRef[] = [];
  const seen = new Set<string>();
  const row = /<a href=["']?\/?event\?e=(\d+)&(?:amp;)?d=(\d+)&(?:amp;)?f=[A-Z]+["']?>([^<]*)<\/a>([\s\S]{0,700}?)<\/tr>/g;
  for (let m = row.exec(html); m; m = row.exec(html)) {
    if (seen.has(m[2]!)) continue;
    seen.add(m[2]!);
    const date = /<td[^>]*>(\d{2}\/\d{2}\/\d{2})<\/td>/.exec(m[4] ?? '');
    out.push({ event: m[1]!, deck: m[2]!, name: unescape(m[3]!), date: date ? date[1]! : null });
  }
  return out;
}

/** One archetype of a format's metagame as stored: the list is the source's own text (`<qty> <name>` lines, "Sideboard" after the main deck). */
export interface MetaDeckRow {
  format: ConstructedFormat;
  archetype: string;
  name: string;
  share: number;
  list: string;
  sourceUrl: string;
  fetchedAt: string;
}

export interface MetaDeckStatus {
  archetype: string;
  name: string;
  share: number;
  sourceUrl: string;
  /** The main deck, ready to save (`arenaFormat` set, colours left to be read off the cards). */
  deck: Deck;
  /** Cards in the main deck, and how many of those copies the collection already holds (basic lands count as held). */
  cards: number;
  ownedCopies: number;
  /** The copies still to craft, card by card, and the wildcards they come to per rarity. */
  missing: { oracleId: string; rarity: ArenaRarity; copies: number }[];
  needed: Wildcards;
  /** Rarities the deck needs more wildcards of than the player has; empty means it can be finished now. */
  over: ArenaRarity[];
  within: boolean;
  /** Lines of the list that named no known card, and cards that are not on Arena or not legal in the format (names). */
  unresolved: string[];
  notPlayable: string[];
}

/**
 * What the collection holds of a meta deck, by copies: a deck plays up to four of a card, the
 * collection may hold fewer, and each missing copy costs one wildcard of the card's Arena rarity
 * (`copiesToCraft`, the same count as the deck page's). Basic lands are free.
 */
export function metaDeckStatus(
  row: Pick<MetaDeckRow, 'archetype' | 'name' | 'share' | 'sourceUrl' | 'format'>, main: readonly DeckEntry[], unresolved: readonly string[],
  db: CardDb, ownedQty: ReadonlyMap<string, number>, wildcards: Wildcards,
): MetaDeckStatus {
  const deck: Deck = {
    id: null, name: row.name, commanders: [], companion: null, chosenColor: null, main: main.map((e) => ({ ...e })), targetBracket: 3,
    themeWeights: null, arenaFormat: row.format,
  };
  let cards = 0;
  let ownedCopies = 0;
  const notPlayable: string[] = [];
  for (const e of main) {
    const card = db.get(e.oracleId);
    if (!card) continue;
    cards += e.qty;
    if (!isLegalIn(card, db)) notPlayable.push(card.name);
    ownedCopies += isBasicLand(card) ? e.qty : Math.min(e.qty, Math.max(0, ownedQty.get(e.oracleId) ?? 0));
  }
  // A card that cannot be played in the format is reported in `notPlayable`, never as something to craft.
  const missing = copiesToCraft(deck, db, ownedQty)
    .filter((l) => { const card = db.get(l.oracleId); return !!card && isLegalIn(card, db); })
    .map((l) => ({ oracleId: l.oracleId, rarity: l.rarity, copies: l.copies }));
  const needed: Wildcards = { ...ZERO_WILDCARDS };
  for (const m of missing) needed[m.rarity] += m.copies;
  const over = overBudget(needed, wildcards);
  return {
    archetype: row.archetype, name: row.name, share: row.share, sourceUrl: row.sourceUrl, deck, cards, ownedCopies, missing, needed, over,
    within: over.length === 0 && notPlayable.length === 0 && unresolved.length === 0,
    unresolved: [...unresolved], notPlayable,
  };
}

const total = (w: Wildcards): number => RARITIES.reduce((n, r) => n + w[r], 0);

/**
 * Cheapest to finish first: decks the wildcards in hand can finish, then by the rare and mythic
 * wildcards needed (the scarce ones), then by all wildcards needed, then the larger share of the
 * field. A list with a card that cannot be played on Arena in the format, or a line that was not
 * read, cannot be finished as it stands: those come last.
 */
export function rankMetaDecks(decks: readonly MetaDeckStatus[]): MetaDeckStatus[] {
  const blocked = (d: MetaDeckStatus): number => (d.notPlayable.length + d.unresolved.length > 0 ? 1 : 0);
  return [...decks].sort((a, b) =>
    Number(b.within) - Number(a.within)
    || blocked(a) - blocked(b)
    || (a.needed.rare + a.needed.mythic) - (b.needed.rare + b.needed.mythic)
    || total(a.needed) - total(b.needed)
    || b.share - a.share
    || a.name.localeCompare(b.name));
}

export interface CraftSuggestion {
  oracleId: string;
  rarity: ArenaRarity;
  /** Copies to craft to cover every listed deck that plays the card (the most any one of them is missing). */
  copies: number;
  /** Sum of the meta share (percent) of the archetypes that play it and miss copies. */
  share: number;
  /** Share weighted by copies: the sum over those archetypes of share x missing copies. What the list is ranked by. */
  score: number;
  /** The archetypes it unlocks, largest share first. */
  decks: string[];
}

/**
 * "What to craft": the cards the collection lacks, ranked by how much of the metagame they unlock.
 * A card's score is the sum, over the archetypes that play it, of the archetype's share times the
 * copies of it that archetype still misses; so a four-of in a 12% deck outranks a one-of in a 15% deck.
 */
export function craftSuggestions(decks: readonly MetaDeckStatus[]): CraftSuggestion[] {
  const by = new Map<string, CraftSuggestion & { shares: Map<string, number> }>();
  for (const d of decks) {
    for (const m of d.missing) {
      let s = by.get(m.oracleId);
      if (!s) by.set(m.oracleId, (s = { oracleId: m.oracleId, rarity: m.rarity, copies: 0, share: 0, score: 0, decks: [], shares: new Map() }));
      s.copies = Math.max(s.copies, m.copies);
      s.share += d.share;
      s.score += d.share * m.copies;
      s.shares.set(d.name, d.share);
    }
  }
  return [...by.values()]
    .map(({ shares, ...s }) => ({ ...s, decks: [...shares].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).map(([name]) => name) }))
    .sort((a, b) => b.score - a.score || b.share - a.share || RARITIES.indexOf(a.rarity) - RARITIES.indexOf(b.rarity) || (a.oracleId < b.oracleId ? -1 : 1));
}
