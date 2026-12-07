import { and, eq } from 'drizzle-orm';
import { getDb } from '@/lib/db/client';
import { translations } from '@/lib/db/schema';
import type { TranslationAttempt } from '../api/schemas';

type AttemptRow = Pick<
  typeof translations.$inferSelect,
  | 'id'
  | 'status'
  | 'modelName'
  | 'replacesTranslationId'
  | 'processingStartedAt'
  | 'completedAt'
  | 'errorCode'
  | 'errorMessage'
>;

function failureReason(row: AttemptRow): TranslationAttempt['failure'] {
  if (row.status !== 'failed') return null;
  if (row.errorCode === 'CANCELLED') return 'cancelled';
  if (row.errorCode === 'STALE_RECOVERY') return 'interrupted';
  if (row.errorCode === 'RESIDUE_REPAIR_REJECTED') return 'residue_rejected';
  if (row.errorCode === 'RESIDUE_REPAIR_FAILED') return 'residue_failed';
  if (/\b429\b|rate[ -]?limit/i.test(row.errorMessage ?? '')) return 'rate_limited';
  if (row.errorMessage?.includes('incomplete after length-limit')) return 'incomplete';
  return 'translation_error';
}

export function toTranslationAttempt(row: AttemptRow): TranslationAttempt {
  return {
    id: row.id,
    status: row.status,
    modelName: row.modelName,
    replacesTranslationId: row.replacesTranslationId ?? null,
    startedAt: row.processingStartedAt?.toISOString() ?? null,
    completedAt: row.completedAt?.toISOString() ?? null,
    failure: failureReason(row),
  };
}

function episodeTranslation(episodeId: string, id: string) {
  return and(
    eq(translations.id, id),
    eq(translations.episodeId, episodeId),
    eq(translations.targetLanguage, 'ko')
  );
}

export async function getTranslationAttempt(episodeId: string, id: string) {
  const [row] = await getDb()
    .select({
      id: translations.id,
      status: translations.status,
      modelName: translations.modelName,
      replacesTranslationId: translations.replacesTranslationId,
      processingStartedAt: translations.processingStartedAt,
      completedAt: translations.completedAt,
      errorCode: translations.errorCode,
      errorMessage: translations.errorMessage,
    })
    .from(translations)
    .where(episodeTranslation(episodeId, id))
    .limit(1);

  return row ? toTranslationAttempt(row) : null;
}

export async function getTranslationResult(episodeId: string, id: string) {
  const [row] = await getDb()
    .select({
      id: translations.id,
      modelName: translations.modelName,
      translatedText: translations.translatedText,
      translatedPreface: translations.translatedPreface,
      translatedAfterword: translations.translatedAfterword,
    })
    .from(translations)
    .where(and(episodeTranslation(episodeId, id), eq(translations.status, 'available')))
    .limit(1);
  return row ?? null;
}
