import { describe, expect, it } from 'vitest';
import {
  CONSTRUCTED_FORMATS, bracketOf, constructedColors, deckSizeFor, deckSizeOf, formatLabel, formatOf, gateBracketOf, isArenaFormat,
  isConstructedFormat, isLegalIn, isSixtyFormat,
} from '@/engine/format';
import { allowedIdentity, canLead, cardFitsDeck, copyLimitIn, validateDeck } from '@/engine/rules';
import type { Deck } from '@/engine/types';
import { card, constructedFixtureDb, fixtureDb, standardBrawlFixtureDb } from '../helpers/fixture-db';
import { playsetDeck, shell } from '../helpers/constructed';

describe('constructed formats', () => {
  it('are the five 60-card MTG Arena formats, apart from the Brawl formats and Commander', () => {
    expect([...CONSTRUCTED_FORMATS]).toEqual(['standard', 'alchemy', 'pioneer', 'historic', 'timeless']);
    for (const f of CONSTRUCTED_FORMATS) {
      expect(isConstructedFormat(f)).toBe(true);
      expect(isArenaFormat(f)).toBe(true);
      expect(isSixtyFormat(f)).toBe(true);
      expect(deckSizeOf(f)).toBe(60);
    }
    expect(isConstructedFormat('brawl')).toBe(false);
    expect(isConstructedFormat('standardbrawl')).toBe(false);
    expect(isConstructedFormat('commander')).toBe(false);
    expect(deckSizeOf('commander')).toBe(100);
    expect(formatLabel('pioneer')).toBe('Pioneer');
    expect(formatLabel('timeless')).toBe('Timeless');
  });

  it('a format view pools only cards on Arena that are legal or restricted there', () => {
    for (const f of CONSTRUCTED_FORMATS) {
      const db = constructedFixtureDb(f);
      expect(formatOf(db)).toBe(f);
      expect(deckSizeFor(db)).toBe(60);
      const pool = db.all();
      expect(pool.length).toBeGreaterThan(100);
      expect(pool.every((c) => (c.arenaRarity ?? null) !== null && ['legal', 'restricted'].includes(c.legalities?.[f] ?? 'not_legal'))).toBe(true);
    }
    // Standard is the smallest pool and sits inside Pioneer's neighbours in size.
    expect(constructedFixtureDb('standard').all().length).toBeLessThan(constructedFixtureDb('pioneer').all().length);
    expect(constructedFixtureDb('pioneer').all().length).toBeLessThan(constructedFixtureDb('timeless').all().length);
  });

  it('reads a card with no legality data as not legal', () => {
    const pioneer = constructedFixtureDb('pioneer');
    const bolt = card('Llanowar Elves');
    expect(isLegalIn({ ...bolt, legalities: undefined }, pioneer)).toBe(false);
    expect(isLegalIn(bolt, pioneer)).toBe(true);
  });

  it('has no brackets and no commanders', () => {
    const db = constructedFixtureDb('pioneer');
    expect(bracketOf({ targetBracket: 1 }, db)).toBe(3);
    expect(gateBracketOf({ targetBracket: 1 }, db)).toBe(5);
    expect(canLead(card('Krenko, Mob Boss'), 'pioneer')).toBe(false);
  });
});

