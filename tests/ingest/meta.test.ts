import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { META_TOP, syncMeta } from '@/ingest/meta';
import { parseArgs } from '@/ingest/sync';
import { USER_AGENT } from '@/ingest/http';
import { openDb } from '@/server/db';

const FIXTURES = fileURLToPath(new URL('../fixtures/meta/', import.meta.url));
const read = (name: string) => readFileSync(FIXTURES + name, 'utf8');

/** Serves the saved pages for every request, and records what was asked. */
function fakeSite(opts: { formatStatus?: number } = {}) {
  const asked: { url: string; agent: string | null }[] = [];
  const fetchImpl = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = String(input);
    asked.push({ url, agent: new Headers(init?.headers).get('User-Agent') });
    if (url.includes('/format?')) return new Response(read('mtgtop8-format-pioneer.html'), { status: opts.formatStatus ?? 200 });
    if (url.includes('/archetype?')) return new Response(read('mtgtop8-archetype-981.html'), { status: 200 });
    if (url.includes('/mtgo?')) return new Response(read('mtgtop8-deck-917233.txt'), { status: 200 });
    return new Response('not found', { status: 404 });
  }) as typeof fetch;
  return { asked, fetchImpl };
}

describe('pnpm sync meta', () => {
  it('is opt-in: a step of its own, never part of "all"', () => {
    expect(parseArgs(['all']).steps).not.toContain('meta');
    expect(parseArgs([]).steps).not.toContain('meta');
    expect(parseArgs(['meta']).steps).toEqual(['meta']);
    expect(parseArgs(['meta', '--match', 'pioneer']).flags.match).toBe('pioneer');
  });

  it('stores the largest archetypes of a format with their list, share and source, asking only the source', async () => {
    const db = openDb(':memory:');
    const site = fakeSite();
    const lines: string[] = [];
    await syncMeta(db, (l) => lines.push(l), { formats: ['pioneer'], delayMs: 0, http: { fetchImpl: site.fetchImpl } });
    const rows = db.prepare('SELECT archetype, name, share, list, source_url AS url FROM meta_decks WHERE format = ? ORDER BY share DESC, name').all('pioneer') as { archetype: string; name: string; share: number; list: string; url: string }[];
    expect(rows.length).toBe(META_TOP);
    // The largest shares of the page, largest first.
    expect(rows.map((r) => r.share)).toEqual([...rows.map((r) => r.share)].sort((a, b) => b - a));
    const selesnya = rows.find((r) => r.archetype === '981')!;
    expect(selesnya).toMatchObject({ name: 'Selesnya Aggro', share: 10 });
    expect(selesnya.list).toContain('4 Collected Company');
    expect(selesnya.url).toBe('https://www.mtgtop8.com/event?e=94505&d=917233&f=PI');
    const state = db.prepare('SELECT info FROM meta_formats WHERE format = ?').get('pioneer') as { info: string };
    expect(JSON.parse(state.info)).toMatchObject({ source: 'MTGTop8', period: 'Last 2 Weeks', decks: 154, archetypes: META_TOP });
    // One metagame page, then a page and a list per archetype; every request to the source, with the app's User-Agent.
    expect(site.asked.length).toBe(1 + 2 * META_TOP);
    expect(site.asked.every((a) => a.url.startsWith('https://www.mtgtop8.com/') && a.agent === USER_AGENT)).toBe(true);
    expect(site.asked[0]!.url).toBe('https://www.mtgtop8.com/format?f=PI');
    expect(lines.at(-1)).toMatch(/12 archetypes stored \(Last 2 Weeks, 154 decks\)/);
    db.close();
  });

  it('keeps what was stored when the source cannot be read, and says so', async () => {
    const db = openDb(':memory:');
    await syncMeta(db, () => {}, { formats: ['pioneer'], delayMs: 0, top: 2, http: { fetchImpl: fakeSite().fetchImpl } });
    const before = db.prepare('SELECT count(*) AS n FROM meta_decks').get() as { n: number };
    expect(before.n).toBe(2);
    await expect(syncMeta(db, () => {}, { formats: ['pioneer'], delayMs: 0, http: { fetchImpl: fakeSite({ formatStatus: 503 }).fetchImpl } })).rejects.toThrow(/no format could be fetched/);
    expect(db.prepare('SELECT count(*) AS n FROM meta_decks').get()).toEqual(before);
    db.close();
  });

  it('fetches nothing for a format the source does not track', async () => {
    const db = openDb(':memory:');
    const site = fakeSite();
    await syncMeta(db, () => {}, { formats: ['timeless'], delayMs: 0, http: { fetchImpl: site.fetchImpl } });
    expect(site.asked).toEqual([]);
    db.close();
  });
});
