import { logger } from '@/lib/logger';
import type { JobExecutionGuard } from '@/modules/jobs/application/job-queue';
import {
  collectGlossaryEvidence,
  glossaryKey,
  glossaryReviewContext,
  mentionsExternalTitle,
  type GlossaryEvidenceEpisode,
} from '../domain/glossary-evidence';
import {
  glossaryReviewAvailable,
  glossaryOfficialTitleLookupAvailable,
  glossaryReviewModelName,
  reviewGlossaryCandidates,
  verifyOfficialGlossaryTitle,
} from '../infra/glossary-review-client';
import type { GlossaryEntryInput } from './glossary-entries';
import { shouldSuggestGlossaryTerm } from './validate-terms';

export const AUTOMATIC_GLOSSARY_REVIEW_LIMIT = 8;
export const GLOSSARY_WEB_LOOKUP_LIMIT = 2;

export async function prepareGlossarySuggestions(
  input: GlossaryEntryInput[],
  episodes: readonly GlossaryEvidenceEpisode[],
  guard?: JobExecutionGuard,
  limits = { review: AUTOMATIC_GLOSSARY_REVIEW_LIMIT, web: GLOSSARY_WEB_LOOKUP_LIMIT }
) {
  const byTerm = new Map<string, GlossaryEntryInput>();
  for (const candidate of input) {
    const key = glossaryKey(candidate.termJa);
    const sourceEvidence = collectGlossaryEvidence(candidate, episodes);
    const authorReading = sourceEvidence.occurrences.some((row) => Boolean(row.ruby));
    if (
      byTerm.has(key) ||
      !sourceEvidence.occurrences.length ||
      !shouldSuggestGlossaryTerm({
        ...candidate,
        importance: candidate.importance ?? 3,
        authorReading,
      })
    )
      continue;
    byTerm.set(key, { ...candidate, sourceEvidence });
  }
  const entries = [...byTerm.values()];
  if (!entries.length || !limits.review || !glossaryReviewAvailable('deepseek')) return entries;

  const candidates = entries
    .map((entry, id) => {
      const evidence = entry.sourceEvidence!;
      const official = mentionsExternalTitle(entry.termJa, evidence);
      const rubyConflict = evidence.occurrences.some(
        (row) => row.ruby && entry.reading && glossaryKey(row.ruby) !== glossaryKey(entry.reading)
      );
      const unpaired = evidence.occurrences.every(
        (row) => !row.ko || !glossaryKey(row.ko).includes(glossaryKey(entry.termKo))
      );
      return {
        id,
        entry,
        evidence,
        official,
        priority: official ? 3 : rubyConflict ? 2 : unpaired ? 1 : 0,
      };
    })
    .filter((item) => item.priority > 0)
    .sort((a, b) => b.priority - a.priority)
    .slice(0, limits.review);

  if (!candidates.length) return entries;
  let verdicts: Awaited<ReturnType<typeof reviewGlossaryCandidates>>;
  try {
    await guard?.assertLease();
    verdicts = await reviewGlossaryCandidates(
      'validate',
      candidates.map(({ id, entry, evidence }) => ({
        id,
        termJa: entry.termJa,
        termKo: entry.termKo,
        reading: entry.reading,
        category: entry.category,
        occurrences: glossaryReviewContext(evidence),
      }))
    );
  } catch (error) {
    await guard?.assertLease();
    logger.warn('Extra glossary review failed; keeping corpus-grounded suggestions', {
      errorType: error instanceof Error ? error.name : 'unknown',
    });
    return entries;
  }
  await guard?.assertLease();

  const omitted = new Set<number>();
  let searches = 0;
  for (const { id, entry, evidence, official } of candidates) {
    const verdict = verdicts.get(id);
    if (!verdict) continue;
    if (verdict.decision === 'trivial' && !evidence.occurrences.some((row) => row.ruby)) {
      omitted.add(id);
      continue;
    }
    let source;
    if (
      verdict.decision === 'external_title' &&
      official &&
      searches < limits.web &&
      glossaryOfficialTitleLookupAvailable()
    ) {
      searches += 1;
      await guard?.assertLease();
      try {
        source = await verifyOfficialGlossaryTitle(entry.termJa);
      } catch (error) {
        logger.warn('Official glossary title lookup could not be verified', {
          errorType: error instanceof Error ? error.name : 'unknown',
        });
      }
      await guard?.assertLease();
    }
    if (source) entry.termKo = source.termKo;
    evidence.review = {
      modelName: glossaryReviewModelName('deepseek'),
      decision: verdict.decision === 'keep' || source ? 'keep' : 'needs_review',
      reason: verdict.reason,
      source,
    };
  }
  return entries.filter((_, index) => !omitted.has(index));
}
