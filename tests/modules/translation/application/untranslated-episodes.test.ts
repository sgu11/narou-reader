import { randomUUID } from 'node:crypto';
import { describe, expect, it, vi } from 'vitest';
import { episodes, novels, translations, translationSessions } from '@/lib/db/schema';
import { getDb } from '@/lib/db/client';
import { listUntranslatedEpisodes } from '@/modules/translation/application/untranslated-episodes';
import { getPlannedEpisodeIds } from '@/modules/translation/application/planned-episodes';
import { getEpisodesByNovelId } from '@/modules/catalog/application/get-novel';
import { getNovelLiveStatus } from '@/modules/catalog/application/get-novel-live-status';
import { withTestDb } from '../../../helpers/db';

vi.mock('@/lib/db/client', () => ({ getDb: vi.fn() }));
vi.mock('@/lib/translate-cache', async (original) => ({
  ...(await original<object>()),
  lookupCachedTranslations: vi.fn(async () => new Map()),
}));
vi.mock('@/modules/jobs/application/job-runs', () => ({
  getLatestNovelJobForUser: vi.fn(async () => null),
}));
vi.mock('@/modules/catalog/application/get-novel-status-overviews', async (original) => ({
  ...(await original<object>()),
  getNovelStatusOverviews: vi.fn(async () => ({})),
}));

describe.skipIf(!process.env.TEST_DATABASE_URL)('workbench episode selection', () => {
  it('fills the requested quantity across gaps and retries, and keeps planned/skipped/cancelled statuses consistent in live and initial lists', async () => {
    await withTestDb(async (tx) => {
      const db = tx as ReturnType<typeof getDb>;
      vi.mocked(getDb).mockReturnValue(db);
      const [novel] = await db
        .insert(novels)
        .values({ sourceId: randomUUID(), sourceUrl: 'https://example.test', titleJa: 'Test' })
        .returning();
      const numbers = [21, 17, 14, 11, 8, 7, 4, 1];
      const rows = await db
        .insert(episodes)
        .values(
          numbers.map((number) => ({
            novelId: novel.id,
            sourceEpisodeId: String(number),
            sourceUrl: 'https://example.test/' + number,
            episodeNumber: number,
            fetchStatus: number === 7 ? ('pending' as const) : ('fetched' as const),
          }))
        )
        .returning();
      const chapter = (number: number) => rows.find((r) => r.episodeNumber === number)!.id;
      await db.insert(translations).values(
        [
          { episodeId: chapter(1), status: 'available' as const },
          { episodeId: chapter(8), status: 'queued' as const },
          { episodeId: chapter(14), status: 'processing' as const },
          { episodeId: chapter(17), status: 'failed' as const, errorCode: 'CANCELLED' },
          { episodeId: chapter(21), status: 'failed' as const, errorCode: 'PROVIDER_FAILED' },
        ].map((row) => ({
          ...row,
          targetLanguage: 'ko' as const,
          provider: 'fixture',
          modelName: 'fixture',
          promptVersion: '1',
          sourceChecksum: 'fixture',
        }))
      );
      const eligible = (await listUntranslatedEpisodes(db, novel.id, 3)).map(
        (row) => row.episodeNumber
      );
      expect(eligible).toEqual([4, 11, 17]);
      await db.insert(translationSessions).values({
        novelId: novel.id,
        modelName: 'fixture',
        episodePlan: [chapter(1), chapter(4), chapter(11)],
        expectedNextIndex: 1,
        skippedIndexes: [1],
      });
      expect([...(await getPlannedEpisodeIds(db, novel.id))]).toEqual([chapter(11)]);
      for (const result of [
        await getEpisodesByNovelId(novel.id),
        await getNovelLiveStatus(novel.id, randomUUID()),
      ]) {
        const work = (n: number) =>
          result.episodes.find((row) => row.episodeNumber === n)?.translationWorkStatus;
        expect(work(4)).toBeNull();
        expect(work(11)).toBe('queued');
        expect(work(17)).toBeNull();
        expect(work(21)).toBe('failed');
      }
    });
  });
});
