import { and, eq, inArray } from 'drizzle-orm';
import { type NextRequest, NextResponse } from 'next/server';
import { getDb } from '@/lib/db/client';
import { novels, subscriptions } from '@/lib/db/schema';
import { logger } from '@/lib/logger';
import { rateLimit } from '@/lib/rate-limit';
import { resolveAdultContext } from '@/modules/catalog/application/adult-context';
import { isAdultSite } from '@/modules/catalog/application/adult-filter';
import { registerNovel } from '@/modules/catalog/application/register-novel';
import { resolveActiveProfileContext } from '@/modules/identity/application/profiles';
import { subscribeToNovel } from '@/modules/library/application/subscribe';
import { registerNovelInputSchema } from '@/modules/source/api/schemas';
import { listEnabledSites } from '@/modules/source/infra/registry';
import type { SourceSite } from '@/modules/source/domain/source-adapter';

async function canPrepareRankedSource(site: SourceSite) {
  if (!isAdultSite(site)) return true;
  const profile = await resolveActiveProfileContext();
  return (await resolveAdultContext(profile?.userId ?? null))?.adultContentEnabled === true;
}

export async function GET(request: Request) {
  const params = new URL(request.url).searchParams;
  const sourceSite = listEnabledSites().find((site) => site === params.get('site'));
  const sources = params.getAll('source');
  if (
    !sourceSite ||
    sources.length > 100 ||
    !sources.length ||
    sources.some((id) => !id || id.length > 100)
  ) {
    return NextResponse.json({ error: 'Invalid novels' }, { status: 400 });
  }
  if (!(await canPrepareRankedSource(sourceSite))) return NextResponse.json({});
  const registered = await getDb()
    .select({ id: novels.id, sourceId: novels.sourceId, subscribed: subscriptions.isActive })
    .from(novels)
    .leftJoin(subscriptions, eq(subscriptions.novelId, novels.id))
    .where(and(eq(novels.sourceSite, sourceSite), inArray(novels.sourceId, sources)));
  return NextResponse.json(
    Object.fromEntries(
      registered.map(({ id, sourceId, subscribed }) => [
        sourceId,
        { novelId: id, subscribed: subscribed === true },
      ])
    )
  );
}

export async function POST(request: NextRequest) {
  const limited = await rateLimit(
    request,
    { limit: 8, windowSeconds: 60 },
    'add-ranked-novel-to-library'
  );
  if (limited) return limited;
  const parsed = registerNovelInputSchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return NextResponse.json({ error: 'Invalid novel source' }, { status: 400 });
  const { id, site } = parsed.data;
  if (!(await canPrepareRankedSource(site)))
    return NextResponse.json({ error: 'Source unavailable' }, { status: 403 });

  try {
    const [registered] = await getDb()
      .select({ id: novels.id })
      .from(novels)
      .where(and(eq(novels.sourceSite, site), eq(novels.sourceId, id)))
      .limit(1);
    const novelId =
      registered?.id ?? (await registerNovel(id, site, { translateMetadata: false })).novel.id;
    await subscribeToNovel(novelId);
    return NextResponse.json({ novelId });
  } catch (error) {
    logger.warn('Could not add ranked novel to library', {
      error: error instanceof Error ? error.message : 'Unknown error',
    });
    return NextResponse.json({ error: 'Could not add novel to library' }, { status: 502 });
  }
}
