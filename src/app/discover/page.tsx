'use client';

import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useEffect, useRef, useState } from 'react';
import type { Bracket } from '@/engine/types';
import { CardImage } from '../components/card';
import { useFreeOnly } from '../components/held';
import { useBuildFormat, useCollections, useNotify, useProxies, useStatus } from '../components/Shell';
import { createDeck, getDiscover, getDiscoverTiers, startDiscover, type CardLookup, type DiscoverEntry, type DiscoverScope, type DiscoverState, type DiscoverTier } from '../lib/api';
import { commanderHref } from '../lib/links';
import { BAND_VAR, BRACKETS, bandOf, bracketName, fmtPrice } from '../lib/ui';
import { CONSTRUCTED_OUT_OF_SCOPE, formatLabel, isConstructedFormat } from '../lib/formats';
import { MetaView } from './MetaView';

const tierLabel = (t: DiscoverTier) =>
  t.kind === 'crafted' ? 'Within your wildcards' : t.kind === 'unlimited' ? 'Whole Arena pool' : t.cap === null ? 'Unlimited' : t.cap === 0 ? 'Owned only' : `Up to ${t.cap} buys`;
/** MTG Arena tiers: the wildcards the deck needs per rarity, in place of a price. */
const wildcardText = (t: DiscoverTier) => {
  const w = t.wildcards;
  const parts = w ? (['mythic', 'rare', 'uncommon', 'common'] as const).filter((r) => w[r] > 0).map((r) => `${w[r]} ${r}`) : [];
  return parts.length ? `wildcards: ${parts.join(', ')}` : 'no wildcards';
};
const priceText = (t: DiscoverTier) =>
  t.wildcards ? wildcardText(t) : t.buys.length === 0 ? 'nothing to buy' : `$${t.price.toFixed(t.price < 100 ? 2 : 0)}${t.unpriced ? ` + ${t.unpriced} unpriced (?)` : ''}`;
const tierKey = (t: DiscoverTier) => t.kind ?? String(t.cap);

/**
 * The last result seen per search, kept while the app is open: coming back to the page shows it at
 * once instead of an empty page while the server answers.
 */
const seen = new Map<string, DiscoverState>();

