Commander Forge builds, scores, rates and improves Magic: The Gathering Commander decks on your own computer. These downloads include their own Node.js, so there is nothing else to install.

**New in 2.4**
- Arena formats: on the MTG Arena collection a deck can be Brawl (100 cards), Standard Brawl (60), or 60-card Standard, Alchemy, Pioneer, Historic or Timeless. Builds stay inside the copies you own or the wildcards you allow per rarity, and the deck page says how many wildcards a deck needs.
- Meta decks and what to craft: "Refresh meta" on Discover fetches a constructed format's current metagame from MTGTop8 (opt-in, no Timeless), compares each meta deck with your Arena collection and lists what is left to craft.
- Fix deck: one button makes a deck legal and complete, brings it inside its bracket, then works through the rating's fixes one at a time, each with a reason. A card you add comes with the deck card it could replace.
- Packages: each deck is planned as packages of at least eight cards, with the odds of drawing each, "Complete package", and a Packages page of the best packages in your collection.
- Deck network: a 3D map of how the deck's cards connect, with clusters, a cohesion number and the cards that connect to nothing.
- A page for every commander: card recommendations, the average deck, combos, similar commanders and your decks; a searchable Commanders list and theme pages.
- Boxes and built decks: add a whole Commander deck, Secret Lair drop or starter deck to the Physical collection, mark decks as built, and see a "!" on cards a deck would take from a box or another built deck.
- One fuzzy search in every search box; colour-source warnings recalculated; Discover no longer holds up other requests.
- After updating, refresh card data once on the Card data page: the new formats need legality data this version fetches.

**New in 2.3**
- "Only my Physical collection" / "Only my MTG Arena collection": a box beside the deck buttons keeps Auto-build, Fill the rest, Reroll, Suggest swaps, Improve, add-one and replace-a-card inside the collection picked in the top bar. Basic lands are always allowed, and the choice is remembered.
- "Copy for Arena": copies the deck in the form MTG Arena imports (Decks, Import) and lists any card of the deck that Arena does not have, checked against your own Arena install.

**New in 2.2**
- "Read my whole Arena collection": a button on the Collection page (with MTG Arena selected) reads every card you own straight from the running game and replaces the MTG Arena collection with it, so cards that sit in no deck are no longer missed. It needs the optional [mtga-reader](https://github.com/mtgatool/mtga-reader) set up once (the README has the one command) and Arena open on its home screen. Only card numbers and counts are read, never your account. macOS asks for your password in its own window, unless you choose to set up the password-free way described in the README.

**New in 2.1**
- Best from collection can now rank the commanders you do not own: which ones your cards already build the best deck around, with the commander as the one card to get, and the usual 5, 10, 15 and 20-card tiers after that.
- A full Arena card list (`[{grpId, qty}]`, as trackers and memory readers give it) can be posted to `/api/arena` to replace the MTG Arena collection with the whole collection instead of what the log shows.
- MTG Arena sync fix: Arena's ready-made decks (starter decks, event loaners, championship lists) are no longer counted as cards you own. If you synced with 2.0, clear the MTG Arena collection once and sync again.

**New in 2.0**
- Several collections. "Physical" and "MTG Arena" are kept apart, and a switcher in the top bar picks the one that "owned" means everywhere: green dots, the owned filter, owned-only builds and Best from collection. Your existing collection becomes "Physical" with every quantity kept; decks are not touched.
- MTG Arena sync. If Arena is installed (macOS or Windows; standalone, Steam or Epic), the app reads Arena's own local files on start and on "Sync Arena". Nothing leaves your computer and your Wizards account is never used. It needs "Detailed Logs (Plugin Support)" switched on in Arena (Options, Account) and finds the cards in your decks and your draft and sealed pools, not cards that sit in no deck. The README says exactly what it can and cannot see.
- Export any collection as a CSV that imports back unchanged.
- Suggest swaps for one chosen deck card.

**Downloads**
- macOS Apple Silicon (M1 and later): `CommanderForge-<version>-macos-arm64.zip`
- macOS Intel: `CommanderForge-<version>-macos-x64.zip`
- Windows 10/11 (x64): `CommanderForge-<version>-windows-x64.zip`

**First run**
1. Unzip and double-click `Commander Forge.command` (macOS) or `Commander Forge.bat` (Windows).
2. The first start downloads card data (about 3 minutes, then the app opens in your browser) and card images in the background (about 5 GB, roughly 40 minutes).
3. macOS may say the developer is unidentified: right-click the file, choose Open, then Open again. Windows SmartScreen: More info, then Run anyway.

Your data is kept in `~/Library/Application Support/Commander Forge` (macOS) or `%LOCALAPPDATA%\Commander Forge` (Windows). To update, download the new zip; your data stays. See `READ ME FIRST.txt` in the zip.
