import { buildResidueRepair, RESIDUE_POLICY } from '../domain/script-residue';
import { createHash } from 'node:crypto';
import {
  countRetryableIssues,
  findMissedGlossaryTerms,
  shouldRetryTranslation,
  validateTranslation,
} from './quality-validation';
import {
  buildStructuralRetryDiagnostics,
  buildSurgicalGlossaryRepair,
  buildSurgicalMissingLineRepair,
  countChunkRepairableIssues,
  isTerminalRepairFinishReason,
  shouldAdoptGlossaryRepair,
} from './repair-translation';
import { renderChunkActiveReference } from './translation-context-pack';
import {
  EPISODE_CHUNK_THRESHOLD,
  EPISODE_TARGET_CHUNK_SIZE,
  reassembleChunks,
  splitIntoChunks,
} from './chunk-episode';
import type { TranslationProvider, TranslationResult } from '../domain/provider';
import type { TranslationRuntimeProviderKind } from '../domain/provider-routing';
import { getTranslationLineStructure, hasMatchingLineStructure } from '../domain/line-structure';
import { BENCHMARK_PROMPT_CONTRACT, DEFAULT_GLOBAL_PROMPT } from '../domain/default-prompt';
import {
  TRANSLATION_CHUNK_POLICY_VERSION,
  sliceTranslationTail,
} from '../domain/translation-text-boundary';
import {
  MAX_TRANSLATION_SPLIT_DEPTH,
  combineConsistentReturnedModelName,
  hasUnresolvedTruncation,
  translateWithTruncationRecovery,
} from './translation-provider-execution';

export const BENCHMARK_ARTIFACT_VERSION = 'translation-benchmark-v2' as const;
export const BENCHMARK_PIPELINE_CONTRACT_VERSION = 'translation-pipeline-contract-v5' as const;

export const BENCHMARK_CHUNKING_CONTRACT = {
  version: TRANSLATION_CHUNK_POLICY_VERSION,
  thresholdChars: EPISODE_CHUNK_THRESHOLD,
  targetChunkChars: EPISODE_TARGET_CHUNK_SIZE,
  overlapTailChars: 500,
  truncationRecoveryMaxDepth: MAX_TRANSLATION_SPLIT_DEPTH,
  reassembly: 'source-separator-v1',
} as const;

export interface BenchmarkModelInvocationProfile {
  modelName: string;
  expectedProvider: TranslationRuntimeProviderKind;
  requestedReasoning: 'off' | 'low' | 'high' | 'xhigh';
  providerEffectiveReasoning: 'off' | 'low' | 'medium' | 'high' | 'max' | null;
  configuredMaxTokens: number;
  openRouterProviderHint: string[] | null;
}

export interface BenchmarkPipelineContract {
  contractVersion: typeof BENCHMARK_PIPELINE_CONTRACT_VERSION;
  lineSegmentContract: 'single-newline-v1';
  chunking: typeof BENCHMARK_CHUNKING_CONTRACT;
  prompt: {
    descriptor: typeof BENCHMARK_PROMPT_CONTRACT;
    defaultGlobalPromptSnapshot: string;
  };
  invocationProfiles: BenchmarkModelInvocationProfile[];
  repair?: {
    structural: boolean;
    glossaryTermsSha256: string | null;
    scriptResiduePolicy?: string;
  };
  fingerprint: string;
}

export interface BenchmarkEpisodeInput {
  id: string;
  episodeNumber: number;
  titleJa: string | null;
  sourceText: string;
  prefaceText?: string | null;
  afterwordText?: string | null;
}

export interface BenchmarkSample {
  id: string;
  episodeNumber: number;
  titleJa: string | null;
  sourceText: string;
  sourceChars: number;
  sampledSourceChars: number;
  sourceTruncated: boolean;
  hasAuthorNotes: boolean;
  reason: 'early' | 'middle' | 'late' | 'long' | 'spread';
}

export interface BenchmarkManifest {
  schemaVersion: typeof BENCHMARK_ARTIFACT_VERSION;
  novelId: string;
  generatedAt: string;
  execute: boolean;
  models: string[];
  samples: BenchmarkSample[];
  pipeline: BenchmarkPipelineContract;
}

export interface BenchmarkChunkPlanEntry {
  index: number;
  sourceChars: number;
  startLineIndex: number;
  endLineIndex: number;
  separatorAfterSha256: string;
  overlapSourceTailChars: number;
}

