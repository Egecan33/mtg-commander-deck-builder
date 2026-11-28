import { handle, json, readBody } from '@/server/http';
import { metaReport, startMetaRefresh } from '@/server/meta';

export const dynamic = 'force-dynamic';

export const GET = (req: Request) =>
  handle(async () => json(metaReport(new URL(req.url).searchParams.get('arenaFormat'))));

export const POST = (req: Request) =>
  handle(async () => {
    const body = await readBody(req);
    return json(startMetaRefresh(body.arenaFormat));
  });
