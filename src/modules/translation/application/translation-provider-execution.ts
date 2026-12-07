import { logger } from '@/lib/logger';
import type { JobExecutionGuard } from '@/modules/jobs/application/job-queue';
import { JobLeaseLostError } from '@/modules/jobs/domain/job-lease-lost-error';
import type {
  TranslationProvider,
  TranslationRequest,
  TranslationResult,
} from '../domain/provider';

import { codePointBoundaryBefore, sliceTranslationTail } from '../domain/translation-text-boundary';
import { encodeIndexedLines } from '../domain/indexed-lines';
import { buildSurgicalMissingLineRepair } from './repair-translation';

export const MAX_TRANSLATION_SPLIT_DEPTH = 3;

export interface TruncationSourceSplit {
  first: string;
  second: string;
  separator: string;
}

type TranslationUsageMetric =
  | 'inputTokens'
  | 'outputTokens'
  | 'cacheHitTokens'
  | 'cacheWriteTokens'
  | 'cacheMissTokens'
  | 'reasoningTokens';

export function combineConsistentReturnedModelName(
  results: TranslationResult[]
): string | undefined {
  const values = results.map((result) => result.returnedModelName);
  if (!values.every((value): value is string => typeof value === 'string')) {
    return undefined;
  }
  const [first] = values;
  return first && values.every((value) => value === first) ? first : undefined;
}

export function combineCompleteTranslationUsage(
  results: TranslationResult[]
): Partial<Record<TranslationUsageMetric, number>> {
  const metrics: TranslationUsageMetric[] = [
    'inputTokens',
    'outputTokens',
    'cacheHitTokens',
    'cacheWriteTokens',
    'cacheMissTokens',
    'reasoningTokens',
  ];
  return Object.fromEntries(
    metrics.flatMap((metric) => {
      const values = results.map((result) => result[metric]);
      if (!values.every((value): value is number => typeof value === 'number')) {
        return [];
      }
      return [[metric, values.reduce((total, value) => total + value, 0)]];
    })
  );
}

export function splitSourceForTruncation(text: string): TruncationSourceSplit | null {
  if (text.length < 200) return null;

  const midpoint = text.length / 2;
  const boundaries = [...text.matchAll(/\n+/g)]
    .map((match) => ({
      start: match.index!,
      end: match.index! + match[0].length,
    }))
    .filter((boundary) => boundary.start >= midpoint / 2 && boundary.end <= midpoint * 1.5)
    .sort((left, right) => Math.abs(left.start - midpoint) - Math.abs(right.start - midpoint));
  const boundary = boundaries[0];
  if (boundary) {
    return {
      first: text.slice(0, boundary.start),
      second: text.slice(boundary.end),
      separator: text.slice(boundary.start, boundary.end),
    };
  }

  const mid = codePointBoundaryBefore(text, Math.ceil(text.length / 2));
  return {
    first: text.slice(0, mid),
    second: text.slice(mid),
    separator: '',
  };
}

export async function callTranslationProviderWithJobGuard(
  provider: TranslationProvider,
  request: TranslationRequest,
  contextSummary?: string,
  jobGuard?: JobExecutionGuard
): Promise<TranslationResult> {
  await jobGuard?.assertLease();
  const result = await provider.translate(request, contextSummary);
  await jobGuard?.assertLease();
  return result;
}

export function hasUnresolvedTruncation(
  result: Pick<TranslationResult, 'finishReason' | 'truncationRecovered'>
): boolean {
  return result.finishReason === 'length' && result.truncationRecovered !== true;
}

