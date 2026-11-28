import { describe, expect, it } from 'vitest';
import { rateDeck, ratingWeights } from '@/engine/rating';
import { createScorer } from '@/engine/scoring';
import { summarizeDeck } from '@/engine/summary';
import { roleNeeds, targetPlan } from '@/engine/targets';
import type { Deck } from '@/engine/types';
import { card, constructedFixtureDb } from '../helpers/fixture-db';
import { playsetDeck, shell } from '../helpers/constructed';
import { ctxOf } from '../helpers/standard-brawl';

const pioneer = constructedFixtureDb('pioneer');
const ctx = ctxOf(pioneer);

describe('constructed targets (no commander)', () => {
  const deck = playsetDeck(pioneer, 'G');
  const plan = targetPlan(deck, ctx, summarizeDeck(deck, pioneer));

  it('asks for 22 to 26 lands by the curve and says why', () => {
    expect(plan.targets.lands).toBeGreaterThanOrEqual(22);
    expect(plan.targets.lands).toBeLessThanOrEqual(26);
    expect(plan.lands.reason).toMatch(/lands for an average mana value of/);
    expect(plan.lands.reason).not.toMatch(/commander to fall back on\.\./);
    expect(plan.std).toBe(true);
  });

  it('owes no ramp, protection, tutors, recursion or graveyard hate, and says so', () => {
    for (const role of ['ramp', 'protection', 'tutor', 'recursion', 'graveyard-hate'] as const) expect(plan.targets.roles[role]?.lo).toBe(0);
    expect(plan.targets.packages?.ramp.lo).toBe(0);
    expect(plan.targets.packages?.protection.lo).toBe(0);
    expect(plan.targets.roles.draw?.lo).toBe(4);
    expect(plan.targets.roles.wipe).toEqual({ lo: 0, hi: 2 });
    expect(plan.targets.notes?.join(' ')).toMatch(/optional in a 60-card deck/);
    expect(plan.targets.notes?.join(' ')).toMatch(/no brackets/);
  });

  it('scales removal like Standard Brawl, over 60 cards', () => {
    const spot = plan.targets.roles['spot-removal'];
    expect(spot?.lo).toBeGreaterThanOrEqual(5);
    expect(spot?.lo).toBeLessThanOrEqual(8);
    expect(plan.targets.avgMv).toEqual({ lo: 1.8, hi: 3 });
  });

  it('gives a blue deck a counterspell band from its colours, with no commander', () => {
    const blue = shell(['U']);
    expect(targetPlan(blue, ctx, summarizeDeck(blue, pioneer)).targets.roles.counterspell).toBeDefined();
    const red = shell(['R']);
    expect(targetPlan(red, ctx, summarizeDeck(red, pioneer)).targets.roles.counterspell).toBeUndefined();
  });

  it('counts role cards by copies', () => {
    const elves: Deck = shell(['G'], { main: [{ oracleId: card('Llanowar Elves').oracleId, qty: 4, locked: false }] });
    expect(roleNeeds(elves, ctx).find((n) => n.role === 'ramp')?.count).toBe(4);
  });
});

