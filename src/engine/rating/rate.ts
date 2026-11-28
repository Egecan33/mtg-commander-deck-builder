import { analyzeBracket } from '../brackets';
import { axisLabel } from '../features';
import { bracketOf, deckSizeFor, formatLabel, formatOf, isConstructedFormat, isSixtyFormat, libraryShareOf, spreadWeights } from '../format';
import { cardSourceNeeds, pAtLeast } from '../mana';
import { allowedIdentity, commanderCards, deckSize, hasType, isBasicLand, rulebreakersOf, validateDeck } from '../rules';
import { deckNetwork } from '../network';
import { createScorer } from '../scoring';
import type { Scorer } from '../scoring';
import { AXIS_MEMBER, deckCards, isLandCard, resolveTheme, summarizeDeck } from '../summary';
import type { DeckCard } from '../summary';
import { LAND_PLAN_SLACK, ONE_DROP_EDGE, ONE_DROP_MAX, ONE_DROP_MIN, coverageRoles, isOneDrop, isOneDropShape, oneDropWant, roleNeeds, scaleTargets, targetPlan } from '../targets';
import type { RoleNeed } from '../targets';
import type {
  AxisId, Bracket, BracketReport, Color, Deck, DeckNetwork, Format, DeckRating, DeckSummary, EngineContext, Fix, Role, SubScore, Targets, Violation,
} from '../types';

/** Sub-score weights (spec §11, plus card quality); they sum to 100. */
export const RATING_WEIGHTS = {
  mana: 16, roles: 14, synergy: 14, curve: 9, interaction: 9, wincons: 9, consistency: 9, bracket: 8, quality: 12,
} as const;
export type RatingKey = keyof typeof RATING_WEIGHTS;
/**
 * The weights a format rates by. Standard Brawl has no brackets, so the Bracket fit part is dropped
 * and its weight spread over the other parts in proportion (whole numbers, still summing to 100).
 */
export function ratingWeights(format: Format): Record<RatingKey, number> {
  return isSixtyFormat(format) ? spreadWeights<RatingKey>(RATING_WEIGHTS, 'bracket') : { ...RATING_WEIGHTS };
}
/** Said on a constructed deck's rating: what stands in for the parts a commander deck has. */
export const constructedRatingNotes = (format: Format): string[] => [
  `Bracket fit does not apply to ${formatLabel(format)}; its points are spread over the other parts.`,
  'Consistency rewards playsets: three or four copies of the cards the deck is built on.',
  'Card quality reads Commander play rates (EDHREC rank): there is no constructed play-rate data in this version.',
  'Rated as a best-of-one main deck: sideboards and companions are not supported yet.',
];
/** Said on a Standard Brawl rating in place of the Bracket fit part. */
export const STANDARD_BRAWL_RATING_NOTE = 'Bracket fit does not apply to Standard Brawl; its points are spread over the other parts.';
/**
 * A deck that breaks a rule never rates above this. Being short of 100 cards is the one exception:
 * an unfinished deck is not capped, it is rated "so far" (see `rateDeck`).
 */
export const ILLEGAL_CAP = 40;
export const MAX_FIXES = 3;

const LABELS: Record<RatingKey, string> = {
  mana: 'Mana base', roles: 'Role coverage', synergy: 'Synergy', quality: 'Card quality', curve: 'Curve', interaction: 'Interaction',
  wincons: 'Win conditions', consistency: 'Consistency', bracket: 'Bracket fit',
};
const ORDER: readonly RatingKey[] = ['mana', 'roles', 'synergy', 'quality', 'curve', 'interaction', 'wincons', 'consistency', 'bracket'];

type PerBracket<T> = readonly [T, T, T, T, T];
/**
 * Mean card quality (the scorer's own quality part, points / max) a deck of each bracket runs,
 * Brackets 1-5: at or above it the card-quality sub-score is full. Calibrated on the reference
 * decks (the precon averages 0.67 and has to stay inside its Bracket 2 range, 55-82; the upgraded
 * deck averages 0.74 at Bracket 3, the cEDH list 0.71 at Bracket 5) and on owned-only builds,
 * whose theme pieces the scorer lifts to about precon level (0.53-0.75).
 */
export const QUALITY_EXPECTED: PerBracket<number> = [0.75, 0.8, 0.85, 0.9, 0.95];
/** Card quality (sub-score value) from which the weakest cards are no longer named as a fix. */
const QUALITY_FIX_BELOW = 0.85;
/** A card is counted as weak in the card-quality fix under this share of the bracket's expectation. */
const QUALITY_WEAK_SHARE = 0.7;
/** Weakest cards a card-quality fix names. */
const QUALITY_NAMED = 3;
const COLORS: readonly Color[] = ['W', 'U', 'B', 'R', 'G'];
const COLOR_NAME: Record<Color, string> = { W: 'white', U: 'blue', B: 'black', R: 'red', G: 'green' };

/**
 * Role coverage weights (deck-theory.md §7). The counts and bands come from `roleNeeds`
 * (targets.ts), the same numbers the card scorer rewards filling and the Packages tab shows: the
 * four core packages (Ramp, Card draw, Removal with its counterspells, Protection) against their
 * package targets, the board-wipe slot, and the other bands. Win conditions have a sub-score of
 * their own.
 */
const COVERAGE: Partial<Record<Role, number>> = {
  ramp: 3, draw: 3, 'spot-removal': 3, wipe: 2, protection: 2, recursion: 1.5, 'graveyard-hate': 1.5, tutor: 1,
};
/** Total interaction (spot + counters + wipes) per bracket (§7). */
const INTERACTION_BAND: PerBracket<readonly [number, number]> = [[9, 16], [11, 17], [12, 18], [13, 18], [14, 20]];
/** Instant-speed share of interaction to aim for (§4.4; B1-2 value is ours). */
const INSTANT_SHARE: PerBracket<number> = [0.3, 0.3, 0.4, 0.6, 0.8];
/** Nonland cards of mana value ≤ 2 a full deck wants (§7). */
const EARLY_PLAYS: PerBracket<number> = [18, 18, 18, 25, 25];
/** Earliest turn a table of this bracket expects a win (§7), and the turn past which a deck is too slow for it. */
const WIN_TURN_FLOOR: PerBracket<number> = [9, 8, 6, 4, 0];
const WIN_TURN_LIMIT: PerBracket<number> = [12, 10.5, 9, 8, 6.5];
/** Standard Brawl: no floor, and the turn past which a one-on-one deck is too slow. */
const STD_WIN_TURN_LIMIT = 8;
/** Tutors plus a third of the draw a full deck needs to find its plan reliably. */
const REDUNDANCY_NEED: PerBracket<number> = [3, 4, 5, 7, 10];
/** Karsten's optimal curves by commander mana value 2..6: cards at MV 1,2,3,4,5,6 (§2.4). */
const KARSTEN_CURVE: Record<number, number[]> = {
  2: [9, 0, 20, 14, 9, 4], 3: [8, 19, 0, 16, 10, 3], 4: [6, 12, 13, 0, 13, 8], 5: [6, 12, 10, 13, 0, 10], 6: [6, 12, 10, 14, 9, 0],
};
/** The roles no deck does without, the coverage below which one of them drags the whole sub-score, and how far (to this share at zero). */
const CORE_ROLES: readonly Role[] = ['ramp', 'draw', 'spot-removal'];
const CORE_ROLE_KNEE = 0.5;
const CORE_ROLE_FLOOR = 0.55;
/** Role coverage: the least a role scores for being over its band. */
const OVER_FLOOR = 0.5;
/** Three creatures this large count as one win condition, up to half the band's lower end (combat wins games, but a deck still needs finishers). */
const THREAT_POWER = 6;
const THREATS_PER_WINCON = 3;
/** Most the theme-density term earns when the theme was read off the deck, not the commander or the user. */
const INFERRED_THEME_CAP = 0.85;
/**
 * Share of Karsten's requirement from which a colour counts as fully supported: his numbers buy 90%
 * on-curve casting, and real lists run a source or two under them without trouble.
 */
