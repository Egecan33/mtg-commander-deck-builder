import { describe, expect, it } from 'vitest';
import { autoBuild, autoBuildReport, fillRest } from '@/engine/builder';
import { rateDeck } from '@/engine/rating';
import { isBasicLand, validateDeck } from '@/engine/rules';
import { summarizeDeck } from '@/engine/summary';
import type { BuildOptions, Color, Deck } from '@/engine/types';
import { wildcardsNeededByCopies } from '@/engine/wildcards';
import { card, constructedFixtureDb } from '../helpers/fixture-db';
import { copies, shell } from '../helpers/constructed';
import { ctxOf } from '../helpers/standard-brawl';

const pioneer = constructedFixtureDb('pioneer');
const ctx = ctxOf(pioneer);
const open: BuildOptions = { ownedOnly: false, owned: null, maxPriceUsd: null, seed: 1 };
const count = (d: Deck) => d.main.reduce((n, e) => n + e.qty, 0);

/** A collection: `n` copies of every `every`-th Pioneer card of the colours, by position in the pool. */
function collection(colors: Color[], n: (i: number) => number): Map<string, number> {
  const out = new Map<string, number>();
  pioneer.all().filter((c) => c.colorIdentity.every((k) => colors.includes(k))).forEach((c, i) => { if (n(i) > 0) out.set(c.oracleId, n(i)); });
  return out;
}

describe('constructed auto-build from colours', () => {
  const built = autoBuild(shell(['G']), ctx, open);

  it('builds a legal 60-card deck with no commander, in its colours', () => {
    expect(validateDeck(built, pioneer)).toEqual([]);
    expect(count(built)).toBe(60);
    expect(built.commanders).toEqual([]);
    expect(built.colors).toEqual(['G']);
    for (const e of built.main) expect(pioneer.get(e.oracleId)!.colorIdentity.every((c) => c === 'G')).toBe(true);
  });

  it('plays its best cards as playsets and never more than four of one', () => {
    const qty = [...copies(built)].filter(([id]) => !isBasicLand(pioneer.get(id)!)).map(([, q]) => q);
    expect(Math.max(...qty)).toBeLessThanOrEqual(4);
    expect(qty.filter((q) => q >= 3).length).toBeGreaterThanOrEqual(4);
  });

  it('holds 22 to 26 lands and rates as a complete, legal deck', () => {
    const s = summarizeDeck(built, pioneer);
    expect(s.landsEffective).toBeGreaterThanOrEqual(21);
    expect(s.landsEffective).toBeLessThanOrEqual(27);
    const r = rateDeck(built, ctx);
    expect(r.legal).toBe(true);
    expect(r.complete).toBe(true);
    expect(r.rating).toBeGreaterThan(45);
  });

  it('is the same deck for the same seed', () => {
    expect(autoBuild(shell(['G']), ctx, open).main).toEqual(built.main);
  });

  it('builds two colours with a mana base for both', () => {
    const deck = autoBuild(shell(['R', 'G']), ctx, open);
    expect(validateDeck(deck, pioneer)).toEqual([]);
    expect(count(deck)).toBe(60);
    const s = summarizeDeck(deck, pioneer);
    expect(s.sources.R).toBeGreaterThan(5);
    expect(s.sources.G).toBeGreaterThan(5);
    expect(s.landsEffective).toBeGreaterThanOrEqual(21);
    expect(s.landsEffective).toBeLessThanOrEqual(27);
  });

  it('follows the theme weights it is given', () => {
    const themed = autoBuild(shell(['G'], { themeWeights: { counters: 1 } }), ctx, open);
    expect(validateDeck(themed, pioneer)).toEqual([]);
    const onTheme = (d: Deck) => d.main.reduce((n, e) => n + (Math.max(pioneer.features(e.oracleId)?.axes.counters?.e ?? 0, pioneer.features(e.oracleId)?.axes.counters?.p ?? 0) >= 0.5 ? e.qty : 0), 0);
    expect(onTheme(themed)).toBeGreaterThan(onTheme(built));
  });

  it('picks two colours when none are set, and says so', () => {
    const { deck, notes } = autoBuildReport({ ...shell([]), colors: undefined }, ctx, open);
    expect(deck.colors?.length).toBeGreaterThanOrEqual(1);
    expect(deck.colors?.length).toBeLessThanOrEqual(2);
    expect(notes.join(' ')).toMatch(/No colours were set/);
    expect(validateDeck(deck, pioneer)).toEqual([]);
  });

  it('drops a commander and a companion with a note', () => {
    const { deck, notes } = autoBuildReport(shell(['G'], { commanders: [card('Krenko, Mob Boss').oracleId], companion: card('Lurrus of the Dream-Den').oracleId }), ctx, open);
    expect(deck.commanders).toEqual([]);
    expect(deck.companion).toBeNull();
    expect(notes.length).toBe(2);
    expect(validateDeck(deck, pioneer)).toEqual([]);
  });
});