describe('constructed rating (no commander)', () => {
  it('drops the bracket part and keeps the weights at 100', () => {
    const w = ratingWeights('pioneer');
    expect(w.bracket).toBe(0);
    expect(Object.values(w).reduce((a, b) => a + b, 0)).toBe(100);
    expect(ratingWeights('pioneer')).toEqual(ratingWeights('standardbrawl'));
  });

  it('rates a legal 60-card deck of four-ofs as legal and complete, with reasons and notes', () => {
    const r = rateDeck(playsetDeck(pioneer, 'G'), ctx);
    expect(r.legal).toBe(true);
    expect(r.complete).toBe(true);
    expect(r.rating).toBeGreaterThan(30);
    expect(r.subscores.map((s) => s.key)).not.toContain('bracket');
    expect(r.subscores.reduce((a, s) => a + s.weight, 0)).toBe(100);
    expect(r.notes?.join(' ')).toMatch(/Bracket fit does not apply to Pioneer/);
    expect(r.notes?.join(' ')).toMatch(/sideboards and companions are not supported/);
    for (const s of r.subscores) if (s.value < 0.5) expect(s.fixes.length).toBeGreaterThan(0);
    expect(JSON.stringify(r.subscores)).not.toMatch(/commander/i);
  });

  it('a 75-card deck is complete too, and 59 cards is not', () => {
    expect(rateDeck(playsetDeck(pioneer, 'G', 75), ctx).complete).toBe(true);
    const short = rateDeck(playsetDeck(pioneer, 'G', 59), ctx);
    expect(short.complete).toBe(false);
    expect(short.legal).toBe(false);
  });

  it('rewards playsets: the same deck as four-ofs is more consistent than as one-ofs of more cards', () => {
    const sets = playsetDeck(pioneer, 'G', 60, 9);
    const greens = pioneer.all().filter((c) => c.colorIdentity.length === 1 && c.colorIdentity[0] === 'G' && !/\bLand\b/.test(c.typeLine)).slice(0, 36);
    const singles: Deck = shell(['G'], {
      main: [...greens.map((c) => ({ oracleId: c.oracleId, qty: 1, locked: false })), { oracleId: card('Forest').oracleId, qty: 24, locked: false }],
    });
    const value = (d: Deck) => rateDeck(d, ctx).subscores.find((s) => s.key === 'consistency')!;
    expect(value(sets).value).toBeGreaterThan(value(singles).value);
    expect(value(singles).fixes.map((f) => f.text).join(' ')).toMatch(/three- or four-ofs/);
    expect(value(sets).fixes.map((f) => f.text).join(' ')).not.toMatch(/three- or four-ofs/);
  });

  it('caps a deck with five copies of a card as illegal', () => {
    const deck = playsetDeck(pioneer, 'G');
    const main = deck.main.map((e, i) => (i === 0 ? { ...e, qty: 5 } : i === deck.main.length - 1 ? { ...e, qty: e.qty - 1 } : e));
    const r = rateDeck({ ...deck, main }, ctx);
    expect(r.legal).toBe(false);
    expect(r.rating).toBeLessThanOrEqual(40);
  });
});

describe('constructed card scores (no commander)', () => {
  it('scores a second, third and fourth copy and gates the fifth with the reason', () => {
    const elves = card('Llanowar Elves');
    const withCopies = (qty: number): Deck => shell(['G'], { main: [{ oracleId: elves.oracleId, qty, locked: false }, { oracleId: card('Forest').oracleId, qty: 20, locked: false }] });
    // A card in the deck is scored against the deck without one copy of it, so four copies still score.
    for (const qty of [1, 3, 4]) {
      const s = createScorer(withCopies(qty), ctx).score(pioneer.get(elves.oracleId)!);
      expect(s.gate).toBeNull();
      expect(s.parts.length).toBeGreaterThan(0);
      expect(s.reasons.length).toBeGreaterThan(0);
    }
    const fifth = createScorer(withCopies(5), ctx).score(pioneer.get(elves.oracleId)!);
    expect(fifth.gate?.code).toBe('copy-limit');
    expect(fifth.gate?.message).toMatch(/limited to 4 copies/);
  });

  it('never gates a card for its colour, and has no bracket part', () => {
    const s = createScorer(shell(['R']), ctx).score(pioneer.get(card('Llanowar Elves').oracleId)!);
    expect(s.gate).toBeNull();
    expect(s.parts.find((p) => p.key === 'bracket')?.max).toBe(0);
  });

  it('reads the deck colours for castability: an off-colour card scores lower than in its own colour', () => {
    const elves = pioneer.get(card('Llanowar Elves').oracleId)!;
    const cast = (colors: 'G' | 'R') => createScorer(shell([colors]), ctx).score(elves).parts.find((p) => p.key === 'cast')!.points;
    expect(cast('G')).toBeGreaterThan(cast('R'));
  });

  it('gives a card that needs a commander no mana and no place in a build pool', () => {
    const tower = constructedFixtureDb('historic').byName('Command Tower');
    if (!tower) return; // not in this format's pool
    const s = createScorer(shell(['R', 'G']), ctxOf(constructedFixtureDb('historic'))).score(tower);
    expect(s.reasons.join(' ')).toMatch(/makes no mana without a commander/);
  });
});
