import { pathToFileURL } from 'node:url';
import { invalidateCardDb } from '@/server/carddb';
import { openDb, type Db } from '@/server/db';
import { syncCards, type Log } from './cards';
import { syncCombos } from './combos';
import { syncImages } from './images';
import { META_FORMATS, syncMeta } from './meta';
import { syncPrintings } from './printings';
import { syncProducts } from './products';
import { syncTags } from './tags';

// products runs last: its 264 MB MTGJSON download failing must not stop the steps the app needs most.
export const STEPS = ['cards', 'printings', 'tags', 'combos', 'features', 'images', 'products'] as const;
/**
 * Steps that only run when named: `meta` (the constructed formats' metagame from MTGTop8) is opt-in
 * and never part of `all`. With `--match <format>` it fetches one format (standard, pioneer, historic, alchemy).
 */
export const OPTIONAL_STEPS = ['meta'] as const;
export type Step = (typeof STEPS)[number] | (typeof OPTIONAL_STEPS)[number];

interface Flags { limit?: number; match?: string; keepRaw: boolean }

async function runFeatures(db: Db, log: Log): Promise<void> {
  // src/ingest/features.ts arrives with the features engine (plan Task 4) and exports
  // `syncFeatures(db, log)`. Until it exists the step reports that and moves on.
  let mod: { syncFeatures?: (db: Db, log: Log) => Promise<void> | void };
  try {
    mod = await import('./features');
  } catch (err) {
    const code = (err as { code?: string }).code;
    if (code !== 'ERR_MODULE_NOT_FOUND' && code !== 'MODULE_NOT_FOUND') throw err;
    log('features skipped: src/ingest/features.ts is not implemented yet');
    return;
  }
  if (typeof mod.syncFeatures !== 'function') throw new Error('src/ingest/features.ts must export syncFeatures(db, log)');
  await mod.syncFeatures(db, log);
}

export async function runStep(step: Step, db: Db, log: Log, flags: Flags = { keepRaw: false }): Promise<void> {
  switch (step) {
    case 'cards': await syncCards(db, log); break;
    case 'printings': await syncPrintings(db, log); break;
    case 'products': await syncProducts(db, log); break;
    case 'tags': await syncTags(db, log); break;
    case 'combos': await syncCombos(db, log, { keepRaw: flags.keepRaw }); break;
    case 'features': await runFeatures(db, log); break;
    case 'images': await syncImages(db, log, { limit: flags.limit, match: flags.match }); break;
    case 'meta': {
      const one = META_FORMATS.find((f) => f === flags.match);
      if (flags.match && !one) throw new Error(`--match for meta must be one of ${META_FORMATS.join(', ')}`);
      await syncMeta(db, log, one ? { formats: [one] } : {});
      return; // card data did not change
    }
  }
  invalidateCardDb();
}

export function parseArgs(argv: string[]): { steps: Step[]; flags: Flags } {
  const flags: Flags = { keepRaw: false };
  const steps: Step[] = [];
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--limit') {
      const n = Number(argv[++i]);
      if (!Number.isInteger(n) || n < 0) throw new Error('--limit needs a non-negative integer');
      flags.limit = n;
    } else if (arg === '--match') {
      const text = argv[++i];
      if (!text) throw new Error('--match needs text');
      flags.match = text;
    } else if (arg === '--keep-raw') {
      flags.keepRaw = true;
    } else if (arg === 'all') {
      steps.push(...STEPS);
    } else if ((STEPS as readonly string[]).includes(arg) || (OPTIONAL_STEPS as readonly string[]).includes(arg)) {
      steps.push(arg as Step);
    } else {
      throw new Error(`unknown argument "${arg}". Usage: pnpm sync [${[...STEPS, ...OPTIONAL_STEPS].join('|')}|all]... [--limit N] [--match TEXT] [--keep-raw]`);
    }
  }
  if (steps.length === 0) steps.push(...STEPS);
  // Run in dependency order whatever order was typed, each step once.
  return { steps: [...STEPS, ...OPTIONAL_STEPS].filter((s) => steps.includes(s)), flags };
}

export const USAGE = `Usage: sync [${[...STEPS, ...OPTIONAL_STEPS].join('|')}|all]... [--limit N] [--match TEXT] [--keep-raw]`;

async function main(): Promise<void> {
  const args = process.argv.slice(2);
  if (args.includes('--help') || args.includes('-h')) {
    console.log(USAGE);
    return;
  }
  const { steps, flags } = parseArgs(args);
  const db = openDb();
  const log: Log = (line) => console.log(line);
  try {
    for (const step of steps) {
      const started = Date.now();
      await runStep(step, db, log, flags);
      log(`${step} took ${((Date.now() - started) / 1000).toFixed(1)} s`);
    }
  } finally {
    db.close();
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((err) => {
    console.error(err instanceof Error ? err.message : err);
    process.exit(1);
  });
}
