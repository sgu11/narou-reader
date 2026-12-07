import { and, eq, inArray } from 'drizzle-orm';
import type { DatabaseTransaction } from '@/lib/db/client';
import { translations } from '@/lib/db/schema';
import {
  collectGlossaryOccurrenceLinks,
  type GlossaryForm,
  type GlossaryText,
} from '../domain/glossary-usage';
import type { QualityWarning } from './quality-validation';

export interface EditedEdition {
  edition: typeof translations.$inferSelect;
  source: GlossaryText;
  changed: GlossaryText;
}

export class EpisodeTranslationActiveError extends Error {
  constructor() {
    super('An affected episode has a queued or processing translation.');
  }
}

export async function publishEditedEditions(
  tx: DatabaseTransaction,
  plans: readonly EditedEdition[],
  input: {
    fingerprint: string;
    confirmedTerms: readonly GlossaryForm[];
    review: (plan: EditedEdition) => {
      qualityWarnings: QualityWarning[] | null;
      qualityRepair: Record<string, unknown>;
    };
  }
) {
  if (!plans.length) return [];
  const now = new Date();
  const episodeIds = plans.map(({ edition }) => edition.episodeId);
  const scope = and(
    inArray(translations.episodeId, episodeIds),
    eq(translations.targetLanguage, 'ko')
  );
  const [active] = await tx
    .select({ id: translations.id })
    .from(translations)
    .where(and(scope, inArray(translations.status, ['queued', 'processing'])))
    .limit(1);
  if (active) throw new EpisodeTranslationActiveError();

  const replacements = plans.map((plan) => {
    const { edition, source, changed } = plan;
    const { qualityWarnings, qualityRepair } = input.review(plan);
    return {
      episodeId: edition.episodeId,
      targetLanguage: edition.targetLanguage,
      provider: edition.provider,
      modelName: edition.modelName,
      promptVersion: edition.promptVersion,
      promptFingerprint: input.fingerprint,
      sourceChecksum: edition.sourceChecksum,
      status: 'available' as const,
      isCanonical: true,
      replacesTranslationId: edition.id,
      translatedText: changed.body,
      translatedPreface: changed.preface,
      translatedAfterword: changed.afterword,
      chunkCount: edition.chunkCount,
      qualityWarnings,
      qualityRepair: {
        ...(edition.qualityRepair && typeof edition.qualityRepair === 'object'
          ? edition.qualityRepair
          : {}),
        ...qualityRepair,
      },
      glossaryOccurrences: collectGlossaryOccurrenceLinks(source, changed, input.confirmedTerms),
      completedAt: now,
    };
  });

  await tx
    .update(translations)
    .set({ isCanonical: false, updatedAt: now })
    .where(and(scope, eq(translations.isCanonical, true)));

  const receipts: Array<{ episodeId: string; editionId: string }> = [];
  for (let start = 0; start < replacements.length; start += 250) {
    receipts.push(
      ...(await tx
        .insert(translations)
        .values(replacements.slice(start, start + 250))
        .returning({ episodeId: translations.episodeId, editionId: translations.id }))
    );
  }
  return receipts;
}
