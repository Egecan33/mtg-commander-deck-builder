export type Color = 'W' | 'U' | 'B' | 'R' | 'G';
export type Bracket = 1 | 2 | 3 | 4 | 5;
/** MTG Arena's 60-card constructed formats: no commander, up to four copies of a card. */
export type ConstructedFormat = 'standard' | 'alchemy' | 'pioneer' | 'historic' | 'timeless';
/** The formats a deck of an MTG Arena collection can be in (`Deck.arenaFormat`). */
export type ArenaFormat = 'brawl' | 'standardbrawl' | ConstructedFormat;
/** Scryfall's word on a card in one format. */
export type FormatLegality = 'legal' | 'banned' | 'restricted' | 'not_legal';
/**
 * Which rules a deck is checked and built under: paper Commander, MTG Arena's 100-card Brawl,
 * MTG Arena's 60-card Standard Brawl, or one of MTG Arena's 60-card constructed formats.
 */
export type Format = 'commander' | ArenaFormat;
/** The rarities MTG Arena has wildcards for. */
export type ArenaRarity = 'common' | 'uncommon' | 'rare' | 'mythic';
/** Wildcards per rarity: what the player has, or what a deck needs. */
export type Wildcards = Record<ArenaRarity, number>;

export interface CardFace {
  name: string; manaCost: string; typeLine: string; oracleText: string;
  power: string | null; colors: Color[];
}
export interface Card {
  oracleId: string; scryfallId: string;
  name: string;            // full Scryfall name, "Front // Back" for multi-face
  frontName: string;
  layout: string;
  manaCost: string;        // front face cost for DFCs; combined for split/adventure
  cmc: number;
  typeLine: string;        // full
  frontTypeLine: string;
  oracleText: string;      // all faces joined with "\n//\n"
  colors: Color[]; colorIdentity: Color[];
  keywords: string[];
  power: string | null;    // front face
  producedMana: string[];
  /**
   * Commander legality as synced. In a Brawl view of the database (`formatCardDb`) it is the card's
   * Brawl playability instead: 'legal' only when it is on Arena and legal in Brawl.
   */
  legality: 'legal' | 'banned';
  gameChanger: boolean;
  edhrecRank: number | null;
  priceUsd: number | null;
  faces: CardFace[];       // length 1 for single-faced cards
  imageFaces: 1 | 2;       // 2 only for transform / modal_dfc
  isMeldResult: boolean;
  /**
   * Lowest rarity among the card's printings that are on MTG Arena (the cheapest wildcard that
   * crafts it); null when no printing is on Arena. Absent on card data synced before Arena mode (read as null).
   */
  arenaRarity?: ArenaRarity | null;
  /** That cheapest Arena printing (the newest of them on a tie): Arena's set code and collector number. */
  arenaPrinting?: { set: string; number: string } | null;
  /** Scryfall's `legalities.brawl` (MTG Arena's 100-card Brawl). Absent on older data (read as 'not_legal'). */
  brawlLegality?: 'legal' | 'banned' | 'not_legal';
  /** Scryfall's `legalities.standardbrawl` (MTG Arena's 60-card Standard Brawl). Absent on older data (read as 'not_legal'). */
  standardBrawlLegality?: 'legal' | 'banned' | 'not_legal';
  /**
   * Scryfall's `legalities` for MTG Arena's 60-card constructed formats. Absent on card data synced
   * before those formats were added (every format then reads as 'not_legal'; run the card sync).
   */
  legalities?: Partial<Record<ConstructedFormat, FormatLegality>>;
}

export type Role =
  | 'land' | 'ramp' | 'fast-mana' | 'draw' | 'tutor' | 'spot-removal' | 'counterspell'
  | 'wipe' | 'protection' | 'recursion' | 'graveyard-hate' | 'win-condition' | 'stax'
  | 'extra-turn' | 'mass-land-denial' | 'game-changer';

export type AxisId = string; // e.g. 'tokens', 'counters', 'typal:elf'