const SOURCE_FULL = 0.9;
/**
 * Credit a card earns for one of its colours at `ratio` = sources held / sources needed: full from
 * `SOURCE_FULL` up, and falling with the square below it, so every missing source costs something
 * and a colour with a third of its sources is worth almost nothing.
 */
const sourceCredit = (ratio: number): number => (ratio >= SOURCE_FULL ? 1 : clamp01(ratio / SOURCE_FULL) ** 2);
/**
 * How much of the mana sub-score survives a given castable share: mana = structure × share^this.
 * A five-colour deck on basics of one colour keeps under a fifth of its marks.
 */
const CASTABLE_POWER = 1.5;
/**
 * Cards the mana cannot cast fill no role, hit no curve and win no game: every sub-score except
 * mana and bracket fit is multiplied by 1 - this × (1 - castable share)². The castable share is
 * the lower of two readings: the coloured sources (above) and the land count (below).
 */
const UNCASTABLE_COST = 0.75;
/**
 * Lands away from the target at which a full deck stops working at all (20 lands where 36 are
 * wanted, or 60): the land-count reading of the castable share falls linearly to 0 there. The
 * first three lands either way are free; the mana sub-score already charges for those.
 */
const LAND_BREAK = 16;
const LAND_SLACK = 3;

/** The any-creature-type axis. */
const GENERIC_TYPAL = 'typal';

const clamp01 = (x: number): number => (Number.isFinite(x) ? Math.min(1, Math.max(0, x)) : 0);
const finite = (n: unknown): number => (typeof n === 'number' && Number.isFinite(n) ? n : 0);
const r1 = (n: number): number => Math.round(n * 10) / 10;
const pct = (p: number): string => `${Math.round(clamp01(p) * 100)}%`;
const plural = (n: number, one: string, many = `${one}s`): string => `${n} ${n === 1 ? one : many}`;

/** 1 inside [lo, hi]; falls linearly to 0 at `below` under lo or `above` over hi. */
function band(x: number, lo: number, hi: number, below: number, above = below): number {
  if (!Number.isFinite(x)) return 0;
  if (x < lo) return below > 0 ? clamp01(1 - (lo - x) / below) : 0;
  if (x > hi) return above > 0 ? clamp01(1 - (x - hi) / above) : 0;
  return 1;
}

/**
 * A shortfall and its fix. `actionable` says whether `fixDeck` works on it: the climb in Improve
 * (`improve.ts`) tries swaps for every fix with a filter, Fix deck's goals take its role and theme
 * filters, its bracket step cuts what the target bracket forbids, and Improve's generic swaps (a
 * better card for the weakest one, a spell for a land the curve does not want) answer card quality
 * and too many lands. Advice only the player can act on (lower the target, set the theme weights,
 * slow the deck down) is not actionable, and neither are notes no step of Fix deck aims at.
 */
interface Issue extends Fix { loss: number; actionable: boolean }
interface Part { value: number; issues: Issue[] }

/** Everything the nine sub-scores read, gathered once per deck. */
interface Facts {
  deck: Deck; ctx: EngineContext;
  cards: DeckCard[];
  summary: DeckSummary;
  targets: Targets;       // scaled to the deck's size
  fullTargets: Targets;   // what the finished deck should hold
  landSlack: number;      // lands either way of the target that cost nothing
  needs: Map<Role, RoleNeed>; // role counts against the scaled bands (`roleNeeds`, shared with the scorer)
  castable: number;       // how much of the deck its mana can cast (0..1): the lower of colour sources and land count
  filled: number;         // cardCount / the format's deck size, at most 1
  /** `filled` times the share of a 100-card deck's counts this format's deck holds (59/99 in Standard Brawl): scales the counts below. */
  countScale: number;
  size: number;           // cards in a finished deck
  std: boolean;           // a 60-card format (Standard Brawl or constructed): one-on-one, no brackets
  con: boolean;           // a 60-card constructed format: no commander, up to four copies of a card
  tag: string;            // 'Bracket 3', or 'Standard Brawl'
  at: string;             // 'at Bracket 3', or 'in Standard Brawl'
  bi: number;             // bracket index 0..4
  bracket: Bracket;
  report: BracketReport;
  commanderIds: Set<string>;
  /** Colours in the commander's identity: how many colours the lands share out (`cardSourceNeeds`). */
  colours: number;
  /** Cards outside the commander's colours: the rule violation names them, the mana base is not asked to cast them. */
  offIdentity: Set<string>;
  count(pred: (c: DeckCard) => boolean): number;
  /** The role-coverage entries a card counts toward (`coverageRoles`: core packages by role or tag). */
  covers(c: DeckCard): Role[];
  /** The deck's scorer, built once per rating. */
  scorer(): Scorer;
  /** The deck's network, built once per rating from the same scorer. */
  network(): DeckNetwork;
}

const has = (c: DeckCard, role: Role): boolean => c.features.roles.includes(role);
const nonland = (c: DeckCard): boolean => !isLandCard(c.features);

/**
 * Coloured sources (§4.2): the share of coloured cards the mana can cast when they are usually cast
 * (`cardSourceNeeds`, shared with the scorer and the builder), commander ×5, mana value ≤ 2 ×2,
 * with the worst shortfall per colour. `need` there is scaled to the cards so far, like `have`.
 * `colours` is the commander identity's colour count; the deck's lands, scaled as a full deck, cap
 * what one colour is asked for.
 */
function colourSources(
  cards: DeckCard[], s: DeckSummary, filled: number, commanderIds: Set<string>, offIdentity: Set<string> | undefined, size: number, colours: number,
): { share: number; weightSum: number; worst: Map<Color, { name: string; have: number; need: number; lost: number }> } {
  let weightSum = 0;
  let credit = 0;
  const worst = new Map<Color, { name: string; have: number; need: number; lost: number }>();
  const lands = filled > 0 ? finite(s.landsEffective) / filled : 0;
  for (const c of cards) {
    if (!nonland(c) || offIdentity?.has(c.card.oracleId)) continue;
    const commander = commanderIds.has(c.card.oracleId);
    const w = (commander ? 5 : c.card.cmc <= 2 ? 2 : 1) * c.qty;
    let cardCredit = 1;
    let coloured = false;
    for (const [color, need] of cardSourceNeeds(c.card, c.features, { commander, lands, colours, deckSize: size })) {
      coloured = true;
      const have = filled > 0 ? s.sources[color] / filled : 0; // a partial deck's sources, as a full deck would have them
      const got = need > 0 ? sourceCredit(have / need) : 1;
      cardCredit = Math.min(cardCredit, got);
      if (have < need) {
        const prev = worst.get(color);
        const entry = prev ?? { name: c.card.name, have: s.sources[color], need: need * filled, lost: 0 };
        // The fix names the most demanding card of the colour.
        if (!prev || need * filled > entry.need) { entry.name = c.card.name; entry.need = need * filled; }
        entry.lost += w * (1 - got);
        worst.set(color, entry);
      }
    }
    if (!coloured) continue;
    weightSum += w;
    credit += w * cardCredit;
  }
  return { share: weightSum > 0 ? credit / weightSum : 1, weightSum, worst };
}

