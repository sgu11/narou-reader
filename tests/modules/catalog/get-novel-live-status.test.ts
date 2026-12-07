import { beforeEach, describe, expect, it, vi } from 'vitest';
import { episodes, novels, titleTranslationCache, translations } from '@/lib/db/schema';
import { buildScopedTitleCacheKey, lookupCachedTranslations } from '@/lib/translate-cache';
import { POST as updateEpisodeTitle } from '@/app/api/novels/[novelId]/episode-titles/route';
import { NextRequest } from 'next/server';
import { getEpisodesByNovelId } from '@/modules/catalog/application/get-novel';
import {
  chooseEpisodeListTranslationState,
  getNovelLiveStatus,
} from '@/modules/catalog/application/get-novel-live-status';
import { withTestDb } from '../../helpers/db';

const dbMocks = vi.hoisted(() => ({
  getDb: vi.fn(),
  getLatestNovelJobForUser: vi.fn(),
  getNovelStatusOverviews: vi.fn(),
}));

vi.mock('@/lib/db/client', () => ({
  getDb: dbMocks.getDb,
}));

vi.mock('@/lib/rate-limit', () => ({ rateLimit: vi.fn(async () => null) }));

vi.mock('@/modules/jobs/application/job-runs', () => ({
  getLatestNovelJobForUser: dbMocks.getLatestNovelJobForUser,
}));

vi.mock('@/modules/catalog/application/get-novel-status-overviews', () => ({
  createEmptyNovelStatusOverview: () => ({
    totalEpisodes: 0,
    fetchedEpisodes: 0,
    translatedEpisodes: 0,
    activeJobs: 0,
  }),
  getNovelStatusOverviews: dbMocks.getNovelStatusOverviews,
}));

beforeEach(() => {
  dbMocks.getDb.mockReset();
  dbMocks.getLatestNovelJobForUser.mockResolvedValue(null);
  dbMocks.getNovelStatusOverviews.mockResolvedValue({});
});

describe('chooseEpisodeListTranslationState', () => {
  it('keeps an available translation visible when a newer retry is queued', () => {
    expect(
      chooseEpisodeListTranslationState({
        availableStatus: 'available',
        availableModelName: 'google/gemini-2.5-flash',
        availableProcessingStartedAt: null,
        recentStatus: 'queued',
        recentModelName: 'deepseek/deepseek-v4',
        recentProcessingStartedAt: null,
      })
    ).toEqual({
      status: 'available',
      modelName: 'google/gemini-2.5-flash',
      processingStartedAt: null,
    });
  });

  it('uses the newest non-available translation state when no available translation exists', () => {
    const processingStartedAt = new Date('2026-07-03T00:00:00.000Z');

    expect(
      chooseEpisodeListTranslationState({
        availableStatus: null,
        availableModelName: null,
        availableProcessingStartedAt: null,
        recentStatus: 'processing',
        recentModelName: 'deepseek/deepseek-v4',
        recentProcessingStartedAt: processingStartedAt,
      })
    ).toEqual({
      status: 'processing',
      modelName: 'deepseek/deepseek-v4',
      processingStartedAt,
    });
  });
});

const hasDb = !!process.env.TEST_DATABASE_URL;

