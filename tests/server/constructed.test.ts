import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { AnalyzeResponse, BuildResponse, CommandersResponse, DeckResponse, DiscoverState, ExportResponse, ImportResponse, StatusResponse } from '@/app/lib/api';
import * as analyzeRoute from '@/app/api/analyze/route';
import * as buildRoute from '@/app/api/build/route';
import * as commandersRoute from '@/app/api/commanders/route';
import * as decksRoute from '@/app/api/decks/route';
import * as edhrecRoute from '@/app/api/edhrec/route';
import * as exportRoute from '@/app/api/export/route';
import * as importRoute from '@/app/api/import/route';
import { isBasicLand } from '@/engine/rules';
import type { Deck } from '@/engine/types';
import { ownedQuantities, readArenaFormat, replaceCollection, setActiveCollection } from '@/server/collection';
import type { Db } from '@/server/db';
import { deckFormat, getDeck } from '@/server/decks';
import { discoverState, startDiscover } from '@/server/discover';
import { getStatus } from '@/server/status';
import { getCardDb } from '@/server/store';
import { setWildcards } from '@/server/wildcards';
import { seedDb, useServerDb } from './server-db';

type Handler = (req: Request, ctx: { params: Promise<Record<string, string>> }) => Promise<Response> | Response;
const send = async (handler: unknown, method: string, url: string, body?: unknown): Promise<Response> => {
  const init: RequestInit = { method };
  if (body !== undefined) {
    init.body = JSON.stringify(body);
    init.headers = { 'Content-Type': 'application/json' };
  }
  return (handler as Handler)(new Request(new URL(url, 'http://localhost:3213'), init), { params: Promise.resolve({}) });
};
const ok = async <T>(res: Promise<Response>): Promise<T> => {
  const r = await res;
  expect(r.status).toBeLessThan(300);
  return (await r.json()) as T;
};

let db: Db;
const pioneer = () => getCardDb('pioneer');
const id = (name: string) => getCardDb().byName(name)!.oracleId;
const shell = (extra: Partial<Deck> = {}): Deck => ({
  id: null, name: 'Pioneer deck', commanders: [], companion: null, chosenColor: null, main: [], targetBracket: 3, themeWeights: null,
  arenaFormat: 'pioneer', colors: ['G'], collectionId: 'arena', ...extra,
});
const count = (d: Deck) => d.main.reduce((n, e) => n + e.qty, 0);

/** The Arena collection: 1 to 3 copies of every Pioneer card that is green, red or colourless. */
function seedCollection(): void {
  setActiveCollection('arena');
  const lines = pioneer().all()
    .filter((c) => c.colorIdentity.every((k) => k === 'G' || k === 'R') && !isBasicLand(c))
    .map((c, i) => `${1 + (i % 3)} ${c.name}`);
  replaceCollection(lines.join('\n'));
}

beforeAll(() => {
  db = seedDb();
  useServerDb(db);
});
afterAll(() => {
  useServerDb(null);
  db.close();
});
beforeEach(() => {
  db.exec('DELETE FROM decks');
  setActiveCollection('physical');
});