export default function DiscoverPage() {
  const notify = useNotify();
  const router = useRouter();
  const proxies = useProxies();
  const { status } = useStatus();
  const { active } = useCollections();
  const [freeOnlyPref, setFreeOnly] = useFreeOnly();
  // Boxes and built decks only exist in a collection kept by hand. null until known, so the search starts once.
  const manual = active?.kind === 'manual';
  // The MTG Arena collection: Brawl commanders, Arena cards, and tiers by wildcards instead of buys.
  const brawl = active?.kind === 'arena';
  const buildFormat = useBuildFormat() ?? undefined;
  // A 60-card constructed format: no commanders, so the entries are archetypes (colours and a theme).
  const con = isConstructedFormat(buildFormat);
  const freeOnly = freeOnlyPref === null ? null : manual && freeOnlyPref;
  const [bracket, setBracket] = useState<Bracket>(3);
  const [scope, setScope] = useState<DiscoverScope>('owned');
  const [state, setState] = useState<DiscoverState | null>(null);
  const [lookup, setLookup] = useState<CardLookup>({});
  const [open, setOpen] = useState<string | null>(null);
  const [lazy, setLazy] = useState<Record<string, DiscoverTier[] | 'loading'>>({});
  const [picked, setPicked] = useState<string>('0');
  const [creating, setCreating] = useState(false);
  // Constructed formats: the decks built from the collection, or the current metagame against it.
  const [view, setView] = useState<'mine' | 'meta'>('mine');
  const showMeta = con && view === 'meta';
  const run = useRef(0);

  const ready = status?.ready === true;
  useEffect(() => {
    if (!ready || freeOnly === null) return;
    const mine = ++run.current;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let restarted = false;
    const take = (s: DiscoverState) => {
      if (mine !== run.current) return;
      // The job finished on EDHREC data that has changed since (GET answers 'idle' for a stale
      // result): start it again, once, instead of showing an empty page.
      if (s.status === 'idle' && !restarted) {
        restarted = true;
        startDiscover(bracket, scope, freeOnly, buildFormat).then(take, (e) => notify.error(e));
        return;
      }
      seen.set(seenKey, s);
      setState(s);
      setLookup((cur) => ({ ...cur, ...s.cards }));
      if (s.status === 'running') timer = setTimeout(() => getDiscover(bracket, scope, freeOnly, undefined, buildFormat).then(take, (e) => notify.error(e)), 700);
    };
    const seenKey = [active?.id, buildFormat, bracket, scope, freeOnly].join(':');
    const last = seen.get(seenKey) ?? null;
    setState(last);
    if (last) setLookup((cur) => ({ ...cur, ...last.cards }));
    setOpen(null);
    setLazy({});
    startDiscover(bracket, scope, freeOnly, buildFormat).then(take, (e) => notify.error(e));
    return () => {
      run.current++;
      if (timer) clearTimeout(timer);
    };
  }, [ready, bracket, scope, freeOnly, buildFormat, notify, active?.id]);

  const lazyKey = (id: string) => `${bracket}:${scope}:${freeOnly ? 'free' : 'all'}:${id}`;
  const expand = (entry: DiscoverEntry) => {
    const id = entry.key ?? entry.commander.oracleId;
    if (open === id) return setOpen(null);
    setOpen(id);
    setPicked(tierKey(entry.tiers[0]));
    const key = lazyKey(id);
    // On Arena every tier comes with the entry.
    if (lazy[key] || state?.status !== 'done' || entry.tiers.some((t) => t.kind)) return;
    setLazy((l) => ({ ...l, [key]: 'loading' }));
    getDiscoverTiers(bracket, id, scope, !!freeOnly, buildFormat).then(
      (res) => {
        setLookup((cur) => ({ ...cur, ...res.cards }));
        setLazy((l) => ({ ...l, [key]: res.tiers }));
      },
      (e) => {
        notify.error(e);
        setLazy((l) => {
          const next = { ...l };
          delete next[key];
          return next;
        });
      },
    );
  };

  const create = async (entry: DiscoverEntry, t: DiscoverTier) => {
    setCreating(true);
    try {
      const name = `${entry.title ?? entry.commander.frontName} (${t.kind === 'crafted' ? 'within my wildcards' : t.cap === null ? 'best build' : t.cap === 0 ? 'from my collection' : `${t.buys.length} buys`})`;
      const saved = await createDeck({ ...t.deck, id: null, name, ...(buildFormat && buildFormat !== 'brawl' ? { arenaFormat: buildFormat } : {}) });
      router.push(`/deck/${saved.deck.id}`);
    } catch (e) {
      notify.error(e);
      setCreating(false);
    }
  };
  const copy = async (t: DiscoverTier) => {
    const text = t.buys.map((id) => `1 ${lookup[id]?.name ?? id}`).join('\n');
    try {
      await navigator.clipboard.writeText(text);
      notify.info(`Copied ${t.buys.length} card names`);
    } catch {
      notify.error('The browser did not allow copying. Open the deck and use Export instead.');
    }
  };

  const running = state?.status === 'running';
  return (
    <div className="mx-auto max-w-[72rem] px-6 py-6" data-testid="discover-page">
      <div className="flex items-end gap-6">
        <div className="min-w-0 flex-1">
          <h1 className="text-[1.7rem] leading-tight">Best from your collection</h1>
          <p className="mt-1 max-w-[46rem] text-ash">
            {con
              ? `Which ${formatLabel(buildFormat)} decks your MTG Arena collection builds best. ${formatLabel(buildFormat)} has no commanders, so each entry is an archetype: one or two colours and the theme your cards of those colours support. Decks use no more copies of a card than you own; basic lands are free. Each also shows what your wildcards would add, counted by copies. ${CONSTRUCTED_OUT_OF_SCOPE}`
              : <>{scope === 'owned'
              ? 'Which commanders you own make the best deck out of cards you already have, and how much better each gets with a few purchases.'
              : 'Which commanders you do not have would work best with the cards you already own. The commander is the one card to get; open a row to see what a few more would add.'}{' '}
            Basic lands count as owned. Only single commanders are looked at, not partner pairs.</>}
            {brawl && !con && ` On MTG Arena: ${buildFormat === 'standardbrawl' ? 'Standard Brawl' : 'Brawl'} commanders (planeswalkers too) and cards on Arena only; the budget is your wildcards, set on the Collection page. Arena-only digital cards are not in the card data.`}
          </p>
          <div className="mt-3 flex flex-wrap items-center gap-4">
            {!con && <div className="seg" role="group" aria-label="Whose commanders">
              <button type="button" aria-pressed={scope === 'owned'} onClick={() => setScope('owned')} data-testid="discover-scope-owned">Commanders I own</button>
              <button type="button" aria-pressed={scope === 'unowned'} onClick={() => setScope('unowned')} data-testid="discover-scope-unowned">Commanders I don’t own</button>
            </div>}
            {manual && (
              <label className="flex cursor-pointer items-center gap-1.5 text-[0.86rem] text-ash" title="Leave out copies sealed in a box or in a built deck, so the decks only use cards that are free">
                <input type="checkbox" checked={!!freeOnly} disabled={freeOnly === null} onChange={(e) => setFreeOnly(e.target.checked)} data-testid="free-only" />
                Use free copies only
              </label>
            )}
          </div>
        </div>
        {buildFormat !== 'standardbrawl' && !con && (
        <div className="shrink-0">
          <div className="mb-1 text-[0.75rem] text-ash">Bracket: {bracketName(bracket)}</div>
          <div className="seg" role="group" aria-label="Bracket">
            {BRACKETS.map((b) => (
              <button key={b.n} type="button" aria-pressed={bracket === b.n} title={`${b.name}. ${b.blurb}`} onClick={() => setBracket(b.n)} data-testid={`discover-bracket-${b.n}`}>{b.n}</button>
            ))}
          </div>
        </div>
        )}
      </div>

      {con && (
        <div className="seg mt-4" role="group" aria-label="What to show">
          <button type="button" aria-pressed={view === 'mine'} onClick={() => setView('mine')} data-testid="discover-view-mine">Built from my collection</button>
          <button type="button" aria-pressed={view === 'meta'} onClick={() => setView('meta')} data-testid="discover-view-meta">Meta decks and what to craft</button>
        </div>
      )}
      {showMeta && buildFormat && isConstructedFormat(buildFormat) && <MetaView format={buildFormat} />}
      {!showMeta && <>
      {state?.status === 'empty' && (
        <div className="mt-8 max-w-[40rem] rounded-md border border-dashed border-slag p-5" data-testid="discover-empty">
          <p className="display text-[1.1rem]">Import your collection first</p>
          <p className="mt-1 text-ash">This page ranks the {con ? 'decks' : 'commanders you own by the deck'} your own cards can build. It needs to know what you own.</p>
          <Link href="/collection" className="btn btn-primary mt-4">Go to Collection</Link>
        </div>
      )}
      {state?.status === 'error' && <p className="mt-6 text-band-low" role="alert">The search failed: {state.error}</p>}
      {(running || !state) && (
        <div className="mt-6" data-testid="discover-progress">
          <div className="flex items-baseline gap-2 text-[0.9rem]">
            <span>{state?.stage || 'Starting'}</span>
            <span className="text-smoke">{state && state.total ? `${state.done} of ${state.total}` : ''}</span>
          </div>
          <div className="mt-1.5 h-1.5 overflow-hidden rounded-full bg-iron">
            <div className="h-full rounded-full bg-brass transition-[width]" style={{ width: `${state && state.total ? (state.done / state.total) * 100 : 3}%` }} />
          </div>
        </div>
      )}
      {state?.status === 'done' && (
        <p className="mt-5 text-[0.86rem] text-smoke" data-testid="discover-summary">
          {con
            ? state.entries.length === 0
              ? `Your collection holds too few ${formatLabel(buildFormat)}-legal cards in any one or two colours to build a deck (24 spells, 8 of each colour).`
              : `${state.entries.length} of the 15 one- and two-colour archetypes your collection can field, best deck from your own cards first, in ${(state.ms / 1000).toFixed(0)} s.`
            : state.considered === 0
            ? scope === 'owned' ? 'No card in your collection can be a commander.' : 'There is no commander you do not own.'
            : state.built < state.considered
              ? `Showing the best ${state.built} of ${state.considered} commanders you ${scope === 'owned' ? 'own' : 'do not own'}, in ${(state.ms / 1000).toFixed(0)} s.`
              : `All ${state.considered} commanders you ${scope === 'owned' ? 'own' : 'do not own'}, best deck first.`}
        </p>
      )}

      <ol className="mt-3 grid gap-2.5">
        {(state?.entries ?? []).map((entry, i) => {
          const id = entry.key ?? entry.commander.oracleId;
          const extra = lazy[lazyKey(id)];
          const tiers = entry.tiers.some((t) => t.kind) ? entry.tiers : [entry.tiers[0], ...(Array.isArray(extra) ? extra : []), entry.tiers[1]];
          const isOpen = open === id;
          const shown = tiers.find((t) => tierKey(t) === picked) ?? tiers[0];
          // Free copies only: a commander you own whose every copy is held counts as one to get.
          const heldCommander = scope === 'unowned' && !!freeOnly && entry.commander.owned;
          const pageHref = `${commanderHref(entry.commander)}?owned=1${freeOnly ? '&free=1' : ''}`;
          return (
            <li key={id} className="rounded-md border border-slag bg-anvil" data-testid="discover-entry" data-name={entry.title ?? entry.commander.name}>
              <div className="flex w-full items-center gap-4 p-3">
                <span className="w-6 text-right text-smoke">{i + 1}</span>
                {entry.key ? (
                  <span className="card relative w-[4.2rem] shrink-0" title={`${entry.commander.name}: the deck's best card`}>
                    <CardImage id={entry.commander.oracleId} name={entry.commander.name} known />
                  </span>
                ) : (
                <Link href={pageHref} className="card relative w-[4.2rem] shrink-0" aria-label={`${entry.commander.name}: commander page`} tabIndex={-1}>
                  <CardImage id={id} name={entry.commander.name} known />
                  {heldCommander && <span className="pointer-events-none absolute left-[3%] top-[2%] h-2.5 w-2.5 rounded-full bg-band-top ring-2 ring-soot" title="In your collection" data-testid="owned-dot" />}
                </Link>
                )}
                <span className="min-w-0 flex-1">
                  {entry.key
                    ? <span className="display block truncate text-[1.15rem]" data-testid="discover-archetype">{entry.title}</span>
                    : <Link href={pageHref} className="display block truncate text-[1.15rem] hover:underline" data-testid="discover-commander-link">{entry.commander.name}</Link>}
                  {entry.key && <span className="block text-[0.8rem] text-ash">{entry.preScore} owned spell copies in {(entry.colors ?? []).join('') || 'these colours'}</span>}
                  {heldCommander && <span className="block text-[0.8rem] text-ember" data-testid="discover-held-note">Owned, but held by a box or a built deck</span>}
                  <span className="text-[0.8rem] text-smoke">
                    {entry.tiers.some((t) => t.kind)
                      ? isOpen ? 'Pick a tier to see what to craft' : entry.key ? 'Expand for the decklists and what your wildcards add' : 'Expand for the deck from the whole Arena pool'
                      : isOpen ? 'Pick a tier to see what to buy' : 'Expand for the 5, 10, 15 and 20-buy tiers'}
                  </span>
                </span>
                <button type="button" className="flex items-center gap-4 text-left" onClick={() => expand(entry)} aria-expanded={isOpen} aria-label={`${isOpen ? 'Collapse' : 'Expand'} the tiers for ${entry.commander.name}`} data-testid="discover-expand">
                  {[entry.tiers[0], entry.tiers[1]].map((t) => (
                    <span key={tierKey(t)} className="w-[10.5rem] shrink-0 rounded-md border border-slag bg-soot px-3 py-1.5">
                      <span className="block text-[0.75rem] text-ash">{tierLabel(t)}</span>
                      <span className="display text-[1.35rem] font-bold leading-none" style={{ color: BAND_VAR[bandOf(t.rating)] }}>{t.rating}</span>
                      <span className="ml-2 text-[0.75rem] text-smoke">{t.buys.length ? `${t.buys.length} to ${t.kind ? 'craft' : 'buy'}` : t.kind ? 'nothing to craft' : 'no buys'}</span>
                      <span className="mt-0.5 block text-[0.7rem] text-smoke" data-testid="discover-basis">{entry.basis === 'edhrec' ? 'Scored with EDHREC data' : 'Scored from card text'}</span>
                    </span>
                  ))}
                </button>
              </div>

              {isOpen && (
                <div className="border-t border-slag p-3" data-testid="discover-detail">
                  <div className="flex flex-wrap gap-2" role="group" aria-label="Buy tiers">
                    {tiers.map((t) => (
                      <button key={tierKey(t)} type="button" aria-pressed={shown === t} onClick={() => setPicked(tierKey(t))} className={`rounded-md border px-3 py-1.5 text-left ${shown === t ? 'border-brass bg-iron' : 'border-slag bg-soot hover:border-smoke'}`} data-testid="discover-tier" data-cap={tierKey(t)}>
                        <span className="block text-[0.75rem] text-ash">{tierLabel(t)}</span>
                        <span className="display text-[1.15rem] font-bold" style={{ color: BAND_VAR[bandOf(t.rating)] }}>{t.rating}</span>
                        <span className="ml-2 text-[0.75rem] text-smoke" data-testid="discover-tier-cost">{t.buys.length} to {t.kind ? 'craft' : 'buy'}, {priceText(t)}</span>
                      </button>
                    ))}
                    {extra === 'loading' && <span className="self-center text-[0.86rem] text-ash">Working out the 5 to 20-buy tiers</span>}
                  </div>

                  <div className="mt-3 flex flex-wrap items-center gap-2">
                    <button type="button" className="btn btn-primary btn-sm" disabled={creating} onClick={() => void create(entry, shown)} data-testid="discover-create">Create this deck</button>
                    <button type="button" className="btn btn-sm" disabled={shown.buys.length === 0} onClick={() => void proxies.add(shown.buys.map((oracleId) => ({ oracleId, qty: 1 })))} data-testid="discover-proxy">Add buys to proxy list</button>
                    <button type="button" className="btn btn-sm" disabled={shown.buys.length === 0} onClick={() => void copy(shown)} data-testid="discover-copy">Copy buy list</button>
                    <span className="text-[0.84rem] text-ash">{tierLabel(shown)}: rating {shown.rating}, {shown.buys.length} to {shown.kind ? 'craft' : 'buy'}, {priceText(shown)}</span>
                  </div>
                  {entry.key && (
                    <ul className="mt-3 columns-3 gap-6 text-[0.86rem]" data-testid="discover-decklist">
                      {shown.deck.main.map((e) => (
                        <li key={e.oracleId} className="truncate">
                          <span className="inline-block w-5 text-right text-smoke">{e.qty}</span> {lookup[e.oracleId]?.name ?? '?'}
                        </li>
                      ))}
                    </ul>
                  )}
                  {shown.buys.length > 0 && (
                    <ul className="mt-3 grid grid-cols-[repeat(auto-fill,minmax(104px,1fr))] gap-2.5" data-testid="discover-buys">
                      {shown.buys.map((b) => (
                        <li key={b}>
                          <div className="card" title={lookup[b]?.name}><CardImage id={b} name={lookup[b]?.frontName ?? 'Card'} known={!!lookup[b]} /></div>
                          <div className="mt-1 truncate text-center text-[0.75rem] text-ash">
                            {!lookup[b] ? '?' : shown.kind ? (lookup[b].arenaRarity ?? 'not on Arena') : lookup[b].priceUsd === null ? '?' : fmtPrice(lookup[b].priceUsd)}
                          </div>
                        </li>
                      ))}
                    </ul>
                  )}
                </div>
              )}
            </li>
          );
        })}
      </ol>
      </>}
    </div>
  );
}
