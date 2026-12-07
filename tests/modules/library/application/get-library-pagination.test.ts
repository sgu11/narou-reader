import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  novels,
  subscriptions,
  users,
  episodes,
  translations,
  readingProgress,
} from '@/lib/db/schema';
import { getLibrary, getContinueReading } from '@/modules/library/application/get-library';
import { withTestDb } from '../../../helpers/db';

const mocks = vi.hoisted(() => ({
  getDb: vi.fn(),
  resolveUserId: vi.fn(),
  getNovelStatusOverviews: vi.fn(),
  lookupCachedTranslations: vi.fn(),
}));

vi.mock('@/lib/db/client', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/db/client')>();
  return { ...actual, getDb: mocks.getDb };
});

vi.mock('@/modules/identity/application/resolve-user-context', () => ({
  resolveUserId: mocks.resolveUserId,
}));

vi.mock('@/modules/catalog/application/get-novel-status-overviews', async (importOriginal) => {
  const actual =
    await importOriginal<
      typeof import('@/modules/catalog/application/get-novel-status-overviews')
    >();
  return { ...actual, getNovelStatusOverviews: mocks.getNovelStatusOverviews };
});

vi.mock('@/lib/translate-cache', () => ({
  lookupCachedTranslations: mocks.lookupCachedTranslations,
}));

const hasDb = !!process.env.TEST_DATABASE_URL;
const USER_ID = '00000000-0000-0000-0000-000000000099';
const FIRST_ID = '00000000-0000-0000-0000-000000000001';
const SECOND_ID = '00000000-0000-0000-0000-000000000002';

