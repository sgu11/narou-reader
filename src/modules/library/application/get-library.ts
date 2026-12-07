import { and, asc, desc, eq, exists, gt, inArray, isNotNull, isNull, or, sql } from 'drizzle-orm';
import { getDb, type Database } from '@/lib/db/client';
import { subscriptions, novels, readingProgress, episodes, translations } from '@/lib/db/schema';
import { lookupCachedTranslations } from '@/lib/translate-cache';
import {
  createEmptyNovelStatusOverview,
  getNovelStatusOverviews,
} from '@/modules/catalog/application/get-novel-status-overviews';
import { resolveUserId } from '@/modules/identity/application/resolve-user-context';
import type { Locale } from '@/lib/i18n/dictionaries';
import type { LibraryFilter, LibrarySort } from '../api/shelf-query';
import type { LibraryItem } from '../api/schemas';

export const DEFAULT_LIBRARY_PAGE_SIZE = 48;
export const MAX_LIBRARY_PAGE_SIZE = 100;

export type { LibraryFilter } from '../api/shelf-query';

export const LIBRARY_FILTERS = [
  'all',
  'reading',
  'new',
  'completed',
  'pending',
] as const satisfies readonly LibraryFilter[];

export function isLibraryFilter(value: string | null | undefined): value is LibraryFilter {
  return typeof value === 'string' && (LIBRARY_FILTERS as readonly string[]).includes(value);
}

interface GetLibraryOptions {
  limit?: number;
  offset?: number;
  filter?: LibraryFilter;
  includeFilterCounts?: boolean;
  query?: string;
  sort?: LibrarySort;
  locale?: Locale;
}

interface LibraryFilterCounts {
  all: number;
  reading: number;
  new: number;
  completed: number;
  pending: number;
}

export interface LibraryPage {
  items: LibraryItem[];
  totalCount: number;
  nextOffset: number | null;
  filterCounts?: LibraryFilterCounts;
}

function normalizePageSize(limit: number | undefined): number {
  if (limit == null) return DEFAULT_LIBRARY_PAGE_SIZE;
  if (!Number.isInteger(limit) || limit < 1) return DEFAULT_LIBRARY_PAGE_SIZE;
  return Math.min(limit, MAX_LIBRARY_PAGE_SIZE);
}

function normalizeOffset(offset: number | undefined): number {
  if (offset == null || !Number.isInteger(offset) || offset < 0) return 0;
  return offset;
}

function libraryFilterCondition(db: Database, filter: LibraryFilter) {
  switch (filter) {
    case 'reading':
      return isNotNull(readingProgress.currentEpisodeId);
    case 'new':
      return and(
        isNotNull(novels.totalEpisodes),
        or(
          isNull(subscriptions.lastCheckedEpisodeCount),
          gt(novels.totalEpisodes, subscriptions.lastCheckedEpisodeCount)
        )
      );
    case 'completed':
      return eq(novels.isCompleted, true);
    case 'pending':
      return exists(
        db
          .select({ one: sql<number>`1` })
          .from(episodes)
          .innerJoin(
            translations,
            and(
              eq(translations.episodeId, episodes.id),
              eq(translations.targetLanguage, 'ko'),
              inArray(translations.status, ['queued', 'processing'])
            )
          )
          .where(eq(episodes.novelId, novels.id))
      );
    default:
      return undefined;
  }
}

