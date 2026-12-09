import { z } from 'zod';
import { novelStatusOverviewSchema } from './status-overview-schema';

export const novelResponseSchema = z.object({
  id: z.string().uuid(),
  sourceSite: z.enum(['syosetu', 'nocturne', 'kakuyomu', 'alphapolis', 'tales']).optional(),
  sourceId: z.string(),
  sourceUrl: z.string().url(),
  titleJa: z.string(),
  titleKo: z.string().nullable(),
  titleNormalized: z.string().nullable(),
  authorName: z.string().nullable(),
  summaryJa: z.string().nullable(),
  summaryKo: z.string().nullable(),
  coverImageUrl: z.string().url().nullable(),
  isCompleted: z.boolean().nullable(),
  totalEpisodes: z.number().int().nullable(),
  lastSourceSyncAt: z.string().datetime().nullable(),
  createdAt: z.string().datetime(),
  statusOverview: novelStatusOverviewSchema,
});

export type NovelResponse = z.infer<typeof novelResponseSchema>;

export const episodeListItemSchema = z.object({
  id: z.string().uuid(),
  episodeNumber: z.number().int(),
  titleJa: z.string().nullable(),
  titleKo: z.string().nullable(),
  fetchStatus: z.enum(['pending', 'fetching', 'fetched', 'failed']),
  hasTranslation: z.boolean(),
  latestTranslationId: z.string().uuid().nullable().optional(),
  translationStatus: z.enum(['queued', 'processing', 'available', 'failed']).nullable(),
  translationWorkStatus: z.enum(['queued', 'processing', 'failed']).nullable().optional(),
  translationModel: z.string().nullable(),
  hasResidueWarning: z.boolean().optional(),
  orphaned: z.boolean().optional(),
  paragraphShortfall: z
    .object({
      sourceParagraphs: z.number().int().positive(),
      translatedParagraphs: z.number().int().nonnegative(),
    })
    .nullable(),
  publishedAt: z.string().datetime().nullable(),
});

export type EpisodeListItem = z.infer<typeof episodeListItemSchema>;

export const episodeListResponseSchema = z.object({
  novelId: z.string().uuid(),
  episodes: z.array(episodeListItemSchema),
  totalCount: z.number().int(),
});

export type EpisodeListResponse = z.infer<typeof episodeListResponseSchema>;
