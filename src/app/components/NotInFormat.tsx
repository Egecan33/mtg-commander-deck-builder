'use client';

import Link from 'next/link';
import type { ComponentType } from 'react';
import { formatLabel, isConstructedFormat } from '../lib/formats';
import { useBuildFormat } from './Shell';

/** What a commander-only page shows while a 60-card constructed format is chosen. */
export function NotInFormat({ what, format }: { what: string; format: string }) {
  return (
    <div className="mx-auto max-w-[44rem] px-6 py-16" data-testid="not-in-format">
      <h1 className="text-[2rem] leading-none">{what}: not in {format}</h1>
      <p className="mt-3 text-ash">
        {format} is a 60-card format without a commander, so there is nothing to show here. Pick Brawl or Standard Brawl in the format menu
        at the top to use this page, or stay in {format} and build from colours.
      </p>
      <div className="mt-5 flex gap-2">
        <Link href="/new" className="btn btn-primary">New {format} deck</Link>
        <Link href="/discover" className="btn">Best from collection</Link>
      </div>
    </div>
  );
}

/** Wraps a page that only makes sense with commanders: under a constructed format it shows `NotInFormat` instead. */
export function commanderOnly<P extends object>(Page: ComponentType<P>, what: string): ComponentType<P> {
  return function CommanderOnly(props: P) {
    const format = useBuildFormat();
    return isConstructedFormat(format) ? <NotInFormat what={what} format={formatLabel(format)} /> : <Page {...props} />;
  };
}
