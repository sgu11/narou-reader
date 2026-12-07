import { z } from 'zod';
import { GLOSSARY_NAME_CATEGORIES } from '../domain/glossary-entry';

export const requestTranslationInputSchema = z.object({
  targetLanguage: z.literal('ko'),
});

export type RequestTranslationInput = z.infer<typeof requestTranslationInputSchema>;

export const translationRecordSchema = z.object({
  id: z.string().uuid(),
  status: z.enum(['queued', 'processing', 'available', 'failed']),
  translatedText: z.string().nullable(),
  translatedPreface: z.string().nullable(),
  translatedAfterword: z.string().nullable(),
  provider: z.string().nullable(),
  modelName: z.string(),
  errorMessage: z.string().nullable(),
  completedAt: z.string().datetime().nullable(),
});

export type TranslationRecord = z.infer<typeof translationRecordSchema>;

export const translationAttemptSchema = translationRecordSchema
  .pick({ id: true, status: true, modelName: true, completedAt: true })
  .extend({
    startedAt: z.string().datetime().nullable(),
    replacesTranslationId: z.string().uuid().nullable().optional(),
    failure: z
      .enum([
        'rate_limited',
        'cancelled',
        'interrupted',
        'incomplete',
        'residue_rejected',
        'residue_failed',
        'translation_error',
        'missing',
      ])
      .nullable(),
  });

export type TranslationAttempt = z.infer<typeof translationAttemptSchema>;

export const translationResultSchema = translationRecordSchema.pick({
  id: true,
  modelName: true,
  translatedText: true,
  translatedPreface: true,
  translatedAfterword: true,
});

export type TranslationResult = z.infer<typeof translationResultSchema>;

export const translationRequestReceiptSchema = z.object({
  translationId: translationAttemptSchema.shape.id,
  status: translationAttemptSchema.shape.status,
});

export const translationProgressEstimateSchema = z.object({
  progressPercent: z.number().int().min(0).max(100),
  estimatedRemainingMs: z.number().int().nonnegative(),
  estimatedTotalMs: z.number().int().positive(),
  elapsedMs: z.number().int().nonnegative(),
  confidence: z.enum(['low', 'medium', 'high']),
  sampleCount: z.number().int().nonnegative(),
});

export const pendingTranslationSchema = z.object({
  status: z.enum(['queued', 'processing']),
  modelName: z.string(),
  progressEstimate: translationProgressEstimateSchema.nullable(),
});

export const translationStatusResponseSchema = z.object({
  episodeId: z.string().uuid(),
  targetLanguage: z.literal('ko'),
  status: z.enum(['not_requested', 'queued', 'processing', 'available', 'failed']),
  translatedText: z.string().nullable(),
  translatedPreface: z.string().nullable(),
  translatedAfterword: z.string().nullable(),
  provider: z.string().nullable(),
  modelName: z.string().nullable(),
  errorMessage: z.string().nullable(),
  completedAt: z.string().datetime().nullable(),
  pendingTranslation: pendingTranslationSchema.nullable(),
  translations: z.array(translationRecordSchema),
});

export type TranslationStatusResponse = z.infer<typeof translationStatusResponseSchema>;

export const discardEpisodeTranslationInputSchema = z.object({
  translationId: z.string().uuid().optional(),
  modelName: z.string().max(200).optional(),
});

export const discardNovelTranslationsInputSchema = z.object({
  modelName: z.string().max(200).optional(),
});

export const discardTranslationsResponseSchema = z.object({
  deletedCount: z.number().int().nonnegative(),
});

export type DiscardEpisodeTranslationInput = z.infer<typeof discardEpisodeTranslationInputSchema>;
export type DiscardNovelTranslationsInput = z.infer<typeof discardNovelTranslationsInputSchema>;
export type DiscardTranslationsResponse = z.infer<typeof discardTranslationsResponseSchema>;

export const glossaryEntryImportSchema = z.object({
  termJa: z.string().min(1).max(500),
  termKo: z.string().min(1).max(500),
  reading: z.string().max(500).optional(),
  category: z.enum(GLOSSARY_NAME_CATEGORIES),
  notes: z.string().max(1000).optional(),
  sourceEpisodeNumber: z.number().int().positive().optional(),
  status: z.enum(['confirmed', 'suggested', 'rejected']).optional(),
  importance: z.number().int().min(1).max(5).optional(),
  confidence: z.number().min(0).max(1).optional(),
});

export const glossaryImportInputSchema = z.object({
  entries: z.array(glossaryEntryImportSchema).min(1).max(500),
});

export const glossaryEntryCreateSchema = glossaryEntryImportSchema;

export const glossaryEntryUpdateSchema = glossaryEntryImportSchema.partial();

export const glossaryBulkConfirmSchema = z.object({
  minConfidence: z.number().min(0).max(1).optional(),
  entryIds: z.array(z.string().uuid()).min(1).max(500).optional(),
});

export type GlossaryEntryImport = z.infer<typeof glossaryEntryImportSchema>;
export type GlossaryImportInput = z.infer<typeof glossaryImportInputSchema>;
export type GlossaryEntryCreate = z.infer<typeof glossaryEntryCreateSchema>;
