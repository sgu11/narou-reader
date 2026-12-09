import { and, eq, inArray } from 'drizzle-orm';
import { getDb } from '@/lib/db/client';
import { novels } from '@/lib/db/schema';
import { getAdapter, listEnabledSites } from '@/modules/source/infra/registry';
import {
  SourceHttpError,
  type NovelMetadata,
  type RankingPeriod,
  type SourceSite,
} from '@/modules/source/domain/source-adapter';
import { filterAdultContent, type AdultFilterContext } from './adult-filter';
import { loadLatestSnapshots, recordRankingSnapshots } from './ranking-snapshots';

const SECTION_TIMEOUT_MS = 8000;

export type SectionStatus = 'ok' | 'timeout' | 'error';

export interface RankingSectionItem {
  rank: number;
  site: SourceSite;
  sourceId: string;
  title: string;
  authorName: string;
  totalEpisodes: number | null;
  isCompleted: boolean | null;
  sourceUrl: string;
  novelId: string | null;
  summaryJa: string | null;
  summaryKo: string | null;
  previousRank: number | null;
  /** Positive means a rise in rank. Null means no previous rank or no movement. */
  rankDelta: number | null;
}

/**
 * Cached timestamps and latency describe the original upstream fetch. A null cacheHit means
 * caching was bypassed.
 */
export interface RankingSectionMeta {
  lastFetchedAt: string | null;
  latencyMs: number | null;
  cacheHit: boolean | null;
  upstreamStatus: number | null;
}

export interface RankingSection {
  site: SourceSite;
  status: SectionStatus;
  errorMessage: string | null;
  items: RankingSectionItem[];
  meta: RankingSectionMeta;
}

export type RankingScope = 'sfw' | 'all' | SourceSite;

export interface RankingSectionOptions {
  scope: RankingScope;
  period: RankingPeriod;
  limit: number;
  ctx: AdultFilterContext | null;
}

function withTimeout<T>(p: Promise<T>, ms: number): Promise<T> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(
      () => reject(Object.assign(new Error('timeout'), { name: 'TimeoutError' })),
      ms
    );
    p.then(
      (v) => {
        clearTimeout(timer);
        resolve(v);
      },
      (e) => {
        clearTimeout(timer);
        reject(e);
      }
    );
  });
}

function resolveSitesForScope(scope: RankingScope, ctx: AdultFilterContext | null): SourceSite[] {
  const enabled = listEnabledSites();
  if (scope === 'sfw') {
    return enabled.filter((s) => !getAdapter(s).isAdult);
  }
  if (scope === 'all') {
    if (!ctx?.adultContentEnabled) {
      return enabled.filter((s) => !getAdapter(s).isAdult);
    }
    return enabled;
  }
  if (!enabled.includes(scope)) return [];
  const adapter = getAdapter(scope);
  if (adapter.isAdult && !ctx?.adultContentEnabled) return [];
  return [scope];
}

async function loadExistingNovels(
  picks: Array<{ site: SourceSite; sourceId: string }>
): Promise<Map<string, { id: string; summaryJa: string | null; summaryKo: string | null }>> {
  if (picks.length === 0) return new Map();
  const db = getDb();
  const bySite = new Map<SourceSite, string[]>();
  for (const p of picks) {
    const arr = bySite.get(p.site) ?? [];
    arr.push(p.sourceId);
    bySite.set(p.site, arr);
  }
  const out = new Map<string, { id: string; summaryJa: string | null; summaryKo: string | null }>();
  for (const [site, ids] of bySite) {
    const rows = await db
      .select({
        id: novels.id,
        sourceSite: novels.sourceSite,
        sourceId: novels.sourceId,
        summaryJa: novels.summaryJa,
        summaryKo: novels.summaryKo,
      })
      .from(novels)
      .where(and(eq(novels.sourceSite, site), inArray(novels.sourceId, ids)));
    for (const row of rows) {
      out.set(`${row.sourceSite}::${row.sourceId}`, row);
    }
  }
  return out;
}

function toSectionItems(
  site: SourceSite,
  items: NovelMetadata[],
  existingNovels: Awaited<ReturnType<typeof loadExistingNovels>>,
  previousRankBySourceId: Map<string, number>
): RankingSectionItem[] {
  const adapter = getAdapter(site);
  return items.map((meta, index) => {
    const rank = index + 1;
    const novel = existingNovels.get(`${site}::${meta.id}`);
    const previousRank = previousRankBySourceId.get(meta.id) ?? null;
    const rankDelta =
      previousRank == null ? null : previousRank === rank ? null : previousRank - rank;
    return {
      rank,
      site,
      sourceId: meta.id,
      title: meta.title,
      authorName: meta.authorName,
      totalEpisodes: meta.totalEpisodes,
      isCompleted: meta.isCompleted,
      sourceUrl: adapter.buildNovelUrl(meta.id),
      novelId: novel?.id ?? null,
      summaryJa: novel?.summaryJa?.trim() || meta.summary.trim() || null,
      summaryKo: novel?.summaryKo?.trim() || null,
      previousRank,
      rankDelta,
    };
  });
}