function manaPart(f: Facts): Part {
  const { summary: s, targets: t, cards } = f;
  const issues: Issue[] = [];

  // Land count against the target for this deck's curve and bracket: full marks within two lands of
  // the plan's target, within one of a count the user set (`LAND_PLAN_SLACK`).
  const tol = Math.max(1.5, 4 * f.filled);
  // No lands at all is never "on target", however small the deck.
  const landScore = s.landsEffective <= 0 && f.fullTargets.lands > 0 ? 0 : band(s.landsEffective, t.lands - f.landSlack, t.lands + f.landSlack, tol);
  const landGap = Math.round(t.lands - s.landsEffective);
  if (landScore < 1 && landGap > 0) {
    issues.push({
      text: `Add ${plural(landGap, 'land')}: the deck has ${r1(s.landsEffective)}, and its curve wants about ${t.lands} ${f.at}.`,
      filter: { land: true }, actionable: true, loss: 0.6 * (1 - landScore),
    });
  } else if (landScore < 1 && landGap < 0) {
    issues.push({
      text: `Cut ${plural(-landGap, 'land')} for spells: the deck has ${r1(s.landsEffective)}, and its curve wants about ${t.lands} ${f.at}.`,
      filter: null, actionable: true, loss: 0.6 * (1 - landScore),
    });
  }

  // Taplands (§4.3): free up to the cap, zero at twice the cap.
  const cap = Math.max(1, t.taplandCap);
  const tapScore = 1 - clamp01((s.taplands - cap) / cap);
  if (tapScore < 1) {
    issues.push({
      text: `${r1(s.taplands)} lands enter tapped; a ${f.tag} deck wants at most ${cap}. Swap some for untapped lands.`,
      filter: { land: true }, actionable: true, loss: 0.25 * (1 - tapScore),
    });
  }

  // Utility lands: nonbasic lands that do something besides make mana.
  const isUtility = (c: DeckCard) =>
    isLandCard(c.features) && !isBasicLand(c.card)
    && (c.features.roles.some((r) => r !== 'land') || Object.values(c.features.axes).some((a) => finite(a?.e) >= AXIS_MEMBER || finite(a?.p) >= AXIS_MEMBER));
  const utilityWant = Math.max(1, Math.round(5 * f.countScale));
  // A constructed mana base is asked for colours and untapped lands, not for utility lands.
  let utility = f.con ? 1 : clamp01(f.count(isUtility) / utilityWant);
  const deckColors = COLORS.filter((c) => cards.some((x) => finite(x.features.pips[c]) > 0));
  const colourless = f.count((c) => isLandCard(c.features) && COLORS.every((k) => finite(c.features.sources[k]) <= 0));
  if (deckColors.length >= 3 && s.landCount > 0 && colourless / s.landCount > 0.15) {
    utility *= 0.5;
    issues.push({
      text: `${plural(colourless, 'land')} make only colourless mana, a lot for a ${deckColors.length}-colour deck. Swap some for lands that make your colours.`,
      filter: { land: true }, actionable: true, loss: 0.05,
    });
  }
  const structure = 0.6 * landScore + 0.25 * tapScore + 0.15 * utility;

  // Coloured sources multiply the rest: lands that cannot cast the deck's spells are not a mana base.
  const { share, weightSum, worst } = colourSources(cards, s, f.filled, f.commanderIds, f.offIdentity, f.size, f.colours);
  const colourFactor = share ** CASTABLE_POWER;
  for (const [color, e] of worst) {
    const lost = weightSum > 0 ? e.lost / weightSum : 0;
    if (lost <= 0) continue; // within the slack every colour is allowed
    // The count at which the credit is full and this fix goes away, not Karsten's whole number.
    const want = Math.ceil(e.need * SOURCE_FULL - 1e-9);
    const short = Math.ceil(want - e.have);
    if (short < 1) continue;
    issues.push({
      text: `${short} short on ${COLOR_NAME[color]} sources for ${e.name}: have ${r1(e.have)}, want ${want}.`,
      filter: { color }, actionable: true, loss: structure * lost * CASTABLE_POWER + 0.001,
    });
  }

  return { value: structure * colourFactor, issues };
}

function rolesPart(f: Facts): Part {
  const issues: Issue[] = [];
  let weightSum = 0;
  let total = 0;
  let worstCore = 1;
  for (const [role, need] of f.needs) {
    const weight = COVERAGE[role];
    if (!weight) continue;
    const { count: n, band: b, label } = need;
    const owed = need.owed;
    // Short of the band costs quickly; over it costs slowly and never more than half the marks
    // (a deck drowning in ramp is still better off than one with none). A role the finished deck
    // owes cards to is never "met" by an empty slot, however small the deck is so far.
    const v = n > b.hi ? Math.max(OVER_FLOOR, band(n, b.lo, b.hi, 1, Math.max(4, 2 * b.hi)))
      : n === 0 && owed ? 0
        : band(n, b.lo, b.hi, Math.max(1, b.lo / 2));
    weightSum += weight;
    total += weight * v;
    if (CORE_ROLES.includes(role)) worstCore = Math.min(worstCore, v);
    const want = b.lo === b.hi ? `${b.lo}` : `${b.lo}-${b.hi}`;
    if (need.short > 0) {
      issues.push({ text: `${need.short} short on ${label}: have ${n}, want ${want}.`, filter: { role }, actionable: true, loss: weight * (1 - v) });
    } else if (need.over > 1) {
      issues.push({ text: `${need.over} over on ${label}: have ${n}, want ${want}. Some of those slots could go to the theme.`, filter: null, actionable: false, loss: weight * (1 - v) });
    }
  }
  // Ramp, card draw and removal are what every deck runs on: one of them (nearly) missing is not
  // averaged away by full marks for recursion and graveyard hate.
  const coreFactor = worstCore < CORE_ROLE_KNEE ? CORE_ROLE_FLOOR + (1 - CORE_ROLE_FLOOR) * (worstCore / CORE_ROLE_KNEE) : 1;
  return { value: (weightSum > 0 ? total / weightSum : 0) * coreFactor, issues };
}

/** Theme weights to rate against: the deck's own, else what the deck itself is mostly made of. */
function themeOf(f: Facts): { weights: Record<AxisId, number>; primary: AxisId | null; inferred: boolean } {
  // The shared resolution (summary.ts) already reads a theme off the deck when the commander names none.
  const resolved = resolveTheme(f.deck, f.ctx);
  const given = resolved.weights;
  const members = (axis: AxisId) => finite(f.summary.axisTotals[axis]?.e) + finite(f.summary.axisTotals[axis]?.p);
  let weights: Record<AxisId, number> = {};
  for (const [axis, w] of Object.entries(given)) if (finite(w) > 0) weights[axis] = clamp01(w);
  const unnamed = !Object.values(weights).some((w) => w >= 0.5);
  const inferred = unnamed || resolved.source === 'deck';
  if (unnamed) {
    // No commander, or one whose text names no theme: rate against the deck's own largest axis.
    const top = Object.keys(f.summary.axisTotals).sort((a, b) => members(b) - members(a) || a.localeCompare(b)).slice(0, 1);
    weights = { ...weights };
    for (const axis of top) weights[axis] = 1;
  }
  let primary = Object.keys(weights).sort((a, b) => weights[b] - weights[a] || members(b) - members(a) || a.localeCompare(b))[0] ?? null;
  // 'typal' alone is the any-type bucket (Herald's Horn, changelings). When the deck also names a
  // creature type, that type is the theme: its creatures are the enablers the payoffs need.
  if (primary === GENERIC_TYPAL) {
    const named = Object.keys(weights)
      .filter((a) => a.startsWith('typal:') && weights[a] >= 0.5)
      .sort((a, b) => weights[b] - weights[a] || members(b) - members(a) || a.localeCompare(b))[0];
    if (named) primary = named;
  }
  return { weights, primary, inferred };
}

/** Synergy of one card with the theme (deck-theory.md §6.4, static part). */
function synergyOf(c: DeckCard, weights: Record<AxisId, number>): number {
  let best = 0;
  let second = false;
  let bestAxis: AxisId | null = null;
  for (const [axis, s] of Object.entries(c.features.axes)) {
    const v = finite(weights[axis]) * Math.max(finite(s?.e), finite(s?.p));
    if (v > best) { best = v; bestAxis = axis; }
  }
  for (const [axis, s] of Object.entries(c.features.axes)) {
    if (axis !== bestAxis && finite(weights[axis]) >= 0.5 && Math.max(finite(s?.e), finite(s?.p)) >= AXIS_MEMBER) second = true;
  }
  return Math.min(1, best + (second ? 0.15 : 0));
}

