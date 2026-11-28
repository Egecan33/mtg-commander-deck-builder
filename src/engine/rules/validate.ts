import { deckSizeFor, formatLabel, formatOf, isBrawlFormat, isConstructedFormat } from '../format';
import type { CardDb, Deck, Violation } from '../types';
import { canLead, canPair, partnerKind } from './commander';
import { companionViolation } from './companion';
import { commanderCards, copyLimit, copyLimitIn, deckCounts, deckSize } from './copies';
import { cardFitsDeck, requiresColorChoice, rulebreakersOf } from './identity';

/**
 * The rules of MTG Arena's 60-card constructed formats (Standard, Alchemy, Pioneer, Historic,
 * Timeless): no commander, at least 60 cards with no maximum, at most four copies of a card (one of
 * a restricted card; basic lands and "any number of cards named" cards are exempt), every card on
 * Arena and legal in the format. No colour identity rule. Companions are not supported yet, so a
 * set companion is reported.
 */
function constructedViolations(deck: Deck, db: CardDb, counts: Map<string, number>): Violation[] {
  const out: Violation[] = [];
  const label = formatLabel(formatOf(db));
  const size = deckSizeFor(db);
  if (deck.commanders.length > 0) {
    const names = commanderCards(deck, db).map((c) => c.name);
    out.push({
      code: 'bad-commander',
      message: `A ${label} deck has no commander${names.length ? ` (${names.join(' and ')})` : ''}. Move it into the deck or remove it.`,
      oracleIds: [...deck.commanders],
    });
  }
  const cards = deckSize(deck);
  if (cards < size) {
    out.push({ code: 'size', message: `The deck has ${cards} cards; a ${label} deck needs at least ${size}.`, oracleIds: [] });
  }
  for (const [id, qty] of counts) {
    const c = db.get(id);
    if (!c) continue;
    const limit = copyLimitIn(c, db);
    if (qty > limit) {
      out.push({
        code: 'copies',
        message: limit === 1
          ? `${qty} copies of ${c.name}; it is restricted in ${label}, so a deck can have only one.`
          : `${qty} copies of ${c.name}; a deck can have up to ${limit}.`,
        oracleIds: [id],
      });
    }
    const v = cardFitsDeck(c, deck, db);
    if (v) out.push(v);
  }
  const companion = companionViolation(deck, db);
  if (companion) out.push(companion);
  return out;
}

/**
 * Every rule the deck breaks; an empty array means it is legal. Never throws: unknown cards are
 * reported as `unknown-card` and otherwise skipped, and an empty or half-built deck just gets
 * `no-commander` / `size`.
 */
export function validateDeck(deck: Deck, db: CardDb): Violation[] {
  const out: Violation[] = [];
  const DECK_SIZE = deckSizeFor(db);
  const counts = deckCounts(deck);

  for (const id of counts.keys()) {
    if (!db.get(id)) out.push({ code: 'unknown-card', message: `A card in the deck is not in the card database (${id}).`, oracleIds: [id] });
  }
  if (isConstructedFormat(formatOf(db))) return [...out, ...constructedViolations(deck, db, counts)];

  // Commanders
  const commanders = commanderCards(deck, db);
  if (deck.commanders.length === 0) {
    out.push({ code: 'no-commander', message: 'The deck has no commander.', oracleIds: [] });
  } else if (deck.commanders.length === 1) {
    const c = commanders[0];
    if (c && !canLead(c, formatOf(db))) {
      const background = !isBrawlFormat(formatOf(db)) && partnerKind(c).some((k) => k.kind === 'background');
      out.push({
        code: 'bad-commander',
        message: background
          ? `${c.name} is a Background: it can only be a second commander next to a "Choose a Background" commander.`
          : `${c.name} cannot be a commander.`,
        oracleIds: [c.oracleId],
      });
    }
  } else if (isBrawlFormat(formatOf(db))) {
    // Arena publishes "1 commander card" for Brawl: no partners or backgrounds.
    out.push({ code: 'bad-pair', message: `A ${formatLabel(formatOf(db))} deck has one commander.`, oracleIds: [...deck.commanders] });
  } else if (deck.commanders.length > 2) {
    out.push({ code: 'bad-pair', message: 'A deck can have at most two commanders.', oracleIds: [...deck.commanders] });
  } else if (commanders.length === 2 && !canPair(commanders[0], commanders[1])) {
    out.push({
      code: 'bad-pair',
      message: `${commanders[0].name} and ${commanders[1].name} cannot be commanders together.`,
      oracleIds: commanders.map((c) => c.oracleId),
    });
  }
  for (const c of commanders) {
    const v = cardFitsDeck(c, deck, db);
    if (v?.code === 'banned' || v?.code === 'not-on-arena') out.push(v);
  }
  // Only the mandatory choice (CR 903.4b) is a violation; Tolabow's extra colour is optional.
  if (requiresColorChoice(commanders) && !deck.chosenColor) {
    const who = commanders.filter((c) => requiresColorChoice([c]));
    out.push({
      code: 'needs-color',
      message: `${who.map((c) => c.name).join(' and ')} needs a chosen colour.`,
      oracleIds: who.map((c) => c.oracleId),
    });
  }

  // Size
  const size = deckSize(deck);
  const noMax = rulebreakersOf(deck).some((r) => r.noMaxSize);
  if (noMax ? size < DECK_SIZE : size !== DECK_SIZE) {
    out.push({
      code: 'size',
      message: noMax
        ? `The deck has ${size} cards; it needs at least ${DECK_SIZE} including the commander.`
        : `The deck has ${size} cards; it needs exactly ${DECK_SIZE} including the commander.`,
      oracleIds: [],
    });
  }

  // Copies, then legality and identity of each non-commander card
  const commanderIds = new Set(deck.commanders);
  for (const [id, qty] of counts) {
    const c = db.get(id);
    if (!c) continue;
    const limit = copyLimit(c);
    if (qty > limit) {
      out.push({
        code: 'copies',
        message: `${qty} copies of ${c.name}; a deck can have ${limit === 1 ? 'only one' : `up to ${limit}`}.`,
        oracleIds: [id],
      });
    }
    if (commanderIds.has(id)) continue;
    const v = cardFitsDeck(c, deck, db);
    if (v) out.push(v);
  }

  const companion = companionViolation(deck, db);
  if (companion) out.push(companion);
  return out;
}
