import { z } from 'zod';
import { episodeListItemSchema } from '@/modules/catalog/api/schemas';
import {
  pendingTranslationSchema,
  translationAttemptSchema,
  translationResultSchema,
} from '@/modules/translation/api/schemas';
import { readerSections } from '../domain/warning-lines';

const adjacentEpisodeSchema = episodeListItemSchema
  .pick({ id: true, episodeNumber: true, titleJa: true, titleKo: true, fetchStatus: true })
  .partial({ titleKo: true, fetchStatus: true });

export const editionOriginSchema = z.enum([
  'initial',
  'retranslation',
  'spelling',
  'residue-repair',
  'reviewed-repair',
]);
export type EditionOrigin = z.infer<typeof editionOriginSchema>;

export const readerQualityWarningSchema = z.object({
  code: z.string(),
  message: z.string(),
  severity: z.enum(['info', 'warning', 'error']),
});
export type ReaderQualityWarning = z.infer<typeof readerQualityWarningSchema>;

const editionMetadataSchema = z.object({
  isCanonical: z.boolean().optional(),
  origin: editionOriginSchema.optional(),
  completedAt: z.string().nullable().optional(),
  hasWarnings: z.boolean().optional(),
});
const readerDetailsSchema = editionMetadataSchema.extend({
  qualityWarnings: z.array(readerQualityWarningSchema).optional(),
  sourceChecksum: z.string().optional(),
  canRepairLines: z.boolean().optional(),
});
export const readerTranslationResultSchema = translationResultSchema.extend(
  readerDetailsSchema.shape
);
export type ReaderTranslationResult = z.infer<typeof readerTranslationResultSchema>;

export const readerEditionSchema = editionMetadataSchema.extend({
  id: z.uuid(),
  modelName: z.string(),
  completedAt: z.string().nullable(),
});
export type ReaderEdition = z.infer<typeof readerEditionSchema>;

export const readerSectionSchema = z.enum(readerSections);
export type ReaderSection = z.infer<typeof readerSectionSchema>;

const singleLine = z
  .string()
  .refine((value) => value.trim() && !/[\r\n\u0000\u2028\u2029]/u.test(value));
export const lineRepairInputSchema = z.strictObject({
  editionId: z.uuid().transform((value) => value.toLowerCase()),
  section: readerSectionSchema,
  line: z.number().int().positive(),
  before: singleLine,
  after: singleLine,
});
export type LineRepairInput = z.infer<typeof lineRepairInputSchema>;

export const lineRepairResultSchema = readerTranslationResultSchema
  .pick({ translatedText: true, translatedPreface: true, translatedAfterword: true })
  .extend({
    editionId: z.uuid(),
    qualityWarnings: z.array(readerQualityWarningSchema),
    origin: z.literal('reviewed-repair'),
    completedAt: z.iso.datetime(),
  });
export type LineRepairResult = z.infer<typeof lineRepairResultSchema>;

export const readerPayloadSchema = z.object({
  novel: z.object({
    id: z.string().uuid(),
    titleJa: z.string(),
    titleKo: z.string().nullable(),
    titleNormalized: z.string().nullable(),
    sourceId: z.string(),
    updateScheduleText: z.string().nullable(),
  }),
  episode: z.object({
    id: z.string().uuid(),
    episodeNumber: z.number().int(),
    titleJa: z.string().nullable(),
    titleKo: z.string().nullable(),
    sourceTextJa: z.string().nullable(),
    fetchStatus: z.enum(['pending', 'fetching', 'fetched', 'failed']).optional(),
    sourceChecksum: z.string().nullable().optional(),
    sourceEmphasisJa: z
      .record(
        z.string(),
        z.array(
          z.object({ start: z.number().int().nonnegative(), end: z.number().int().positive() })
        )
      )
      .optional(),
    legacySourceDotCounts: z.record(z.string(), z.number().int().positive()).optional(),
    prefaceJa: z.string().nullable(),
    afterwordJa: z.string().nullable(),
  }),
  translation: z
    .object({
      ...readerDetailsSchema.shape,
      id: z.string().uuid(),
      status: z.enum(['queued', 'processing', 'available', 'failed']),
      translatedText: z.string().nullable(),
      translatedPreface: z.string().nullable(),
      translatedAfterword: z.string().nullable(),
      provider: z.string().nullable(),
      modelName: z.string().nullable(),
      errorMessage: z.string().nullable(),
      hasWarnings: z.boolean(),
    })
    .nullable(),
  translations: z.array(readerEditionSchema),
  compareTranslation: z
    .object({
      ...editionMetadataSchema.shape,
      modelName: z.string(),
      translatedText: z.string().nullable(),
      translatedPreface: z.string().nullable(),
      translatedAfterword: z.string().nullable(),
    })
    .nullable(),
  pendingTranslation: pendingTranslationSchema.nullable(),
  translationAttempt: translationAttemptSchema.nullable(),
  configuredModel: z.string(),
  favoriteModels: z.array(z.string()).default([]),
  navigation: z.object({
    prevEpisodeId: z.string().uuid().nullable(),
    nextEpisodeId: z.string().uuid().nullable(),
    prev: adjacentEpisodeSchema.nullable(),
    next: adjacentEpisodeSchema.nullable(),
    totalEpisodes: z.number().int().nullable(),
    toc: z.array(
      z.object({
        id: z.string().uuid(),
        episodeNumber: z.number().int(),
        titleJa: z.string().nullable(),
        titleKo: z.string().nullable(),
      })
    ),
  }),
  progress: z
    .object({
      currentLanguage: z.enum(['ja', 'ko']),
      lastReadAt: z.iso.datetime().optional(),
      scrollAnchor: z.string().nullable(),
      progressPercent: z.number().nullable(),
    })
    .nullable(),
  /** Compatibility field. New reader responses return an empty array. */
  glossary: z.array(
    z.object({
      termJa: z.string(),
      termKo: z.string(),
      category: z.enum(['character', 'place', 'term', 'skill', 'honorific']),
      notes: z.string().nullable(),
      importance: z.number().int(),
    })
  ),
  styleGuide: z.string().nullable(),
});

export type ReaderPayload = z.infer<typeof readerPayloadSchema>;