export interface CardFeatures {
  oracleId: string;
  roles: Role[];
  axes: Record<AxisId, { e: number; p: number }>; // sparse; strengths in [0,1]
  instantSpeed: boolean;
  landWeight: number;      // 1 land, 0.38 / 0.74 MDFC land-spell, 0 otherwise
  taplandWeight: number;   // 0, 0.25 or 1
  sources: Partial<Record<Color | 'C', number>>; // mana source weight per colour
  pips: Partial<Record<Color, number>>;          // coloured pips in the (front) mana cost
  powerTier: 1 | 2 | 3 | 4 | 5;
  creatureTypes: string[];
}

export interface Combo {
  id: string;
  cards: { oracleId: string; mustBeCommander: boolean }[];
  requiresCount: number;   // template slots; 0 means the listed cards are sufficient
  bracketTag: 'R' | 'S' | 'P' | 'O' | 'C' | 'E';
  manaValueNeeded: number;
  produces: string[];
  popularity: number;
}

export interface CardDb {
  get(oracleId: string): Card | undefined;
  features(oracleId: string): CardFeatures | undefined;
  byName(name: string): Card | undefined;   // case/diacritic-insensitive; full or front name
  all(): readonly Card[];                    // legal, non-meld-result cards only
  combosFor(oracleId: string): readonly Combo[];
  /** The format whose pool `all()` holds and whose legality `legality` reports; absent means 'commander'. */
  format?: Format;
  /** Rolled-up Scryfall Tagger slugs; absent on a database built without tags. */
  tagSlugs?(oracleId: string): string[];
}

export interface DeckEntry { oracleId: string; qty: number; locked: boolean }
export interface Deck {
  id: string | null; name: string;
  commanders: string[];          // 0, 1 or 2 oracleIds
  companion: string | null;
  chosenColor: Color | null;
  main: DeckEntry[];             // excludes commanders and companion
  targetBracket: Bracket;
  themeWeights: Record<AxisId, number> | null; // null = derive from commander
  /**
   * Wanted counts the user set for this deck, by role ('land' is the land count). A role's band
   * becomes [n, n + 2]; roles left out keep the bracket's default band (see `targetsFor`).
   */
  roleTargets?: Partial<Record<Role, number>> | null;
  /**
   * The cards are really in this deck (a physical deck that is assembled). Only changes which
   * copies of the collection count as free, never the deck's cards. Absent means false.
   */
  built?: boolean;
  /**
   * The collection the deck belongs to ('physical', 'arena', ...). The engine does not read it; the
   * server picks the format from the collection's kind. Absent on decks from before collections owned decks.
   */
  collectionId?: string;
  /**
   * The rules an MTG Arena deck is checked under: 100-card Brawl, 60-card Standard Brawl, or a
   * 60-card constructed format (Standard, Alchemy, Pioneer, Historic, Timeless). Missing means
   * 'brawl'. Ignored for decks of other collections (they are Commander decks).
   */
  arenaFormat?: ArenaFormat;
  /**
   * The colours a constructed deck (no commander) is built in. Absent or null: read off the cards
   * in the deck. Not a rule (a constructed deck may hold any colour); it is what builds, the card
   * browser and the mana maths take as "the deck's colours". Ignored where a commander sets them.
   */
  colors?: Color[] | null;
  /** Sizes the user set for theme and functional packages (`theme:<axis>`, `fn:<id>` -> 8..40); core pins live in roleTargets. */
  packageTargets?: Record<string, number> | null;
}

export interface Violation { code: string; message: string; oracleIds: string[] }

export interface DeckSummary {
  cardCount: number;                         // commanders + main quantities
  landCount: number; landsEffective: number; // effective counts MDFC weights
  roleCounts: Record<Role, number>;
  avgMv: number;                             // nonland
  curve: number[];                           // index 0..7, 7 = 7+
  sources: Record<Color | 'C', number>;
  taplands: number;                          // weighted
  axisTotals: Record<AxisId, { e: number; p: number }>; // counts with strength >= 0.5
  gameChangers: string[];
  instantInteraction: number; interaction: number;
}

