import { CONSTRUCTED_FORMATS, deckSizeOf, formatLabel, isConstructedFormat } from '@/engine/format';
import type { ArenaFormat, ConstructedFormat, Format } from '@/engine/types';

export { CONSTRUCTED_FORMATS, deckSizeOf, formatLabel, isConstructedFormat };

/** What each MTG Arena format is, for the format menu. */
export const ARENA_FORMAT_INFO: Record<ArenaFormat, { label: string; description: string }> = {
  brawl: { label: 'Brawl (100)', description: 'Arena Brawl: 100 cards, one commander.' },
  standardbrawl: { label: 'Standard Brawl (60)', description: 'Standard cards only: 60 cards, one commander, one opponent.' },
  standard: { label: 'Standard (60)', description: 'The newest sets: 60 cards, up to four copies, no commander.' },
  alchemy: { label: 'Alchemy (60)', description: 'Standard plus Arena-only cards: 60 cards, up to four copies.' },
  pioneer: { label: 'Pioneer (60)', description: 'Return to Ravnica onward: 60 cards, up to four copies.' },
  historic: { label: 'Historic (60)', description: 'Almost every card on Arena: 60 cards, up to four copies.' },
  timeless: { label: 'Timeless (60)', description: 'Every card on Arena, a few restricted to one copy.' },
};
export const ARENA_FORMATS: readonly ArenaFormat[] = ['brawl', 'standardbrawl', ...CONSTRUCTED_FORMATS];

/** `value` as an Arena format, or 'brawl' (what a missing one means). */
export const asArenaFormat = (value: unknown): ArenaFormat =>
  (typeof value === 'string' && (ARENA_FORMATS as readonly string[]).includes(value) ? (value as ArenaFormat) : 'brawl');

/** Said where a constructed format has no card data yet. */
export const noConstructedData = (format: ConstructedFormat): string =>
  `The card data has no ${formatLabel(format)} legality yet. Update the card data once (Card data, Cards), then ${formatLabel(format)} is available.`;

/** What this version leaves out of the constructed formats, said wherever it matters. */
export const CONSTRUCTED_OUT_OF_SCOPE = 'Main deck only, best-of-one: sideboards and companions are not supported yet, and Arena-only rebalanced cards are not in the card data.';

/** Cards in a finished deck of the format. */
export const sizeOf = (format: Format | null | undefined): number => deckSizeOf(format ?? 'commander');
