import { eq } from 'drizzle-orm';
import { expect, it, vi } from 'vitest';
import { episodes, novels, translations } from '@/lib/db/schema';
import {
  requestTranslation,
  TranslationToReplaceNotFoundError,
} from '@/modules/translation/application/request-translation';
import { createTestDb } from '../../../helpers/db';

const mocks = vi.hoisted(() => ({
  getDb: vi.fn(),
  enqueue: vi.fn(),
  modelName: 'muse-spark-1.3-contributor',
  userId: '00000000-0000-0000-0000-000000000099',
}));

vi.mock('@/lib/db/client', () => ({ getDb: mocks.getDb }));
vi.mock('@/modules/identity/application/resolve-user-context', () => ({
  resolveUserId: async () => mocks.userId,
}));
vi.mock('@/modules/jobs/application/job-queue', () => ({
  getJobQueue: () => ({ enqueue: mocks.enqueue }),
}));
vi.mock('@/modules/translation/infra/model-catalog', () => ({
  isSupportedTranslationModel: async () => true,
}));
vi.mock('@/modules/translation/infra/translation-provider-factory', () => ({
  resolveProviderKind: () => 'cpa',
  createTranslationProvider: () => ({ modelName: mocks.modelName, provider: 'cpa' }),
  validateFrozenTranslationRuntimeProfile: async () => ({ status: 'known' }),
}));

it.skipIf(!process.env.TEST_DATABASE_URL)(
  'queues one same-model replacement and retains the prior result during retries',
  async () => {
    const { db, cleanup } = await createTestDb();
    let novelId: string | undefined;
    try {
      mocks.getDb.mockReturnValue(db);
      const sourceUrl = 'https://ncode.syosetu.com/test-review-retranslation/';
      const [novel] = await db
        .insert(novels)
        .values({
          sourceId: 'test-review-retranslation',
          sourceUrl,
          titleJa: 'テスト小説',
        })
        .returning({ id: novels.id });
      novelId = novel.id;
      const [episode] = await db
        .insert(episodes)
        .values({
          novelId: novel.id,
          sourceEpisodeId: '1',
          episodeNumber: 1,
          sourceUrl: `${sourceUrl}1/`,
          normalizedTextJa: '一\n二',
          fetchStatus: 'fetched',
        })
        .returning({ id: episodes.id });

      const original = await requestTranslation(episode.id, mocks.modelName);
      await db
        .update(translations)
        .set({ status: 'available', translatedText: '하나' })
        .where(eq(translations.id, original.translationId));
      expect(await requestTranslation(episode.id, mocks.modelName)).toEqual({
        translationId: original.translationId,
        status: 'available',
      });
      await expect(
        requestTranslation(episode.id, mocks.modelName, undefined, mocks.userId)
      ).rejects.toBeInstanceOf(TranslationToReplaceNotFoundError);

      const replace = () =>
        requestTranslation(episode.id, mocks.modelName, undefined, original.translationId);
      const [replacement, duplicate] = await Promise.all([replace(), replace()]);
      expect(replacement).toEqual(duplicate);
      expect(replacement.translationId).not.toBe(original.translationId);
      expect(replacement.status).toBe('queued');
      expect(mocks.enqueue).toHaveBeenCalledTimes(2);

      await db
        .update(translations)
        .set({ status: 'failed' })
        .where(eq(translations.id, replacement.translationId));
      const retries = await Promise.all([replace(), replace()]);
      expect(retries).toEqual([replacement, replacement]);
      expect(mocks.enqueue).toHaveBeenCalledTimes(3);
      const records = await db
        .select()
        .from(translations)
        .where(eq(translations.episodeId, episode.id));
      expect(records).toHaveLength(2);
      expect(records).toContainEqual(
        expect.objectContaining({
          id: original.translationId,
          status: 'available',
          translatedText: '하나',
        })
      );
      expect(records).toContainEqual(
        expect.objectContaining({
          id: replacement.translationId,
          status: 'queued',
          replacesTranslationId: original.translationId,
        })
      );
    } finally {
      if (novelId) await db.delete(novels).where(eq(novels.id, novelId));
      await cleanup();
    }
  }
);