export interface BenchmarkExecutionArtifact {
  sourceTruncated: boolean;
  chunkCount: number;
  chunkPlan: BenchmarkChunkPlanEntry[];
  chunkFinishReasons: Array<string | null>;
  sourceLineCount: number;
  sourceBlankLineIndexes: number[];
  sourceStartsWithNewline: boolean;
  sourceEndsWithNewline: boolean;
  translatedLineCount: number;
  translatedBlankLineIndexes: number[];
  translatedStartsWithNewline: boolean;
  translatedEndsWithNewline: boolean;
  lineStructureMatches: boolean;
  usageComplete: boolean;
  repair?: BenchmarkRepairArtifact;
}

/**
 * Glossary repair measurement uses the caller’s terms so runs remain independent of live
 * glossary state.
 */
export interface BenchmarkRepairPolicy {
  structural: boolean;
  glossaryTerms?: Array<{ termJa: string; termKo: string }>;
}

export interface BenchmarkRepairArtifact {
  mode: 'none' | 'structural' | 'glossary' | 'both';
  structuralAttempted: boolean;
  structuralAdopted: boolean;
  structuralIssuesBefore: number;
  structuralIssuesAfter: number | null;
  chunkRepairAttempts: number;
  chunkRepairAdoptions: number;
  glossaryAttempted: boolean;
  glossaryAdopted: boolean;
  glossaryMissedBefore: string[];
  glossaryMissedAfter: string[] | null;
  extraCalls: number;
  extraInputTokens: number | null;
  extraOutputTokens: number | null;
}

export interface ProductionShapedBenchmarkResult {
  result: TranslationResult;
  artifact: BenchmarkExecutionArtifact;
}

export function buildBenchmarkChunkPlan(sourceText: string): BenchmarkChunkPlanEntry[] {
  return splitIntoChunks(sourceText).map((chunk) => ({
    index: chunk.index,
    sourceChars: chunk.text.length,
    startLineIndex: chunk.startLineIndex,
    endLineIndex: chunk.endLineIndex,
    separatorAfterSha256: stableTextHash(chunk.separatorAfter),
    overlapSourceTailChars: chunk.overlapSourceTail?.length ?? 0,
  }));
}

export function selectBenchmarkSamples(
  episodes: BenchmarkEpisodeInput[],
  options?: {
    limit?: number;
    maxSourceChars?: number;
  }
): BenchmarkSample[] {
  const limit = Math.max(1, options?.limit ?? 8);
  const maxSourceChars = Math.max(1000, options?.maxSourceChars ?? 12_000);
  const usable = episodes
    .filter((episode) => episode.sourceText.trim().length > 0)
    .sort((left, right) => left.episodeNumber - right.episodeNumber);
  if (usable.length === 0) return [];

  const picked = new Map<string, BenchmarkSample>();
  const add = (episode: BenchmarkEpisodeInput, reason: BenchmarkSample['reason']) => {
    if (picked.size >= limit || picked.has(episode.id)) return;
    picked.set(episode.id, {
      id: episode.id,
      episodeNumber: episode.episodeNumber,
      titleJa: episode.titleJa,
      sourceText: episode.sourceText.slice(0, maxSourceChars),
      sourceChars: episode.sourceText.length,
      sampledSourceChars: Math.min(episode.sourceText.length, maxSourceChars),
      sourceTruncated: episode.sourceText.length > maxSourceChars,
      hasAuthorNotes: !!episode.prefaceText?.trim() || !!episode.afterwordText?.trim(),
      reason,
    });
  };

  add(usable[0], 'early');
  add(usable[Math.floor(usable.length / 2)], 'middle');
  add(usable[usable.length - 1], 'late');
  add(
    [...usable].sort((left, right) => right.sourceText.length - left.sourceText.length)[0],
    'long'
  );

  if (picked.size < limit) {
    const step = usable.length / limit;
    for (let i = 0; i < limit && picked.size < limit; i++) {
      add(usable[Math.min(usable.length - 1, Math.floor(i * step))], 'spread');
    }
  }

  return [...picked.values()].sort((left, right) => left.episodeNumber - right.episodeNumber);
}