describe.skipIf(!hasDb)('getNovelLiveStatus', () => {
  it('returns cached Korean episode titles so live refresh preserves dual title display', async () => {
    await withTestDb(async (db) => {
      dbMocks.getDb.mockReturnValue(db);

      const [novel] = await db
        .insert(novels)
        .values({
          sourceSite: 'syosetu',
          sourceId: 'live-status-title-cache',
          sourceUrl: 'https://ncode.syosetu.com/live-status-title-cache/',
          titleJa: 'テスト小説',
        })
        .returning();

      const titleJa = '第1話 中庭で見た“配役”';
      const [episode] = await db
        .insert(episodes)
        .values({
          novelId: novel.id,
          sourceEpisodeId: '1',
          episodeNumber: 1,
          sourceUrl: 'https://ncode.syosetu.com/live-status-title-cache/1/',
          titleJa,
          fetchStatus: 'fetched',
        })
        .returning();
      await db.insert(titleTranslationCache).values({
        titleJa,
        titleKo: '제1화 안뜰에서 본 배역',
      });

      const common = {
        episodeId: episode.id,
        targetLanguage: 'ko' as const,
        provider: 'test',
        promptVersion: 'v2',
        sourceChecksum: 'checksum',
      };
      const [canonical] = await db
        .insert(translations)
        .values([
          {
            ...common,
            modelName: 'original',
            status: 'available',
            translatedText: '본문',
            isCanonical: true,
            createdAt: new Date('2026-01-01'),
          },
          {
            ...common,
            modelName: 'alternative',
            status: 'available',
            isCanonical: false,
            createdAt: new Date('2026-01-02'),
          },
          { ...common, modelName: 'newer', status: 'failed', createdAt: new Date('2026-01-03') },
        ])
        .returning({ id: translations.id });

      const result = await getNovelLiveStatus(novel.id, '00000000-0000-0000-0000-000000000099');

      expect(result.episodes).toHaveLength(1);
      expect(result.episodes[0]).toMatchObject({
        titleJa,
        titleKo: '제1화 안뜰에서 본 배역',
        hasTranslation: true,
        translationStatus: 'available',
        translationWorkStatus: 'failed',
        translationModel: 'original',
        latestTranslationId: canonical.id,
      });

      expect((await getEpisodesByNovelId(novel.id)).episodes[0].latestTranslationId).toBe(
        canonical.id
      );

      await db.insert(titleTranslationCache).values({
        titleJa: buildScopedTitleCacheKey(novel.id, titleJa),
        titleKo: '작품별 자동 번역',
      });
      const response = await updateEpisodeTitle(
        new NextRequest('http://localhost', {
          method: 'POST',
          body: JSON.stringify({ episodeId: episode.id, titleKo: '직접 고친 제목' }),
        }),
        { params: Promise.resolve({ novelId: novel.id }) }
      );
      expect(response.status).toBe(200);
      expect(
        (await getNovelLiveStatus(novel.id, '00000000-0000-0000-0000-000000000099')).episodes[0]
          .titleKo
      ).toBe('직접 고친 제목');
      expect((await getEpisodesByNovelId(novel.id)).episodes[0].titleKo).toBe('직접 고친 제목');
      expect((await lookupCachedTranslations([titleJa])).get(titleJa)).toBe(
        '제1화 안뜰에서 본 배역'
      );
    });
  });

  it('flags the readable body with fewer non-blank paragraphs in both list responses', async () => {
    await withTestDb(async (db) => {
      dbMocks.getDb.mockReturnValue(db);
      const sourceUrl = 'https://ncode.syosetu.com/test-paragraph-review/';
      const [novel] = await db
        .insert(novels)
        .values({
          sourceId: 'test-paragraph-review',
          sourceUrl,
          titleJa: 'テスト小説',
        })
        .returning({ id: novels.id });
      const sources = ['一\r\n　\r二\n\n三', '一\n二', '一', '一', '\u00a0\r\n　', '一'];
      const fixture = await db
        .insert(episodes)
        .values(
          sources.map((source, index) => ({
            novelId: novel.id,
            sourceEpisodeId: String(index + 1),
            episodeNumber: index + 1,
            sourceUrl: `${sourceUrl}${index + 1}/`,
            normalizedTextJa: source,
            fetchStatus: 'fetched' as const,
          }))
        )
        .returning({ id: episodes.id });
      const identity = {
        targetLanguage: 'ko' as const,
        provider: 'test',
        promptVersion: 'legacy',
        sourceChecksum: 'test',
      };
      await db.insert(translations).values(
        ['하나\n\n셋', '하나\r\n\uFEFF\r둘\n', '하나\n둘', null, ''].map(
          (translatedText, index) => ({
            ...identity,
            episodeId: fixture[index].id,
            modelName: 'saved',
            status: 'available' as const,
            translatedText,
            createdAt: new Date('2026-01-01'),
          })
        )
      );
      await db.insert(translations).values({
        ...identity,
        episodeId: fixture[0].id,
        modelName: 'retry',
        status: 'queued',
        createdAt: new Date('2026-01-02'),
      });

      const getLive = () => getNovelLiveStatus(novel.id, '00000000-0000-0000-0000-000000000099');
      const first = await getEpisodesByNovelId(novel.id);
      const live = await getLive();
      expect(first.episodes.at(-1)?.latestTranslationId).toBeNull();
      expect(live.episodes.at(-1)?.latestTranslationId).toBeNull();
      const shortfalls = [
        { sourceParagraphs: 3, translatedParagraphs: 2 },
        null,
        null,
        { sourceParagraphs: 1, translatedParagraphs: 0 },
        null,
        null,
      ];
      expect(first.episodes.map((row) => row.paragraphShortfall)).toEqual(shortfalls);
      expect(live.episodes.map((row) => row.paragraphShortfall)).toEqual(shortfalls);
      expect(live.episodes[0]).toMatchObject({
        translationModel: 'saved',
        translationWorkStatus: 'queued',
      });

      await db.insert(translations).values({
        ...identity,
        episodeId: fixture[0].id,
        modelName: 'complete',
        status: 'available',
        translatedText: '하나\n둘\n셋',
        createdAt: new Date('2026-01-03'),
      });

      expect((await getLive()).episodes[0]).toMatchObject({
        translationModel: 'complete',
        paragraphShortfall: null,
      });
    });
  });
});
