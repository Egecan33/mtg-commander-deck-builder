import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { craftSuggestions, metaDeckStatus, parseMetaArchetypePage, parseMetaFormatPage, rankMetaDecks, type MetaDeckStatus } from '@/engine/meta';
import { parseDecklist } from '@/engine/text';
import type { DeckEntry, Wildcards } from '@/engine/types';
import { card, constructedFixtureDb } from '../helpers/fixture-db';

const FIXTURES = fileURLToPath(new URL('../fixtures/meta/', import.meta.url));
const read = (name: string) => readFileSync(FIXTURES + name, 'utf8');
const pioneer = constructedFixtureDb('pioneer');
const none: Wildcards = { common: 0, uncommon: 0, rare: 0, mythic: 0 };
const id = (name: string) => card(name).oracleId;
const entry = (name: string, qty: number): DeckEntry => ({ oracleId: id(name), qty, locked: false });
const row = (name: string, share: number) => ({ archetype: name, name, share, sourceUrl: 'https://www.mtgtop8.com/event?e=1&d=1&f=PI', format: 'pioneer' as const });

describe('reading a saved MTGTop8 metagame page (Pioneer, 2026-11-29)', () => {
  const page = parseMetaFormatPage(read('mtgtop8-format-pioneer.html'));

  it('reads the period and the number of decks', () => {
    expect(page.period).toBe('Last 2 Weeks');
    expect(page.decks).toBe(154);
  });

  it('reads every archetype once with its id, period id, name and share', () => {
    expect(page.archetypes.length).toBeGreaterThanOrEqual(20);
    expect(new Set(page.archetypes.map((a) => a.id)).size).toBe(page.archetypes.length);
    expect(page.archetypes[0]).toEqual({ id: '981', meta: '194', name: 'Selesnya Aggro', share: 10 });
    expect(page.archetypes.find((a) => a.name === 'Red Deck Wins')).toEqual({ id: '862', meta: '194', name: 'Red Deck Wins', share: 6 });
    for (const a of page.archetypes) {
      expect(a.share).toBeGreaterThanOrEqual(0);
      expect(a.share).toBeLessThanOrEqual(100);
      expect(a.name).not.toMatch(/[<>]/);
    }
    // The page rounds to whole percents: the shares cannot add up to much more than the field.
    expect(page.archetypes.reduce((n, a) => n + a.share, 0)).toBeLessThanOrEqual(110);
  });

  it('reads nothing from a page that is not a metagame page', () => {
    expect(parseMetaFormatPage('<html><body>Just a moment...</body></html>')).toEqual({ period: null, decks: null, archetypes: [] });
  });
});

describe('reading a saved MTGTop8 archetype page and deck text', () => {
  it('lists the decks of the archetype, the first one first', () => {
    const decks = parseMetaArchetypePage(read('mtgtop8-archetype-981.html'));
    expect(decks.length).toBeGreaterThan(5);
    expect(decks[0]).toEqual({ event: '94505', deck: '917233', name: 'Selesnya Company', date: '26/11/26' });
    expect(new Set(decks.map((d) => d.deck)).size).toBe(decks.length);
    expect(parseMetaArchetypePage('<html></html>')).toEqual([]);
  });

  it('reads the main deck of the downloaded list and leaves the sideboard out', () => {
    const text = read('mtgtop8-deck-917233.txt');
    const parsed = parseDecklist(text, pioneer, { constructed: true, size: 60 });
    expect(parsed.commanders).toEqual([]);
    // The fixture pool is a slice of the card data: the lines it knows are read with their counts.
    expect(parsed.main.find((e) => e.oracleId === id('Llanowar Elves'))?.qty).toBe(4);
    expect(parsed.main.find((e) => e.oracleId === id('Forest'))?.qty).toBe(1);
    const lines = text.split('\n');
    const sideAt = lines.findIndex((l) => l.trim() === 'Sideboard') + 1; // 1-based line of the header
    const mainLines = lines.slice(0, sideAt - 1).filter((l) => /^\d+ /.test(l));
    expect(mainLines.reduce((n, l) => n + Number(l.split(' ')[0]), 0)).toBe(60);
    // Every main-deck line is either in the deck or reported as unread; nothing after "Sideboard" is in the deck.
    expect(parsed.main.length + parsed.unresolved.filter((u) => u.line < sideAt).length).toBe(mainLines.length);
    expect(parsed.ignored.every((x) => x.line > sideAt)).toBe(true);
    expect(parsed.ignored.length + parsed.unresolved.filter((u) => u.line > sideAt).length).toBe(8);
    const known = new Set(mainLines.map((l) => l.replace(/^\d+ /, '').trim()));
    for (const e of parsed.main) expect(known.has(pioneer.get(e.oracleId)!.name)).toBe(true);
  });
});

