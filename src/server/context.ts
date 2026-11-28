import { createHash } from 'node:crypto';
import type { AnalyzeResponse, ArenaReport, EdhrecStatus, NetworkResponse } from '@/app/lib/api';
import { analyzeBracket } from '@/engine/brackets';
import { isArenaFormat, isConstructedFormat, isSixtyFormat } from '@/engine/format';
import { deckNetwork } from '@/engine/network';
import { packagePlan, withCohesion } from '@/engine/packages';
import { rateDeck } from '@/engine/rating';
import { createScorer } from '@/engine/scoring';
import { focusThemeWeights, resolveThemeWeights, summarizeDeck, themeFocus } from '@/engine/summary';
import { roleNeeds, targetsFor } from '@/engine/targets';
import type { RoleNeed } from '@/engine/targets';
import type { BracketReport, Card, CardScore, Deck, DeckNetwork, DeckRating, PackagePlan, DeckSummary, EngineContext, Targets } from '@/engine/types';
import { copiesToCraft, overBudget, toCraft, wildcardsNeeded, wildcardsNeededByCopies } from '@/engine/wildcards';
import type { ServerCardDb } from './carddb';
import { cardLookup, poolIndex } from './cards';
import { deckCollection, deckFormat, ownedQuantitiesOf, ownedSetOf } from './collection';
import { peekEdhrec } from './edhrec';
import { boxMatchFor, deckConflicts } from './holders';
import { getSettings } from './settings';
import { cacheSlot } from './state';
import { getCardDb } from './store';
import { getWildcards } from './wildcards';

/** Scored pools kept in memory. Each holds a CardScore per legal card, so the number stays small. */
export const MAX_ANALYSES = 6;

/** Everything the engine needs for this deck. Never waits for the network. */
export function engineContext(deck: Deck): { ctx: EngineContext; edhrec: EdhrecStatus } {
  const settings = getSettings();
  // EDHREC has no data for Standard Brawl: it is off there, whatever the setting says.
  const format = deckFormat(deck);
  const { data, status } = isSixtyFormat(format) ? { data: null, status: 'off' as const } : peekEdhrec(deck.commanders, deck.targetBracket);
  return {
    // An Arena deck is checked and built against its format's view of the card data (Brawl or Standard Brawl).
    ctx: { db: getCardDb(format), edhrec: data, mldOverrides: settings.mldOverrides, extraTurnOverrides: settings.extraTurnOverrides },
    edhrec: status,
  };
}

/**
 * Identity of a deck for scoring: everything the engine reads, nothing it does not (name, id and
 * locks do not change a score).
 */
export function deckKey(deck: Deck): string {
  const theme = deck.themeWeights ? Object.entries(deck.themeWeights).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)) : null;
  const wanted = deck.roleTargets ? Object.entries(deck.roleTargets).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)) : null;
  const packages = deck.packageTargets ? Object.entries(deck.packageTargets).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)) : null;
  const shape = [deck.commanders, deck.companion, deck.chosenColor, deck.targetBracket, deck.arenaFormat ?? null, theme, deck.main.map((e) => [e.oracleId, e.qty]), wanted, packages, deck.colors ?? null];
  return createHash('sha1').update(JSON.stringify(shape)).digest('hex');
}

export interface Report {
  rating: DeckRating; bracket: BracketReport; summary: DeckSummary; targets: Targets;
  /** The targets without the deck's own wanted counts (`Deck.roleTargets`). */
  defaultTargets: Targets;
  themeWeights: Record<string, number>;
  /** The themes the deck is focused on, whether it already is, and the weights Focus on these two saves. */
  themeFocus: { axes: string[]; focused: boolean; weights: Record<string, number> };
  /** The deck's own plan: core packages, focused themes, pins, lands and offers, with cohesion. */
  packages: PackagePlan;
  /** Role coverage of the finished deck (`roleNeeds`): the numbers the rating, the scorer and the Packages tab share. */
  roles: RoleNeed[];
  deckScores: Record<string, CardScore>;
  unknown: string[];
}

export interface ScoredPool {
  /** One score per card of `poolIndex().cards`, same order. */
  scores: CardScore[];
  /** Pool positions ordered for a sort key, gated cards last; computed on first use. */
  order(sort: string, compare: (a: number, b: number) => number): Int32Array;
}

export interface Analysis {
  key: string;
  deck: Deck;
  ctx: EngineContext;
  edhrec: EdhrecStatus;
  scorer: ReturnType<typeof createScorer>;
  report(): Report;
  /** The deck's network, built from this analysis' scorer on first use. */
  network(): DeckNetwork;
  pool(): ScoredPool;
}