describe('constructed formats on the server', () => {
  it('reads the five formats as arenaFormat and nothing else', () => {
    for (const f of ['standard', 'alchemy', 'pioneer', 'historic', 'timeless', 'standardbrawl', 'brawl'] as const) expect(readArenaFormat(f)).toBe(f);
    expect(readArenaFormat('modern')).toBe('brawl');
    expect(readArenaFormat(undefined)).toBe('brawl');
  });

  it('is Commander for a Physical deck whatever arenaFormat says, and the format for an Arena deck', () => {
    expect(deckFormat(shell({ collectionId: 'physical' }))).toBe('commander');
    expect(deckFormat(shell())).toBe('pioneer');
    expect(deckFormat(shell({ arenaFormat: 'timeless' }))).toBe('timeless');
  });

  it('counts each format pool in the status', () => {
    const counts = (getStatus() as StatusResponse).counts.constructed;
    for (const f of ['standard', 'alchemy', 'pioneer', 'historic', 'timeless'] as const) expect(counts[f]).toBe(getCardDb(f).all().length);
    expect(counts.pioneer).toBeGreaterThan(100);
  });

  it('saves a deck with its format and colours and reads them back', async () => {
    setActiveCollection('arena');
    const saved = await ok<DeckResponse>(send(decksRoute.POST, 'POST', '/api/decks', { deck: shell({ colors: ['G', 'R', 'R', 'X'] as never }) }));
    expect(saved.format).toBe('pioneer');
    expect(saved.deck.arenaFormat).toBe('pioneer');
    expect(saved.deck.colors).toEqual(['R', 'G']);
    expect(getDeck(saved.deck.id!)!.deck.colors).toEqual(['R', 'G']);
  });

  it('checks a deck under the format: 4 copies pass, 5 fail, a commander fails, no bracket, EDHREC off', async () => {
    const elves = id('Llanowar Elves');
    const deck = (qty: number, extra: Partial<Deck> = {}) => shell({ main: [{ oracleId: elves, qty, locked: false }, { oracleId: id('Forest'), qty: 60 - qty, locked: false }], ...extra });
    const four = await ok<AnalyzeResponse>(send(analyzeRoute.POST, 'POST', '/api/analyze', { deck: deck(4) }));
    expect(four.format).toBe('pioneer');
    expect(four.rating.legal).toBe(true);
    expect(four.rating.subscores.some((s) => s.key === 'bracket')).toBe(false);
    expect(four.edhrec).toBe('off');
    const five = await ok<AnalyzeResponse>(send(analyzeRoute.POST, 'POST', '/api/analyze', { deck: deck(5) }));
    expect(five.rating.violations.map((v) => v.code)).toEqual(['copies']);
    const led = await ok<AnalyzeResponse>(send(analyzeRoute.POST, 'POST', '/api/analyze', { deck: deck(4, { commanders: [id('Krenko, Mob Boss')] }) }));
    expect(led.rating.violations.map((v) => v.code)).toContain('bad-commander');
    const e = await ok<{ status: string }>(send(edhrecRoute.POST, 'POST', '/api/edhrec', { commanders: [id('Krenko, Mob Boss')], bracket: 3, format: 'pioneer' }));
    expect(e.status).toBe('off');
  });

  it('builds from colours without a commander, within the copies the Arena collection holds', async () => {
    seedCollection();
    const owned = ownedQuantities();
    const built = await ok<BuildResponse & { deck: Deck }>(send(buildRoute.POST, 'POST', '/api/build', { deck: shell({ colors: ['R', 'G'] }), mode: 'auto', options: { seed: 3, ownedOnly: true } }));
    expect(count(built.deck)).toBe(60);
    expect(built.deck.commanders).toEqual([]);
    for (const e of built.deck.main) {
      const c = pioneer().get(e.oracleId)!;
      if (!isBasicLand(c)) expect(built.deck.main.filter((x) => x.oracleId === e.oracleId).reduce((n, x) => n + x.qty, 0), c.name).toBeLessThanOrEqual(owned.get(e.oracleId) ?? 0);
    }
    const r = await ok<AnalyzeResponse>(send(analyzeRoute.POST, 'POST', '/api/analyze', { deck: built.deck }));
    expect(r.rating.legal).toBe(true);
    expect(r.rating.complete).toBe(true);
    // Everything is owned, so no wildcard is needed.
    expect(r.arena?.needed).toEqual({ common: 0, uncommon: 0, rare: 0, mythic: 0 });
  });

  it('counts wildcards by copies: the fourth copy of a card owned three times costs one', async () => {
    seedCollection();
    const owned = ownedQuantities();
    const card = pioneer().all().find((c) => owned.get(c.oracleId) === 3 && !isBasicLand(c))!;
    const deck = shell({ main: [{ oracleId: card.oracleId, qty: 4, locked: false }, { oracleId: id('Forest'), qty: 56, locked: false }] });
    const r = await ok<AnalyzeResponse>(send(analyzeRoute.POST, 'POST', '/api/analyze', { deck }));
    expect(r.arena?.needed[card.arenaRarity!]).toBe(1);
    expect(r.arena?.toCraft).toEqual([expect.objectContaining({ oracleId: card.oracleId, copies: 1 })]);
    const out = await ok<ExportResponse>(send(exportRoute.POST, 'POST', '/api/export', { deck, format: 'arena' }));
    expect(out.text.startsWith('Deck\n')).toBe(true);
    expect(out.text).toContain(`4 ${card.frontName} (${card.arenaPrinting!.set}) ${card.arenaPrinting!.number}`);
    expect(out.text).toContain('56 Forest');
    expect(out.text).not.toMatch(/Commander|Companion|Sideboard/);
  });

  it('turns the single-card tools off with a reason instead of erroring', async () => {
    for (const mode of ['swaps', 'improve', 'fix', 'add', 'replace', 'swapin', 'package']) {
      const res = await send(buildRoute.POST, 'POST', '/api/build', { deck: shell(), mode, options: {} });
      expect(res.status, mode).toBe(400);
      expect(((await res.json()) as { error: string }).error).toMatch(/is not available for Pioneer decks yet/);
    }
  });

  it('imports a 60-card Arena list with four-ofs; the sideboard and a companion are read and left out', async () => {
    setActiveCollection('arena');
    const text = ['Companion', '1 Lurrus of the Dream-Den', '', 'Deck', '4 Llanowar Elves', '4 Reclamation Sage', '52 Forest', '', 'Sideboard', '3 Abrade', '2 Heroic Intervention'].join('\n');
    const r = await ok<ImportResponse>(send(importRoute.POST, 'POST', '/api/import', { text, arenaFormat: 'pioneer' }));
    expect(r.deck.arenaFormat).toBe('pioneer');
    expect(r.deck.commanders).toEqual([]);
    expect(r.deck.companion).toBeNull();
    expect(count(r.deck)).toBe(60);
    expect(r.deck.main.find((e) => e.oracleId === id('Llanowar Elves'))?.qty).toBe(4);
    expect(r.unresolved).toEqual([]);
    expect(r.ignored.map((x) => x.text)).toEqual(expect.arrayContaining(['3 Abrade', '2 Heroic Intervention']));
    expect(r.ignored.some((x) => /companions are not supported yet/.test(x.text))).toBe(true);
  });

  it('lists no commanders in a constructed format', async () => {
    setActiveCollection('arena');
    const r = await ok<CommandersResponse>(send(commandersRoute.GET, 'GET', '/api/commanders?pageSize=50&arenaFormat=pioneer'));
    expect(r.total).toBe(0);
  });
});

