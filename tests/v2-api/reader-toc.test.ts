import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { ReaderPayload } from '@/modules/reader/api/schemas';

const novelId = '11111111-1111-4111-8111-111111111111';
const ep1Id = '22222222-2222-4222-8222-222222222222';
const ep2Id = '33333333-3333-4333-8333-333333333333';

const mockGetReaderPayload = vi.fn();
const mockGetNovelGlossary = vi.fn();
const mockLookupCachedTranslations = vi.fn();
const mockNovelRows = vi.fn();
const mockTocRows = vi.fn();

vi.mock('@/modules/reader/application/get-reader-payload', () => ({
  getReaderPayload: (...args: unknown[]) => mockGetReaderPayload(...args),
}));

vi.mock('@/modules/v2/application/get-novel-glossary', () => ({
  getNovelGlossary: (...args: unknown[]) => mockGetNovelGlossary(...args),
}));

vi.mock('@/lib/translate-cache', () => ({
  lookupCachedTranslations: (...args: unknown[]) => mockLookupCachedTranslations(...args),
}));

vi.mock('@/lib/db/client', () => ({
  getDb: () => ({
    select: (shape: Record<string, unknown>) => ({
      from: () => ({
        where: () => {
          if ('episodeNumber' in shape) {
            return {
              orderBy: () => mockTocRows(),
            };
          }
          return {
            limit: () => mockNovelRows(),
          };
        },
      }),
    }),
  }),
}));

import { getReaderEpisode } from '@/modules/v2/application/get-reader-episode';

describe('getReaderEpisode TOC population', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    const basePayload: ReaderPayload = {
      novel: {
        id: novelId,
        titleJa: '五つの季節',
        titleKo: '다섯 계절',
        titleNormalized: null,
        sourceId: 'n1234ab',
        updateScheduleText: null,
      },
      episode: {
        id: ep1Id,
        episodeNumber: 1,
        titleJa: '第一話',
        titleKo: '제1화',
        sourceTextJa: '本文',
        prefaceJa: null,
        afterwordJa: null,
      },
      translation: null,
      translations: [],
      compareTranslation: null,
      pendingTranslation: null,
      translationAttempt: null,
      configuredModel: 'test-model',
      favoriteModels: [],
      navigation: {
        prevEpisodeId: null,
        nextEpisodeId: ep2Id,
        prev: null,
        next: { id: ep2Id, episodeNumber: 2, titleJa: '第二話', titleKo: '제2화' },
        totalEpisodes: 2,
        toc: [],
      },
      progress: null,
      glossary: [],
      styleGuide: null,
    };
    mockGetReaderPayload.mockResolvedValue(basePayload);
    mockGetNovelGlossary.mockResolvedValue([]);
    mockNovelRows.mockResolvedValue([
      {
        sourceSite: 'syosetu',
        sourceUrl: 'https://ncode.syosetu.com/n1234ab/',
        coverImageUrl: null,
      },
    ]);
    mockTocRows.mockResolvedValue([
      { id: ep1Id, episodeNumber: 1, titleJa: '第一話' },
      { id: ep2Id, episodeNumber: 2, titleJa: '第二話' },
    ]);
    mockLookupCachedTranslations.mockResolvedValue(new Map([['第一話', '제1화 · 시작']]));
  });

  it('populates navigation.toc with ordered episodes and cached Korean titles', async () => {
    const result = await getReaderEpisode(ep1Id);
    expect(result).not.toBeNull();
    expect(result?.navigation.toc).toEqual([
      { id: ep1Id, episodeNumber: 1, titleJa: '第一話', titleKo: '제1화 · 시작' },
      { id: ep2Id, episodeNumber: 2, titleJa: '第二話', titleKo: null },
    ]);
    expect(mockLookupCachedTranslations).toHaveBeenCalledWith(['第一話', '第二話'], { novelId });
  });
});