export interface RoleBand { lo: number; hi: number }
export interface Targets {
  lands: number;
  roles: Partial<Record<Role, RoleBand>>;
  avgMv: RoleBand;
  themeCards: number;
  taplandCap: number;
  /** Why the numbers are what they are, for formats tuned apart from Commander (Standard Brawl); absent otherwise. */
  notes?: string[];
  /**
   * The four core packages' targets (at least 8 each) and the board-wipe slot inside Removal: the
   * one set of numbers the Packages tab, Complete package, the scorer and the rating's role coverage
   * hold the deck to (packages spec, owner's rule 6). Set by `targetsFor`.
   */
  packages?: CorePackageTargets;
}
/**
 * Each core package as a band: `lo` is its target (at least 8), `hi` the top before "over" costs
 * anything (four over the target, or the bands' own top when that is higher, as for Kinnan's ramp).
 * `wipes` is the board-wipe slot inside Removal.
 */
export interface CorePackageTargets { ramp: RoleBand; draw: RoleBand; removal: RoleBand; protection: RoleBand; wipes: RoleBand }

export interface FoundCombo { combo: Combo; missing: string[]; twoCard: boolean; early: boolean; relevant: boolean }
export interface BracketReport {
  floor: 1 | 2 | 3 | 4;
  playsLike: Bracket;
  reasons: { text: string; oracleIds: string[]; floor: number }[];
  warnings: string[];
  violationsOfTarget: Violation[];
  combos: { included: FoundCombo[]; oneAway: FoundCombo[] };
}

export interface EdhrecCard { numDecks: number; potentialDecks: number; lift: number | null }
export interface EdhrecData { commanderDecks: number; cards: Record<string, EdhrecCard>; themes: Record<string, number> }

export interface ScorePart { key: 'synergy' | 'coplay' | 'quality' | 'role' | 'cast' | 'bracket'; points: number; max: number }
export interface CardScore {
  oracleId: string; score: number;           // 0..100 integer
  parts: ScorePart[]; reasons: string[];
  gate: { code: string; message: string } | null; // when set, score is 0
}

export interface SubScore { key: string; label: string; weight: number; value: number; fixes: Fix[] }
export interface Fix {
  text: string; filter: { role?: Role; axis?: AxisId; color?: Color; maxMv?: number; land?: boolean; creature?: boolean } | null;
  /**
   * true when `fixDeck` works on this problem (a role, the lands, the theme, the curve, card quality,
   * the target bracket's rules); false for advice only the player can act on ("Plays like Bracket 2",
   * "Set the theme weights"). The rating always sets it.
   */
  actionable?: boolean;
}
export interface DeckRating {
  rating: number; legal: boolean; complete: boolean; subscores: SubScore[]; violations: Violation[];
  /** Said next to the rating when the format changes how it is made (Standard Brawl has no bracket part); absent otherwise. */
  notes?: string[];
}

/** What a directed improve run is asked to do (all optional; see `improveDeck`). */
export interface ImproveGoals {
  /** Hard cap on proposals, 1-40. */
  maxSwaps?: number;
  /** Improve toward this bracket instead of the deck's own target. */
  targetBracket?: Bracket;
  /** Roles the run should add more of: their bands are raised for the run. */
  emphasizeRoles?: Role[];
  /** Theme axes to lean into: their weights go to 1, the others are scaled down. */
  emphasizeAxes?: AxisId[];
}
export interface BuildOptions {
  ownedOnly: boolean; owned: Set<string> | null; maxPriceUsd: number | null; seed: number;
  goals?: ImproveGoals | null;
  /**
   * "Only what I can craft" (Brawl): the wildcards the player has. Unowned non-basic cards of each
   * Arena rarity in the result stay within these, counting the ones the deck already needs; `owned`
   * says what is owned. Null or absent: no cap.
   */
  wildcards?: Wildcards | null;
  /**
   * Copies owned per card (oracle id -> count). With `ownedOnly`, a build never uses more copies of
   * a card than this holds (basic lands are free); with `wildcards`, every copy past it costs one.
   * Absent: an owned card counts as owned in any number (the singleton formats never ask for two).
   */
  ownedQty?: ReadonlyMap<string, number> | null;
}
export interface SwapProposal {
  /** The card to cut; '' when the proposal is a plain add (the deck is under 100 cards). */
  out: string;
  in: string; reason: string; ratingBefore: number; ratingAfter: number;
  /** false when the engine thinks the change is not an improvement; `objection` then says why. Absent means it agrees. */
  agrees?: boolean;
  objection?: string;
}