describe('best from collection in a constructed format', () => {
  let state: DiscoverState;
  beforeAll(async () => {
    seedCollection();
    setWildcards({ common: 8, uncommon: 6, rare: 2, mythic: 1 }, 'hand');
    startDiscover(3, 'owned', false, 'pioneer');
    for (;;) {
      state = discoverState(3, 'owned', false, 'pioneer');
      if (state.status !== 'running') break;
      await new Promise((r) => setTimeout(r, 20));
    }
  }, 240_000);

  it('lists archetypes the collection can field, best owned deck first, not the ones it cannot', () => {
    setActiveCollection('arena');
    expect(state.status).toBe('done');
    const keys = state.entries.map((e) => e.key);
    expect(keys).toEqual(expect.arrayContaining(['R', 'G', 'RG']));
    expect(keys).not.toContain('W');
    expect(keys).not.toContain('UB');
    for (const e of state.entries) {
      expect(e.title).toBeTruthy();
      expect(e.colors?.join('')).toBe(e.key);
    }
    const ratings = state.entries.map((e) => e.tiers[0].rating);
    expect([...ratings].sort((a, b) => b - a)).toEqual(ratings);
  });

  it('gives each archetype three tiers: owned copies only, within wildcards, the whole pool', () => {
    setActiveCollection('arena');
    const owned = ownedQuantities();
    for (const e of state.entries) {
      expect(e.tiers.map((t) => t.kind)).toEqual(['owned', 'crafted', 'unlimited']);
      const [o, c, u] = e.tiers;
      expect(o.wildcards).toEqual({ common: 0, uncommon: 0, rare: 0, mythic: 0 });
      expect(o.buys).toEqual([]);
      for (const x of o.deck.main) if (!isBasicLand(pioneer().get(x.oracleId)!)) expect(x.qty).toBeLessThanOrEqual(owned.get(x.oracleId) ?? 0);
      expect(c.wildcards!.common).toBeLessThanOrEqual(8);
      expect(c.wildcards!.uncommon).toBeLessThanOrEqual(6);
      expect(c.wildcards!.rare).toBeLessThanOrEqual(2);
      expect(c.wildcards!.mythic).toBeLessThanOrEqual(1);
      expect(c.rating).toBeGreaterThanOrEqual(o.rating);
      expect(u.rating).toBeGreaterThanOrEqual(c.rating);
      for (const t of e.tiers) {
        expect(count(t.deck)).toBe(60);
        expect(t.deck.arenaFormat).toBe('pioneer');
        expect(t.deck.colors).toEqual(e.colors);
        expect(t.deck.commanders).toEqual([]);
      }
    }
  });

  it('keeps the result for the next look, and a tier deck saves as a legal Pioneer deck', async () => {
    setActiveCollection('arena');
    expect(discoverState(3, 'owned', false, 'pioneer').entries.length).toBe(state.entries.length);
    // Another format is another search.
    expect(discoverState(3, 'owned', false, 'standard').status).toBe('idle');
    const top = state.entries[0];
    const saved = await ok<DeckResponse>(send(decksRoute.POST, 'POST', '/api/decks', { deck: { ...top.tiers[0].deck, name: top.title } }));
    expect(saved.format).toBe('pioneer');
    const r = await ok<AnalyzeResponse>(send(analyzeRoute.POST, 'POST', '/api/analyze', { deck: saved.deck }));
    expect(r.rating.legal).toBe(true);
    expect(r.rating.rating).toBe(top.tiers[0].rating);
  });
});