function makeAnalysis(key: string, deck: Deck, ctx: EngineContext, edhrec: EdhrecStatus): Analysis {
  const scorer = createScorer(deck, ctx);
  let report: Report | null = null;
  let pool: ScoredPool | null = null;
  let network: DeckNetwork | null = null;
  const getNetwork = (): DeckNetwork => (network ??= deckNetwork(deck, ctx, { scorer }));
  return {
    key, deck, ctx, edhrec, scorer,
    network: getNetwork,
    report() {
      if (report) return report;
      const { db } = ctx;
      const summary = summarizeDeck(deck, db);
      const themeWeights = resolveThemeWeights(deck, ctx);
      const deckScores: Record<string, CardScore> = {};
      const unknown: string[] = [];
      for (const id of [...deck.commanders, deck.companion, ...deck.main.map((e) => e.oracleId)]) {
        if (!id || deckScores[id]) continue;
        const card = db.get(id);
        if (card) deckScores[id] = scorer.score(card);
        else if (!unknown.includes(id)) unknown.push(id);
      }
      const targets = targetsFor(deck, ctx, summary);
      return (report = {
        rating: rateDeck(deck, ctx, { scorer, network: getNetwork }),
        bracket: analyzeBracket(deck, ctx),
        summary,
        targets,
        roles: roleNeeds(deck, ctx, { summary, targets }),
        defaultTargets: deck.roleTargets ? targetsFor({ ...deck, roleTargets: null }, ctx, summary) : targets,
        themeWeights,
        themeFocus: { ...themeFocus(themeWeights), weights: focusThemeWeights(themeWeights) },
        packages: withCohesion(packagePlan(deck, ctx, summary), getNetwork()),
        deckScores, unknown,
      });
    },
    pool() {
      if (pool) return pool;
      const cards: readonly Card[] = poolIndex(ctx.db as ServerCardDb).cards;
      const scores = cards.map((c) => scorer.score(c));
      const orders = new Map<string, Int32Array>();
      return (pool = {
        scores,
        order(sort, compare) {
          let order = orders.get(sort);
          if (!order) {
            order = Int32Array.from(cards.keys());
            order.sort((a, b) => {
              const ga = scores[a].gate ? 1 : 0;
              const gb = scores[b].gate ? 1 : 0;
              return ga - gb || compare(a, b);
            });
            orders.set(sort, order);
          }
          return order;
        },
      });
    },
  };
}

/**
 * The scorer, report and scored pool of a deck, cached by deck hash: paging, filtering and sorting
 * the browser, and analysing the same deck again, reuse the work. A cached entry is only reused
 * while the card database, the EDHREC data and the settings it was built with are still current.
 */
export function getAnalysis(deck: Deck): Analysis {
  const cache = cacheSlot('analyses', () => new Map<string, Analysis>());
  const key = deckKey(deck);
  const { ctx, edhrec } = engineContext(deck);
  const hit = cache.get(key);
  if (
    hit && hit.ctx.db === ctx.db && hit.ctx.edhrec === ctx.edhrec &&
    hit.ctx.mldOverrides === ctx.mldOverrides && hit.ctx.extraTurnOverrides === ctx.extraTurnOverrides
  ) {
    cache.delete(key);
    cache.set(key, hit); // most recently used last
    hit.edhrec = edhrec;
    return hit;
  }
  const fresh = makeAnalysis(key, deck, ctx, edhrec);
  cache.delete(key);
  cache.set(key, fresh);
  while (cache.size > MAX_ANALYSES) cache.delete(cache.keys().next().value as string);
  return fresh;
}

/** The body of POST /api/analyze. Conflicts and the box match are worked out per request, not cached with the analysis. */
export function analyzeResponse(deck: Deck): AnalyzeResponse {
  const analysis = getAnalysis(deck);
  const r = analysis.report();
  const ids = new Set<string>([...deck.commanders, ...deck.main.map((e) => e.oracleId)]);
  if (deck.companion) ids.add(deck.companion);
  for (const found of [...r.bracket.combos.included, ...r.bracket.combos.oneAway]) {
    for (const c of found.combo.cards) ids.add(c.oracleId);
  }
  for (const reason of r.bracket.reasons) for (const id of reason.oracleIds) ids.add(id);
  for (const v of [...r.rating.violations, ...r.bracket.violationsOfTarget]) for (const id of v.oracleIds) ids.add(id);
  return {
    format: deckFormat(deck), ...r, cards: cardLookup(ids), edhrec: analysis.edhrec, conflicts: deckConflicts(deck), boxMatch: boxMatchFor(deck),
    arena: arenaReport(deck, analysis.ctx),
  };
}

/**
 * A Brawl deck's wildcard line: what its cards not owned (in the deck's own collection, whichever is
 * active) need per rarity, what that collection has, and the printing to craft each one. Null for a
 * Commander deck.
 */
export function arenaReport(deck: Deck, ctx: EngineContext): ArenaReport | null {
  const format = deckFormat(deck);
  if (!isArenaFormat(format)) return null;
  if (isConstructedFormat(format)) {
    // A constructed deck plays up to four of a card: wildcards are counted by copies.
    const qty = ownedQuantitiesOf(deckCollection(deck));
    const lines = copiesToCraft(deck, ctx.db, qty);
    const needed = wildcardsNeededByCopies(deck, ctx.db, qty);
    const have = getWildcards(deckCollection(deck)).wildcards;
    return { needed, have, over: overBudget(needed, have), toCraft: lines, noData: ctx.db.all().length === 0 };
  }
  const owned = ownedSetOf(deckCollection(deck));
  const needed = wildcardsNeeded(deck, ctx.db, owned);
  const have = getWildcards(deckCollection(deck)).wildcards;
  return { needed, have, over: overBudget(needed, have), toCraft: toCraft(deck, ctx.db, owned), noData: ctx.db.all().length === 0 };
}

/** The body of POST /api/network: the deck's network and a card for every node. */
export function networkResponse(deck: Deck): NetworkResponse {
  const net = getAnalysis(deck).network();
  return { ...net, cards: cardLookup(net.nodes.map((n) => n.oracleId)) };
}