/** Synergy is this share theme (density and balance) ... */
export const SYNERGY_THEME_SHARE = 0.7;
/** ... and this share cohesion of the deck's network. */
export const SYNERGY_COHESION_SHARE = 0.3;
/** Synergy (0..1) the clustered share must cost before it gets a reason line of its own. */
const CLUSTER_REASON_LOSS = 0.01;

function synergyPart(f: Facts): Part {
  const issues: Issue[] = [];
  const { weights, primary, inferred } = themeOf(f);
  if (!primary) return { value: 0, issues };
  const label = axisLabel(primary);
  const want = f.targets.themeCards;
  const onTheme = f.count((c) => nonland(c) && synergyOf(c, weights) >= 0.5);
  let density = onTheme === 0 ? 0 : want > 0 ? clamp01(onTheme / want) : 1;
  if (inferred && density > INFERRED_THEME_CAP) {
    density = INFERRED_THEME_CAP;
    issues.push({
      text: f.con
        ? `No theme is set, so the deck is rated against its own largest one (${axisLabel(primary)}). Set the theme weights to confirm it.`
        : `The commander names no theme this engine recognises, so the deck is rated against its own largest one (${axisLabel(primary)}). Set the theme weights to confirm it.`,
      filter: { axis: primary }, actionable: false, loss: SYNERGY_THEME_SHARE * 0.6 * (1 - INFERRED_THEME_CAP),
    });
  }
  if (onTheme < want) {
    issues.push({
      text: `Add ${want - onTheme} more on-theme cards (${label}): ${onTheme} of the deck's spells ${f.con ? 'are on theme' : 'work with the commander'}, want ${want} or more.`,
      filter: { axis: primary }, actionable: true, loss: SYNERGY_THEME_SHARE * 0.6 * (1 - density),
    });
  }

  // A named creature type is paid off by any-type payoffs too; the any-type bucket on its own has
  // no enablers to count (every creature of the chosen type is one), so only its payoffs are read.
  const anyType = finite(f.summary.axisTotals[GENERIC_TYPAL]?.p);
  const p = finite(f.summary.axisTotals[primary]?.p) + (primary.startsWith('typal:') ? anyType : 0);
  const e = primary === GENERIC_TYPAL ? Math.max(p, finite(f.summary.axisTotals[primary]?.e)) : finite(f.summary.axisTotals[primary]?.e);
  const lo = Math.min(e, p);
  const hi = Math.max(e, p);
  const enough = Math.max(1, Math.round(8 * f.countScale));
  const balance = hi > 0 ? Math.max(lo / hi, clamp01(lo / enough)) : 0;
  if (balance < 1 && hi > 0) {
    const scarce = e < p ? 'enablers' : 'payoffs';
    const plenty = e < p ? 'payoffs' : 'enablers';
    issues.push({
      text: `${label}: only ${plural(lo, scarce.slice(0, -1))} against ${hi} ${plenty}. Add ${enough - lo} more ${scarce}.`,
      filter: { axis: primary }, actionable: true, loss: SYNERGY_THEME_SHARE * 0.4 * (1 - balance),
    });
  }

  // Cohesion: how many cards work with another card, and how focused the links are.
  const net = f.network();
  const nonStaple = net.nodes.filter((n) => !n.commander && !n.staple).length;
  if (net.unconnected.length > 0 && nonStaple > 0) {
    const n = net.unconnected.length;
    const names = net.unconnected.map((id) => f.ctx.db.get(id)?.name ?? id);
    const list = n > 5 ? `${names.slice(0, 5).join(', ')} and ${n - 5} more` : n > 1 ? `${names.slice(0, -1).join(', ')} and ${names[n - 1]}` : names[0];
    issues.push({
      text: `${n} ${n === 1 ? 'card connects' : 'cards connect'} to nothing in this deck: ${list}.`,
      filter: { axis: primary }, actionable: true, loss: SYNERGY_COHESION_SHARE * 0.6 * n / nonStaple,
    });
  }
  // The other 40% of cohesion: how much of the link weight sits inside the two biggest groups.
  const clustered = net.cohesionParts.clustered;
  const clusterLoss = SYNERGY_COHESION_SHARE * 0.4 * (1 - clustered);
  if (clusterLoss >= CLUSTER_REASON_LOSS && net.clusters.length > 0) {
    const groups = net.clusters.map((c) => c.name);
    const named = groups.length > 3 ? `${groups.slice(0, 3).join(', ')} and ${groups.length - 3} more` : groups.length > 1 ? `${groups.slice(0, -1).join(', ')} and ${groups[groups.length - 1]}` : groups[0];
    // A reason, not a swap Fix deck can aim at: which groups the links fall into is the deck's shape.
    issues.push({
      text: `Links split across ${plural(groups.length, 'group')}: ${named}. ${pct(clustered)} of the links sit inside the two biggest; cards that feed ${net.clusters[0].name} tie the deck together.`,
      filter: null, actionable: false, loss: clusterLoss,
    });
  }
  return { value: SYNERGY_THEME_SHARE * (0.6 * density + 0.4 * balance) + SYNERGY_COHESION_SHARE * net.cohesion / 100, issues };
}

/**
 * Card quality: the mean, per copy, of the scorer's own quality part (points / max, read through
 * `scorer.quality`) over the main deck's spells, against what a deck of the target bracket runs
 * (`QUALITY_EXPECTED`). The number is the scorer's (AGENTS.md rule 6): EDHREC rank, power tier at
 * Brackets 4-5, the theme-piece lift, the overcost penalty and the staple floor all come with it,
 * and nothing is recomputed here. Lands are left out (a land's worth is its mana, rated under the
 * mana base), and so are cards the scorer gates (banned, off-colour, over the copy limit or the
 * bracket): they have no parts, and the legality cap and bracket fit already count them. Not
 * discounted for uncastable cards: what the cards are does not change with the mana.
 */
function qualityPart(f: Facts): Part {
  const { db } = f.ctx;
  const scorer = f.scorer();
  const expected = QUALITY_EXPECTED[f.bi];
  const rated = new Map<string, { name: string; value: number; qty: number; roles: readonly Role[] }>();
  let sum = 0;
  let n = 0;
  for (const e of f.deck.main) {
    const qty = Number.isFinite(e.qty) ? Math.floor(e.qty) : 0;
    if (qty < 1) continue;
    const card = db.get(e.oracleId);
    const features = card ? db.features(e.oracleId) : undefined;
    if (!card || !features || isLandCard(features)) continue;
    const q = scorer.quality(card); // the quality part of scorer.score(card), points / max
    if (q === null) continue;
    const value = clamp01(q);
    sum += value * qty;
    n += qty;
    const prev = rated.get(card.oracleId);
    if (prev) prev.qty += qty;
    else rated.set(card.oracleId, { name: card.name, value, qty, roles: features.roles });
  }
  if (n === 0) {
    // Nothing to rate yet, and nothing to swap: the 0 still says why.
    return { value: 0, issues: [{ text: "No spells yet: card quality is rated on the deck's nonland cards.", filter: null, actionable: false, loss: 1 }] };
  }
  const value = clamp01(sum / n / expected);
  const issues: Issue[] = [];
  if (value < QUALITY_FIX_BELOW) {
    // Weakest first. Only cards well under the expectation are counted; when none is, the deck as a
    // whole is a little short, and its weakest cards are still named (a low sub-score always has a fix).
    const ranked = [...rated.values()].sort((a, b) => a.value - b.value || a.name.localeCompare(b.name));
    const weak = ranked.filter((c) => c.value < QUALITY_WEAK_SHARE * expected);
    const named = (weak.length > 0 ? weak : ranked).slice(0, QUALITY_NAMED).map((c) => c.name);
    const list = named.length > 1 ? `${named.slice(0, -1).join(', ')} and ${named[named.length - 1]}` : named[0];
    const what = named.length === 1 ? `The weakest is ${list}. Swap it for a stronger card.` : `The weakest are ${list}. Swap them for stronger cards.`;
    const count = weak.reduce((a, c) => a + c.qty, 0);
    // Point the browser at a role when most of the weak cards share it: stronger cards for the same job.
    const byRole = new Map<Role, number>();
    for (const c of weak) for (const r of c.roles) byRole.set(r, (byRole.get(r) ?? 0) + c.qty);
    const [role, shared] = [...byRole].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))[0] ?? [null, 0];
    issues.push({
      text: count > 0
        ? `${count} of the deck's ${n} spells ${count === 1 ? 'is' : 'are'} weak for ${f.tag}. ${what}`
        : `The deck's spells are a little weak for ${f.tag}. ${what}`,
      filter: role && shared * 2 > count ? { role } : null, actionable: true, loss: 1 - value,
    });
  }
  return { value, issues };
}

