import { z } from "zod";
import { novelStatusOverviewSchema } from "@/modules/catalog/api/status-overview-schema";

export const libraryItemSchema = z.object({
  novelId: z.string().uuid(),
  titleJa: z.string(),
  titleKo: z.string().nullable(),
  coverImageUrl: z.string().nullable(),
  titleNormalized: z.string().nullable(),
  authorName: z.string().nullable(),
  isCompleted: z.boolean().nullable(),
  totalEpisodes: z.number().int().nullable(),
  subscribedAt: z.string().datetime(),
  lastReadAt: z.string().datetime().nullable(),
  currentEpisodeNumber: z.number().int().nullable(),
  currentLanguage: z.enum(["ja", "ko"]).nullable(),
  hasNewEpisodes: z.boolean(),
  statusOverview: novelStatusOverviewSchema,
});

export type LibraryItem = z.infer<typeof libraryItemSchema>;

export const libraryResponseSchema = z.object({
  items: z.array(libraryItemSchema),
  totalCount: z.number().int(),
  nextOffset: z.number().int().nullable(),
  filterCounts: z.object({
    all: z.number().int(),
    reading: z.number().int(),
    new: z.number().int(),
    completed: z.number().int(),
    pending: z.number().int(),
  }).optional(),
});

export type LibraryResponse = z.infer<typeof libraryResponseSchema>;

export const updateProgressInputSchema = z.object({
  episodeId: z.string().uuid(),
  language: z.enum(["ja", "ko"]),
  scrollAnchor: z.string().max(500).nullable().optional(),
  progressPercent: z.number().min(0).max(100).nullable().optional(),
  /** Client-recorded read time. Older replays leave the current reading progress intact. */
  clientUpdatedAt: z.iso.datetime().optional(),
});

export type UpdateProgressInput = z.infer<typeof updateProgressInputSchema>;
