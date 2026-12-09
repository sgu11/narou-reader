import { z } from 'zod';
import { translationModelCountSchema } from '@/modules/catalog/api/status-overview-schema';
import { readerPayloadSchema } from '@/modules/reader/api/schemas';

export const v2SourceTypeSchema = z.enum([
  'syosetu',
  'nocturne',
  'kakuyomu',
  'alphapolis',
  'tales',
  'unknown',
]);
export type V2SourceType = z.infer<typeof v2SourceTypeSchema>;

export const v2ProfileSummarySchema = z.object({
  id: z.string().uuid(),
  name: z.string(),
  isActive: z.boolean(),
});

export const v2BootstrapResponseSchema = z.object({
  activeProfile: v2ProfileSummarySchema.nullable(),
  profiles: z.array(v2ProfileSummarySchema),
  locale: z.enum(['ko', 'en']),
  adultContentEnabled: z.boolean(),
  translation: z.object({
    provider: z.string(),
    modelName: z.string(),
    favoriteModels: z.array(z.string()),
  }),
  counts: z.object({
    libraryTotal: z.number().int(),
    newEpisodesNovels: z.number().int(),
    queueRunning: z.number().int(),
    queueQueued: z.number().int(),
    queueStalled: z.number().int(),
  }),
  serverTime: z.string().datetime(),
});
export type V2BootstrapResponse = z.infer<typeof v2BootstrapResponseSchema>;

export const v2LibraryIndexItemSchema = z.object({
  novelId: z.string().uuid(),
  sourceType: v2SourceTypeSchema,
  sourceId: z.string(),
  titleJa: z.string(),
  titleKo: z.string().nullable(),
  authorName: z.string().nullable(),
  coverImageUrl: z.string().nullable(),
  synopsisKo: z.string().nullable(),
  synopsisJa: z.string().nullable(),
  isCompleted: z.boolean(),
  totalEpisodes: z.number().int(),
  fetchedEpisodes: z.number().int(),
  translatedEpisodes: z.number().int(),
  readEpisodes: z.number().int(),
  hasNewEpisodes: z.boolean(),
  newEpisodeCount: z.number().int(),
  activeTranslationCount: z.number().int(),
  currentEpisodeId: z.string().uuid().nullable(),
  currentEpisodeNumber: z.number().int().nullable(),
  currentEpisodeTitleKo: z.string().nullable(),
  currentEpisodeTitleJa: z.string().nullable(),
  currentLanguage: z.enum(['ja', 'ko']).nullable(),
  progressPercent: z.number().min(0).max(100).nullable(),
  lastReadAt: z.string().datetime().nullable(),
  subscribedAt: z.string().datetime(),
  updatedAt: z.string().datetime(),
});
export type V2LibraryIndexItem = z.infer<typeof v2LibraryIndexItemSchema>;

export const v2LibraryIndexResponseSchema = z.object({
  items: z.array(v2LibraryIndexItemSchema),
  continueReading: v2LibraryIndexItemSchema.nullable(),
  filterCounts: z.object({
    all: z.number().int(),
    reading: z.number().int(),
    new: z.number().int(),
    pending: z.number().int(),
    completed: z.number().int(),
  }),
  generatedAt: z.string().datetime(),
});
export type V2LibraryIndexResponse = z.infer<typeof v2LibraryIndexResponseSchema>;

export const v2GlossaryItemSchema = z.object({
  id: z.string().uuid(),
  termJa: z.string(),
  reading: z.string().nullable(),
  termKo: z.string(),
  category: z.enum(['character', 'place', 'term', 'skill', 'honorific']),
  status: z.enum(['confirmed', 'suggested', 'rejected']),
  notes: z.string().nullable(),
  importance: z.number().int(),
});
export type V2GlossaryItem = z.infer<typeof v2GlossaryItemSchema>;

export const v2AlignedPairSchema = z.object({
  id: z.string(),
  section: z.enum(['preface', 'body', 'afterword']),
  lineIndex: z.number().int().nonnegative(),
  ja: z.string(),
  ko: z.string(),
});
export type V2AlignedPair = z.infer<typeof v2AlignedPairSchema>;

export const v2ReaderEpisodeResponseSchema = readerPayloadSchema.extend({
  sourceType: v2SourceTypeSchema,
  novelCoverImageUrl: z.string().nullable(),
  v2Glossary: z.array(v2GlossaryItemSchema),
  alignedPairs: z.array(v2AlignedPairSchema),
});
export type V2ReaderEpisodeResponse = z.infer<typeof v2ReaderEpisodeResponseSchema>;

export const v2NovelEpisodeRowSchema = z.object({
  id: z.string().uuid(),
  episodeNumber: z.number().int(),
  titleJa: z.string().nullable(),
  titleKo: z.string().nullable(),
  fetchStatus: z.string(),
  translationStatus: z.enum(['none', 'queued', 'processing', 'available', 'failed']),
  translationModel: z.string().nullable(),
  hasWarnings: z.boolean(),
  hasResidueWarning: z.boolean().optional(),
});

export const v2NovelDetailResponseSchema = z.object({
  novel: v2LibraryIndexItemSchema.extend({
    sourceUrl: z.string().nullable(),
    isSubscribed: z.boolean(),
    styleGuide: z.string().nullable(),
  }),
  episodes: z.array(v2NovelEpisodeRowSchema),
  translatedByModel: z.array(translationModelCountSchema),
  residueWarningCount: z.number().int().nonnegative().optional(),
  glossary: z.array(v2GlossaryItemSchema),
  activeSession: z
    .object({
      id: z.string().uuid(),
      status: z.string(),
      doneCount: z.number().int(),
      totalCount: z.number().int(),
      failedCount: z.number().int(),
      modelName: z.string().nullable(),
    })
    .nullable(),
});
export type V2NovelDetailResponse = z.infer<typeof v2NovelDetailResponseSchema>;

export const v2EpisodeListCheckInputSchema = z.object({
  totalEpisodes: z.int32().nonnegative(),
});