/** Share of the Curve sub-score a deck without its one-drops loses. */
const ONE_DROP_COST = 0.08;

/** The one-drops a deck holds (`isOneDrop`, with the network's word on "connected") and the nonland creatures it runs. */
function oneDropCount(f: Pick<Facts, 'cards' | 'commanderIds' | 'ctx' | 'bracket' | 'network'>, names?: string[]): { oneDrops: number; creatures: number } {
  let oneDrops = 0;
  let creatures = 0;
  let linked: Set<string> | null = null;
  for (const c of f.cards) {
    if (!nonland(c) || f.commanderIds.has(c.card.oracleId)) continue;
    if (!hasType(c.card, 'Creature')) continue;
    creatures += c.qty;
    if (!isOneDropShape(c.card, c.features)) continue;
    if (!linked) {
      // Helps the plan: an edge of weight >= ONE_DROP_EDGE to another nonland card; commander spokes do not count.
      linked = new Set();
      for (const e of f.network().edges) {
        if (e.kind === 'commander' || e.weight < ONE_DROP_EDGE || f.commanderIds.has(e.a) || f.commanderIds.has(e.b)) continue;
        linked.add(e.a);
        linked.add(e.b);
      }
    }
    if (isOneDrop(c.card, c.features, f.ctx.db.tagSlugs?.(c.card.oracleId) ?? [], f.bracket, linked.has(c.card.oracleId))) {
      oneDrops += c.qty;
      names?.push(c.card.name);
    }
  }
  return { oneDrops, creatures };
}

/** The one-drops and nonland creatures of any deck, counted the way the rating counts them. */
export function oneDropsOf(deck: Deck, ctx: EngineContext): { oneDrops: number; creatures: number; names: string[] } {
  const bracket = Math.min(5, Math.max(1, Math.round(Number(bracketOf(deck, ctx.db)) || 3))) as Bracket;
  const cards = deckCards(deck, ctx.db).cards;
  const commanderIds = new Set(deck.commanders);
  const net = deckNetwork(deck, ctx);
  const names: string[] = [];
  const { oneDrops, creatures } = oneDropCount({ cards, commanderIds, ctx, bracket, network: () => net }, names);
  return { oneDrops, creatures, names };
}

function oneDropLoss(f: Facts): { cost: number; issue: Issue } | null {
  const { oneDrops, creatures } = oneDropCount(f);
  const want = oneDropWant(creatures, f.filled);
  if (!want || oneDrops >= want.lo) return null;
  const short = clamp01((want.lo - oneDrops) / want.lo);
  return {
    cost: ONE_DROP_COST * short,
    issue: {
      text: `${oneDrops === 0 ? 'No' : 'Only 1'} one-mana creature that helps the plan; ${ONE_DROP_MIN}–${ONE_DROP_MAX} give the deck a turn-1 play.`,
      filter: { creature: true, maxMv: 1 }, actionable: true, loss: ONE_DROP_COST * short,
    },
  };
}

function curvePart(f: Facts): Part {
  const { summary: s, targets: t } = f;
  const issues: Issue[] = [];
  const spells = s.curve.reduce((a, b) => a + b, 0);
  if (spells === 0) return { value: 0, issues };

  const mvScore = band(s.avgMv, t.avgMv.lo, t.avgMv.hi, 1.2, 0.8);
  if (s.avgMv > t.avgMv.hi) {
    issues.push({
      text: `Average mana value is ${s.avgMv.toFixed(2)}; ${f.tag} decks run ${t.avgMv.lo}-${t.avgMv.hi}. Swap expensive cards for cheaper ones.`,
      filter: { maxMv: 3 }, actionable: true, loss: 0.5 * (1 - mvScore),
    });
  } else if (mvScore < 1) {
    issues.push({
      text: `Average mana value is ${s.avgMv.toFixed(2)}, below the ${t.avgMv.lo}-${t.avgMv.hi} usual ${f.at}: the deck may run out of things to do late.`,
      filter: null, actionable: false, loss: 0.5 * (1 - mvScore),
    });
  }

  const earlyWant = Math.max(1, Math.round(EARLY_PLAYS[f.bi] * f.countScale));
  const early = s.curve[0] + s.curve[1] + s.curve[2];
  const earlyScore = clamp01(early / earlyWant);
  if (early < earlyWant) {
    issues.push({
      text: `Only ${plural(early, 'spell')} at mana value 2 or less; aim for ${earlyWant} so the first turns are not empty.`,
      filter: { maxMv: 2 }, actionable: true, loss: 0.2 * (1 - earlyScore),
    });
  }

  // One-mana creatures that help the plan (targets.ts `isOneDrop`): a modest loss on top of the early-plays check.
  const oneDrop = oneDropLoss(f);
  if (oneDrop) issues.push(oneDrop.issue);
  const oneDropCost = oneDrop?.cost ?? 0;

  // Karsten's curve model is a casual goldfish (§2.4): it shapes B1-3 only.
  // A constructed deck has no commander to shape the curve around: mana value and early plays only.
  if (f.bracket >= 4 || f.con) return { value: Math.max(0, 0.7 * mvScore + 0.3 * earlyScore - oneDropCost), issues };

  // Shape: distance to Karsten's curve for the commander's mana value, softened so that the
  // model's empty slot at the commander's own cost is a nudge, not a demand.
  const commanders = commanderCards(f.deck, f.ctx.db);
  const cmdMv = commanders.length > 0 ? Math.max(...commanders.map((c) => finite(c.cmc))) : 4;
  const row = KARSTEN_CURVE[Math.min(6, Math.max(2, Math.round(cmdMv)))];
  const mean = [0, 1, 2, 3, 4, 5].map((i) => Object.values(KARSTEN_CURVE).reduce((a, r) => a + r[i], 0) / 5);
  const ref = row.map((n, i) => n + mean[i]);
  const refSum = ref.reduce((a, b) => a + b, 0);
  const mine = [s.curve[0] + s.curve[1], s.curve[2], s.curve[3], s.curve[4], s.curve[5], s.curve[6] + s.curve[7]];
  let l1 = 0;
  let worstIdx = -1;
  let worstOver = 0;
  mine.forEach((n, i) => {
    const d = n / spells - ref[i] / refSum;
    l1 += Math.abs(d);
    if (d > worstOver) { worstOver = d; worstIdx = i; }
  });
  const shape = clamp01(1 - l1 / 2);
  if (worstOver >= 0.08 && worstIdx >= 3) {
    const at = worstIdx === 5 ? '6 or more' : `${worstIdx + 1}`;
    const clash = worstIdx < 5 && worstIdx + 1 === Math.round(cmdMv);
    issues.push({
      text: clash
        ? `${mine[worstIdx]} spells cost ${at}, the same as the commander, so they compete with it for that turn; move a few down the curve.`
        : `${mine[worstIdx]} spells at mana value ${at} is top-heavy for a ${Math.round(cmdMv)}-mana commander; move a few down the curve.`,
      filter: { maxMv: Math.max(2, worstIdx) }, actionable: true, loss: 0.3 * worstOver,
    });
  }
  return { value: Math.max(0, 0.5 * mvScore + 0.3 * shape + 0.2 * earlyScore - oneDropCost), issues };
}