/** Preserves the initial length finish reason even when all child requests finish normally. */
export async function translateWithTruncationRecovery(
  provider: TranslationProvider,
  request: TranslationRequest,
  contextSummary: string | undefined,
  jobGuard?: JobExecutionGuard,
  depth = 0
): Promise<TranslationResult> {
  const result = await callTranslationProviderWithJobGuard(
    provider,
    request,
    contextSummary,
    jobGuard
  );
  if (
    !hasUnresolvedTruncation(result) ||
    request.sectionMarkers ||
    request.repairInstructions ||
    depth >= MAX_TRANSLATION_SPLIT_DEPTH
  ) {
    return result;
  }

  const split = splitSourceForTruncation(request.sourceText);
  if (!split) return result;

  logger.warn('Splitting source on finish_reason=length', {
    model: provider.modelName,
    sourceChars: request.sourceText.length,
    depth,
    chunkLabel: request.chunkLabel,
  });

  const repairChildIfNeeded = async (
    childSource: string,
    childResult: TranslationResult
  ): Promise<{ result: TranslationResult; extra?: TranslationResult }> => {
    if (hasUnresolvedTruncation(childResult) || !childResult.missingIndexedLineIds?.length) {
      return { result: childResult };
    }
    const plan = buildSurgicalMissingLineRepair(
      childSource,
      childResult.translatedText,
      childResult.missingIndexedLineIds,
      request.activeReference
    );
    if (!plan) return { result: childResult };
    try {
      const patchRes = await callTranslationProviderWithJobGuard(
        provider,
        plan.request,
        undefined,
        jobGuard
      );
      const patched = plan.apply(patchRes.translatedText, patchRes.finishReason);
      if (patched) {
        return {
          result: {
            ...childResult,
            translatedText: patched,
            missingIndexedLineIds: undefined,
          },
          extra: patchRes,
        };
      }
      return { result: childResult, extra: patchRes };
    } catch (err) {
      if (err instanceof JobLeaseLostError) throw err;
      return { result: childResult };
    }
  };

  const firstAttempt = await translateWithTruncationRecovery(
    provider,
    { ...request, sourceText: split.first },
    contextSummary,
    jobGuard,
    depth + 1
  );
  const firstRepaired = await repairChildIfNeeded(split.first, firstAttempt);
  const firstResult = firstRepaired.result;

  const secondAttempt = await translateWithTruncationRecovery(
    provider,
    {
      ...request,
      sourceText: split.second,
      previousChunkSourceTail: sliceTranslationTail(`${split.first}${split.separator}`),
      previousChunkTranslation: sliceTranslationTail(firstResult.translatedText),
    },
    contextSummary,
    jobGuard,
    depth + 1
  );
  const secondRepaired = await repairChildIfNeeded(split.second, secondAttempt);
  const secondResult = secondRepaired.result;

  const firstNonBlankCount = encodeIndexedLines(split.first).nonBlankIndices.length;
  const rightChildSharesParentLine =
    !split.separator.includes('\n') &&
    (split.first.split('\n').at(-1)?.trim().length ?? 0) > 0 &&
    (split.second.split('\n')[0]?.trim().length ?? 0) > 0;
  const rightChildLineIdOffset = rightChildSharesParentLine
    ? Math.max(0, firstNonBlankCount - 1)
    : firstNonBlankCount;
  const combinedMissingIds = [
    ...new Set([
      ...(firstResult.missingIndexedLineIds ?? []),
      ...(secondResult.missingIndexedLineIds ?? []).map((id) => id + rightChildLineIdOffset),
    ]),
  ].sort((a, b) => a - b);

  const allResults = [
    result,
    firstResult,
    ...(firstRepaired.extra ? [firstRepaired.extra] : []),
    secondResult,
    ...(secondRepaired.extra ? [secondRepaired.extra] : []),
  ];
  const usage = combineCompleteTranslationUsage(allResults);
  return {
    translatedText: `${firstResult.translatedText}${split.separator}${secondResult.translatedText}`,
    ...(combinedMissingIds.length > 0 ? { missingIndexedLineIds: combinedMissingIds } : {}),
    provider: result.provider,
    modelName: result.modelName,
    returnedModelName: combineConsistentReturnedModelName(allResults),
    ...usage,
    finishReason: 'length',
    truncationRecovered:
      !hasUnresolvedTruncation(firstResult) && !hasUnresolvedTruncation(secondResult),
  };
}
