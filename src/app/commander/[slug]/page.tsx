'use client';

import { useParams } from 'next/navigation';
import { Suspense } from 'react';
import { safeDecode } from '@/app/lib/links';
import { CommanderPage } from './CommanderPage';
import { commanderOnly } from '../../components/NotInFormat';

export default commanderOnly(Page, 'Commander pages');

function Page() {
  const { slug } = useParams<{ slug: string }>();
  return (
    <Suspense fallback={null}>
      <CommanderPage slug={safeDecode(slug)} />
    </Suspense>
  );
}