/** What an interaction card can answer, read off its text. Rough: features carry no target types. */
function answers(c: DeckCard): { creature: boolean; artifact: boolean; enchantment: boolean; stack: boolean } {
  const text = c.card.oracleText.toLowerCase();
  const any = /\b(nonland |target |each |all |other )?permanents?\b/.test(text);
  const removal = has(c, 'spot-removal') || has(c, 'wipe');
  return {
    creature: removal && (any || /\bcreatures?\b|any target/.test(text)),
    artifact: removal && (any || /\bartifacts?\b/.test(text)),
    enchantment: removal && (any || /\benchantments?\b/.test(text)),
    stack: has(c, 'counterspell') || (removal && (any || /\bplaneswalkers?\b|any target/.test(text))),
  };
}

function interactionPart(f: Facts): Part {
  const { summary: s } = f;
  const issues: Issue[] = [];
  // Standard Brawl: the band is the shared targets' spot removal + counterspells + wipes (the numbers the scorer rewards).
  const shared = (['spot-removal', 'counterspell', 'wipe'] as const).map((r) => f.fullTargets.roles[r] ?? { lo: 0, hi: 0 });
  const [fullLo, fullHi] = f.std
    ? [shared.reduce((n, b) => n + b.lo, 0), shared.reduce((n, b) => n + b.hi, 0)]
    : INTERACTION_BAND[f.bi];
  const scale = f.std ? f.filled : f.countScale;
  const lo = Math.round(fullLo * scale);
  const hi = Math.max(lo, Math.ceil(fullHi * scale));
  const countScore = s.interaction === 0 && fullLo > 0 ? 0 : band(s.interaction, lo, hi, Math.max(1, 5 * scale), 10);
  if (s.interaction < lo) {
    issues.push({
      text: `${lo - s.interaction} short on interaction: ${s.interaction} removal spells, counterspells and wipes, want ${lo}-${hi}.`,
      filter: { role: 'spot-removal' }, actionable: true, loss: 0.5 * (1 - countScore),
    });
  }

  const share = s.interaction > 0 ? s.instantInteraction / s.interaction : 0;
  const shareWant = INSTANT_SHARE[f.bi];
  const shareScore = s.interaction > 0 ? clamp01(share / shareWant) : 0;
  if (s.interaction > 0 && share < shareWant) {
    issues.push({
      text: `Only ${pct(share)} of the interaction works at instant speed; ${f.tag} decks want ${pct(shareWant)} or more.`,
      filter: { role: 'spot-removal' }, actionable: true, loss: 0.25 * (1 - shareScore),
    });
  }

  const need = f.filled >= 0.5 ? 2 : 1;
  const tally = { creature: 0, artifact: 0, enchantment: 0, stack: 0 };
  for (const c of f.cards) {
    const a = answers(c);
    for (const k of Object.keys(tally) as (keyof typeof tally)[]) if (a[k]) tally[k] += c.qty;
  }
  const allKinds: { label: string; n: number; role: Role }[] = [
    { label: 'creatures', n: tally.creature, role: 'spot-removal' },
    { label: 'artifacts', n: tally.artifact, role: 'spot-removal' },
    { label: 'enchantments', n: tally.enchantment, role: 'spot-removal' },
    { label: 'graveyards', n: s.roleCounts['graveyard-hate'] ?? 0, role: 'graveyard-hate' },
    { label: 'spells on the stack or planeswalkers', n: tally.stack, role: 'spot-removal' },
  ];
  // Graveyard hate is a sideboard card in a 60-card format: a main deck is not asked for it.
  const kinds = f.con ? allKinds.filter((k) => k.role !== 'graveyard-hate') : allKinds;
  const covered = kinds.filter((k) => k.n >= need).length;
  for (const k of kinds) {
    if (k.n >= need) continue;
    issues.push({
      text: `${k.n === 0 ? 'No' : `Only ${k.n}`} ${k.n === 1 ? 'answer' : 'answers'} to ${k.label}; carry at least ${need}.`,
      filter: { role: k.role }, actionable: true, loss: 0.25 / kinds.length + (k.n === 0 ? 0.01 : 0),
    });
  }
  return { value: 0.5 * countScore + 0.25 * shareScore + 0.25 * (covered / kinds.length), issues };
}

/** Rough turn the deck threatens to win on, from curve, fast mana, tutors and combos. */
function winTurn(f: Facts): number {
  const s = f.summary;
  const fast = s.roleCounts['fast-mana'] ?? 0;
  const tutors = s.roleCounts.tutor ?? 0;
  const speedUp = Math.min(1.5, 0.25 * fast) + Math.min(1, 0.1 * tutors);
  let turn = 4 + 2.5 * (Math.max(1.5, s.avgMv || 3) - 1.5) - speedUp;
  const combos = f.report.combos.included;
  if (combos.length > 0) turn = Math.min(turn, 7 - speedUp);
  if (combos.some((c) => c.twoCard && c.early)) turn = Math.min(turn, 5 - speedUp);
  return Math.max(1, turn);
}

function winconsPart(f: Facts): Part {
  const issues: Issue[] = [];
  const need = f.needs.get('win-condition');
  const b = need?.band ?? { lo: 0, hi: 0 };
  const owed = (f.fullTargets.roles['win-condition']?.lo ?? 0) >= 1;
  const cards = need?.count ?? 0;
  const combos = f.report.combos.included.length;
  // 60-card games are won by creatures: there a power of 3 is a threat, four copies count as one
  // win condition, and they can fill the whole band.
  const threats = f.count((c) => /\bCreature\b/.test(c.card.frontTypeLine) && Number(c.card.power) >= (f.con ? CON_THREAT_POWER : THREAT_POWER));
  const n = cards + Math.min(3, combos)
    + (f.con ? Math.min(b.lo, Math.floor(threats / CON_THREATS_PER_WINCON)) : Math.min(Math.floor(b.lo / 2), Math.floor(threats / THREATS_PER_WINCON)));
  const want = b.lo === b.hi ? `${b.lo}` : `${b.lo}-${b.hi}`;
  if (n === 0 && owed) {
    issues.push({
      text: `No identifiable win condition. Add ${Math.max(1, b.lo)} or more ways to actually end the game.`,
      filter: { role: 'win-condition' }, actionable: true, loss: 1,
    });
    return { value: 0, issues };
  }
  const countScore = band(n, b.lo, b.hi, 2, 6);
  if (n < b.lo) {
    issues.push({
      text: `${b.lo - n} short on win conditions: have ${n}, want ${want}.`,
      filter: { role: 'win-condition' }, actionable: true, loss: 0.6 * (1 - countScore),
    });
  }

  const turn = winTurn(f);
  // Standard Brawl has no "too fast" floor; one-on-one at 25 life, a win past turn 8 is slow.
  const floor = f.std ? 0 : WIN_TURN_FLOOR[f.bi];
  const limit = f.std ? STD_WIN_TURN_LIMIT : WIN_TURN_LIMIT[f.bi];
  const speedFit = band(turn, floor, limit, 2);
  const about = Math.max(1, Math.round(turn));
  if (turn < floor) {
    issues.push({
      text: `Can threaten a win around turn ${about}; ${f.tag} tables expect games to reach turn ${floor}. Slow it down${f.std ? '' : ' or raise the target bracket'}.`,
      filter: null, actionable: false, loss: 0.4 * (1 - speedFit),
    });
  } else if (turn > limit) {
    issues.push({
      text: `Likely to close games around turn ${about}, slow for ${f.tag}. Lower the curve or add faster finishers.`,
      filter: { role: 'win-condition' }, actionable: true, loss: 0.4 * (1 - speedFit),
    });
  }
  return { value: 0.6 * countScore + 0.4 * speedFit, issues };
}

