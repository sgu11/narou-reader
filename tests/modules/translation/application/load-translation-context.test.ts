import { describe, expect, it, vi } from 'vitest';
import { episodes, novels, translations, translationSessions } from '@/lib/db/schema';
import {
  loadEpisodeAuthorAnnotations,
  loadRecentTranslationContext,
} from '@/modules/translation/application/load-translation-context';
import { withTestDb } from '../../../helpers/db';

const getDb = vi.hoisted(() => vi.fn());
vi.mock('@/lib/db/client', () => ({ getDb }));

describe('legacy episode annotation lookup', () => {
  it('does not use ruby emphasis from changed HTML with the same normalized source text', async () => {
    getDb.mockReturnValue({
      select: () => ({
        from: () => ({
          where: () => ({
            limit: async () => [
              {
                sourceChecksum: 'new',
                rawTextJa: '<p><ruby>運よく<rt>・・・</rt></ruby>見つけた。</p>',
              },
            ],
          }),
        }),
      }),
    });

    const sourceText = '運よく見つけた。';
    expect(await loadEpisodeAuthorAnnotations('episode-1', sourceText, 'new')).toEqual({
      authorEmphasis: ['運よく'],
      authorReadings: [],
    });
    expect(await loadEpisodeAuthorAnnotations('episode-1', sourceText, 'old')).toEqual({
      authorEmphasis: [],
      authorReadings: [],
    });
  });
});

describe.skipIf(!process.env.TEST_DATABASE_URL)('recent translation context', () => {
  it('takes two distinct earlier episodes, omitting retries with a stale source checksum', async () => {
    await withTestDb(async (db) => {
      getDb.mockReturnValue(db);
      const [novel] = await db
        .insert(novels)
        .values({
          sourceSite: 'syosetu',
          sourceId: 'recent-context-test',
          sourceUrl: 'https://example.test/context',
          titleJa: '作品',
        })
        .returning();
      const episodeRows = await db
        .insert(episodes)
        .values(
          [1, 2, 3, 4, 5].map((number) => ({
            novelId: novel.id,
            sourceEpisodeId: String(number),
            episodeNumber: number,
            sourceUrl: `https://example.test/context/${number}`,
            normalizedTextJa: `本文 ${number}`,
            rawHtmlChecksum: `current-${number}`,
          }))
        )
        .returning();
      const [session] = await db
        .insert(translationSessions)
        .values({ novelId: novel.id, modelName: 'same' })
        .returning();
      const common = {
        targetLanguage: 'ko' as const,
        provider: 'test',
        modelName: 'same',
        promptVersion: 'v3',
        status: 'available' as const,
        sessionId: session.id,
      };
      await db.insert(translations).values([
        {
          ...common,
          episodeId: episodeRows[0].id,
          sourceChecksum: 'current-1',
          translatedText: '첫 회',
        },
        {
          ...common,
          episodeId: episodeRows[1].id,
          sourceChecksum: 'current-2',
          translatedText: '둘째 회',
        },
        {
          ...common,
          episodeId: episodeRows[2].id,
          sourceChecksum: 'current-3',
          translatedText: '세 번째',
          createdAt: new Date('2026-01-01'),
        },
        {
          ...common,
          episodeId: episodeRows[2].id,
          sourceChecksum: 'current-3',
          translatedText: '세 번째 개정',
          createdAt: new Date('2026-01-02'),
          promptFingerprint: 'another',
        },
        {
          ...common,
          episodeId: episodeRows[3].id,
          sourceChecksum: 'old-4',
          translatedText: '낡은 쌍',
        },
        {
          ...common,
          episodeId: episodeRows[4].id,
          sourceChecksum: 'current-5',
          translatedText: '현재 회',
        },
      ]);
      expect(
        await loadRecentTranslationContext({
          ...common,
          episodeId: episodeRows[4].id,
          novelId: novel.id,
        })
      ).toMatchObject([
        { episodeNumber: 3, sourceText: '本文 3', translatedText: '세 번째 개정' },
        { episodeNumber: 2, sourceText: '本文 2', translatedText: '둘째 회' },
      ]);
    });
  });
});