describe.skipIf(!hasDb)('getLibrary pagination ordering', () => {
  beforeEach(() => {
    mocks.getDb.mockReset();
    mocks.resolveUserId.mockReset();
    mocks.getNovelStatusOverviews.mockReset();
    mocks.lookupCachedTranslations.mockReset();
    mocks.resolveUserId.mockResolvedValue(USER_ID);
    mocks.getNovelStatusOverviews.mockResolvedValue({});
    mocks.lookupCachedTranslations.mockResolvedValue(new Map());
  });

  it('uses novel ID as a deterministic final ordering key for timestamp ties', async () => {
    await withTestDb(async (db) => {
      mocks.getDb.mockReturnValue(db);
      const subscribedAt = new Date('2026-07-30T00:00:00.000Z');

      await db.insert(novels).values([
        {
          id: SECOND_ID,
          sourceSite: 'syosetu',
          sourceId: 'npagination2',
          sourceUrl: 'https://ncode.syosetu.com/npagination2/',
          titleJa: 'Book 2',
          authorName: 'Author 50%_collection',
          totalEpisodes: 1,
        },
        {
          id: FIRST_ID,
          sourceSite: 'syosetu',
          sourceId: 'npagination1',
          sourceUrl: 'https://ncode.syosetu.com/npagination1/',
          titleJa: 'Book 10',
          authorName: 'Author 500collection',
        },
      ]);
      await db.insert(subscriptions).values([
        { novelId: SECOND_ID, subscribedAt },
        { novelId: FIRST_ID, subscribedAt },
      ]);

      const firstPage = await getLibrary({ limit: 1, offset: 0 });
      const secondPage = await getLibrary({ limit: 1, offset: 1 });

      expect(firstPage.items.map((item) => item.novelId)).toEqual([FIRST_ID]);
      expect(secondPage.items.map((item) => item.novelId)).toEqual([SECOND_ID]);
      const titlePage = await getLibrary({ limit: 1, sort: 'title', query: 'BOOK' });
      const titlePage2 = await getLibrary({ limit: 1, sort: 'title', query: 'BOOK', offset: 1 });
      expect(titlePage.items[0].novelId).toBe(SECOND_ID);
      expect(titlePage.nextOffset).toBe(1);
      expect(titlePage2.items[0].novelId).toBe(FIRST_ID);
      const unreadFirst = await getLibrary({ limit: 1, sort: 'unread' });
      expect(unreadFirst.items[0].novelId).toBe(SECOND_ID);
      const searched = await getLibrary({ limit: 1, query: '50%_', includeFilterCounts: true });
      expect(searched.items.map(({ novelId }) => novelId)).toEqual([SECOND_ID]);
      expect(searched).toMatchObject({ totalCount: 1, nextOffset: null, filterCounts: { all: 2 } });
    });
  });
  it('aggregates every filter while preserving profile progress and saved titles', async () => {
    await withTestDb(async (db) => {
      mocks.getDb.mockReturnValue(db);
      await db
        .insert(users)
        .values({ id: USER_ID, email: 'library-review@example.test', displayName: 'Review' });
      const [reading, completed, pending, inactive] = await db
        .insert(novels)
        .values([
          {
            sourceSite: 'syosetu' as const,
            sourceId: 'review-read',
            sourceUrl: 'https://example.test/read',
            titleJa: 'Read',
            titleKo: '저장된 제목',
            totalEpisodes: 2,
            isCompleted: false,
          },
          {
            sourceSite: 'syosetu' as const,
            sourceId: 'review-done',
            sourceUrl: 'https://example.test/done',
            titleJa: 'Done',
            totalEpisodes: 1,
            isCompleted: true,
          },
          {
            sourceSite: 'syosetu' as const,
            sourceId: 'review-pending',
            sourceUrl: 'https://example.test/pending',
            titleJa: 'Pending',
          },
          {
            sourceSite: 'syosetu' as const,
            sourceId: 'review-inactive',
            sourceUrl: 'https://example.test/inactive',
            titleJa: 'Inactive',
          },
        ])
        .returning();
      await db
        .insert(subscriptions)
        .values([
          { novelId: reading.id, lastCheckedEpisodeCount: 1 },
          { novelId: completed.id, lastCheckedEpisodeCount: 1 },
          { novelId: pending.id },
          { novelId: inactive.id, isActive: false },
        ]);
      const [readEpisode, completedEpisode, pendingEpisode] = await db
        .insert(episodes)
        .values([
          {
            novelId: reading.id,
            sourceEpisodeId: '1',
            episodeNumber: 1,
            sourceUrl: 'https://example.test/read/1',
            fetchStatus: 'fetched',
          },
          {
            novelId: completed.id,
            sourceEpisodeId: '1',
            episodeNumber: 1,
            sourceUrl: 'https://example.test/done/1',
            fetchStatus: 'fetched',
          },
          {
            novelId: pending.id,
            sourceEpisodeId: '1',
            episodeNumber: 1,
            sourceUrl: 'https://example.test/pending/1',
          },
        ])
        .returning();
      await db.insert(readingProgress).values({
        userId: USER_ID,
        novelId: reading.id,
        currentEpisodeId: readEpisode.id,
        progressPercent: 63,
        lastReadAt: new Date('2026-01-02T12:00:00Z'),
      });
      await db.insert(readingProgress).values({
        userId: USER_ID,
        novelId: completed.id,
        currentEpisodeId: completedEpisode.id,
        progressPercent: 10,
        lastReadAt: new Date('2026-01-01T12:00:00Z'),
      });
      await db.insert(translations).values({
        episodeId: pendingEpisode.id,
        targetLanguage: 'ko',
        provider: 'cpa',
        modelName: 'test',
        promptVersion: 'v2',
        sourceChecksum: 'test',
        status: 'queued',
      });
      for (const filter of ['all', 'reading', 'new', 'completed', 'pending'] as const) {
        const page = await getLibrary({ filter, includeFilterCounts: true, limit: 1 });
        expect(page.filterCounts).toEqual({ all: 3, reading: 2, new: 1, completed: 1, pending: 1 });
        expect(page.totalCount).toBe(filter === 'all' ? 3 : filter === 'reading' ? 2 : 1);
        expect(page.nextOffset).toBe(filter === 'all' || filter === 'reading' ? 1 : null);
      }
      const readingBooks = await getLibrary({ filter: 'reading' });
      expect(readingBooks.items.map(({ novelId }) => novelId)).toEqual([reading.id, completed.id]);
      const continued = await getContinueReading();
      expect(continued[0]).toMatchObject({ titleKo: '저장된 제목', progressPercent: 63 });
    });
  });
});
