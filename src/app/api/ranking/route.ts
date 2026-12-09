import { NextRequest, NextResponse } from 'next/server';
import { getRanking } from '@/modules/catalog/application/get-ranking';
import type { RankingScope } from '@/modules/catalog/application/get-ranking-sections';
import { getCachedRankingSections } from '@/modules/catalog/application/get-cached-ranking-sections';
import { resolveActiveProfileContext } from '@/modules/identity/application/profiles';
import { resolveAdultContext } from '@/modules/catalog/application/adult-context';
import { SourceHttpError, type RankingPeriod } from '@/modules/source/domain/source-adapter';
import { rateLimit } from '@/lib/rate-limit';
import { getCachedRanking } from '@/lib/ranking-cache';
import { lookupCachedTranslations } from '@/lib/translate-cache';
import { lookupCachedSynopses } from '@/modules/catalog/application/novel-synopsis-cache';
import { logger } from '@/lib/logger';
import { getAdapter } from '@/modules/source/infra/registry';
import { RANKING_BROWSE_LIMIT, RANKING_PAGE_SIZE } from '@/modules/source/domain/ranking-limits';

const SYOSETU_PERIODS = new Set<RankingPeriod>(['daily', 'weekly', 'monthly', 'quarterly']);

const ALL_PERIODS = new Set<RankingPeriod>([
  'daily',
  'weekly',
  'monthly',
  'quarterly',
  'yearly',
  'entire',
  'hot',
]);

const VALID_SCOPES = new Set<RankingScope>([
  'sfw',
  'all',
  'syosetu',
  'nocturne',
  'kakuyomu',
  'alphapolis',
  'tales',
]);

const RATE_LIMIT_CONFIG = { limit: 20, windowSeconds: 60 };

async function getSavedRankingTitles(items: { title: string }[]) {
  try {
    const saved = await lookupCachedTranslations(
      items.map(({ title }) => title),
      { cleanTitlesOnly: true }
    );
    return Object.fromEntries(saved);
  } catch (err) {
    logger.warn('Failed to load saved ranking titles', {
      err: err instanceof Error ? err.message : String(err),
    });
    return {};
  }
}

export async function GET(req: NextRequest) {
  const limited = await rateLimit(req, RATE_LIMIT_CONFIG, 'ranking');
  if (limited) return limited;
  try {
    const { searchParams } = req.nextUrl;
    const period = (searchParams.get('period') ?? 'daily') as RankingPeriod;
    const scopeParam = (searchParams.get('scope') ?? 'syosetu') as RankingScope;
    const rawLimit = searchParams.get('limit');
    const requestedLimit = rawLimit == null ? RANKING_PAGE_SIZE : Number(rawLimit);

    if (!ALL_PERIODS.has(period)) {
      return NextResponse.json(
        { error: `Invalid period. Use one of: ${Array.from(ALL_PERIODS).join(', ')}` },
        { status: 400 }
      );
    }
    if (!VALID_SCOPES.has(scopeParam)) {
      return NextResponse.json(
        { error: `Invalid scope. Use one of: ${Array.from(VALID_SCOPES).join(', ')}` },
        { status: 400 }
      );
    }
    if (!Number.isInteger(requestedLimit) || requestedLimit < 1) {
      return NextResponse.json({ error: 'limit must be a positive integer' }, { status: 400 });
    }

    if (
      scopeParam !== 'sfw' &&
      scopeParam !== 'all' &&
      !getAdapter(scopeParam).supportedPeriods.includes(period)
    ) {
      return NextResponse.json(
        { error: `${scopeParam} does not support the ${period} ranking period` },
        { status: 400 }
      );
    }

    const wantSections = searchParams.get('format') === 'sections';
    const limit = Math.min(requestedLimit, wantSections ? RANKING_BROWSE_LIMIT : 50);
    if (scopeParam === 'syosetu' && SYOSETU_PERIODS.has(period) && !wantSections) {
      const items = await getCachedRanking(`legacy:syosetu:${period}:${limit}`, () =>
        getRanking(period, limit)
      );
      return NextResponse.json(
        { items, period, titleTranslations: await getSavedRankingTitles(items) },
        {
          headers: {
            'Cache-Control': 'public, s-maxage=300, stale-while-revalidate=1800',
          },
        }
      );
    }

    const profile = await resolveActiveProfileContext();
    const ctx = await resolveAdultContext(profile?.userId ?? null);

    const sections = await getCachedRankingSections({ scope: scopeParam, period, limit, ctx });
    const items = sections.flatMap((section) => section.items);
    const [titleTranslations, synopsisTranslations] = await Promise.all([
      getSavedRankingTitles(items),
      lookupCachedSynopses(
        items.flatMap(({ summaryJa, summaryKo }) => (summaryJa && !summaryKo ? [summaryJa] : []))
      ).catch(() => new Map<string, string>()),
    ]);

    return NextResponse.json(
      {
        sections: sections.map((section) => ({
          ...section,
          items: section.items.map((item) => ({
            ...item,
            summaryKo: item.summaryKo ?? synopsisTranslations.get(item.summaryJa ?? '') ?? null,
          })),
        })),
        period,
        scope: scopeParam,
        titleTranslations,
      },
      {
        headers: {
          'Cache-Control': 'private, no-cache',
          Vary: 'Cookie',
        },
      }
    );
  } catch (err) {
    logger.error('Failed to fetch ranking', {
      err: err instanceof Error ? err.message : String(err),
      route: 'GET /api/ranking',
    });
    if (err instanceof SourceHttpError && err.statusCode === 503) {
      return NextResponse.json(
        { error: 'Ranking source temporarily unavailable', upstreamStatus: 503 },
        { status: 503 }
      );
    }
    return NextResponse.json({ error: 'Failed to fetch ranking' }, { status: 500 });
  }
}