/** Constructed: nonland copies held as three- or four-ofs, as a share, from which the playset term is full. */
const PLAYSET_SHARE_FULL = 0.6;
const CON_THREAT_POWER = 3;
const CON_THREATS_PER_WINCON = 4;

/**
 * Consistency of a 60-card constructed deck: keepable opening hands (35%), three lands by turn
 * three (25%), a play by turn two (20%), and playsets (20%): the share of its spells held as three
 * or four copies, since drawing the same best cards every game is what four-ofs are for.
 */
function constructedConsistency(f: Facts): Part {
  const { summary: s } = f;
  const issues: Issue[] = [];
  const library = Math.max(0, s.cardCount);
  if (library === 0) return { value: 0, issues };
  const sum = (pred: (c: DeckCard) => boolean) => f.cards.reduce((n, c) => n + (pred(c) ? c.qty : 0), 0);
  const landish = Math.round(f.cards.reduce((n, c) => n + finite(c.features.landWeight) * c.qty, 0));
  const hand = Math.min(7, library);
  const once = pAtLeast(library, landish, hand, 2) - pAtLeast(library, landish, hand, 5);
  const keepable = clamp01(1 - (1 - once) ** 2); // one mulligan
  const tooMany = landish / library > 0.47;
  if (keepable < 0.9) {
    issues.push({
      text: `Opening hands hold 2-4 lands only ${pct(keepable)} of the time, even with one mulligan.`,
      filter: tooMany ? null : { land: true }, actionable: !tooMany, loss: 0.35 * (1 - keepable),
    });
  }
  const full = s.cardCount >= 0.6 * f.size;
  const drops = pAtLeast(library, landish, Math.min(library, 9), 3);
  const dropScore = clamp01(drops / 0.8);
  if (full && drops < 0.75) {
    issues.push({ text: `${pct(drops)} chance of 3 lands by turn 3; more lands would steady it.`, filter: { land: true }, actionable: true, loss: 0.25 * (1 - dropScore) });
  }
  const cheap = sum((c) => nonland(c) && c.card.cmc <= 2);
  const early = pAtLeast(library, cheap, Math.min(library, 8), 1);
  if (early < 0.85) {
    issues.push({
      text: `Only ${pct(early)} of games have a play by turn 2 (${plural(cheap, 'spell')} at mana value 2 or less).`,
      filter: { maxMv: 2 }, actionable: true, loss: 0.2 * (1 - early),
    });
  }
  const spells = sum(nonland);
  const inSets = sum((c) => nonland(c) && c.qty >= 3);
  const share = spells > 0 ? inSets / spells : 0;
  const playsets = clamp01(share / PLAYSET_SHARE_FULL);
  if (playsets < 1 && spells > 0) {
    issues.push({
      text: `Only ${pct(share)} of the spells are three- or four-ofs; ${pct(PLAYSET_SHARE_FULL)} or more makes the deck play the same way every game. Run more copies of its best cards.`,
      filter: null, actionable: false, loss: 0.2 * (1 - playsets),
    });
  }
  return { value: 0.35 * keepable + 0.25 * dropScore + 0.2 * early + 0.2 * playsets, issues };
}

function consistencyPart(f: Facts): Part {
  if (f.con) return constructedConsistency(f);
  const { summary: s } = f;
  const issues: Issue[] = [];
  const library = Math.max(0, s.cardCount - f.deck.commanders.length);
  if (library === 0) return { value: 0, issues };
  const libraryCards = f.cards.filter((c) => !f.commanderIds.has(c.card.oracleId));
  const sum = (pred: (c: DeckCard) => boolean) => libraryCards.reduce((n, c) => n + (pred(c) ? c.qty : 0), 0);

  // Fast decks keep hands on cheap mana as well as lands, so a mana rock or dork counts as half a land.
  // Ramp and card draw are the Ramp and Card draw packages (role or tag), as everywhere else.
  const fastDeck = f.bracket >= 4;
  const cheapMana = sum((c) => nonland(c) && c.card.cmc <= 2 && (f.covers(c).includes('ramp') || has(c, 'fast-mana')));
  const landish = Math.round(libraryCards.reduce((n, c) => n + finite(c.features.landWeight) * c.qty, 0) + (fastDeck ? 0.5 * cheapMana : 0));
  const hand = Math.min(7, library);

  const once = pAtLeast(library, landish, hand, 2) - pAtLeast(library, landish, hand, 5);
  const keepable = clamp01(1 - (1 - once) ** 2); // one free mulligan
  const full = s.cardCount >= 0.6 * f.size;
  const wantLands = fastDeck ? 3 : 4;
  const seen = Math.min(library, 7 + wantLands); // a draw every turn, the first player included
  const drops = pAtLeast(library, landish, seen, wantLands);
  const dropScore = clamp01(drops / 0.65);
  const tooMany = landish / library > 0.45;
  if (keepable < 0.9) {
    issues.push({
      text: `Opening hands hold 2-4 ${fastDeck ? 'mana sources' : 'lands'} only ${pct(keepable)} of the time, even with the free mulligan.`,
      filter: tooMany ? null : { land: true }, actionable: !tooMany, loss: 0.35 * (1 - keepable),
    });
  }
  if (full && drops < 0.55) {
    issues.push({
      text: `${pct(drops)} chance of ${wantLands} ${fastDeck ? 'mana sources' : 'lands'} by turn ${wantLands}; more lands or cheap ramp would steady it.`,
      filter: { land: true }, actionable: true, loss: 0.25 * (1 - dropScore),
    });
  }

  const starters = sum((c) => nonland(c) && c.card.cmc <= 3 && (f.covers(c).includes('ramp') || f.covers(c).includes('draw') || has(c, 'fast-mana')));
  const early = pAtLeast(library, starters, Math.min(library, 10), 1);
  if (early < 0.85) {
    issues.push({
      text: `Only ${pct(early)} of games have ramp or card draw by turn 3 (${plural(starters, 'cheap piece')}).`,
      filter: { role: 'ramp', maxMv: 3 }, actionable: true, loss: 0.25 * (1 - early),
    });
  }

  const need = Math.max(1, REDUNDANCY_NEED[f.bi] * f.countScale);
  const tutors = f.needs.get('tutor')?.count ?? s.roleCounts.tutor ?? 0;
  const draw = f.needs.get('draw')?.count ?? s.roleCounts.draw ?? 0;
  const redundancy = clamp01((tutors + draw / 3) / need);
  if (redundancy < 1) {
    issues.push({
      text: `Little redundancy: ${plural(tutors, 'tutor')} and ${draw} card-draw pieces to find the key cards.`,
      filter: { role: f.bracket >= 3 ? 'tutor' : 'draw' }, actionable: true, loss: 0.15 * (1 - redundancy),
    });
  }
  return { value: 0.35 * keepable + 0.25 * dropScore + 0.25 * early + 0.15 * redundancy, issues };
}

function bracketPart(f: Facts): Part {
  const { report } = f;
  if (report.violationsOfTarget.length > 0) {
    return { value: 0, issues: report.violationsOfTarget.map((v, i) => ({ text: v.message, filter: null, actionable: true, loss: 1 - i * 0.01 })) };
  }
  const gap = report.playsLike - f.bracket;
  const value = clamp01(1 - Math.abs(gap) / 2);
  const issues: Issue[] = [];
  if (gap !== 0) {
    issues.push({
      text: gap > 0
        ? `Plays like Bracket ${report.playsLike}, above the Bracket ${f.bracket} target: it will outpace the table. Raise the target or swap the strongest cards.`
        : `Plays like Bracket ${report.playsLike}, below the Bracket ${f.bracket} target: it will struggle to keep up. Add stronger cards or lower the target.`,
      filter: null, actionable: false, loss: 1 - value,
    });
  }
  report.warnings.forEach((text, i) => issues.push({ text, filter: null, actionable: false, loss: 0.1 - i * 0.01 }));
  return { value, issues };
}

