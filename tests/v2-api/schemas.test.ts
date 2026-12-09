import { describe, expect, expectTypeOf, it } from 'vitest';
import {
  v2BootstrapResponseSchema,
  v2LibraryIndexResponseSchema,
  v2NovelDetailResponseSchema,
  v2ReaderEpisodeResponseSchema,
  type V2BootstrapResponse,
  type V2LibraryIndexResponse,
  type V2NovelDetailResponse,
  type V2ReaderEpisodeResponse,
} from '@/modules/v2/api/schemas';
import type * as Frontend from '../../v2/src/types/api';

const id = 'e82ab612-09a9-44cd-a2b0-425b17c699c9';
const timestamp = '2026-12-07T12:00:00.000Z';

const item = {
  novelId: id,
  sourceType: 'nocturne',
  sourceId: 'n1234ab',
  titleJa: '物語',
  titleKo: '이야기',
  authorName: null,
  coverImageUrl: null,
  synopsisKo: null,
  synopsisJa: null,
  isCompleted: false,
  totalEpisodes: 8,
  fetchedEpisodes: 5,
  translatedEpisodes: 3,
  readEpisodes: 2,
  hasNewEpisodes: true,
  newEpisodeCount: 3,
  activeTranslationCount: 1,
  currentEpisodeId: id,
  currentEpisodeNumber: 2,
  currentEpisodeTitleJa: null,
  currentEpisodeTitleKo: null,
  currentLanguage: 'ko',
  progressPercent: 50.5,
  lastReadAt: timestamp,
  subscribedAt: timestamp,
  updatedAt: timestamp,
} satisfies Frontend.V2LibraryIndexItem;

const glossaryEntry = {
  id,
  termJa: '東京',
  reading: 'とうきょう',
  termKo: '도쿄',
  category: 'place',
  status: 'confirmed',
  notes: null,
  importance: 5,
} satisfies Frontend.V2GlossaryItem;

describe('v2 response contracts', () => {
  it('assigns backend responses to the existing frontend types', () => {
    expectTypeOf<V2BootstrapResponse>().toExtend<Frontend.V2BootstrapResponse>();
    expectTypeOf<V2LibraryIndexResponse>().toExtend<Frontend.V2LibraryIndexResponse>();
    expectTypeOf<V2ReaderEpisodeResponse>().toExtend<Frontend.V2ReaderEpisodeResponse>();
    expectTypeOf<V2NovelDetailResponse>().toExtend<Frontend.V2NovelDetailResponse>();
  });

  it('validates the bootstrap settings, integer queue counts, and ISO server time', () => {
    const profile = { id, name: 'Reader', isActive: true };
    const response = {
      activeProfile: profile,
      profiles: [profile],
      locale: 'ko',
      adultContentEnabled: false,
      translation: { provider: 'deepseek', modelName: 'deepseek-chat', favoriteModels: [] },
      counts: {
        libraryTotal: 1,
        newEpisodesNovels: 1,
        queueRunning: 0,
        queueQueued: 2,
        queueStalled: 1,
      },
      serverTime: timestamp,
    } satisfies Frontend.V2BootstrapResponse;
    expect(v2BootstrapResponseSchema.parse(response)).toEqual(response);
    expect(v2BootstrapResponseSchema.safeParse({ ...response, activeProfile: null }).success).toBe(
      true
    );
    expect(v2BootstrapResponseSchema.safeParse({ ...response, locale: 'ja' }).success).toBe(false);
    expect(
      v2BootstrapResponseSchema.safeParse({ ...response, serverTime: 'yesterday' }).success
    ).toBe(false);
    expect(
      v2BootstrapResponseSchema.safeParse({
        ...response,
        counts: { ...response.counts, queueQueued: 2.5 },
      }).success
    ).toBe(false);
  });

  it('validates the compact index and bounds progress', () => {
    const response = {
      items: [item],
      continueReading: item,
      filterCounts: { all: 1, reading: 1, new: 1, pending: 1, completed: 0 },
      generatedAt: timestamp,
    } satisfies Frontend.V2LibraryIndexResponse;
    expect(v2LibraryIndexResponseSchema.parse(response)).toEqual(response);
    expect(
      v2LibraryIndexResponseSchema.safeParse({
        ...response,
        items: [{ ...item, progressPercent: 101 }],
      }).success
    ).toBe(false);
    expect(
      v2LibraryIndexResponseSchema.safeParse({
        ...response,
        items: [{ ...item, sourceType: 'other' }],
      }).success
    ).toBe(false);
  });

  it('retains the base reader fields alongside the enriched data', () => {
    const response = {
      novel: {
        id,
        titleJa: '物語',
        titleKo: null,
        titleNormalized: null,
        sourceId: 'n1234ab',
        updateScheduleText: null,
      },
      episode: {
        id,
        episodeNumber: 1,
        titleJa: null,
        titleKo: null,
        sourceTextJa: '東京',
        prefaceJa: null,
        afterwordJa: null,
      },
      translation: null,
      translations: [],
      compareTranslation: null,
      pendingTranslation: null,
      translationAttempt: null,
      configuredModel: 'deepseek-chat',
      favoriteModels: [],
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
      sourceType: 'syosetu',
      novelCoverImageUrl: null,
      v2Glossary: [glossaryEntry],
      alignedPairs: [{ id: 'body-0', section: 'body', lineIndex: 0, ja: '東京', ko: '도쿄' }],
    } satisfies V2ReaderEpisodeResponse;
    expect(v2ReaderEpisodeResponseSchema.parse(response)).toEqual(response);
    expect(
      v2ReaderEpisodeResponseSchema.safeParse({
        ...response,
        alignedPairs: [{ ...response.alignedPairs[0], lineIndex: -1 }],
      }).success
    ).toBe(false);
  });

  it('validates novel details with translation warnings, style guide, glossary, and session', () => {
    const response = {
      novel: {
        ...item,
        sourceUrl: 'https://novel18.syosetu.com/n1234ab/',
        isSubscribed: true,
        styleGuide: '문체를 유지한다.',
      },
      episodes: [
        {
          id,
          episodeNumber: 1,
          titleJa: null,
          titleKo: null,
          fetchStatus: 'fetched',
          translationStatus: 'available',
          translationModel: 'deepseek-chat',
          hasWarnings: true,
        },
      ],
      translatedByModel: [{ modelName: 'deepseek-chat', translatedEpisodes: 1 }],
      glossary: [glossaryEntry],
      activeSession: {
        id,
        status: 'running',
        doneCount: 2,
        totalCount: 8,
        failedCount: 1,
        modelName: 'deepseek-chat',
      },
    } satisfies Frontend.V2NovelDetailResponse;
    expect(v2NovelDetailResponseSchema.parse(response)).toEqual(response);
    expect(
      v2NovelDetailResponseSchema.safeParse({ ...response, activeSession: null }).success
    ).toBe(true);
    expect(
      v2NovelDetailResponseSchema.safeParse({
        ...response,
        episodes: [{ ...response.episodes[0], translationStatus: 'stalled' }],
      }).success
    ).toBe(false);
  });
});