export function buildBenchmarkManifest(input: {
  novelId: string;
  models: string[];
  samples: BenchmarkSample[];
  execute: boolean;
  invocationProfiles: BenchmarkModelInvocationProfile[];
  generatedAt?: string;
  repair?: BenchmarkRepairPolicy;
}): BenchmarkManifest {
  const models = input.models.map((model) => model.trim());
  const invocationProfiles = normalizeInvocationProfiles(models, input.invocationProfiles);
  const pipelineWithoutFingerprint = {
    contractVersion: BENCHMARK_PIPELINE_CONTRACT_VERSION,
    lineSegmentContract: 'single-newline-v1' as const,
    chunking: BENCHMARK_CHUNKING_CONTRACT,
    prompt: {
      descriptor: BENCHMARK_PROMPT_CONTRACT,
      defaultGlobalPromptSnapshot: defaultGlobalPromptSnapshot(),
    },
    invocationProfiles,
    ...(input.repair ? { repair: describeBenchmarkRepair(input.repair) } : {}),
  };
  return {
    schemaVersion: BENCHMARK_ARTIFACT_VERSION,
    novelId: input.novelId,
    generatedAt: input.generatedAt ?? new Date().toISOString(),
    execute: input.execute,
    models,
    samples: input.samples,
    pipeline: {
      ...pipelineWithoutFingerprint,
      fingerprint: benchmarkPipelineFingerprint(pipelineWithoutFingerprint),
    },
  };
}

function describeBenchmarkRepair(repair: BenchmarkRepairPolicy) {
  const terms = (repair.glossaryTerms ?? [])
    .map(({ termJa, termKo }) => JSON.stringify([termJa, termKo]))
    .sort();
  return {
    structural: repair.structural,
    ...(repair.structural ? { scriptResiduePolicy: RESIDUE_POLICY } : {}),
    glossaryTermsSha256: terms.length > 0 ? stableTextHash(JSON.stringify(terms)) : null,
  };
}

export function defaultGlobalPromptSnapshot(): string {
  const fingerprint = createHash('sha256').update(DEFAULT_GLOBAL_PROMPT).digest('hex');
  return `default-global-prompt:sha256:${fingerprint}`;
}

export function benchmarkPipelineFingerprint(
  input: Omit<BenchmarkPipelineContract, 'fingerprint'>
): string {
  return `sha256:${createHash('sha256').update(JSON.stringify(input)).digest('hex')}`;
}

function normalizeInvocationProfiles(
  models: string[],
  profiles: BenchmarkModelInvocationProfile[]
): BenchmarkModelInvocationProfile[] {
  const modelSet = new Set(models);
  if (models.length === 0 || modelSet.size !== models.length || models.some((model) => !model)) {
    throw new Error('Benchmark manifest requires unique non-empty model names');
  }
  if (profiles.length !== models.length) {
    throw new Error('Benchmark manifest requires one invocation profile for every model');
  }
  const byModel = new Map<string, BenchmarkModelInvocationProfile>();
  for (const profile of profiles) {
    const modelName = profile.modelName.trim();
    if (!modelSet.has(modelName) || byModel.has(modelName)) {
      throw new Error('Benchmark manifest invocation profiles must match the model set exactly');
    }
    if (!Number.isInteger(profile.configuredMaxTokens) || profile.configuredMaxTokens <= 0) {
      throw new Error(`Benchmark invocation profile has invalid max tokens for ${modelName}`);
    }
    byModel.set(modelName, {
      ...profile,
      modelName,
      openRouterProviderHint: profile.openRouterProviderHint
        ? [...profile.openRouterProviderHint].sort()
        : null,
    });
  }
  return models.map((model) => byModel.get(model)!);
}

