import { randomUUID } from 'node:crypto';
import { eq, inArray } from 'drizzle-orm';
import { expect, it, vi } from 'vitest';
import { episodes, novels, translations, translationSessions } from '@/lib/db/schema';
import { cleanupNovelPunctuation } from '@/modules/translation/application/cleanup-novel-punctuation';
import { GlossarySessionActiveError } from '@/modules/translation/application/glossary-session-guard';
import { createTestDb } from '../../../helpers/db';

const getDb = vi.hoisted(() => vi.fn());
vi.mock('@/lib/db/client', () => ({ getDb }));

const truncation = { code: 'API_TRUNCATION', severity: 'info', message: 'Recovered' };

it.skipIf(!process.env.TEST_DATABASE_URL)(
  'cleans canonical sections across pages, keeps citations and archives each verified edit',
  async () => {
    const { db, cleanup } = await createTestDb();
    getDb.mockReturnValue(db);
    const novelId = randomUUID();
    try {
      await db.insert(novels).values({
        id: novelId,
        sourceId: novelId,
        sourceUrl: 'https://example.test/cleanup',
        titleJa: '原題',
      });
      const rows = await db
        .insert(episodes)
        .values(
          Array.from({ length: 25 }, (_, index) => ({
            novelId,
            episodeNumber: index + 1,
            sourceEpisodeId: String(index + 1),
            sourceUrl: `https://example.test/cleanup/${index + 1}`,
            normalizedTextJa: '「―――」\n\n外伝『原題』を読んだ。',
            prefaceJa: index === 21 ? '「魔女と傭兵」' : null,
            afterwordJa: index === 21 ? '『感謝』' : index === 22 ? '「カ」の字だった。' : null,
            rawHtmlChecksum: 'current',
            orphanedAt: index === 24 ? new Date() : null,
          }))
        )
        .returning();
      const prior = await db
        .insert(translations)
        .values(
          rows.map((episode, index) => ({
            episodeId: episode.id,
            targetLanguage: 'ko' as const,
            sourceChecksum: index === 20 ? 'old' : 'current',
            status: 'available' as const,
            provider: 'test',
            modelName: 'test',
            promptVersion: 'v1',
            isCanonical: index !== 23,
            translatedText:
              index >= 20
                ? '"「―――」"\r\n\r\n외전(『原題』)을 읽었다。'
                : '“―――”\n\n외전을 읽었다.',
            translatedPreface: index === 21 ? '「마녀와 용병」' : null,
            translatedAfterword:
              index === 21 ? '『감사』' : index === 22 ? '「カ」자로 썼다.' : null,
            qualityWarnings:
              index === 21 ? [truncation, { code: 'OLD', severity: 'info', message: 'Old' }] : null,
          }))
        )
        .returning();

      await expect(cleanupNovelPunctuation(novelId)).resolves.toEqual({
        scanned: 23,
        updated: 2,
        cleared: 1,
        skipped: 1,
        unchanged: 20,
      });
      const editions = await db
        .select()
        .from(translations)
        .where(
          inArray(
            translations.episodeId,
            rows.map(({ id }) => id)
          )
        );
      expect(editions).toHaveLength(27);
      expect(editions.find(({ id }) => id === prior[21].id)).toMatchObject({
        isCanonical: false,
        translatedPreface: '「마녀와 용병」',
      });
      const repaired = editions.find(
        ({ replacesTranslationId }) => replacesTranslationId === prior[21].id
      );
      expect(repaired).toMatchObject({
        isCanonical: true,
        promptFingerprint: expect.stringMatching(/^punctuation-cleanup:[a-f0-9]{64}$/u),
        translatedText: '“‘―――’”\r\n\r\n외전(『原題』)을 읽었다.',
        translatedPreface: '‘마녀와 용병’',
        translatedAfterword: '‘감사’',
        qualityWarnings: [truncation],
        qualityRepair: { punctuationCleanup: { sections: ['body', 'preface', 'afterword'] } },
      });
      expect(
        editions.find(({ replacesTranslationId }) => replacesTranslationId === prior[22].id)
      ).toMatchObject({
        translatedAfterword: '「カ」자로 썼다.',
        qualityRepair: { punctuationCleanup: { sections: ['body'] } },
        qualityWarnings: expect.arrayContaining([
          expect.objectContaining({
            code: 'JAPANESE_PUNCTUATION_LEAK',
            message: expect.stringContaining('afterword 1'),
          }),
        ]),
      });
      await expect(cleanupNovelPunctuation(novelId)).resolves.toMatchObject({ updated: 0 });
      await db.insert(translationSessions).values({ novelId, modelName: 'test', status: 'active' });
      await expect(cleanupNovelPunctuation(novelId)).rejects.toBeInstanceOf(
        GlossarySessionActiveError
      );
    } finally {
      await db.delete(novels).where(eq(novels.id, novelId));
      await cleanup();
    }
  }
);