describe('constructed deck rules', () => {
  const pioneer = constructedFixtureDb('pioneer');
  const codes = (deck: Deck, db = pioneer) => validateDeck(deck, db).map((v) => v.code);

  it('passes a legal 60-card deck made of four-ofs and basic lands', () => {
    const deck = playsetDeck(pioneer);
    expect(deck.main.filter((e) => e.qty === 4).length).toBe(9);
    expect(deck.main.reduce((n, e) => n + e.qty, 0)).toBe(60);
    expect(validateDeck(deck, pioneer)).toEqual([]);
  });

  it('fails five copies of a card and says the limit', () => {
    const deck = playsetDeck(pioneer);
    const main = deck.main.map((e, i) => (i === 0 ? { ...e, qty: 5 } : i === deck.main.length - 1 ? { ...e, qty: e.qty - 1 } : e));
    const v = validateDeck({ ...deck, main }, pioneer).find((x) => x.code === 'copies');
    expect(v?.message).toMatch(/^5 copies of .+; a deck can have up to 4\.$/);
  });

  it('lets a deck hold any number of basic lands', () => {
    const deck = playsetDeck(pioneer);
    expect(deck.main[deck.main.length - 1]!.qty).toBe(24);
    expect(copyLimitIn(card('Mountain'), pioneer)).toBe(Infinity);
    expect(copyLimitIn(card('Llanowar Elves'), pioneer)).toBe(4);
    expect(copyLimitIn(card('Llanowar Elves'), fixtureDb())).toBe(1);
    expect(copyLimitIn(card('Llanowar Elves'), standardBrawlFixtureDb())).toBe(1);
  });

  it('fails a deck with a commander', () => {
    const deck = playsetDeck(pioneer);
    const v = validateDeck({ ...deck, commanders: [card('Krenko, Mob Boss').oracleId] }, pioneer).find((x) => x.code === 'bad-commander');
    expect(v?.message).toContain('A Pioneer deck has no commander');
  });

  it('fails a set companion, saying companions are not supported', () => {
    const deck = playsetDeck(pioneer);
    const v = validateDeck({ ...deck, companion: card('Lurrus of the Dream-Den').oracleId }, pioneer).find((x) => x.code === 'companion');
    expect(v?.message).toMatch(/companions \(and sideboards\) are not supported for Pioneer decks/);
  });

  it('fails a card that is not legal in the format, and one that is not on Arena', () => {
    const deck = playsetDeck(pioneer);
    const withCard = (name: string): Deck => ({
      ...deck,
      main: [...deck.main.slice(0, -1), { ...deck.main[deck.main.length - 1]!, qty: 23 }, { oracleId: card(name).oracleId, qty: 1, locked: false }],
    });
    // Lightning Bolt is on Arena, legal in Historic's neighbours but not in Pioneer.
    expect(card('Lightning Bolt').legalities?.pioneer).toBe('not_legal');
    const bolt = validateDeck(withCard('Lightning Bolt'), pioneer).find((x) => x.code === 'banned');
    expect(bolt?.message).toBe('Lightning Bolt is not legal in Pioneer.');
    const notOnArena = fixtureDb().all().find((c) => (c.arenaRarity ?? null) === null && c.legalities?.pioneer === 'legal');
    expect(notOnArena).toBeDefined();
    expect(codes(withCard(notOnArena!.name))).toContain('not-on-arena');
  });

  it('fails 59 cards and passes 75: sixty is a minimum', () => {
    const v = validateDeck(playsetDeck(pioneer, 'R', 59), pioneer).find((x) => x.code === 'size');
    expect(v?.message).toBe('The deck has 59 cards; a Pioneer deck needs at least 60.');
    expect(validateDeck(playsetDeck(pioneer, 'R', 75), pioneer)).toEqual([]);
  });

  it('has no colour identity rule: any colour may sit beside the deck colours', () => {
    const deck = playsetDeck(pioneer, 'R');
    const green = card('Llanowar Elves');
    const main = [...deck.main.slice(0, -1), { ...deck.main[deck.main.length - 1]!, qty: 20 }, { oracleId: green.oracleId, qty: 4, locked: false }];
    expect(validateDeck({ ...deck, main }, pioneer)).toEqual([]);
    expect(cardFitsDeck(green, deck, pioneer)).toBeNull();
  });

  it('holds a restricted card to one copy (Timeless)', () => {
    const timeless = constructedFixtureDb('timeless');
    const tutor = card('Demonic Tutor');
    expect(tutor.legalities?.timeless).toBe('restricted');
    expect(copyLimitIn(tutor, timeless)).toBe(1);
    const base = playsetDeck(timeless, 'B');
    const withTutor = (qty: number): Deck => ({
      ...base,
      main: [...base.main.slice(0, -1), { ...base.main[base.main.length - 1]!, qty: base.main[base.main.length - 1]!.qty - qty }, { oracleId: tutor.oracleId, qty, locked: false }],
    });
    expect(validateDeck(withTutor(1), timeless)).toEqual([]);
    const v = validateDeck(withTutor(2), timeless).find((x) => x.code === 'copies');
    expect(v?.message).toBe('2 copies of Demonic Tutor; it is restricted in Timeless, so a deck can have only one.');
    // Banned in Historic.
    expect(validateDeck(withTutor(1), constructedFixtureDb('historic')).map((x) => x.message)).toContain('Demonic Tutor is banned in Historic.');
  });
});

describe('constructed deck colours', () => {
  const pioneer = constructedFixtureDb('pioneer');

  it('come from Deck.colors when set', () => {
    expect([...allowedIdentity(shell(['G', 'R']), pioneer)]).toEqual(['R', 'G']);
    expect(constructedColors(shell(['G', 'R']), pioneer)).toEqual({ colors: ['R', 'G'], known: true });
  });

  it('are read off the nonland cards when not set, and unknown for an empty deck', () => {
    const deck = { ...playsetDeck(pioneer, 'R'), colors: undefined };
    expect([...allowedIdentity(deck, pioneer)]).toEqual(['R']);
    expect(constructedColors({ ...shell([]), colors: undefined }, pioneer)).toEqual({ colors: [], known: false });
  });

  it('leave a Commander deck answering from its commander', () => {
    const deck: Deck = { ...shell(['U']), commanders: [card('Krenko, Mob Boss').oracleId] };
    expect([...allowedIdentity(deck, fixtureDb())]).toEqual(['R']);
  });
});