export async function runProductionShapedBenchmark(input: {
  sample: BenchmarkSample;
  provider: TranslationProvider;
  contextSummary?: string;
  repair?: BenchmarkRepairPolicy;
}): Promise<ProductionShapedBenchmarkResult> {
  const chunks = splitIntoChunks(input.sample.sourceText);
  const isChunked = chunks.length > 1;
  const structuralEnabled = input.repair?.structural === true;
  const glossaryTerms = input.repair?.glossaryTerms?.length
    ? input.repair.glossaryTerms
    : undefined;
  const activeReferenceFor = (text: string) =>
    glossaryTerms
      ? renderChunkActiveReference({
          sourceText: text,
          confirmedTerms: glossaryTerms.map((term) => ({
            termJa: term.termJa,
            termKo: term.termKo,
            category: 'character',
            importance: 3,
          })),
        })
      : undefined;

  const translatedChunks: string[] = [];
  const results: TranslationResult[] = [];
  const extraResults: TranslationResult[] = [];
  const chunkFinishReasons: Array<string | null> = [];
  let previousChunkTranslation: string | undefined;

  let chunkRepairAttempts = 0;
  let chunkRepairAdoptions = 0;

  const repairMissingLinesIfNeeded = async (
    sourceText: string,
    result: TranslationResult,
    activeReference?: string
  ): Promise<TranslationResult> => {
    if (
      !structuralEnabled ||
      hasUnresolvedTruncation(result) ||
      !result.missingIndexedLineIds?.length
    ) {
      return result;
    }
    const missingPlan = buildSurgicalMissingLineRepair(
      sourceText,
      result.translatedText,
      result.missingIndexedLineIds,
      activeReference
    );
    if (!missingPlan) return result;
    try {
      const patchResult = await input.provider.translate(missingPlan.request);
      extraResults.push(patchResult);
      const patched = missingPlan.apply(patchResult.translatedText, patchResult.finishReason);
      return patched
        ? { ...result, translatedText: patched, missingIndexedLineIds: undefined }
        : result;
    } catch {
      return result;
    }
  };

  const finalChunkResults: TranslationResult[] = [];
  for (const chunk of chunks) {
    const chunkLabel = isChunked ? `${chunk.index + 1}/${chunk.total}` : undefined;
    const chunkActiveRef = activeReferenceFor(chunk.text);
    let result = await translateWithTruncationRecovery(
      input.provider,
      {
        sourceText: chunk.text,
        sourceLanguage: 'ja',
        targetLanguage: 'ko',
        previousChunkSourceTail: chunk.overlapSourceTail,
        previousChunkTranslation,
        chunkLabel,
        activeReference: chunkActiveRef,
      },
      input.contextSummary
    );

    results.push(result);
    result = await repairMissingLinesIfNeeded(chunk.text, result, chunkActiveRef);
    if (structuralEnabled && isChunked) {
      const chunkInitialWarnings = validateTranslation({
        sourceText: chunk.text,
        translatedText: result.translatedText,
        chunkCount: null,
        confirmedTerms: glossaryTerms,
      });
      const issuesBefore =
        countChunkRepairableIssues(chunk.text, result.translatedText) +
        (result.missingIndexedLineIds?.length ? 1 : 0);
      if (issuesBefore > 0) {
        chunkRepairAttempts += 1;
        const retryDiagnostics = buildStructuralRetryDiagnostics(
          chunk.text,
          result.translatedText,
          chunkInitialWarnings
        );
        let retryResult = await translateWithTruncationRecovery(
          input.provider,
          {
            sourceText: chunk.text,
            sourceLanguage: 'ja',
            targetLanguage: 'ko',
            previousChunkSourceTail: chunk.overlapSourceTail,
            previousChunkTranslation,
            chunkLabel,
            activeReference: chunkActiveRef,
            retryDiagnostics: retryDiagnostics || undefined,
            temperatureOverride: 0.5,
          },
          input.contextSummary
        );
        extraResults.push(retryResult);
        retryResult = await repairMissingLinesIfNeeded(chunk.text, retryResult, chunkActiveRef);
        const issuesAfter =
          countChunkRepairableIssues(chunk.text, retryResult.translatedText) +
          (retryResult.missingIndexedLineIds?.length ? 1 : 0);
        if (
          retryResult.translatedText.trim() &&
          !hasUnresolvedTruncation(retryResult) &&
          !retryResult.missingIndexedLineIds?.length &&
          (hasUnresolvedTruncation(result) ||
            Boolean(result.missingIndexedLineIds?.length) ||
            issuesAfter < issuesBefore)
        ) {
          chunkRepairAdoptions += 1;
          result = retryResult;
        }
      }
    }

    finalChunkResults.push(result);
    chunkFinishReasons.push(result.finishReason ?? null);
    translatedChunks.push(result.translatedText);
    previousChunkTranslation = sliceTranslationTail(result.translatedText);
  }

  let translatedText = reassembleChunks(translatedChunks, chunks);

  let structuralAttempted = false;
  let structuralAdopted = false;
  let structuralIssuesBefore = 0;
  let structuralIssuesAfter: number | null = null;
  let glossaryAttempted = false;
  let glossaryAdopted = false;
  let glossaryMissedBefore: string[] = [];
  let glossaryMissedAfter: string[] | null = null;

  if (!isChunked) {
    let warnings = validateTranslation({
      sourceText: input.sample.sourceText,
      translatedText,
      chunkCount: null,
      confirmedTerms: glossaryTerms,
    });
    let hadApiTruncation = finalChunkResults.some(
      (r) => hasUnresolvedTruncation(r) || Boolean(r.missingIndexedLineIds?.length)
    );

    if (
      structuralEnabled &&
      shouldRetryTranslation({
        warnings,
        hadApiTruncation,
        isChunked: false,
        attempt: 0,
      })
    ) {
      structuralAttempted = true;
      structuralIssuesBefore = countRetryableIssues(warnings, hadApiTruncation);
      const retryDiagnostics = buildStructuralRetryDiagnostics(
        input.sample.sourceText,
        translatedText,
        warnings
      );
      const retryActiveRef = activeReferenceFor(input.sample.sourceText);
      let retryResult = await translateWithTruncationRecovery(
        input.provider,
        {
          sourceText: input.sample.sourceText,
          sourceLanguage: 'ja',
          targetLanguage: 'ko',
          activeReference: retryActiveRef,
          retryDiagnostics: retryDiagnostics || undefined,
          temperatureOverride: 0.5,
        },
        input.contextSummary
      );
      extraResults.push(retryResult);
      retryResult = await repairMissingLinesIfNeeded(
        input.sample.sourceText,
        retryResult,
        retryActiveRef
      );
      const retryWarnings = validateTranslation({
        sourceText: input.sample.sourceText,
        translatedText: retryResult.translatedText,
        chunkCount: null,
        confirmedTerms: glossaryTerms,
      });
      const retryTruncated =
        hasUnresolvedTruncation(retryResult) || Boolean(retryResult.missingIndexedLineIds?.length);
      structuralIssuesAfter = countRetryableIssues(retryWarnings, retryTruncated);
      if (
        retryResult.translatedText.trim() &&
        !retryTruncated &&
        (hadApiTruncation || structuralIssuesAfter < structuralIssuesBefore)
      ) {
        structuralAdopted = true;
        hadApiTruncation = false;
        translatedText = retryResult.translatedText;
        warnings = retryWarnings;
      }
    }

    if (glossaryTerms && !hadApiTruncation) {
      const missedTerms = findMissedGlossaryTerms(
        input.sample.sourceText,
        translatedText,
        glossaryTerms
      );
      glossaryMissedBefore = missedTerms.map((term) => term.termJa);
      const surgicalPlan = buildSurgicalGlossaryRepair(
        input.sample.sourceText,
        translatedText,
        missedTerms,
        glossaryTerms
      );
      if (surgicalPlan) {
        glossaryAttempted = true;
        const surgicalResult = await input.provider.translate(surgicalPlan.request);
        extraResults.push(surgicalResult);
        const repairFinishReason = surgicalResult.finishReason;
        const candidateText =
          surgicalPlan.apply(surgicalResult.translatedText, repairFinishReason) ?? translatedText;
        const repairedWarnings = validateTranslation({
          sourceText: input.sample.sourceText,
          translatedText: candidateText,
          chunkCount: null,
          confirmedTerms: glossaryTerms,
        });
        glossaryMissedAfter = findMissedGlossaryTerms(
          input.sample.sourceText,
          candidateText,
          glossaryTerms
        ).map((term) => term.termJa);
        if (
          shouldAdoptGlossaryRepair({
            missedBefore: glossaryMissedBefore.length,
            missedAfter: glossaryMissedAfter.length,
            originalWarnings: warnings,
            repairedWarnings,
            retryHadApiTruncation: !isTerminalRepairFinishReason(repairFinishReason),
          })
        ) {
          glossaryAdopted = true;
          translatedText = candidateText;
        }
      }
    }
  }

  if (structuralEnabled) {
    const plan = buildResidueRepair(
      { body: input.sample.sourceText, preface: null, afterword: null },
      { body: translatedText, preface: null, afterword: null }
    );
    if (plan) {
      const result = await input.provider.translate(plan.request);
      extraResults.push(result);
      const revised = plan.apply(result.translatedText, result.finishReason);
      if (revised?.body) translatedText = revised.body;
    }
  }
  const finalResult = combineChunkResults([...results, ...extraResults], translatedText);
  const sourceStructure = getTranslationLineStructure(input.sample.sourceText);
  const translatedStructure = getTranslationLineStructure(translatedText);
  const repairEnabled = structuralEnabled || !!glossaryTerms;

  return {
    result: finalResult,
    artifact: {
      sourceTruncated: input.sample.sourceTruncated,
      chunkCount: chunks.length,
      chunkPlan: buildBenchmarkChunkPlan(input.sample.sourceText),
      chunkFinishReasons,
      sourceLineCount: sourceStructure.lineCount,
      sourceBlankLineIndexes: sourceStructure.blankLineIndexes,
      sourceStartsWithNewline: sourceStructure.startsWithNewline,
      sourceEndsWithNewline: sourceStructure.endsWithNewline,
      translatedLineCount: translatedStructure.lineCount,
      translatedBlankLineIndexes: translatedStructure.blankLineIndexes,
      translatedStartsWithNewline: translatedStructure.startsWithNewline,
      translatedEndsWithNewline: translatedStructure.endsWithNewline,
      lineStructureMatches: hasMatchingLineStructure(input.sample.sourceText, translatedText),
      usageComplete:
        results.every(
          (result) =>
            typeof result.inputTokens === 'number' && typeof result.outputTokens === 'number'
        ) &&
        extraResults.every(
          (result) =>
            typeof result.inputTokens === 'number' && typeof result.outputTokens === 'number'
        ),
      repair: {
        mode: !repairEnabled
          ? 'none'
          : structuralEnabled && glossaryTerms
            ? 'both'
            : structuralEnabled
              ? 'structural'
              : 'glossary',
        structuralAttempted,
        structuralAdopted,
        structuralIssuesBefore,
        structuralIssuesAfter,
        chunkRepairAttempts,
        chunkRepairAdoptions,
        glossaryAttempted,
        glossaryAdopted,
        glossaryMissedBefore,
        glossaryMissedAfter,
        extraCalls: extraResults.length,
        extraInputTokens: extraResults.every((result) => typeof result.inputTokens === 'number')
          ? extraResults.reduce((total, result) => total + (result.inputTokens ?? 0), 0)
          : null,
        extraOutputTokens: extraResults.every((result) => typeof result.outputTokens === 'number')
          ? extraResults.reduce((total, result) => total + (result.outputTokens ?? 0), 0)
          : null,
      },
    },
  };
}