export async function getLibrary(options: GetLibraryOptions = {}): Promise<LibraryPage> {
  const userId = await resolveUserId();
  const db = getDb();
  const limit = normalizePageSize(options.limit);
  const offset = normalizeOffset(options.offset);
  const filter = options.filter ?? 'all';
  const query = options.query?.trim();
  const search = query
    ? or(
        ...[novels.titleJa, novels.titleKo, novels.titleNormalized, novels.authorName].map(
          (field) => sql`strpos(lower(${field}), lower(${query})) > 0`
        )
      )
    : undefined;
  const active = eq(subscriptions.isActive, true);
  const where = and(active, search, libraryFilterCondition(db, filter));
  const countFilter = (value: LibraryFilter) =>
    options.includeFilterCounts
      ? sql<number>`count(*) filter (where ${libraryFilterCondition(db, value) ?? sql`true`})::int`
      : sql<number>`0::int`;

  const books = db
    .select({
      novelId: novels.id,
      titleJa: novels.titleJa,
      titleKo: novels.titleKo,
      titleNormalized: novels.titleNormalized,
      coverImageUrl: novels.coverImageUrl,
      authorName: novels.authorName,
      isCompleted: novels.isCompleted,
      totalEpisodes: novels.totalEpisodes,
      subscribedAt: subscriptions.subscribedAt,
      lastCheckedEpisodeCount: subscriptions.lastCheckedEpisodeCount,
      lastReadAt: readingProgress.lastReadAt,
      currentEpisodeId: readingProgress.currentEpisodeId,
      currentLanguage: readingProgress.currentLanguage,
    })
    .from(subscriptions)
    .innerJoin(novels, eq(subscriptions.novelId, novels.id))
    .leftJoin(
      readingProgress,
      and(eq(readingProgress.userId, userId), eq(readingProgress.novelId, novels.id))
    )
    .where(where)
    // PostgreSQL can return tied rows in any order. The unique final key makes offset pagination stable.
    .orderBy(
      ...(options.sort === 'unread' ? [desc(libraryFilterCondition(db, 'new')!)] : []),
      desc(sql`COALESCE(${readingProgress.lastReadAt}, ${subscriptions.subscribedAt})`),
      asc(novels.id)
    );
  const pageBooks =
    options.sort === 'title'
      ? books.then((matches) => {
          const locale = options.locale ?? 'ko';
          const collator = new Intl.Collator(locale, { sensitivity: 'base', numeric: true });
          const title = (book: (typeof matches)[number]) =>
            (locale === 'ko' && book.titleKo) || book.titleJa;
          return matches
            .sort((a, b) => collator.compare(title(a), title(b)))
            .slice(offset, offset + limit);
        })
      : books.limit(limit).offset(offset);
  const [rows, [counts]] = await Promise.all([
    pageBooks,
    db
      .select({
        count:
          options.includeFilterCounts && query
            ? sql<number>`count(*) filter (where ${where})::int`
            : sql<number>`count(*)::int`,
        all: countFilter('all'),
        reading: countFilter('reading'),
        new: countFilter('new'),
        completed: countFilter('completed'),
        pending: countFilter('pending'),
      })
      .from(subscriptions)
      .innerJoin(novels, eq(subscriptions.novelId, novels.id))
      .leftJoin(
        readingProgress,
        and(eq(readingProgress.userId, userId), eq(readingProgress.novelId, novels.id))
      )
      .where(options.includeFilterCounts ? active : where),
  ]);

  const [statusMap, currentEpisodeRows] = await Promise.all([
    getNovelStatusOverviews(rows.map((row) => row.novelId)),
    (() => {
      const currentEpisodeIds = rows
        .map((row) => row.currentEpisodeId)
        .filter((episodeId): episodeId is string => episodeId != null);

      if (currentEpisodeIds.length === 0) {
        return Promise.resolve([] as Array<{ id: string; episodeNumber: number }>);
      }

      return db
        .select({
          id: episodes.id,
          episodeNumber: episodes.episodeNumber,
        })
        .from(episodes)
        .where(inArray(episodes.id, currentEpisodeIds));
    })(),
  ]);

  const currentEpisodeNumberMap = new Map(
    currentEpisodeRows.map((row) => [row.id, row.episodeNumber])
  );

  const items: LibraryItem[] = [];

  for (const row of rows) {
    items.push({
      novelId: row.novelId,
      titleJa: row.titleJa,
      titleKo: row.titleKo,
      titleNormalized: row.titleNormalized,
      coverImageUrl: row.coverImageUrl ?? null,
      authorName: row.authorName,
      isCompleted: row.isCompleted,
      totalEpisodes: row.totalEpisodes,
      subscribedAt: row.subscribedAt.toISOString(),
      lastReadAt: row.lastReadAt?.toISOString() ?? null,
      currentEpisodeNumber: row.currentEpisodeId
        ? (currentEpisodeNumberMap.get(row.currentEpisodeId) ?? null)
        : null,
      currentLanguage: row.currentLanguage ?? null,
      hasNewEpisodes:
        row.totalEpisodes != null &&
        (row.lastCheckedEpisodeCount == null || row.totalEpisodes > row.lastCheckedEpisodeCount),
      statusOverview: statusMap[row.novelId] ?? createEmptyNovelStatusOverview(),
    });
  }

  const filterCounts = options.includeFilterCounts
    ? {
        all: counts.all,
        reading: counts.reading,
        new: counts.new,
        completed: counts.completed,
        pending: counts.pending,
      }
    : undefined;
  const totalCount = filterCounts && !query ? filterCounts[filter] : (counts?.count ?? 0);
  const nextOffset = offset + items.length < totalCount ? offset + items.length : null;

  return {
    items,
    totalCount,
    nextOffset,
    filterCounts,
  };
}

