import { type NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';
import { rateLimit } from '@/lib/rate-limit';
import { logger } from '@/lib/logger';
import { resolveAdultContext } from '@/modules/catalog/application/adult-context';
import { getCachedRankingSections } from '@/modules/catalog/application/get-cached-ranking-sections';
import { translateRankingSynopses } from '@/modules/catalog/application/translate-ranking-synopses';
import { resolveActiveProfileContext } from '@/modules/identity/application/profiles';
import { V2_RANKING_BROWSE_LIMIT } from '@/modules/source/domain/ranking-limits';

const sites = ['syosetu', 'kakuyomu', 'alphapolis', 'tales', 'nocturne'] as const;
const inputSchema = z.object({
  scope: z.enum(['all', ...sites]),
  site: z.enum(sites),
  period: z.enum(['daily', 'weekly', 'monthly', 'quarterly', 'yearly', 'entire', 'hot']),
  sourceIds: z.array(z.string().min(1).max(160)).min(1).max(5),
});

export async function POST(request: NextRequest) {
  const limited = await rateLimit(request, { limit: 60, windowSeconds: 60 }, 'ranking-synopses');
  if (limited) return limited;
  const parsed = inputSchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success || (parsed.data.scope !== 'all' && parsed.data.scope !== parsed.data.site)) {
    return NextResponse.json({ error: 'Invalid ranking selection' }, { status: 400 });
  }
  const { scope, site, period, sourceIds } = parsed.data;

  try {
    const profile = await resolveActiveProfileContext();
    const ctx = await resolveAdultContext(profile?.userId ?? null);
    const sections = await getCachedRankingSections({
      scope,
      period,
      limit: V2_RANKING_BROWSE_LIMIT,
      ctx,
    });
    const section = sections.find(
      (candidate) => candidate.site === site && candidate.status === 'ok'
    );
    const requestedIds = new Set(sourceIds);
    const items = section?.items.filter(({ sourceId }) => requestedIds.has(sourceId)) ?? [];
    return NextResponse.json({ translations: await translateRankingSynopses(items) });
  } catch (error) {
    logger.warn('Could not load ranking synopses', {
      error: error instanceof Error ? error.name : 'Unknown error',
    });
    return NextResponse.json({ error: 'Synopsis translation unavailable' }, { status: 502 });
  }
}