export function buildBenchmarkMessages(sample: BenchmarkSample) {
  return [
    {
      role: 'system',
      content:
        'You are a professional Japanese-to-Korean web novel translator. Translate naturally, preserve paragraph breaks, use confirmed glossary mappings first, otherwise use established Korean name forms or consistent natural Hangul transliteration, and output only Korean translation text. Preserve Japanese script only when intentionally quoted or stylized by the source.',
    },
    {
      role: 'user',
      content: `Episode ${sample.episodeNumber}${sample.titleJa ? `: ${sample.titleJa}` : ''}\n\n${sample.sourceText}`,
    },
  ];
}

export function scoreBenchmarkTranslation(input: {
  sample: BenchmarkSample;
  translatedText: string;
  finishReason?: string;
  chunkCount: number;
  confirmedTerms?: BenchmarkRepairPolicy['glossaryTerms'];
}) {
  const warnings = validateTranslation({
    sourceText: input.sample.sourceText,
    translatedText: input.translatedText,
    chunkCount: input.chunkCount,
    confirmedTerms: input.confirmedTerms,
  });
  return {
    sourceTruncated: input.sample.sourceTruncated,
    warningCount: warnings.length,
    errorCount: warnings.filter((warning) => warning.severity === 'error').length,
    finishReason: input.finishReason ?? null,
    warnings,
  };
}