/**
 * One card change `fixDeck` made: `out` is '' for a plain add, `in` is '' for a plain cut. `summary` is
 * one short line on what it did ("Ramp 6 → 7 of 10–13", "Bracket: cuts a Game Changer", "Fills the
 * deck to 100"); `reason` is the full sentence.
 */
export interface FixChange { out: string; in: string; reason: string; summary: string }
/**
 * What `fixDeck` did: the deck after the fix, every change in the order it was made, the ratings
 * before and after (unrounded, to one decimal, as in `SwapProposal`), and a plain-English note when
 * nothing was changed or something still blocks the deck (null otherwise).
 */
export interface FixResult { deck: Deck; changes: FixChange[]; ratingBefore: number; ratingAfter: number; note: string | null }

export interface EngineContext { db: CardDb; edhrec: EdhrecData | null; mldOverrides: Record<string, boolean>; extraTurnOverrides: Record<string, boolean> }

// ---- the deck network (src/engine/network) ----------------------------------------------------
/**
 * `package`: two cards of the same planned or pinned functional package (Pillow fort, Max hand size,
 * Win the game). It counts for "connected", never for clusters or cohesion's clustered share.
 */
export type NetworkEdgeKind = 'combo' | 'feeds' | 'typal' | 'commander' | 'package';
export interface NetworkNode {
  oracleId: string; qty: number; commander: boolean;
  /** Counts toward the rating's role coverage (a band role, or a core package by tag): drawn on the staple ring, never unconnected. */
  staple: boolean;
  roles: Role[];
  /** Its strongest theme axes in this deck (max(e, p) >= 0.5, ordered by max(e, p) x deck weight), at most three. */
  axes: AxisId[];
  /** Sum of its combo, feeds and typal edge weights. */
  degree: number;
  /** `scorer.commanderLink` for the card, 0..1, three decimals; 1 for a commander. */
  link: number;
  cluster: number | null;
  unconnected: boolean;
}
export interface NetworkEdge {
  a: string; b: string;                      // a < b
  kind: NetworkEdgeKind;
  weight: number;                            // 0..1, three decimals
  /** The reason as read from a's side and from b's side. */
  reasons: [string, string];
  axis?: AxisId; comboId?: string;
  /** The functional package of a `package` edge. */
  packageId?: PackageId;
}
export interface NetworkCluster { id: number; key: string; name: string; cards: string[]; weight: number }
export interface DeckNetwork {
  nodes: NetworkNode[]; edges: NetworkEdge[]; clusters: NetworkCluster[];
  cohesion: number;                                       // 0..100 integer
  cohesionParts: { connected: number; clustered: number }; // shares 0..1, three decimals
  unconnected: string[];
}

// ---- packages (src/engine/packages) -----------------------------------------------------------
export type CorePackageId = 'ramp' | 'draw' | 'removal' | 'protection';
export type PackageId = CorePackageId | `theme:${string}` | `fn:${string}`;
export type PackageKind = 'core' | 'theme' | 'functional';
export interface PlanMove { role: Role; delta: number; reason: string }   // delta as applied to the band's bottom
export interface PackageCohesion { linked: number; of: number }
export interface PlannedPackage {
  id: PackageId; name: string; kind: PackageKind;
  target: number;              // >= 8, no maximum
  count: number;               // the deck's cards in it, overlaps counted in every package
  /** `count` without the commanders: the copies in the 99, what the draw odds are against. */
  library?: number;
  cards: string[];             // those cards' oracle ids
  reason: string; moves: PlanMove[]; pinned: boolean;
  wipes: { lo: number; hi: number; count: number; reason: string } | null;   // Removal only
  cohesion: PackageCohesion | null;
}
export interface PackageOffer { id: PackageId; name: string; kind: PackageKind; why: string | null; count: number }
export interface PackagePlan {
  packages: PlannedPackage[];                       // core four first, then theme, then functional
  lands: { target: number; count: number; reason: string; pinned: boolean };
  offers: PackageOffer[];
  /** Focused themes left out: under `packageMin` slots, or (with `legal`) fewer than `packageMin` cards the deck and its legal pool hold. */
  dropped: { id: PackageId; name: string; slots: number; legal?: number }[];
  /** The fewest cards a package holds in the deck's format (`packageMinimum`): 8, or 5 in Standard Brawl. */
  packageMin: number;
}
