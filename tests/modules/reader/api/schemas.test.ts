import { describe, expect, it } from 'vitest';
import { readerPayloadSchema } from '@/modules/reader/api/schemas';

describe('readerPayloadSchema', () => {
  it('accepts progress and pending translation metadata', () => {
    const result = readerPayloadSchema.safeParse({
      novel: {
        id: '550e8400-e29b-41d4-a716-446655440000',
        titleJa: 'テスト小説',
        titleKo: '테스트 소설',
        titleNormalized: null,
        sourceId: 'n1234ab',
        updateScheduleText: '매주 화요일 18:00',
      },
      episode: {
        id: '550e8400-e29b-41d4-a716-446655440001',
        episodeNumber: 12,
        titleJa: '第12話',
        titleKo: '12화',
        sourceTextJa: '本文',
        prefaceJa: null,
        afterwordJa: null,
      },
      translation: {
        id: '550e8400-e29b-41d4-a716-446655440002',
        status: 'available',
        translatedText: '번역문',
        translatedPreface: null,
        translatedAfterword: null,
        provider: 'openrouter',
        modelName: 'google/gemini-2.5-flash-lite',
        errorMessage: null,
        hasWarnings: false,
      },
      translations: [
        {
          id: '550e8400-e29b-41d4-a716-446655440002',
          modelName: 'google/gemini-2.5-flash-lite',
          completedAt: '2026-04-11T01:00:00.000Z',
        },
      ],
      compareTranslation: null,
      pendingTranslation: {
        status: 'processing',
        modelName: 'openai/gpt-4.1-mini',
        progressEstimate: null,
      },
      translationAttempt: {
        id: '550e8400-e29b-41d4-a716-446655440004',
        status: 'processing',
        modelName: 'openai/gpt-4.1-mini',
        startedAt: '2026-04-11T01:04:00.000Z',
        completedAt: null,
        failure: null,
      },
      configuredModel: 'openai/gpt-4.1-mini',
      navigation: {
        prevEpisodeId: '550e8400-e29b-41d4-a716-446655440005',
        nextEpisodeId: '550e8400-e29b-41d4-a716-446655440003',
        prev: {
          id: '550e8400-e29b-41d4-a716-446655440005',
          episodeNumber: 11,
          titleJa: '第11話',
          titleKo: '11화',
          fetchStatus: 'fetched',
        },
        next: {
          id: '550e8400-e29b-41d4-a716-446655440003',
          episodeNumber: 13,
          titleJa: '第13話',
        },
        totalEpisodes: 50,
        toc: [
          {
            id: '550e8400-e29b-41d4-a716-446655440001',
            episodeNumber: 12,
            titleJa: '第12話',
            titleKo: '12화',
          },
        ],
      },
      progress: {
        currentLanguage: 'ko',
        scrollAnchor: 'p-12',
        progressPercent: 48,
      },
      glossary: [
        {
          termJa: '魔師',
          termKo: '마사',
          category: 'term',
          notes: '마법을 쓰는 자.',
          importance: 5,
        },
      ],
      styleGuide: '존댓말 사용',
    });

    expect(result.success).toBe(true);
    expect(result.data?.navigation.prev).toMatchObject({ titleKo: '11화', fetchStatus: 'fetched' });
    expect(result.data?.navigation.next).not.toHaveProperty('fetchStatus');
  });

  it('accepts a null updateScheduleText (cadence line omitted in UI)', () => {
    const result = readerPayloadSchema.safeParse({
      novel: {
        id: '550e8400-e29b-41d4-a716-446655440000',
        titleJa: 'テスト小説',
        titleKo: null,
        titleNormalized: null,
        sourceId: 'n1234ab',
        updateScheduleText: null,
      },
      episode: {
        id: '550e8400-e29b-41d4-a716-446655440001',
        episodeNumber: 1,
        titleJa: '第一話',
        titleKo: null,
        sourceTextJa: null,
        prefaceJa: null,
        afterwordJa: null,
      },
      translation: null,
      translations: [],
      compareTranslation: null,
      pendingTranslation: null,
      translationAttempt: null,
      configuredModel: 'openai/gpt-4.1-mini',
      navigation: {
        prevEpisodeId: null,
        nextEpisodeId: null,
        prev: null,
        next: null,
        totalEpisodes: 1,
        toc: [],
      },
      progress: null,
      glossary: [],
      styleGuide: null,
    });

    expect(result.success).toBe(true);
  });
});