function stableTextHash(value: string): string {
  return `sha256:${createHash('sha256').update(value).digest('hex')}`;
}

function combineChunkResults(
  results: TranslationResult[],
  translatedText: string
): TranslationResult {
  const first = results[0];
  if (!first) {
    throw new Error('Production-shaped benchmark requires at least one chunk');
  }
  const sum = (
    key: keyof Pick<
      TranslationResult,
      | 'inputTokens'
      | 'outputTokens'
      | 'cacheHitTokens'
      | 'cacheWriteTokens'
      | 'cacheMissTokens'
      | 'reasoningTokens'
    >
  ): number | undefined => {
    const values = results.map((result) => result[key]);
    if (!values.every((value): value is number => typeof value === 'number')) return undefined;
    return values.reduce((total, value) => total + value, 0);
  };
  return {
    translatedText,
    provider: first.provider,
    modelName: first.modelName,
    returnedModelName: combineConsistentReturnedModelName(results),
    inputTokens: sum('inputTokens'),
    outputTokens: sum('outputTokens'),
    cacheHitTokens: sum('cacheHitTokens'),
    cacheWriteTokens: sum('cacheWriteTokens'),
    cacheMissTokens: sum('cacheMissTokens'),
    reasoningTokens: sum('reasoningTokens'),
    finishReason: results.some((result) => result.finishReason === 'length')
      ? 'length'
      : results.at(-1)?.finishReason,
  };
}
