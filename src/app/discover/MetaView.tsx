'use client';

import { useRouter } from 'next/navigation';
import { useCallback, useEffect, useRef, useState } from 'react';
import type { ConstructedFormat, Wildcards } from '@/engine/types';
import { useNotify } from '../components/Shell';
import { createDeck, getMeta, refreshMeta, type MetaDeckStatus, type MetaResponse } from '../lib/api';
import { formatLabel } from '../lib/formats';
import { fmtDate, isAbort } from '../lib/ui';

const RARITY_ORDER = ['mythic', 'rare', 'uncommon', 'common'] as const;
const wildcardText = (w: Wildcards): string => {
  const parts = RARITY_ORDER.filter((r) => w[r] > 0).map((r) => `${w[r]} ${r}`);
  return parts.length ? parts.join(', ') : 'none';
};
const RARITY_CLASS: Record<string, string> = { mythic: 'text-ember', rare: 'text-brass', uncommon: 'text-bone', common: 'text-ash' };

/**
 * "Meta decks" of a 60-card constructed format: the archetypes of the current metagame against the
 * MTG Arena collection (cheapest to finish first), and the cards worth crafting. The data is fetched
 * only when asked for ("Refresh meta", or `pnpm sync meta`).
 */
export function MetaView({ format }: { format: ConstructedFormat }) {
  const notify = useNotify();
  const router = useRouter();
  const [data, setData] = useState<MetaResponse | null>(null);
  const [failed, setFailed] = useState<string | null>(null);
  const [creating, setCreating] = useState<string | null>(null);
  const [open, setOpen] = useState<string | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const label = formatLabel(format);

  const load = useCallback((signal?: AbortSignal) => {
    getMeta(format, signal).then(
      (res) => {
        setData(res);
        setFailed(null);
        if (res.refresh.running) timer.current = setTimeout(() => load(signal), 3000);
      },
      (e) => { if (!isAbort(e)) setFailed(e instanceof Error ? e.message : String(e)); },
    );
  }, [format]);
  useEffect(() => {
    const ctrl = new AbortController();
    setData(null);
    load(ctrl.signal);
    return () => { ctrl.abort(); if (timer.current) clearTimeout(timer.current); };
  }, [load]);

  const refresh = async () => {
    try {
      const res = await refreshMeta(format);
      setData(res);
      if (timer.current) clearTimeout(timer.current);
      timer.current = setTimeout(() => load(), 3000);
    } catch (e) {
      notify.error(e);
    }
  };
  const create = async (d: MetaDeckStatus) => {
    setCreating(d.archetype);
    try {
      const saved = await createDeck({ ...d.deck, id: null, name: `${d.name} (${label} meta)` });
      router.push(`/deck/${saved.deck.id}`);
    } catch (e) {
      notify.error(e);
      setCreating(null);
    }
  };

  if (failed) return <p className="mt-6 text-band-low" role="alert">The meta decks could not be read: {failed}</p>;
  if (!data) return <p className="mt-6 text-ash">Reading the stored metagame</p>;
  const running = data.refresh.running;
  const name = (id: string) => data.cards[id]?.name ?? '?';

  return (
    <div className="mt-5" data-testid="meta-view">
      <div className="flex flex-wrap items-center gap-3 rounded-md border border-slag bg-anvil p-3 text-[0.86rem]">
        <div className="min-w-0 flex-1 text-ash">
          {!data.tracked ? (
            <span data-testid="meta-untracked">{data.source} does not track {label}, so there is no metagame for it here. Standard, Alchemy, Pioneer and Historic are covered.</span>
          ) : data.fetchedAt ? (
            <span data-testid="meta-source">
              {label} metagame from <a href={data.sourceUrl} target="_blank" rel="noreferrer" className="underline underline-offset-2">{data.source}</a>
              {data.period ? `, ${data.period.toLowerCase()}` : ''}{data.decksCounted ? ` (${data.decksCounted} decks)` : ''}, fetched {fmtDate(data.fetchedAt)}.
              {' '}These are tournament lists, mostly best-of-three: only the main deck is read, and the source does not list Arena best-of-one decks apart.
            </span>
          ) : (
            <span data-testid="meta-none">No metagame stored for {label} yet. Refresh meta fetches the largest archetypes from {data.source} (about two minutes: one request every five seconds). Nothing is fetched unless you ask.</span>
          )}
          {running && <span className="mt-1 block text-bone" data-testid="meta-progress">{data.refresh.lines.at(-1) ?? 'Starting'}</span>}
          {!running && data.refresh.error && <span className="mt-1 block text-band-low" role="alert">The last fetch failed: {data.refresh.error}</span>}
        </div>
        <button type="button" className="btn btn-sm shrink-0" disabled={running || !data.tracked} onClick={() => void refresh()} data-testid="meta-refresh">
          {running ? 'Fetching' : 'Refresh meta'}
        </button>
      </div>

      {data.decks.length > 0 && (
        <div className="mt-4 grid grid-cols-[minmax(0,1.6fr)_minmax(0,1fr)] gap-5">
          <section>
            <h2 className="text-[1.2rem]">Meta decks, cheapest to finish first</h2>
            <p className="mt-0.5 text-[0.82rem] text-smoke">
              Counted by copies against your MTG Arena collection; basic lands are free. Your wildcards: {wildcardText(data.wildcards)}.
            </p>
            <ol className="mt-2 grid gap-2">
              {data.decks.map((d, i) => (
                <li key={d.archetype} className="rounded-md border border-slag bg-anvil p-3" data-testid="meta-deck" data-name={d.name} data-within={d.within || undefined}>
                  <div className="flex items-center gap-3">
                    <span className="w-5 text-right text-smoke">{i + 1}</span>
                    <span className="min-w-0 flex-1">
                      <span className="display block truncate text-[1.1rem]">{d.name}</span>
                      <span className="text-[0.8rem] text-ash">
                        {d.share}% of the field · you hold {d.ownedCopies} of {d.cards} cards · wildcards needed: <span data-testid="meta-deck-wildcards">{wildcardText(d.needed)}</span>
                      </span>
                    </span>
                    {d.within
                      ? <span className="chip border-band-top text-band-top" title="Your wildcards cover every missing copy">Within your wildcards</span>
                      : d.over.length > 0 && <span className="chip border-band-mid text-band-mid" title="Rarities you need more wildcards of than you have">Short on {d.over.join(', ')}</span>}
                    <button type="button" className="btn btn-sm btn-quiet" onClick={() => setOpen(open === d.archetype ? null : d.archetype)} aria-expanded={open === d.archetype}>
                      {open === d.archetype ? 'Hide' : `Missing (${d.missing.length})`}
                    </button>
                    <button type="button" className="btn btn-sm btn-primary" disabled={creating !== null} onClick={() => void create(d)} data-testid="meta-create">
                      {creating === d.archetype ? 'Creating' : 'Create this deck'}
                    </button>
                  </div>
                  {(d.notPlayable.length > 0 || d.unresolved.length > 0) && (
                    <p className="mt-1.5 pl-8 text-[0.8rem] text-band-mid">
                      {d.notPlayable.length > 0 && `Not on Arena or not legal in ${label}: ${d.notPlayable.join(', ')}. `}
                      {d.unresolved.length > 0 && `Lines not recognised: ${d.unresolved.join('; ')}.`}
                    </p>
                  )}
                  {open === d.archetype && (
                    <div className="mt-2 pl-8 text-[0.84rem]">
                      {d.missing.length === 0 ? <p className="text-ash">You own every card of this list.</p> : (
                        <ul className="columns-2 gap-6">
                          {d.missing.map((m) => (
                            <li key={m.oracleId} className="truncate"><span className="inline-block w-5 text-right text-smoke">{m.copies}</span> {name(m.oracleId)} <span className={RARITY_CLASS[m.rarity]}>({m.rarity})</span></li>
                          ))}
                        </ul>
                      )}
                      <a href={d.sourceUrl} target="_blank" rel="noreferrer" className="mt-1.5 inline-block text-[0.8rem] text-ash underline underline-offset-2">The list at {data.source}</a>
                    </div>
                  )}
                </li>
              ))}
            </ol>
          </section>

          <section data-testid="meta-crafts">
            <h2 className="text-[1.2rem]">What to craft</h2>
            <p className="mt-0.5 text-[0.82rem] text-smoke">
              Cards you lack, by how much of the metagame they unlock: the share of every archetype that plays the card, times the copies it still needs.
            </p>
            <ol className="mt-2 grid gap-1">
              {data.crafts.map((c, i) => (
                <li key={c.oracleId} className="flex items-baseline gap-2 rounded border border-slag bg-anvil px-2.5 py-1.5 text-[0.86rem]" data-testid="meta-craft" title={`Played by: ${c.decks.join(', ')}`}>
                  <span className="w-5 shrink-0 text-right text-smoke">{i + 1}</span>
                  <span className="min-w-0 flex-1 truncate">
                    {c.copies}× {name(c.oracleId)} <span className={RARITY_CLASS[c.rarity]}>({c.rarity})</span>
                    <span className="block truncate text-[0.75rem] text-smoke">{c.decks.join(', ')}</span>
                  </span>
                  <span className="shrink-0 text-ash" title="Share of the field of the archetypes that play it">{Math.round(c.share)}%</span>
                </li>
              ))}
              {data.crafts.length === 0 && <li className="text-ash">Nothing to craft: you own every card of these lists.</li>}
            </ol>
          </section>
        </div>
      )}
    </div>
  );
}
