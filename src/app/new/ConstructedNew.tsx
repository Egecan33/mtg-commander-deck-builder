'use client';

import { useRouter } from 'next/navigation';
import { useState } from 'react';
import { AXES } from '@/engine/features';
import type { Color, ConstructedFormat, Deck } from '@/engine/types';
import { ColorPip } from '../components/card';
import { ImportDialog } from '../components/ImportDialog';
import { useNotify, useStatus } from '../components/Shell';
import { buildDeck, createDeck } from '../lib/api';
import { useFilters } from '../lib/filters';
import { CONSTRUCTED_OUT_OF_SCOPE, formatLabel, noConstructedData } from '../lib/formats';
import { COLOR_NAME } from '../lib/ui';

const COLORS: Color[] = ['W', 'U', 'B', 'R', 'G'];
const MAX_COLOURS = 3;
/** Themes offered on the New deck page: the engine's axes, without the any-type bucket (a creature type is picked on the deck page). */
const THEMES = AXES.filter((a) => a.id !== 'typal');

/**
 * New deck in a 60-card constructed format: there is no commander to pick, so the deck starts from
 * one to three colours and, when wanted, a theme; the build then takes playsets of the best cards.
 */
export function ConstructedNew({ format }: { format: ConstructedFormat }) {
  const router = useRouter();
  const notify = useNotify();
  const { status } = useStatus();
  const { ownedOnly, craftOnly, set } = useFilters();
  const label = formatLabel(format);
  const [colors, setColors] = useState<Color[]>([]);
  const [theme, setTheme] = useState('');
  const [name, setName] = useState('');
  const [busy, setBusy] = useState<string | null>(null);
  const [importing, setImporting] = useState(false);
  const noData = status !== null && (status.counts.constructed?.[format] ?? 0) === 0;

  const toggle = (c: Color) => {
    setColors((now) => (now.includes(c) ? now.filter((x) => x !== c) : now.length >= MAX_COLOURS ? now : COLORS.filter((x) => x === c || now.includes(x))));
  };
  const colourWords = colors.map((c) => COLOR_NAME[c]).join('-');
  const themeLabel = THEMES.find((t) => t.id === theme)?.label ?? '';
  const deckName = name.trim() || [colourWords ? colourWords[0]!.toUpperCase() + colourWords.slice(1) : '', themeLabel, label].filter(Boolean).join(' ') || `New ${label} deck`;

  const start = async (how: 'auto' | 'empty') => {
    if (colors.length === 0) return;
    setBusy(how);
    try {
      let deck: Deck = {
        id: null, name: deckName, commanders: [], companion: null, chosenColor: null, main: [], targetBracket: 3,
        themeWeights: theme ? { [theme]: 1 } : null, arenaFormat: format, colors,
      };
      if (how === 'auto') {
        const built = await buildDeck(deck, 'auto', { seed: 1, ownedOnly, craftableOnly: craftOnly });
        deck = { ...built.deck, id: null, name: deckName };
        if (built.note) notify.info(built.note);
      }
      const saved = await createDeck(deck);
      router.push(`/deck/${saved.deck.id}`);
    } catch (e) {
      notify.error(e);
      setBusy(null);
    }
  };

  return (
    <div className="mx-auto flex h-full max-w-[52rem] flex-col gap-6 overflow-y-auto px-6 py-8" data-testid="new-constructed">
      <div className="flex items-end gap-4">
        <div>
          <h1 className="text-[2rem] leading-none">New {label} deck</h1>
          <p className="mt-2 text-ash">
            {label} decks have no commander: pick one to three colours, and a theme if you want one. Sixty cards, up to four copies of a card,
            cards on MTG Arena only.
          </p>
        </div>
        <button type="button" className="btn ml-auto shrink-0" onClick={() => setImporting(true)} data-testid="import-open">Import a decklist instead</button>
      </div>

      {noData && <p role="alert" className="rounded-md border border-band-mid bg-soot p-3 text-band-mid" data-testid="constructed-no-data">{noConstructedData(format)}</p>}

      <section>
        <h2 className="text-[1.15rem]">Colours</h2>
        <p className="mt-0.5 text-ash">One to three. The build stays inside them; you can still add any card by hand.</p>
        <div className="mt-3 flex gap-3" role="group" aria-label="Deck colours">
          {COLORS.map((c) => {
            const on = colors.includes(c);
            return (
              <button
                key={c}
                type="button"
                aria-pressed={on}
                title={COLOR_NAME[c]}
                disabled={!on && colors.length >= MAX_COLOURS}
                className={`rounded-full p-1 disabled:opacity-40 ${on ? 'outline outline-2 outline-brass' : 'opacity-70 hover:opacity-100'}`}
                onClick={() => toggle(c)}
                data-testid={`deck-colour-${c}`}
              >
                <ColorPip color={c} size="2.2rem" />
              </button>
            );
          })}
        </div>
      </section>

      <section className="grid grid-cols-2 gap-5">
        <label className="grid gap-1">
          <span className="text-ash">Theme (optional)</span>
          <select className="field" value={theme} onChange={(e) => setTheme(e.target.value)} data-testid="deck-theme">
            <option value="">No theme: the best cards of the colours</option>
            {THEMES.map((t) => <option key={t.id} value={t.id}>{t.label}</option>)}
          </select>
        </label>
        <label className="grid gap-1">
          <span className="text-ash">Deck name</span>
          <input className="field" value={name} onChange={(e) => setName(e.target.value)} placeholder={deckName} />
        </label>
      </section>

      <section className="grid gap-2">
        <label className="inline-flex items-center gap-2">
          <input type="checkbox" checked={ownedOnly} onChange={(e) => set({ ownedOnly: e.target.checked })} data-testid="constructed-owned-only" />
          <span>Only cards I own, and no more copies than I own (basic lands are free)</span>
        </label>
        <label className={`inline-flex items-center gap-2 ${ownedOnly ? 'opacity-50' : ''}`}>
          <input type="checkbox" checked={craftOnly} disabled={ownedOnly} onChange={(e) => set({ craftOnly: e.target.checked })} />
          <span>Only what my wildcards can craft (each missing copy costs one)</span>
        </label>
      </section>

      <div className="grid gap-2">
        {colors.length === 0 && <p className="text-band-mid">Pick at least one colour first.</p>}
        <button type="button" className="btn btn-primary h-10 text-[0.95rem]" disabled={!!busy || colors.length === 0 || noData} onClick={() => void start('auto')} data-testid="auto-build">
          {busy === 'auto' ? 'Building 60 cards' : 'Auto-build the deck'}
        </button>
        <div className="grid grid-cols-2 gap-2">
          <button type="button" className="btn" disabled={!!busy || colors.length === 0} onClick={() => void start('empty')} data-testid="start-empty">
            {busy === 'empty' ? 'Creating' : 'Start empty'}
          </button>
          <button type="button" className="btn" disabled={!!busy} onClick={() => setImporting(true)}>Import a list</button>
        </div>
        <p className="mt-1 text-[0.85rem] text-smoke">{CONSTRUCTED_OUT_OF_SCOPE}</p>
      </div>

      {importing && <ImportDialog onClose={() => setImporting(false)} />}
    </div>
  );
}
