import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { DeckResponse, MetaResponse } from '@/app/lib/api';
import * as decksRoute from '@/app/api/decks/route';
import * as metaRoute from '@/app/api/meta/route';
import { isBasicLand } from '@/engine/rules';
import { replaceCollection, setActiveCollection } from '@/server/collection';
import type { Db } from '@/server/db';
import { startMetaRefresh } from '@/server/meta';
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

let db: Db;
const pioneer = () => getCardDb('pioneer');
const c = (name: string) => pioneer().byName(name)!;
const store = (archetype: string, name: string, share: number, list: string) =>
  db.prepare('INSERT INTO meta_decks(format, archetype, name, share, list, source_url, fetched_at) VALUES (?, ?, ?, ?, ?, ?, ?)')
    .run('pioneer', archetype, name, share, list, `https://www.mtgtop8.com/event?e=1&d=${archetype}&f=PI`, '2026-11-29T00:00:00.000Z');

beforeAll(() => {
  db = seedDb();
  useServerDb(db);
  setActiveCollection('arena');
  replaceCollection(['4 Llanowar Elves', '2 Reclamation Sage', '1 Abrade'].join('\n'));
  setWildcards({ common: 2, uncommon: 4, rare: 0, mythic: 0 }, 'hand');
  store('1', 'Green Stompy', 12, ['4 Llanowar Elves', '4 Reclamation Sage', '2 Craterhoof Behemoth', '50 Forest', 'Sideboard', '3 Abrade'].join('\n'));
  store('2', 'Cheap Green', 5, ['4 Llanowar Elves', '3 Reclamation Sage', '53 Forest'].join('\n'));
  store('3', 'Red Burn', 20, ['4 Abrade', '4 Lightning Bolt', '2 Not A Real Card', '50 Mountain'].join('\n'));
  db.prepare('INSERT INTO meta_formats(format, fetched_at, info) VALUES (?, ?, ?)').run('pioneer', '2026-11-29T00:00:00.000Z', JSON.stringify({ source: 'MTGTop8', period: 'Last 2 Weeks', decks: 154 }));
});
afterAll(() => {
  useServerDb(null);
  db.close();
});

describe('GET /api/meta', () => {
  let r: MetaResponse;
  beforeAll(async () => {
    const res = await send(metaRoute.GET, 'GET', '/api/meta?arenaFormat=pioneer');
    expect(res.status).toBe(200);
    r = (await res.json()) as MetaResponse;
  });

  it('says where and when the metagame came from', () => {
    expect(r).toMatchObject({ format: 'pioneer', label: 'Pioneer', tracked: true, source: 'MTGTop8', fetchedAt: '2026-11-29T00:00:00.000Z', period: 'Last 2 Weeks', decksCounted: 154 });
    expect(r.refresh.running).toBe(false);
  });

  it('holds each list against the Arena collection by copies, main deck only', () => {
    const stompy = r.decks.find((d) => d.name === 'Green Stompy')!;
    expect(stompy.cards).toBe(60);
    expect(stompy.ownedCopies).toBe(4 + 2 + 0 + 50);
    const sage = c('Reclamation Sage');
    const hoof = c('Craterhoof Behemoth');
    expect(stompy.missing).toEqual([
      { oracleId: sage.oracleId, rarity: sage.arenaRarity, copies: 2 },
      { oracleId: hoof.oracleId, rarity: hoof.arenaRarity, copies: 2 },
    ]);
    // The sideboard's Abrade is not in the deck.
    expect(stompy.deck.main.some((e) => e.oracleId === c('Abrade').oracleId)).toBe(false);
    expect(stompy.deck.arenaFormat).toBe('pioneer');
  });

  it('lists the deck the wildcards can finish first and never flags a list with an unread line or an illegal card', () => {
    expect(r.decks.map((d) => d.name)).toEqual(['Cheap Green', 'Green Stompy', 'Red Burn']);
    expect(r.decks[0]).toMatchObject({ within: true, needed: { common: 0, uncommon: 1, rare: 0, mythic: 0 } });
    expect(r.decks[1]!.within).toBe(false);
    const burn = r.decks[2]!;
    expect(burn.within).toBe(false);
    expect(burn.notPlayable).toEqual(['Lightning Bolt']);
    expect(burn.unresolved).toEqual(['2 Not A Real Card']);
  });

  it('ranks what to craft by the share it unlocks, weighted by copies, with the card and its rarity', () => {
    const top = r.crafts[0]!;
    // 3 more Abrade in the 20% deck: 60. Reclamation Sage: 12 x 2 + 5 x 1 = 29.
    expect(top).toMatchObject({ oracleId: c('Abrade').oracleId, copies: 3, score: 60, decks: ['Red Burn'] });
    const sage = r.crafts.find((x) => x.oracleId === c('Reclamation Sage').oracleId)!;
    expect(sage).toMatchObject({ copies: 2, share: 17, score: 29, decks: ['Green Stompy', 'Cheap Green'] });
    expect(r.crafts.every((x) => !isBasicLand(pioneer().get(x.oracleId)!))).toBe(true);
    for (const x of r.crafts) expect(r.cards[x.oracleId]?.name).toBeTruthy();
  });

  it('saves a meta deck as an Arena deck of the format', async () => {
    const d = r.decks[0]!;
    const res = await send(decksRoute.POST, 'POST', '/api/decks', { deck: { ...d.deck, name: `${d.name} (Pioneer meta)` } });
    const saved = (await res.json()) as DeckResponse;
    expect(saved.format).toBe('pioneer');
    expect(saved.deck.collectionId).toBe('arena');
    expect(saved.deck.main.reduce((n, e) => n + e.qty, 0)).toBe(60);
  });

  it('answers for a format with nothing stored, says Timeless is not tracked, and refuses outside constructed', async () => {
    const std = (await (await send(metaRoute.GET, 'GET', '/api/meta?arenaFormat=standard')).json()) as MetaResponse;
    expect(std).toMatchObject({ fetchedAt: null, tracked: true, decks: [], crafts: [] });
    const timeless = (await (await send(metaRoute.GET, 'GET', '/api/meta?arenaFormat=timeless')).json()) as MetaResponse;
    expect(timeless.tracked).toBe(false);
    expect((await send(metaRoute.POST, 'POST', '/api/meta', { arenaFormat: 'timeless' })).status).toBe(400);
    expect((await send(metaRoute.GET, 'GET', '/api/meta?arenaFormat=brawl')).status).toBe(400);
  });
});

describe('POST /api/meta', () => {
  it('runs one fetch at a time and reports how it ended', async () => {
    let release: () => void = () => {};
    const gate = new Promise<void>((resolve) => { release = resolve; });
    const started = startMetaRefresh('pioneer', async (_db, log) => { log('meta pioneer: reading the metagame page'); await gate; throw new Error('the source is down'); });
    expect(started.refresh).toMatchObject({ running: true, format: 'pioneer' });
    expect(() => startMetaRefresh('pioneer', async () => {})).toThrow(/being fetched/);
    release();
    await new Promise((r) => setTimeout(r, 10));
    const after = (await (await send(metaRoute.GET, 'GET', '/api/meta?arenaFormat=pioneer')).json()) as MetaResponse;
    expect(after.refresh).toMatchObject({ running: false, error: 'the source is down' });
    // What was stored is still there.
    expect(after.decks.length).toBe(3);
  });
});