describe('what a collection holds of a meta deck, by copies', () => {
  const main = [entry('Llanowar Elves', 4), entry('Reclamation Sage', 3), entry('Craterhoof Behemoth', 2), entry('Forest', 20)];
  const rarity = (name: string) => pioneer.get(id(name))!.arenaRarity!;

  it('counts owned copies up to the copies played, basic lands as held, and the rest as wildcards by rarity', () => {
    const owned = new Map([[id('Llanowar Elves'), 1], [id('Reclamation Sage'), 9]]);
    const s = metaDeckStatus(row('Elves', 12), main, [], pioneer, owned, none);
    expect(s.cards).toBe(29);
    expect(s.ownedCopies).toBe(1 + 3 + 0 + 20);
    expect(s.missing).toEqual([
      { oracleId: id('Llanowar Elves'), rarity: rarity('Llanowar Elves'), copies: 3 },
      { oracleId: id('Craterhoof Behemoth'), rarity: rarity('Craterhoof Behemoth'), copies: 2 },
    ]);
    const expected = { ...none };
    expected[rarity('Llanowar Elves')] += 3;
    expected[rarity('Craterhoof Behemoth')] += 2;
    expect(s.needed).toEqual(expected);
    expect(s.within).toBe(false);
    expect(s.deck.arenaFormat).toBe('pioneer');
    expect(s.deck.commanders).toEqual([]);
  });

  it('is within the wildcards when every rarity is covered, and says which rarity is short when not', () => {
    const owned = new Map([[id('Llanowar Elves'), 4], [id('Reclamation Sage'), 3]]);
    const need = metaDeckStatus(row('Elves', 12), main, [], pioneer, owned, none).needed;
    expect(metaDeckStatus(row('Elves', 12), main, [], pioneer, owned, need).within).toBe(true);
    const short = metaDeckStatus(row('Elves', 12), main, [], pioneer, owned, none);
    expect(short.over).toEqual([rarity('Craterhoof Behemoth')]);
    expect(metaDeckStatus(row('Elves', 12), main, [], pioneer, new Map([...owned, [id('Craterhoof Behemoth'), 2]]), none).within).toBe(true);
  });

  it('never calls a deck finishable when a line was not read or a card is not playable in the format', () => {
    const all = new Map(main.map((e) => [e.oracleId, 4]));
    expect(metaDeckStatus(row('Elves', 12), main, ['4 Some Unknown Card'], pioneer, all, none).within).toBe(false);
    const withBolt = [...main, entry('Lightning Bolt', 4)];
    const s = metaDeckStatus(row('Elves', 12), withBolt, [], pioneer, new Map([...all, [id('Lightning Bolt'), 4]]), none);
    expect(s.notPlayable).toEqual(['Lightning Bolt']);
    expect(s.within).toBe(false);
  });
});

describe('ranking meta decks and crafts', () => {
  const status = (name: string, share: number, needed: Partial<Wildcards>, within: boolean, missing: MetaDeckStatus['missing'] = []): MetaDeckStatus => ({
    archetype: name, name, share, sourceUrl: '', deck: { id: null, name, commanders: [], companion: null, chosenColor: null, main: [], targetBracket: 3, themeWeights: null },
    cards: 60, ownedCopies: 0, missing, needed: { ...none, ...needed }, over: [], within, unresolved: [], notPlayable: [],
  });

  it('puts decks within the wildcards first, then the fewest rare and mythic wildcards, then the fewest in all', () => {
    const ranked = rankMetaDecks([
      status('Expensive', 20, { rare: 12, mythic: 4 }, false),
      status('Cheap rares', 5, { rare: 2, common: 30 }, false),
      status('Finishable', 3, { rare: 5, uncommon: 8 }, true),
      status('Cheap rares, fewer commons', 4, { rare: 2, common: 3 }, false),
    ]);
    expect(ranked.map((d) => d.name)).toEqual(['Finishable', 'Cheap rares, fewer commons', 'Cheap rares', 'Expensive']);
  });

  it('ranks crafts by meta share weighted by copies, and asks for the most copies any deck misses', () => {
    const a = id('Llanowar Elves');
    const b = id('Craterhoof Behemoth');
    const c = id('Reclamation Sage');
    const crafts = craftSuggestions([
      status('Big', 15, {}, false, [{ oracleId: b, rarity: 'mythic', copies: 1 }, { oracleId: a, rarity: 'common', copies: 2 }]),
      status('Mid', 12, {}, false, [{ oracleId: a, rarity: 'common', copies: 4 }]),
      status('Small', 2, {}, false, [{ oracleId: c, rarity: 'uncommon', copies: 4 }]),
    ]);
    expect(crafts.map((x) => x.oracleId)).toEqual([a, b, c]);
    expect(crafts[0]).toEqual({ oracleId: a, rarity: 'common', copies: 4, share: 27, score: 15 * 2 + 12 * 4, decks: ['Big', 'Mid'] });
    // A one-of in the 15% deck (15) ranks above a four-of in the 2% deck (8).
    expect(crafts[1]!.score).toBe(15);
    expect(crafts[2]!.score).toBe(8);
    expect(craftSuggestions([status('Owned', 30, {}, true)])).toEqual([]);
  });
});