export async function getRankingSections(opts: RankingSectionOptions): Promise<RankingSection[]> {
  const sites = resolveSitesForScope(opts.scope, opts.ctx);
  if (sites.length === 0) return [];

  const settled = await Promise.allSettled(
    sites.map(async (site) => {
      const adapter = getAdapter(site);
      if (!adapter.supportedPeriods.includes(opts.period)) {
        throw Object.assign(
          new Error(`${site} does not support the ${opts.period} ranking period`),
          { name: 'UnsupportedRankingPeriodError' }
        );
      }
      const start = Date.now();
      const items = await withTimeout(
        adapter.fetchRanking(opts.period, opts.limit),
        SECTION_TIMEOUT_MS
      );
      const latencyMs = Date.now() - start;
      return { site, items, latencyMs, fetchedAt: new Date(start).toISOString() };
    })
  );

  const all: Array<{ site: SourceSite; sourceId: string }> = [];
  for (const r of settled) {
    if (r.status === 'fulfilled') {
      for (const m of r.value.items) {
        all.push({ site: r.value.site, sourceId: m.id });
      }
    }
  }
  const [existingNovels, previousRankBySection] = await Promise.all([
    loadExistingNovels(all),
    loadPreviousRanks(settled, opts.period),
  ]);

  void persistSnapshots(settled, opts.period);

  return sites.map((site, i) => {
    const r = settled[i];
    const cacheHitBase: RankingSectionMeta = {
      lastFetchedAt: null,
      latencyMs: null,
      cacheHit: null,
      upstreamStatus: null,
    };
    if (r.status === 'fulfilled') {
      const filtered = filterAdultContent(
        r.value.items.map((m) => ({ ...m, sourceSite: site })),
        opts.ctx
      );
      return {
        site,
        status: 'ok',
        errorMessage: null,
        items: toSectionItems(
          site,
          filtered,
          existingNovels,
          previousRankBySection.get(site) ?? new Map()
        ),
        meta: {
          ...cacheHitBase,
          lastFetchedAt: r.value.fetchedAt,
          latencyMs: r.value.latencyMs,
        },
      };
    }
    const err = r.reason as Error | undefined;
    const isTimeout = err?.name === 'TimeoutError';
    return {
      site,
      status: isTimeout ? 'timeout' : 'error',
      errorMessage: isTimeout ? 'timeout' : (err?.message ?? 'unknown error'),
      items: [],
      meta: {
        ...cacheHitBase,
        upstreamStatus: err instanceof SourceHttpError ? (err.statusCode ?? null) : null,
      },
    };
  });
}

async function loadPreviousRanks(
  settled: PromiseSettledResult<{
    site: SourceSite;
    items: NovelMetadata[];
    latencyMs: number;
    fetchedAt: string;
  }>[],
  period: RankingPeriod
): Promise<Map<SourceSite, Map<string, number>>> {
  const out = new Map<SourceSite, Map<string, number>>();
  const cutoff = new Date();
  await Promise.all(
    settled
      .filter(
        (
          r
        ): r is PromiseFulfilledResult<{
          site: SourceSite;
          items: NovelMetadata[];
          latencyMs: number;
          fetchedAt: string;
        }> => r.status === 'fulfilled'
      )
      .map(async (r) => {
        const sourceIds = r.value.items.map((m) => m.id);
        const lookup = await loadLatestSnapshots(r.value.site, period, sourceIds, cutoff);
        out.set(r.value.site, lookup);
      })
  );
  return out;
}

async function persistSnapshots(
  settled: PromiseSettledResult<{
    site: SourceSite;
    items: NovelMetadata[];
    latencyMs: number;
    fetchedAt: string;
  }>[],
  period: RankingPeriod
): Promise<void> {
  const byFetchedAt = new Map<string, { site: SourceSite; sourceId: string; rank: number }[]>();
  for (const r of settled) {
    if (r.status !== 'fulfilled') continue;
    const bucket = byFetchedAt.get(r.value.fetchedAt) ?? [];
    r.value.items.forEach((m, index) => {
      bucket.push({
        site: r.value.site,
        sourceId: m.id,
        rank: index + 1,
      });
    });
    byFetchedAt.set(r.value.fetchedAt, bucket);
  }
  for (const [fetchedAt, entries] of byFetchedAt) {
    await recordRankingSnapshots(
      entries.map((e) => ({ sourceSite: e.site, period, sourceId: e.sourceId, rank: e.rank })),
      new Date(fetchedAt)
    );
  }
}