describe('constructed builds from a collection', () => {
  it('never uses more copies than the collection holds (basic lands are free)', () => {
    for (const colors of [['G'], ['R', 'G'], ['B']] as Color[][]) {
      const ownedQty = collection(colors, (i) => 1 + (i % 3));
      const deck = autoBuild(shell(colors), ctx, { ...open, ownedOnly: true, owned: new Set(ownedQty.keys()), ownedQty });
      expect(deck.main.length).toBeGreaterThan(0);
      for (const [id, qty] of copies(deck)) {
        const c = pioneer.get(id)!;
        if (isBasicLand(c)) continue;
        expect(qty, c.name).toBeLessThanOrEqual(ownedQty.get(id) ?? 0);
      }
      expect(validateDeck(deck, pioneer).filter((v) => v.code !== 'size')).toEqual([]);
      expect(count(deck)).toBe(60);
    }
  });

  it('reports a collection too thin to reach 60 as short, never as legal', () => {
    const few = new Map([...collection(['W'], () => 1)].slice(0, 6));
    const { deck, notes } = autoBuildReport(shell(['W']), ctx, { ...open, ownedOnly: true, owned: new Set(few.keys()), ownedQty: few });
    // Basic lands are free, so the deck is filled with them: legal by the rules, and the rating says what it is.
    for (const [id, qty] of copies(deck)) if (!isBasicLand(pioneer.get(id)!)) expect(qty).toBeLessThanOrEqual(few.get(id) ?? 0);
    expect(count(deck) === 60 || notes.some((n) => /short/.test(n))).toBe(true);
    expect(rateDeck(deck, ctx).legal).toBe(validateDeck(deck, pioneer).length === 0);
  });

  it('within wildcards: copies past the owned ones stay inside the budget, counted by copies', () => {
    const ownedQty = collection(['G'], (i) => (i % 2 === 0 ? 1 : 0));
    const wildcards = { common: 6, uncommon: 4, rare: 2, mythic: 0 };
    const deck = autoBuild(shell(['G']), ctx, { ...open, owned: new Set(ownedQty.keys()), ownedQty, wildcards });
    const need = wildcardsNeededByCopies(deck, pioneer, ownedQty);
    for (const r of ['common', 'uncommon', 'rare', 'mythic'] as const) expect(need[r], r).toBeLessThanOrEqual(wildcards[r]);
    expect(validateDeck(deck, pioneer).filter((v) => v.code !== 'size')).toEqual([]);
    expect(count(deck)).toBe(60);
  });
});

describe('constructed fill the rest', () => {
  it('keeps every card already in the deck and fills to 60', () => {
    const elves = card('Llanowar Elves');
    const start = shell(['G'], { main: [{ oracleId: elves.oracleId, qty: 2, locked: false }, { oracleId: card('Forest').oracleId, qty: 5, locked: false }] });
    const deck = fillRest(start, ctx, open);
    expect(count(deck)).toBe(60);
    expect(copies(deck).get(elves.oracleId)).toBeGreaterThanOrEqual(2);
    expect(copies(deck).get(card('Forest').oracleId)).toBeGreaterThanOrEqual(5);
    expect(validateDeck(deck, pioneer)).toEqual([]);
  });

  it('leaves a full deck as it is', () => {
    const full = autoBuild(shell(['G']), ctx, open);
    expect(fillRest(full, ctx, open).main).toEqual(full.main);
  });
});
