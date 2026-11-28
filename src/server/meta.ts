import type { MetaRefreshState, MetaResponse } from '@/app/lib/api';
import { formatLabel, isConstructedFormat } from '@/engine/format';
import { META_FORMAT_CODE, META_SOURCE, META_SOURCE_URL, craftSuggestions, metaDeckStatus, rankMetaDecks, type MetaDeckRow } from '@/engine/meta';
import { parseDecklist } from '@/engine/text';
import type { ConstructedFormat, Format } from '@/engine/types';
import { syncMeta } from '@/ingest/meta';
import { cardLookup } from './cards';
import { activeCollectionId, activeFormat, collectionKind, ownedQuantities } from './collection';
import { HttpError } from './http';
import { getCardDb, getDb } from './store';
import { getWildcards } from './wildcards';

/** Crafts listed on the page. */
export const MAX_CRAFTS = 40;
const MAX_LINES = 60;

interface Refresh { running: boolean; format: ConstructedFormat | null; startedAt: string | null; finishedAt: string | null; error: string | null; lines: string[] }
// On globalThis, like the sync runner: a refresh must stay visible to every route bundle.
const KEY = '__commanderForgeMetaRefresh';
const holder = globalThis as unknown as Record<string, Refresh | undefined>;
const refresh = (): Refresh => (holder[KEY] ??= { running: false, format: null, startedAt: null, finishedAt: null, error: null, lines: [] });

const refreshState = (): MetaRefreshState => {
  const r = refresh();
  return { running: r.running, format: r.format, startedAt: r.startedAt, finishedAt: r.finishedAt, error: r.error, lines: r.lines.slice(-8) };
};

/** The constructed format a meta request is for: the active Arena collection's chosen format. 400 when it is not one. */
function metaFormat(arena: unknown): ConstructedFormat {
  const format: Format = activeFormat(arena);
  if (!isConstructedFormat(format)) throw new HttpError(400, 'Meta decks are for the 60-card constructed formats: pick Standard, Alchemy, Pioneer, Historic or Timeless on an MTG Arena collection.');
  return format;
}

/**
 * GET /api/meta: the stored metagame of the format against the active (MTG Arena) collection: each
 * archetype with what the collection holds of it by copies and the wildcards it still needs,
 * cheapest to finish first, and the cards worth crafting. Never asks the network.
 */
export function metaReport(arena: unknown): MetaResponse {
  const format = metaFormat(arena);
  const tracked = META_FORMAT_CODE[format] !== undefined;
  const db = getDb();
  const state = db.prepare('SELECT fetched_at AS fetchedAt, info FROM meta_formats WHERE format = ?').get(format) as { fetchedAt: string; info: string } | undefined;
  let info: { period?: string | null; decks?: number | null } = {};
  try {
    info = state ? (JSON.parse(state.info) as typeof info) : {};
  } catch {
    // unreadable info is shown as none
  }
  const rows = db
    .prepare('SELECT format, archetype, name, share, list, source_url AS sourceUrl, fetched_at AS fetchedAt FROM meta_decks WHERE format = ? ORDER BY share DESC, name')
    .all(format) as MetaDeckRow[];
  const cards = getCardDb(format);
  const ownedQty = collectionKind(activeCollectionId()) === 'arena' ? ownedQuantities() : new Map<string, number>();
  const wildcards = getWildcards(activeCollectionId()).wildcards;
  const statuses = rows.map((row) => {
    const parsed = parseDecklist(row.list, cards, { constructed: true, size: 60 });
    return metaDeckStatus(row, parsed.main, parsed.unresolved.map((u) => u.text), cards, ownedQty, wildcards);
  });
  const decks = rankMetaDecks(statuses);
  const crafts = craftSuggestions(statuses).slice(0, MAX_CRAFTS);
  return {
    format, label: formatLabel(format), tracked, source: META_SOURCE, sourceUrl: META_SOURCE_URL,
    fetchedAt: state?.fetchedAt ?? null, period: info.period ?? null, decksCounted: info.decks ?? null,
    wildcards, decks, crafts, refresh: refreshState(),
    cards: cardLookup([...new Set([...decks.flatMap((d) => d.missing.map((m) => m.oracleId)), ...crafts.map((c) => c.oracleId)])]),
  };
}

/**
 * POST /api/meta: fetches the format's metagame from the source now (about two minutes: one request
 * every five seconds). Opt-in: nothing asks the source unless this is called or `pnpm sync meta` is run.
 */
export function startMetaRefresh(arena: unknown, run: typeof syncMeta = syncMeta): MetaResponse {
  const format = metaFormat(arena);
  if (META_FORMAT_CODE[format] === undefined) throw new HttpError(400, `${META_SOURCE} does not track ${formatLabel(format)}, so there is no metagame to fetch for it.`);
  const r = refresh();
  if (r.running) throw new HttpError(409, `The ${formatLabel(r.format ?? format)} metagame is being fetched; wait for it to finish.`);
  Object.assign(r, { running: true, format, startedAt: new Date().toISOString(), finishedAt: null, error: null, lines: [] } satisfies Partial<Refresh>);
  const log = (line: string) => {
    r.lines.push(line);
    if (r.lines.length > MAX_LINES) r.lines.splice(0, r.lines.length - MAX_LINES);
  };
  void run(getDb(), log, { formats: [format] })
    .catch((err: unknown) => { r.error = err instanceof Error ? err.message : String(err); })
    .finally(() => { r.running = false; r.finishedAt = new Date().toISOString(); });
  return metaReport(arena);
}