export async function getContinueReading(novelId?: string): Promise<
  Array<{
    novelId: string;
    titleJa: string;
    titleKo: string | null;
    coverImageUrl: string | null;
    episodeId: string;
    episodeNumber: number;
    episodeTitle: string | null;
    episodeTitleKo: string | null;
    lastReadAt: string;
    progressPercent: number;
  }>
> {
  const userId = await resolveUserId();
  const db = getDb();

  const rows = await db
    .select({
      novelId: novels.id,
      titleJa: novels.titleJa,
      titleKo: novels.titleKo,
      progressPercent: readingProgress.progressPercent,
      coverImageUrl: novels.coverImageUrl,
      episodeId: readingProgress.currentEpisodeId,
      episodeNumber: episodes.episodeNumber,
      episodeTitle: episodes.titleJa,
      lastReadAt: readingProgress.lastReadAt,
    })
    .from(readingProgress)
    .innerJoin(novels, eq(readingProgress.novelId, novels.id))
    .innerJoin(episodes, eq(readingProgress.currentEpisodeId, episodes.id))
    .innerJoin(
      subscriptions,
      and(eq(subscriptions.novelId, novels.id), eq(subscriptions.isActive, true))
    )
    .where(
      and(
        eq(readingProgress.userId, userId),
        eq(episodes.fetchStatus, 'fetched'),
        novelId ? eq(novels.id, novelId) : isNull(readingProgress.continueHiddenAt)
      )
    )
    .orderBy(desc(readingProgress.lastReadAt))
    .limit(novelId ? 1 : 5);

  const result = rows
    .filter((row): row is typeof row & { episodeId: string } => row.episodeId != null)
    .map((row) => ({
      novelId: row.novelId,
      titleJa: row.titleJa,
      titleKo: row.titleKo,
      progressPercent: Math.round(Math.max(0, Math.min(100, row.progressPercent ?? 0))),
      coverImageUrl: row.coverImageUrl ?? null,
      episodeId: row.episodeId,
      episodeNumber: row.episodeNumber,
      episodeTitle: row.episodeTitle,
      lastReadAt: row.lastReadAt.toISOString(),
    }));

  const novelTitlesToLookup = result.filter((r) => !r.titleKo).map((r) => r.titleJa);
  const [novelTitleCache, episodeTitleEntries] = await Promise.all([
    novelTitlesToLookup.length > 0
      ? lookupCachedTranslations(novelTitlesToLookup)
      : Promise.resolve(new Map<string, string>()),
    Promise.all(
      result.map(async (r) => {
        if (!r.episodeTitle) return [r.novelId, null] as const;
        const map = await lookupCachedTranslations([r.episodeTitle], { novelId: r.novelId });
        return [r.novelId, map.get(r.episodeTitle) ?? null] as const;
      })
    ),
  ]);
  const episodeTitleByNovel = new Map(episodeTitleEntries);

  return result.map((r) => ({
    ...r,
    titleKo: r.titleKo ?? novelTitleCache.get(r.titleJa) ?? null,
    episodeTitleKo: episodeTitleByNovel.get(r.novelId) ?? null,
  }));
}
