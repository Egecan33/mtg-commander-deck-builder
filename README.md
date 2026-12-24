<div align="center">

# Commander Forge

**Build, score, rate and improve Magic: The Gathering Commander decks — locally, with every card on screen.**

[![Download](https://img.shields.io/github/v/release/Egecan33/mtg-commander-deck-builder?label=download&color=8a63d2)](https://github.com/Egecan33/mtg-commander-deck-builder/releases/latest)
[![Downloads](https://img.shields.io/github/downloads/Egecan33/mtg-commander-deck-builder/total.svg)](https://github.com/Egecan33/mtg-commander-deck-builder/releases)
[![License: MIT](https://img.shields.io/badge/license-MIT-2ea44f.svg)](LICENSE)
![TypeScript](https://img.shields.io/badge/TypeScript-strict-3178c6.svg)
![Next.js](https://img.shields.io/badge/Next.js-App%20Router-000000.svg)
[![CI](https://github.com/Egecan33/mtg-commander-deck-builder/actions/workflows/ci.yml/badge.svg)](https://github.com/Egecan33/mtg-commander-deck-builder/actions/workflows/ci.yml)
![Runs locally](https://img.shields.io/badge/runs-100%25%20local-8a63d2.svg)

![The deck builder: card browser, deck and rating side by side](docs/screenshots/04-builder-lathril-b3.png)

</div>

Pick a commander and a bracket. Commander Forge builds a legal 100-card deck, shows you why each card is there, scores every other card in the format against *your* commander, and tells you what the deck is missing. Paste a deck you already own and it proposes swaps, one at a time, with the reason and the rating change.

It runs on your machine. Card data and about 66,000 card images are downloaded once; after that it works offline.

## What it does

- **Auto-build** a full deck from a commander and a target bracket, or **build by hand**, or lock the cards you love and let it **fill the rest**.
- **Score every card 0–100 for your commander.** The score moves as the deck changes: the tenth ramp spell is worth less than the first. Every score opens into its parts and plain-language reasons.
- **Rate the deck 0–100** across nine parts — mana base, role coverage, synergy, card quality, curve, interaction, win conditions, consistency, bracket fit — each with fixes you can click to see cards that solve them.
- **Improve an existing deck.** Import a list; get ordered swap proposals with the card going out, the card coming in, why, and what it does to the rating. Accept, reject, or apply all.
- **Commander rules, exactly.** Colour identity, singleton and its exceptions, every partner variant, Backgrounds, Doctor's companions, companions, Vehicles and Spacecraft as commanders, the Rulebreaker commanders, the banned list.
- **Bracket-aware.** Computes the minimum bracket the official rules force (Game Changers, mass land denial, extra turns, two-card combos), shows what "plays like" a higher bracket, and never suggests a card that breaks your target.
- **Themes from the commander's own text.** Tokens, counters, sacrifice, spellslinger, landfall, typal for any creature type and more, with sliders when you disagree.
- **Combos.** What your deck already contains and what is one card away.
- **Your collection.** Import a CSV or list, or add cards one by one by the set code and number printed at the bottom of the card (`TDM 123`) or by name; mark what you own, build from owned cards only.
- **Several collections.** "Physical" and "MTG Arena" are kept apart, and a switcher in the top bar picks the one that "owned" means everywhere: green dots, the owned filter, owned-only builds and Best from collection. Switching never touches a deck. Any collection can be exported as a CSV that imports back unchanged.
- **Build and improve from one collection.** A box beside the deck buttons, "Only my Physical collection" or "Only my MTG Arena collection", keeps Auto-build, Fill the rest, Suggest swaps, Improve, add-one and replace-a-card inside the collection picked in the top bar (basic lands are always allowed). It is remembered.
- **Copy for Arena.** One button copies the deck in the form MTG Arena imports (Decks, Import) and lists any card of the deck Arena does not have, checked against your own Arena install.
- **MTG Arena sync.** If Arena is installed on the computer (macOS or Windows; standalone, Steam or Epic), the app reads Arena's own local files on start and on "Sync Arena": `Player.log` for your decks and draft or sealed pools, and Arena's card database to turn its card numbers into names. Nothing leaves the computer and your Wizards account is never used. See [What the Arena sync can see](#what-the-arena-sync-can-see).
- **Arena formats.** On the MTG Arena collection a deck can be Brawl (100 cards), Standard Brawl (60), or 60-card Standard, Alchemy, Pioneer, Historic or Timeless, each with its own rules and legality. Builds stay inside the copies you own or the wildcards you allow per rarity, and the deck page says how many wildcards a deck still needs. Wildcards are read from Arena or typed in.
- **Meta decks and what to craft.** Opt-in ("Refresh meta" on Discover): fetches the current metagame of a constructed format from MTGTop8, compares each meta deck with your Arena collection and lists what is left to craft. Timeless is not covered by the source.
- **Fix deck.** One button makes a deck legal and complete, brings it inside its bracket, then works through the rating's own fixes one problem at a time. Every change has a one-line reason, and a card you add comes with the deck card it could replace.
- **Packages.** Each deck is planned as packages of at least eight cards: the jobs every deck needs plus the commander's own themes. The Packages tab shows them with the odds of drawing each, "Complete package" fills a short one, and the Packages page lists the best packages your collection holds per colour.
- **Deck network.** A 3D map of how the deck's cards connect (combos, cards that feed each other, typal, the commander), with clusters, a cohesion number, the cards that connect to nothing and a button to swap those.
- **A page for every commander.** Card recommendations by section, the average deck and its charts, combos, similar commanders, packages and your own decks with it. A searchable Commanders list and a page per theme sit beside it.
- **Boxes and built decks.** Add a whole fixed-content product (Commander deck, Secret Lair drop, starter deck) to the Physical collection as a box, and mark the decks you have sleeved as built. A "!" marks every card a deck would have to take out of a box or another built deck.
- **Best from collection.** Ranks the commanders you own by the deck your own cards can build at a bracket, and shows how much better each gets with 5, 10, 15 or 20 purchases, with the buy list, its price, and one click to create the deck or proxy the buys. A switch turns it around: the commanders you do **not** own, ranked by the deck your cards already build around them, with the commander as the one card to get.
- **Directed improve.** Tell an improve run what you want: change at most N cards, aim for another bracket, more win conditions, removal, card draw or ramp, or lean into one theme. Each swap says which goal it serves. "Add one" buttons suggest a single card of a kind with the card to cut for it, and each deck can set its own wanted counts (win conditions default to 4–6). When the engine thinks a change is not an improvement it still offers it, marked with its objection.
- **Proxies.** Put any card, the cards an improve run proposes, or the cards of a deck you do not own on a proxy list, then print true-size playtest sheets (63 × 88 mm, nine per A4 or US Letter page, cut marks, optional back faces and a "not for sale" label) or download the images as a zip.

<table>
<tr>
<td width="50%"><img src="docs/screenshots/14-improve-proposals.png" alt="Swap proposals for an imported deck"><br><sub>Improve: swap proposals with reasons and rating change</sub></td>
<td width="50%"><img src="docs/screenshots/07-card-detail.png" alt="Card detail with score breakdown"><br><sub>Every score explains itself</sub></td>
</tr>
<tr>
<td><img src="docs/screenshots/10-deck-list-view-bracket-panel.png" alt="Bracket panel"><br><sub>Bracket floor, violations and combos</sub></td>
<td><img src="docs/screenshots/02-new-commander-picker.png" alt="Commander picker"><br><sub>Pick from every legal commander</sub></td>
</tr>
</table>

## Download

No Node.js or anything else to install. Get the zip for your computer from the [latest release](https://github.com/Egecan33/mtg-commander-deck-builder/releases/latest):

| Computer | File |
|---|---|
| Mac with Apple Silicon (M1 and later) | `CommanderForge-<version>-macos-arm64.zip` |
| Mac with Intel | `CommanderForge-<version>-macos-x64.zip` |
| Windows 10/11 (x64) | `CommanderForge-<version>-windows-x64.zip` |

Unzip it and double-click `Commander Forge.command` (macOS) or `Commander Forge.bat` (Windows). A terminal window opens and the app opens in your browser.

- **First run** downloads card data (about 3 minutes, then the app opens) and about 66,000 card images in the background (~5 GB, ~40 minutes). Cards show without pictures until theirs arrive.
- **macOS** may say the developer is unidentified: right-click the file, choose **Open**, then **Open** again. Only needed once.
- **Windows SmartScreen** may warn you: click **More info**, then **Run anyway**.
- Your decks, settings, card data and images live in `~/Library/Application Support/Commander Forge` (macOS) or `%LOCALAPPDATA%\Commander Forge` (Windows). To update, download the new zip; your data is kept.

## Run from source

Requires Node 22+ and [pnpm](https://pnpm.io). About 6 GB of free disk space.

```bash
git clone https://github.com/Egecan33/mtg-commander-deck-builder.git
cd mtg-commander-deck-builder
pnpm install
pnpm sync all
pnpm build
pnpm start
```

Open <http://localhost:3210>.

`pnpm sync all` runs seven steps, in this order. Rough numbers from a home connection:

| Step | What it fetches | Size | Time |
|---|---|---|---|
| `cards` | Scryfall oracle cards (one row per card) | 25 MB | seconds |
| `printings` | Scryfall default cards: set code and collector number of every paper printing | 81 MB | under a minute |
| `tags` | Scryfall Tagger function tags | 6 MB | seconds |
| `combos` | Commander Spellbook combo export | 32 MB | ~3 min |
| `features` | computed locally: roles, themes, mana info | — | seconds |
| `images` | two WebP sizes per card face | ~4.7 GB | ~40 min |
| `products` | MTGJSON deck files: the card lists of fixed-content products (Commander decks, Secret Lair drops, starter decks), for adding a whole box to the collection | ~264 MB | a few minutes |

`products` runs last, so a failed MTGJSON download does not stop the other steps.

`pnpm sync meta` is not part of `all`: it fetches constructed metagame lists from MTGTop8 and runs only when you ask for it (or press "Refresh meta" on Discover).

Everything lands in `data/`, which is gitignored. Run any step alone with `pnpm sync <step>`; all steps resume where they stopped.

**When Wizards updates the banned list or Game Changers:** run `pnpm sync cards tags features`. No list is hardcoded.

## How scoring works

A card's score answers one question: *how much does this card belong in this deck right now?*

| Part | Weight | Measures |
|---|---|---|
| Synergy | 35 | Does it feed or pay off what the commander cares about? |
| Co-play data | 15 | How often real decks with this commander run it (optional, see below) |
| Quality | 20 | Format-wide strength and efficiency for its job |
| Role need | 15 | Is the deck short on what this card does? |
| Castability and curve | 10 | Can your mana base cast it, and does it fit the curve? |
| Bracket fit | 5 | Is its power level right for the bracket you chose? |

Cards that cannot go in the deck — wrong colours, banned, over the copy limit, or breaking the bracket — score 0 and say why. Mana maths uses Frank Karsten's published source and land-count tables for 99-card decks.

The design document, with the reasoning behind every number, is in [`docs/superpowers/specs`](docs/superpowers/specs/2026-11-11-commander-deck-builder-design.md). The fact-checked research on rules, brackets and data sources is in [`docs/research`](docs/research).

## Optional: deck statistics from EDHREC

Off by default. When you turn it on (Card data page), selecting a commander fetches that commander's public statistics page from EDHREC, at most a couple of requests, cached for a week. Scores then also reflect what real decks play.

EDHREC has no public API and its terms of use do not permit automated queries. Turning this on is your decision and your responsibility. The app is fully usable without it.

## Development

```bash
pnpm dev          # http://localhost:3210 with reload
pnpm typecheck
pnpm test         # engine, server and ingest tests
pnpm e2e          # Playwright; needs a synced data/ directory
```

The engine in `src/engine` is pure TypeScript with no IO and is where most of the logic and tests live. [`AGENTS.md`](AGENTS.md) describes the layout, the invariants and how to work on it — for coding agents and for people.

Stack: Next.js, React, TypeScript, Tailwind, SQLite (better-sqlite3), Vitest, Playwright.

## Limits, honestly

- Scores are rule- and data-based heuristics, not a simulation. They are a strong second opinion, not a verdict.
- Brackets are about intent. The app reports the minimum bracket the hard rules force and an estimate of how the deck plays; Brackets 1 and 5 are yours to declare.
- Unusual one-of-a-kind mechanics may be read weakly from a commander's text; use the theme sliders.
- In the 60-card constructed formats the rating measures structure (mana, curve, roles), not how strong the deck is in the metagame. There is no sideboard, and Fix deck, Improve and swap suggestions are not available there.
- Desktop layout only. English cards only.

## Data and credits

This project ships no card images and no bulk data; it downloads them to your machine from the sources below. Please respect their terms.

- **[Scryfall](https://scryfall.com)** — card data, images and Tagger tags. Not affiliated with or endorsed by Scryfall.
- **[Commander Spellbook](https://commanderspellbook.com)** — combo data.
- **[MTGJSON](https://mtgjson.com)** — card lists of fixed-content products.
- **[MTGTop8](https://www.mtgtop8.com)** — constructed metagame lists, opt-in.
- **[EDHREC](https://edhrec.com)** — optional per-commander statistics, opt-in.
- **Frank Karsten** — mana base mathematics.

Commander Forge is unofficial Fan Content permitted under the Fan Content Policy. Not approved or endorsed by Wizards. Portions of the materials used are property of Wizards of the Coast. © Wizards of the Coast LLC. Card images in the screenshots are © Wizards of the Coast and their artists.

## License

[MIT](LICENSE) for the source code. Card data, images and third-party statistics are not covered by it.

## What the Arena sync can see

Arena stopped writing the whole collection to `Player.log` in August 2021, and nothing replaced it. Tools that still show a full Arena collection (Untapped.gg, MTGA Tool) read it out of the running game's memory, which needs administrator or debugger rights; 17Lands reads the log only and no longer has the collection. Commander Forge reads files only:

- **Needs** "Detailed Logs (Plugin Support)" switched on in Arena (Options, Account), then a restart of Arena. Without it the log holds no card data and the app says so.
- **Sees** every card in the decks you built yourself and in your draft and sealed pools. Arena's ready-made decks (starter decks, event loaners, championship lists) are in the same list and are left out, because the log does not say which of them you own the cards for. Arena starts a new log each time it starts, so every sync adds to the earlier ones and never removes a card.
- **Does not see** cards you own that sit in no deck and no limited pool, and it trusts deck lists (a deck can hold cards you do not own). Quantities are the most copies seen in one deck or pool.
- **Leaves out** Arena-only cards (Alchemy and other digital-only designs); rebalanced "A-" versions count as the card they change.
- To fill the gaps, switch to the MTG Arena collection and add cards by hand or paste a full export from a tracker; the import reads any CSV with name and quantity columns. A list of Arena card ids and counts (`POST /api/arena` with `{"cards": [{"grpId": 60235, "qty": 1}]}`) replaces the collection with exactly that list, which is how a memory reader you run yourself can hand over the whole collection.

### Reading the whole Arena collection

The "Read my whole Arena collection" button on the Collection page (MTG Arena selected) reads every owned card out of the running game and replaces the MTG Arena collection with it. It uses [mtga-reader](https://github.com/mtgatool/mtga-reader) (GPL-3.0), which is not part of Commander Forge; set it up once:

```bash
mkdir -p "$HOME/Library/Application Support/Commander Forge Arena Reader" && cd "$HOME/Library/Application Support/Commander Forge Arena Reader" && npm install mtga-reader
```

(On Windows the folder is `%LOCALAPPDATA%\Commander Forge Arena Reader`.) Only card numbers and counts are read, never the account. Looking into another program needs extra rights: macOS asks for an administrator password each time, in its own window. A copy of Node named `node-arena` in that folder is used instead when present, with no password; on macOS it has to be signed with the `com.apple.security.cs.debugger` entitlement, which is your decision to make. Reading game memory is something Wizards' terms do not clearly allow; other trackers do it, and it is off unless you press the button.

`COMMANDER_FORGE_ARENA_LOG_DIR` and `COMMANDER_FORGE_ARENA_RAW_DIR` point the sync at a log folder and at Arena's `Downloads/Raw` folder when they are somewhere unusual.