const PARTS: Record<RatingKey, (f: Facts) => Part> = {
  mana: manaPart, roles: rolesPart, synergy: synergyPart, quality: qualityPart, curve: curvePart,
  interaction: interactionPart, wincons: winconsPart, consistency: consistencyPart, bracket: bracketPart,
};

/** Why a sub-score reads 0 when its own checks found nothing to fix (an empty or nearly empty deck). */
const EMPTY_REASON: Record<RatingKey, string> = {
  mana: "No lands yet: the mana base is rated on the deck's lands.",
  roles: 'No ramp, card draw or interaction yet: add cards to fill the roles.',
  synergy: "Nothing on theme yet: synergy is rated on cards that work with the commander's theme.",
  quality: "No spells yet: card quality is rated on the deck's nonland cards.",
  curve: "No spells yet: the curve is rated on the deck's nonland cards.",
  interaction: 'No interaction yet: add removal or counterspells.',
  wincons: 'No win condition yet: add ways to actually end the game.',
  consistency: 'No cards yet besides the commander: consistency is rated on the library.',
  bracket: 'Nothing to check against the bracket yet: add cards to the deck.',
};

const CON_EMPTY_REASON: Partial<Record<RatingKey, string>> = {
  synergy: "Nothing on theme yet: synergy is rated on cards that work with the deck's theme.",
  consistency: 'No cards yet: consistency is rated on the library.',
};

/** Sub-scores that count cards: what the mana cannot cast is discounted from them (see `UNCASTABLE_COST`). */
const CAST_DEPENDENT: ReadonlySet<RatingKey> = new Set(['roles', 'synergy', 'curve', 'interaction', 'wincons', 'consistency']);

/**
 * True when the deck's violations cap its rating at `ILLEGAL_CAP`: any rule broken other than
 * being short of 100 cards (60 in Standard Brawl). A deck over the size is capped like any other illegal deck.
 */
export function ratingCapped(deck: Deck, violations: readonly Violation[], size = 100): boolean {
  return violations.some((v) => v.code !== 'size' || deckSize(deck) > size);
}

/**
 * Rates a deck 0-100 against its target bracket (spec §11, deck-theory.md §7): nine weighted
 * sub-scores, each with its three largest shortfalls as fixes.
 *
 * A deck short of 100 cards is rated "so far": every sub-score is judged against targets scaled to
 * the cards so far (so fixes read "2 short on ramp", not "add 30 lands") and then multiplied by the
 * share of the deck that is built. A commander alone therefore rates near 0 and a sensible deck
 * rises steadily to its full rating as it is filled in; an empty category never counts as met.
 * Being short of cards is not capped. Any other violation (over 100 cards included) caps the
 * rating at 40. Never throws. `reuse` lets a caller that already holds this deck's scorer or network
 * (built with the same deck and context) share it; the numbers do not change.
 */
export function rateDeck(deck: Deck, ctx: EngineContext, reuse: { scorer?: Scorer; network?: () => DeckNetwork } = {}): DeckRating {
  const { db } = ctx;
  const violations = validateDeck(deck, db);
  const summary = summarizeDeck(deck, db);
  const { cards } = deckCards(deck, db);
  const format = formatOf(db);
  const size = deckSizeFor(db);
  const std = isSixtyFormat(format);
  const con = isConstructedFormat(format);
  const bracket = Math.min(5, Math.max(1, Math.round(Number(bracketOf(deck, db)) || 3))) as Bracket;
  const plan = targetPlan(deck, ctx, summary);
  const fullTargets = plan.targets;
  // Standard Brawl keeps its own land rule (within one land of its 22-26 target); the plan's
  // two-land slack is the 100-card formats'.
  const landSlack = plan.lands.source === 'plan' && !std ? LAND_PLAN_SLACK : 1;
  const filled = Math.min(1, Math.max(0, summary.cardCount) / size);
  const commanderIds = new Set(con ? [] : deck.commanders);
  const colours = allowedIdentity(deck, db).size;
  const offIdentity = new Set(violations.filter((v) => v.code === 'identity').flatMap((v) => v.oracleIds));
  let scorer: Scorer | null = reuse.scorer ?? null;
  let network: DeckNetwork | null = null;
  const covered = new Map<string, Role[]>();
  const facts: Facts = {
    deck, ctx, cards, summary, bracket, fullTargets, landSlack, filled, commanderIds, colours, offIdentity, size, std, con,
    countScale: filled * libraryShareOf(format),
    tag: std ? formatLabel(format) : `Bracket ${bracket}`,
    at: std ? `in ${formatLabel(format)}` : `at Bracket ${bracket}`,
    bi: bracket - 1,
    targets: scaleTargets(fullTargets, summary.cardCount, size),
    needs: new Map(roleNeeds(deck, ctx, { summary, targets: fullTargets, scaled: true }).map((n) => [n.role, n])),
    castable: Math.min(
      colourSources(cards, summary, filled, commanderIds, offIdentity, size, colours).share,
      band(summary.landsEffective, Math.round(fullTargets.lands * filled) - LAND_SLACK, Math.round(fullTargets.lands * filled) + LAND_SLACK, Math.max(4, LAND_BREAK * filled)),
    ),
    report: analyzeBracket(deck, ctx),
    count: (pred) => cards.reduce((n, c) => n + (pred(c) ? c.qty : 0), 0),
    covers: (c) => {
      let hit = covered.get(c.card.oracleId);
      if (!hit) covered.set(c.card.oracleId, (hit = coverageRoles(c.card, c.features, db.tagSlugs?.(c.card.oracleId) ?? [], bracket)));
      return hit;
    },
    scorer: () => (scorer ??= createScorer(deck, ctx)),
    network: () => (network ??= reuse.network ? reuse.network() : deckNetwork(deck, ctx, { scorer: facts.scorer() })),
  };
  const uncastable = 1 - UNCASTABLE_COST * (1 - clamp01(facts.castable)) ** 2;

  const weights = ratingWeights(format);
  const subscores: SubScore[] = ORDER.filter((key) => !(std && key === 'bracket')).map((key) => {
    // An empty deck has nothing to rate: every band scaled to zero would otherwise read as met.
    const part = summary.cardCount > 0 ? PARTS[key](facts) : { value: 0, issues: [] };
    const fixes = part.issues
      .filter((i) => i.loss > 0)
      .sort((a, b) => b.loss - a.loss)
      .slice(0, MAX_FIXES)
      .map(({ text, filter, actionable }) => ({ text, filter, actionable }));
    const value = clamp01(part.value) * (CAST_DEPENDENT.has(key) ? uncastable : 1) * filled;
    // A sub-score of 0 always says why (AGENTS rule 4); with nothing to swap yet it is advice.
    if (Math.round(clamp01(value) * 1000) === 0 && fixes.length === 0) fixes.push({ text: (con ? CON_EMPTY_REASON[key] : undefined) ?? EMPTY_REASON[key], filter: null, actionable: false });
    return { key, label: LABELS[key], weight: weights[key], value: Math.round(clamp01(value) * 1000) / 1000, fixes };
  });

  const legal = violations.length === 0;
  const raw = Math.round(subscores.reduce((a, s) => a + s.weight * s.value, 0));
  const noMaxSize = rulebreakersOf(deck).some((r) => r.noMaxSize);
  return {
    rating: ratingCapped(deck, violations, size) ? Math.min(ILLEGAL_CAP, raw) : raw,
    legal,
    // Sixty is a minimum in the constructed formats: a larger deck is complete too.
    complete: noMaxSize || con ? summary.cardCount >= size : summary.cardCount === size,
    subscores, violations,
    ...(con ? { notes: constructedRatingNotes(format) } : std ? { notes: [STANDARD_BRAWL_RATING_NOTE] } : {}),
  };
}
