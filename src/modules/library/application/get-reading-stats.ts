import { and, desc, eq, gte, sql } from 'drizzle-orm';
import { getDb } from '@/lib/db/client';
import { readingEvents } from '@/lib/db/schema/library';
import { novels } from '@/lib/db/schema/novels';
import { translations } from '@/lib/db/schema/translations';

export type Range = '7d' | '30d' | '90d' | 'all';

export interface WeeklyBucket {
  weekStart: string;
  episodes: number;
}

export interface TopModelRow {
  modelName: string;
  episodesRead: number;
}

export interface PerNovelRow {
  novelId: string;
  titleJa: string;
  titleKo: string | null;
  episodesRead: number;
  lastReadAt: string;
}

export interface ReadingStats {
  range: Range;
  totalEpisodesRead: number;
  uniqueEpisodes: number;
  estimatedHoursRead: number;
  currentStreakDays: number;
  longestStreakDays: number;
  weeklyBuckets: WeeklyBucket[];
  topModels: TopModelRow[];
  perNovel: PerNovelRow[];
}

interface ReadModelRow {
  episodeId: string;
  modelName: string;
}

export function aggregateTopModelRows(rows: ReadModelRow[], limit = 10): TopModelRow[] {
  const seenEpisodeModels = new Set<string>();
  const byModel = new Map<string, { episodesRead: number }>();

  for (const row of rows) {
    const episodeModelKey = `${row.episodeId}\u0000${row.modelName}`;
    if (seenEpisodeModels.has(episodeModelKey)) continue;
    seenEpisodeModels.add(episodeModelKey);

    const current = byModel.get(row.modelName) ?? {
      episodesRead: 0,
    };
    current.episodesRead += 1;
    byModel.set(row.modelName, current);
  }

  return [...byModel.entries()]
    .map(([modelName, row]) => ({ modelName, ...row }))
    .sort((left, right) => {
      if (right.episodesRead !== left.episodesRead) {
        return right.episodesRead - left.episodesRead;
      }
      return left.modelName.localeCompare(right.modelName);
    })
    .slice(0, limit);
}

function rangeStart(range: Range): Date | null {
  if (range === 'all') return null;
  const days = range === '7d' ? 7 : range === '30d' ? 30 : 90;
  const d = new Date();
  d.setUTCDate(d.getUTCDate() - days);
  d.setUTCHours(0, 0, 0, 0);
  return d;
}

function computeStreaks(days: string[]): { current: number; longest: number } {
  if (days.length === 0) return { current: 0, longest: 0 };
  const set = new Set(days);
  let longest = 0;
  let current = 0;
  const sorted = [...set].sort();
  let run = 0;
  let prev: Date | null = null;
  for (const iso of sorted) {
    const d = new Date(iso + 'T00:00:00Z');
    if (prev && d.getTime() - prev.getTime() === 86_400_000) {
      run += 1;
    } else {
      run = 1;
    }
    longest = Math.max(longest, run);
    prev = d;
  }

  const today = new Date();
  today.setUTCHours(0, 0, 0, 0);
  for (let i = 0; ; i += 1) {
    const check = new Date(today);
    check.setUTCDate(today.getUTCDate() - i);
    const iso = check.toISOString().slice(0, 10);
    if (set.has(iso)) {
      current += 1;
    } else {
      break;
    }
  }

  return { current, longest };
}

export async function getReadingStats(userId: string, range: Range = '90d'): Promise<ReadingStats> {
  const db = getDb();
  const start = rangeStart(range);

  const eventFilters = [eq(readingEvents.userId, userId)];
  if (start) eventFilters.push(gte(readingEvents.createdAt, start));

  const weekExpr = sql<string>`date_trunc('week', ${readingEvents.createdAt})`;
  const weekly = await db
    .select({
      week: weekExpr,
      count: sql<number>`count(distinct ${readingEvents.episodeId})::int`,
    })
    .from(readingEvents)
    .where(and(...eventFilters))
    .groupBy(weekExpr)
    .orderBy(weekExpr);

  const weeklyBuckets: WeeklyBucket[] = weekly.map((row) => ({
    weekStart: new Date(row.week).toISOString().slice(0, 10),
    episodes: Number(row.count),
  }));

  const dayExpr = sql<string>`to_char(date_trunc('day', ${readingEvents.createdAt}), 'YYYY-MM-DD')`;
  const dayRows = await db
    .selectDistinct({ day: dayExpr })
    .from(readingEvents)
    .where(and(...eventFilters));
  const streak = computeStreaks(dayRows.map((r) => r.day));

  const totalRow = await db
    .select({
      total: sql<number>`count(*)::int`,
      uniq: sql<number>`count(distinct ${readingEvents.episodeId})::int`,
    })
    .from(readingEvents)
    .where(and(...eventFilters));
  const total = totalRow[0]?.total ?? 0;
  const uniqueEpisodes = totalRow[0]?.uniq ?? 0;

  const perNovelRows = await db
    .select({
      novelId: readingEvents.novelId,
      titleJa: novels.titleJa,
      titleKo: novels.titleKo,
      episodesRead: sql<number>`count(distinct ${readingEvents.episodeId})::int`,
      lastReadAt: sql<Date>`max(${readingEvents.createdAt})`,
    })
    .from(readingEvents)
    .innerJoin(novels, eq(readingEvents.novelId, novels.id))
    .where(and(...eventFilters))
    .groupBy(readingEvents.novelId, novels.titleJa, novels.titleKo)
    .orderBy(desc(sql`max(${readingEvents.createdAt})`))
    .limit(20);

  const perNovel: PerNovelRow[] = perNovelRows.map((row) => ({
    novelId: row.novelId,
    titleJa: row.titleJa ?? '',
    titleKo: row.titleKo,
    episodesRead: Number(row.episodesRead),
    lastReadAt: new Date(row.lastReadAt).toISOString(),
  }));

  const availableTranslations = db
    .selectDistinct({ episodeId: translations.episodeId, modelName: translations.modelName })
    .from(translations)
    .where(and(eq(translations.targetLanguage, 'ko'), eq(translations.status, 'available')))
    .as('available_translations');

  const readEpisodes = db
    .selectDistinct({ episodeId: readingEvents.episodeId })
    .from(readingEvents)
    .where(and(...eventFilters))
    .as('read_episodes');

  const readModelRows = await db
    .select({
      episodeId: readEpisodes.episodeId,
      modelName: availableTranslations.modelName,
    })
    .from(readEpisodes)
    .innerJoin(availableTranslations, eq(availableTranslations.episodeId, readEpisodes.episodeId));

  const topModels = aggregateTopModelRows(readModelRows);

  const estimatedHoursRead = Math.round(((uniqueEpisodes * 4) / 60) * 10) / 10;

  return {
    range,
    totalEpisodesRead: total,
    uniqueEpisodes,
    estimatedHoursRead,
    currentStreakDays: streak.current,
    longestStreakDays: streak.longest,
    weeklyBuckets,
    topModels,
    perNovel,
  };
}
