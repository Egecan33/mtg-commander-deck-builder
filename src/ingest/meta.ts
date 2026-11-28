import {
  META_CRAWL_DELAY_S, META_FORMAT_CODE, META_SOURCE, META_SOURCE_URL, parseMetaArchetypePage, parseMetaFormatPage, type MetaArchetypeRef,
} from '@/engine/meta';
import type { ConstructedFormat } from '@/engine/types';
import type { Db } from '@/server/db';
import type { Log } from './cards';
import { httpGet, type HttpOptions } from './http';

/** Archetypes fetched per format: the largest shares. Two requests each, five seconds apart. */
export const META_TOP = 12;
export const META_FORMATS = Object.keys(META_FORMAT_CODE) as ConstructedFormat[];

export interface MetaSyncOptions {
  /** Formats to fetch (default: every format the source tracks). */
  formats?: ConstructedFormat[];
  top?: number;
  /** Milliseconds between two requests (default: the source's crawl delay). Tests pass 0. */
  delayMs?: number;
  http?: HttpOptions;
}

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

/**
 * `pnpm sync meta`: the current metagame of the 60-card constructed formats from MTGTop8. Opt-in
 * and on demand (it is not part of `pnpm sync all`, and the app works without it). Per format: the
 * metagame page, then for each of the `META_TOP` largest archetypes its page and the text of its
 * most recent list. One request every five seconds (the crawl delay the source's robots.txt asks
 * for), the app's own User-Agent, nothing personal in any request. A format is replaced only when
 * its fetch brought lists; a failed format keeps what it had.
 */
export async function syncMeta(db: Db, log: Log, opts: MetaSyncOptions = {}): Promise<void> {
  const formats = (opts.formats ?? META_FORMATS).filter((f) => META_FORMAT_CODE[f] !== undefined);
  const top = opts.top ?? META_TOP;
  const delay = opts.delayMs ?? META_CRAWL_DELAY_S * 1000;
  let first = true;
  const get = async (path: string): Promise<string> => {
    if (!first && delay > 0) await sleep(delay);
    first = false;
    const url = `${META_SOURCE_URL}${path}`;
    const res = await httpGet(url, opts.http);
    if (!res.ok) {
      await res.body?.cancel().catch(() => undefined);
      throw new Error(`GET ${url} -> HTTP ${res.status}`);
    }
    return res.text();
  };

  let done = 0;
  const failed: string[] = [];
  for (const format of formats) {
    const code = META_FORMAT_CODE[format]!;
    try {
      log(`meta ${format}: reading the metagame page`);
      const page = parseMetaFormatPage(await get(`/format?f=${code}`));
      if (page.archetypes.length === 0) throw new Error('the metagame page lists no archetypes (the page layout may have changed)');
      const picks: MetaArchetypeRef[] = [...page.archetypes].sort((a, b) => b.share - a.share).slice(0, top);
      const fetchedAt = new Date().toISOString();
      const rows: { archetype: string; name: string; share: number; list: string; sourceUrl: string }[] = [];
      for (const a of picks) {
        const decks = parseMetaArchetypePage(await get(`/archetype?a=${a.id}&meta=${a.meta}&f=${code}`));
        const pick = decks[0];
        if (!pick) {
          log(`meta ${format}: ${a.name} has no list on its page, skipped`);
          continue;
        }
        const list = await get(`/mtgo?d=${pick.deck}`);
        if (!/^\s*\d+\s+\S/m.test(list)) {
          log(`meta ${format}: ${a.name} came without a readable list, skipped`);
          continue;
        }
        rows.push({ archetype: a.id, name: a.name, share: a.share, list, sourceUrl: `${META_SOURCE_URL}/event?e=${pick.event}&d=${pick.deck}&f=${code}` });
        log(`meta ${format}: ${a.name} ${a.share}% (${rows.length}/${picks.length})`);
      }
      if (rows.length === 0) throw new Error('no archetype came with a list');
      db.transaction(() => {
        db.prepare('DELETE FROM meta_decks WHERE format = ?').run(format);
        const insert = db.prepare('INSERT INTO meta_decks(format, archetype, name, share, list, source_url, fetched_at) VALUES (?, ?, ?, ?, ?, ?, ?)');
        for (const r of rows) insert.run(format, r.archetype, r.name, r.share, r.list, r.sourceUrl, fetchedAt);
        db.prepare('INSERT INTO meta_formats(format, fetched_at, info) VALUES (?, ?, ?) ON CONFLICT(format) DO UPDATE SET fetched_at = excluded.fetched_at, info = excluded.info')
          .run(format, fetchedAt, JSON.stringify({ source: META_SOURCE, period: page.period, decks: page.decks, archetypes: rows.length }));
      })();
      done++;
      log(`meta ${format}: ${rows.length} archetypes stored (${page.period ?? 'period not stated'}${page.decks ? `, ${page.decks} decks` : ''})`);
    } catch (err) {
      failed.push(format);
      log(`meta ${format}: failed, the stored lists were kept: ${err instanceof Error ? err.message : String(err)}`);
    }
  }
  if (done === 0 && failed.length > 0) throw new Error(`meta: no format could be fetched (${failed.join(', ')})`);
}
