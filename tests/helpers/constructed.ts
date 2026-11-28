import type { CardDb, Color, Deck, DeckEntry } from '@/engine/types';
import { card } from './fixture-db';

const BASIC: Record<Color, string> = { W: 'Plains', U: 'Island', B: 'Swamp', R: 'Mountain', G: 'Forest' };

/** An empty constructed deck in the given colours. */
export const shell = (colors: Color[], extra: Partial<Deck> = {}): Deck => ({
  id: null, name: 't', commanders: [], companion: null, chosenColor: null, main: [], targetBracket: 3, themeWeights: null, colors, ...extra,
});

/**
 * A mono-coloured constructed deck from the pool's own cards: `playsets` four-ofs of the pool's
 * nonland cards of that colour, then basic lands up to `size` cards.
 */
export function playsetDeck(db: CardDb, color: Color = 'R', size = 60, playsets = 9): Deck {
  const picks = db.all()
    .filter((c) => c.colorIdentity.length === 1 && c.colorIdentity[0] === color && !/\bLand\b/.test(c.typeLine)
      && !/A deck can have (any number|up to)/i.test(c.oracleText) && Object.values(c.legalities ?? {}).every((v) => v !== 'restricted'))
    .slice(0, playsets);
  const main: DeckEntry[] = picks.map((c) => ({ oracleId: c.oracleId, qty: 4, locked: false }));
  const filled = main.reduce((n, e) => n + e.qty, 0);
  main.push({ oracleId: card(BASIC[color]).oracleId, qty: size - filled, locked: false });
  return shell([color], { main });
}

/** Copies per oracle id over the main deck. */
export function copies(deck: Deck): Map<string, number> {
  const out = new Map<string, number>();
  for (const e of deck.main) out.set(e.oracleId, (out.get(e.oracleId) ?? 0) + e.qty);
  return out;
}
