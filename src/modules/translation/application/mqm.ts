import { z } from 'zod';
import {
  getTranslationLineStructure,
  hasMatchingLineStructure,
  splitTranslationLines,
} from '../domain/line-structure';
import {
  BENCHMARK_ARTIFACT_VERSION,
  BENCHMARK_PIPELINE_CONTRACT_VERSION,
  benchmarkPipelineFingerprint,
  buildBenchmarkChunkPlan,
} from './translation-benchmark';
import { cpaReturnedModelMatches } from '../infra/cpa-contract';
import {
  openCodeGoModelId,
  TRANSLATION_RUNTIME_PROVIDER_KINDS,
  type TranslationRuntimeProviderKind,
} from '../domain/provider-routing';

export const MQM_SCHEMA_VERSION = 'mqm-v1' as const;

export function expectedProviderReturnedModelName(
  requestedModelName: string,
  provider: TranslationRuntimeProviderKind
): string {
  if (provider === 'opencode-go')
    return openCodeGoModelId(requestedModelName) ?? requestedModelName;
  return provider === 'deepseek-native' && requestedModelName.startsWith('deepseek/')
    ? requestedModelName.slice('deepseek/'.length)
    : requestedModelName;
}

export function providerReturnedModelMatches(
  requestedModelName: string,
  provider: TranslationRuntimeProviderKind,
  returnedModelName: string
): boolean {
  if (provider === 'cpa') {
    return cpaReturnedModelMatches(requestedModelName, returnedModelName);
  }
  return returnedModelName === expectedProviderReturnedModelName(requestedModelName, provider);
}

export const MQM_SEVERITY_PENALTIES = {
  pass: 0,
  minor: 1,
  major: 5,
  critical: 25,
} as const;

export const mqmSeveritySchema = z.enum(['minor', 'major', 'critical']);
export const mqmCategorySchema = z.enum([
  'accuracy',
  'fluency',
  'terminology',
  'style',
  'locale',
  'other',
]);

const MQM_SUBCATEGORIES = {
  accuracy: ['mistranslation', 'omission', 'addition', 'untranslated'],
  fluency: ['grammar', 'spelling', 'punctuation', 'register'],
  terminology: ['inappropriate', 'inconsistent'],
  style: ['awkward', 'inconsistent', 'source-style'],
  locale: ['convention', 'format', 'culture'],
  other: ['other'],
} as const;

const mqmSpanSchema = z
  .object({
    start: z.number().int().nonnegative(),
    end: z.number().int().positive(),
  })
  .refine((span) => span.end > span.start, 'span end must be greater than start');

export const mqmIssueSchema = z
  .object({
    category: mqmCategorySchema,
    subcategory: z.string().min(1),
    severity: mqmSeveritySchema,
    sourceSpan: mqmSpanSchema.optional(),
    targetSpan: mqmSpanSchema.optional(),
    comment: z.string().max(2_000).optional(),
  })
  .superRefine((issue, context) => {
    const allowed = MQM_SUBCATEGORIES[issue.category] as readonly string[];
    if (!allowed.includes(issue.subcategory)) {
      context.addIssue({
        code: 'custom',
        path: ['subcategory'],
        message: `Unsupported ${issue.category} subcategory: ${issue.subcategory}`,
      });
    }
  });

export type MqmIssue = z.infer<typeof mqmIssueSchema>;

export const mqmReviewerSchema = z.discriminatedUnion('kind', [
  z.object({
    kind: z.literal('human'),
  }),
  z.object({
    kind: z.literal('llm'),
    provider: z.string().min(1),
    route: z.string().min(1),
    modelName: z.string().min(1),
    returnedModelName: z.string().min(1).optional(),
    promptVersion: z.string().min(1),
    reasoningEffort: z.enum(['off', 'low', 'medium', 'high', 'xhigh', 'max', 'unknown']),
  }),
]);

export type MqmReviewer = z.infer<typeof mqmReviewerSchema>;

export const mqmAnnotationSchema = z
  .object({
    schemaVersion: z.literal(MQM_SCHEMA_VERSION),
    type: z.literal('annotation'),
    batchId: z.string().min(1),
    annotationId: z.string().min(1),
    annotatorId: z.string().min(1),
    reviewer: mqmReviewerSchema.default({ kind: 'human' }),
    segmentId: z.string().min(1),
    episodeNumber: z.number().int().nonnegative(),
    segmentIndex: z.number().int().nonnegative(),
    systemLabel: z.string().regex(/^System [A-Z]+$/),
    titleJa: z.string().nullable(),
    sourceText: z.string(),
    sourceContextBefore: z.string().nullable(),
    sourceContextAfter: z.string().nullable(),
    translatedText: z.string(),
    targetContextBefore: z.string().nullable(),
    targetContextAfter: z.string().nullable(),
    status: z.enum(['draft', 'completed', 'adjudicated']),
    issues: z.array(mqmIssueSchema),
    notes: z.string().max(4_000).optional(),
    comparativeRank: z.number().int().positive().optional(),
    annotatedAt: z.string().datetime().optional(),
  })
  .superRefine((annotation, context) => {
    if (annotation.status !== 'draft' && !annotation.annotatedAt) {
      context.addIssue({
        code: 'custom',
        path: ['annotatedAt'],
        message: 'completed and adjudicated annotations require annotatedAt',
      });
    }
    annotation.issues.forEach((issue, issueIndex) => {
      if (issue.sourceSpan && issue.sourceSpan.end > annotation.sourceText.length) {
        context.addIssue({
          code: 'custom',
          path: ['issues', issueIndex, 'sourceSpan', 'end'],
          message: 'sourceSpan end exceeds sourceText length',
        });
      }
      if (issue.targetSpan && issue.targetSpan.end > annotation.translatedText.length) {
        context.addIssue({
          code: 'custom',
          path: ['issues', issueIndex, 'targetSpan', 'end'],
          message: 'targetSpan end exceeds translatedText length',
        });
      }
    });
  });

export type MqmAnnotation = z.infer<typeof mqmAnnotationSchema>;

const mqmBenchmarkWarningSchema = z
  .object({
    code: z.string().min(1),
    message: z.string().optional(),
    severity: z.enum(['info', 'warning', 'error']).optional(),
  })
  .passthrough();

const mqmArtifactQualityWarningSchema = z
  .object({
    code: z.string().min(1),
    message: z.string().min(1),
    severity: z.enum(['info', 'warning', 'error']),
  })
  .passthrough();

type MqmBenchmarkWarning = z.infer<typeof mqmBenchmarkWarningSchema>;

export const mqmSystemTranslationSchema = z.object({
  systemId: z.string().min(1),
  translatedText: z.string().refine((text) => text.trim().length > 0, {
    message: 'system translation must not be blank',
  }),
  sourceLineCount: z.number().int().positive().optional(),
  translatedLineCount: z.number().int().positive().optional(),
  lineStructureMatches: z.boolean().optional(),
  warningCount: z.number().int().nonnegative().optional(),
  errorCount: z.number().int().nonnegative().optional(),
  warnings: z.array(mqmBenchmarkWarningSchema).optional(),
  qualityWarnings: z.array(mqmBenchmarkWarningSchema).optional(),
  provider: z.string().min(1).optional(),
  returnedModelName: z.string().min(1).optional(),
  finishReason: z.string().min(1).optional(),
  chunkCount: z.number().int().positive().optional(),
  chunkFinishReasons: z.array(z.string().nullable()).optional(),
  usageComplete: z.boolean().optional(),
  sourceBlankLineIndexes: z.array(z.number().int().nonnegative()).optional(),
  translatedBlankLineIndexes: z.array(z.number().int().nonnegative()).optional(),
  sourceStartsWithNewline: z.boolean().optional(),
  sourceEndsWithNewline: z.boolean().optional(),
  translatedStartsWithNewline: z.boolean().optional(),
  translatedEndsWithNewline: z.boolean().optional(),
});

export type MqmSystemTranslation = z.infer<typeof mqmSystemTranslationSchema>;

export const mqmEpisodeCandidateSchema = z.object({
  episodeId: z.string().min(1),
  episodeNumber: z.number().int().nonnegative(),
  titleJa: z.string().nullable().optional(),
  sourceText: z.string().min(1),
  sourceTruncated: z.boolean().optional(),
  benchmarkEvidence: z
    .object({
      artifactSchemaVersion: z.string().min(1),
      pipelineContractVersion: z.string().min(1),
      pipelineFingerprint: z.string().min(1),
    })
    .optional(),
  translations: z.array(mqmSystemTranslationSchema).min(1),
});

export type MqmEpisodeCandidate = z.infer<typeof mqmEpisodeCandidateSchema>;

export function parseMqmEpisodeCandidates(value: unknown): MqmEpisodeCandidate[] {
  return z.array(mqmEpisodeCandidateSchema).min(1).parse(value);
}

export interface MqmBlindVariant {
  systemLabel: string;
  displayOrder: number;
  translatedText: string;
  targetContextBefore: string | null;
  targetContextAfter: string | null;
  targetLineCount: number;
  targetBlankLineIndexes: number[];
  lineStructureMatches: boolean;
}

export interface MqmBlindItem {
  schemaVersion: typeof MQM_SCHEMA_VERSION;
  type: 'item';
  batchId: string;
  segmentId: string;
  episodeNumber: number;
  segmentIndex: number;
  titleJa: string | null;
  sourceText: string;
  sourceContextBefore: string | null;
  sourceContextAfter: string | null;
  sourceLineCount: number;
  sourceBlankLineIndexes: number[];
  variants: MqmBlindVariant[];
}

export interface MqmBlindManifest {
  schemaVersion: typeof MQM_SCHEMA_VERSION;
  type: 'manifest';
  batchId: string;
  createdAt: string;
  segmentation: 'single-newline-v1';
  sourceSystemIdsOmitted: true;
  evaluationMode: 'acceptance' | 'pilot';
  /** Public provenance omits identities. The private label map identifies each blinded system. */
  benchmarkEvidence: {
    artifactSchemaVersion: string;
    pipelineContractVersion: string;
    pipelineFingerprint: string;
  } | null;
  itemCount: number;
  systemCount: number;
}

export interface MqmPrivateBenchmarkEvidence {
  artifact: NonNullable<MqmBlindManifest['benchmarkEvidence']>;
  results: Array<{
    episodeId: string;
    episodeNumber: number;
    systemId: string;
    provider: string;
    returnedModelName: string;
    finishReason: string;
    chunkCount: number;
    chunkFinishReasons: Array<string | null>;
    usageComplete: boolean;
    sourceLineCount: number;
    sourceBlankLineIndexes: number[];
    translatedLineCount: number;
    translatedBlankLineIndexes: number[];
    warningCount: number;
    errorCount: number;
    qualityWarnings: MqmBenchmarkWarning[];
  }>;
}

export interface MqmBlindBatch {
  manifest: MqmBlindManifest;
  items: MqmBlindItem[];
  privateLabelMap: Array<{ systemId: string; systemLabel: string }>;
  privateBenchmarkEvidence: MqmPrivateBenchmarkEvidence | null;
}

export function stableMqmSegmentId(episodeId: string, segmentIndex: number): string {
  return `${episodeId}:line:${String(segmentIndex).padStart(6, '0')}`;
}

/** Returns a reproducibly blinded batch. Keep the label map out of the annotator export. */
export function buildMqmBlindBatch(input: {
  batchId: string;
  candidates: MqmEpisodeCandidate[];
  blindSeed: string;
  evaluationMode?: 'acceptance' | 'pilot';
  createdAt?: string;
}): MqmBlindBatch {
  if (!input.batchId.trim()) throw new Error('MQM batch requires a batchId');
  if (!input.blindSeed.trim()) throw new Error('MQM batch requires a non-empty blind seed');
  const candidates = parseMqmEpisodeCandidates(input.candidates);
  const systemIds = Array.from(
    new Set(
      candidates.flatMap((candidate) =>
        candidate.translations.map((translation) => translation.systemId)
      )
    )
  ).sort();
  if (systemIds.length === 0 || systemIds.some((systemId) => !systemId.trim())) {
    throw new Error('MQM batch requires at least one named system translation');
  }
  assertCompleteCandidateSystemCoverage(candidates, systemIds);
  assertMqmPilotCandidateEligibility(candidates);
  const evaluationMode = input.evaluationMode ?? 'acceptance';
  const benchmarkEvidence = collectBatchBenchmarkEvidence(candidates);

  const privateLabelMap = systemIds
    .map((systemId) => ({ systemId, sortKey: stableHash(`${input.blindSeed}\u0000${systemId}`) }))
    .sort(
      (left, right) => left.sortKey - right.sortKey || left.systemId.localeCompare(right.systemId)
    )
    .map(({ systemId }, index) => ({ systemId, systemLabel: `System ${alphaLabel(index)}` }));
  const labels = new Map(privateLabelMap.map((entry) => [entry.systemId, entry.systemLabel]));

  const items = candidates
    .slice()
    .sort(
      (left, right) =>
        left.episodeNumber - right.episodeNumber || left.episodeId.localeCompare(right.episodeId)
    )
    .flatMap((candidate) =>
      buildItemsForCandidate(candidate, input.batchId, input.blindSeed, labels)
    );
  if (items.length === 0) {
    throw new Error('MQM batch requires at least one non-blank source segment');
  }

  const batch: MqmBlindBatch = {
    manifest: {
      schemaVersion: MQM_SCHEMA_VERSION,
      type: 'manifest',
      batchId: input.batchId,
      createdAt: input.createdAt ?? new Date().toISOString(),
      segmentation: 'single-newline-v1',
      sourceSystemIdsOmitted: true,
      evaluationMode,
      benchmarkEvidence: benchmarkEvidence?.artifact ?? null,
      itemCount: items.length,
      systemCount: systemIds.length,
    },
    items,
    privateLabelMap,
    privateBenchmarkEvidence: benchmarkEvidence,
  };
  validateMqmBatch(batch);
  return batch;
}

function assertCompleteCandidateSystemCoverage(
  candidates: MqmEpisodeCandidate[],
  systemIds: string[]
): void {
  const expected = new Set(systemIds);
  for (const candidate of candidates) {
    const candidateIds = candidate.translations.map((translation) => translation.systemId);
    const uniqueIds = new Set(candidateIds);
    if (uniqueIds.size !== candidateIds.length) {
      throw new Error(`MQM candidate ${candidate.episodeId} repeats a systemId`);
    }
    if (!sameStringSet(uniqueIds, expected)) {
      throw new Error(
        `MQM candidate ${candidate.episodeId} does not include the exact benchmark system set`
      );
    }
  }
}

const STRUCTURAL_WARNING_CODES = new Set([
  'PARAGRAPH_COUNT_MISMATCH',
  'BLANK_LINE_STRUCTURE_MISMATCH',
]);

function assertMqmPilotCandidateEligibility(candidates: MqmEpisodeCandidate[]): void {
  for (const candidate of candidates) {
    if (candidate.sourceTruncated) {
      throw new Error(
        `MQM pilot/acceptance preparation refuses truncated source sample ${candidate.episodeId}; rerun the benchmark without source truncation`
      );
    }

    const sourceStructure = getTranslationLineStructure(candidate.sourceText);
    for (const translation of candidate.translations) {
      const targetStructure = getTranslationLineStructure(translation.translatedText);
      if (translation.errorCount !== undefined && translation.errorCount !== 0) {
        throw new Error(
          `MQM pilot/acceptance preparation refuses ${translation.systemId} for ${candidate.episodeId}: benchmark reports ${translation.errorCount} quality error(s)`
        );
      }
      if (translation.finishReason === 'length') {
        throw new Error(
          `MQM pilot/acceptance preparation refuses ${translation.systemId} for ${candidate.episodeId}: benchmark finishReason=length indicates truncation`
        );
      }
      if (
        translation.lineStructureMatches !== undefined &&
        translation.lineStructureMatches !== true
      ) {
        throw new Error(
          `MQM pilot/acceptance preparation refuses ${translation.systemId} for ${candidate.episodeId}: benchmark lineStructureMatches must be true`
        );
      }
      if (
        translation.sourceLineCount !== undefined &&
        translation.sourceLineCount !== sourceStructure.lineCount
      ) {
        throw new Error(
          `MQM pilot/acceptance preparation refuses ${translation.systemId} for ${candidate.episodeId}: benchmark source line count does not match source text`
        );
      }
      if (
        translation.translatedLineCount !== undefined &&
        translation.translatedLineCount !== targetStructure.lineCount
      ) {
        throw new Error(
          `MQM pilot/acceptance preparation refuses ${translation.systemId} for ${candidate.episodeId}: benchmark target line count does not match translated text`
        );
      }
      if (targetStructure.lineCount !== sourceStructure.lineCount) {
        throw new Error(
          `MQM pilot/acceptance preparation refuses ${translation.systemId} for ${candidate.episodeId}: target line count ${targetStructure.lineCount} does not match source ${sourceStructure.lineCount}`
        );
      }
      if (!hasMatchingLineStructure(candidate.sourceText, translation.translatedText)) {
        throw new Error(
          `MQM pilot/acceptance preparation refuses ${translation.systemId} for ${candidate.episodeId}: target line or blank-line alignment differs from source`
        );
      }
      const structuralWarning = [
        ...(translation.warnings ?? []),
        ...(translation.qualityWarnings ?? []),
      ].find((warning) => STRUCTURAL_WARNING_CODES.has(warning.code));
      if (structuralWarning) {
        throw new Error(
          `MQM pilot/acceptance preparation refuses ${translation.systemId} for ${candidate.episodeId}: benchmark reports ${structuralWarning.code}`
        );
      }
    }
  }
}

function collectBatchBenchmarkEvidence(
  candidates: MqmEpisodeCandidate[]
): MqmPrivateBenchmarkEvidence | null {
  const candidateEvidence = candidates.map((candidate) => candidate.benchmarkEvidence);
  if (candidateEvidence.every((evidence) => evidence === undefined)) return null;
  if (candidateEvidence.some((evidence) => evidence === undefined)) {
    throw new Error('MQM batch cannot mix benchmark-evidenced and ad hoc candidates');
  }

  const artifact = candidateEvidence[0]!;
  if (
    !candidateEvidence.every(
      (evidence) =>
        evidence!.artifactSchemaVersion === artifact.artifactSchemaVersion &&
        evidence!.pipelineContractVersion === artifact.pipelineContractVersion &&
        evidence!.pipelineFingerprint === artifact.pipelineFingerprint
    )
  ) {
    throw new Error('MQM batch candidates do not share one benchmark pipeline fingerprint');
  }

  const results: MqmPrivateBenchmarkEvidence['results'] = [];
  for (const candidate of candidates) {
    for (const translation of candidate.translations) {
      if (
        !translation.provider ||
        !translation.returnedModelName ||
        !translation.finishReason ||
        !translation.chunkCount ||
        !translation.chunkFinishReasons ||
        translation.usageComplete === undefined ||
        translation.sourceLineCount === undefined ||
        !translation.sourceBlankLineIndexes ||
        translation.translatedLineCount === undefined ||
        !translation.translatedBlankLineIndexes ||
        translation.warningCount === undefined ||
        translation.errorCount === undefined ||
        !translation.qualityWarnings
      ) {
        throw new Error(
          `MQM benchmark evidence is incomplete for ${translation.systemId} on ${candidate.episodeId}`
        );
      }
      results.push({
        episodeId: candidate.episodeId,
        episodeNumber: candidate.episodeNumber,
        systemId: translation.systemId,
        provider: translation.provider,
        returnedModelName: translation.returnedModelName,
        finishReason: translation.finishReason,
        chunkCount: translation.chunkCount,
        chunkFinishReasons: translation.chunkFinishReasons,
        usageComplete: translation.usageComplete,
        sourceLineCount: translation.sourceLineCount,
        sourceBlankLineIndexes: translation.sourceBlankLineIndexes,
        translatedLineCount: translation.translatedLineCount,
        translatedBlankLineIndexes: translation.translatedBlankLineIndexes,
        warningCount: translation.warningCount,
        errorCount: translation.errorCount,
        qualityWarnings: translation.qualityWarnings,
      });
    }
  }
  return { artifact, results };
}

function buildItemsForCandidate(
  candidate: MqmEpisodeCandidate,
  batchId: string,
  blindSeed: string,
  labels: Map<string, string>
): MqmBlindItem[] {
  const sourceLines = splitTranslationLines(candidate.sourceText);
  const targetLines = new Map(
    candidate.translations.map((translation) => [
      translation.systemId,
      splitTranslationLines(translation.translatedText),
    ])
  );
  const sourceBlankLineIndexes = sourceLines
    .filter((line) => line.isBlank)
    .map((line) => line.index);

  return sourceLines
    .filter((line) => !line.isBlank)
    .map((line) => {
      const segmentId = stableMqmSegmentId(candidate.episodeId, line.index);
      const variants = candidate.translations
        .map((translation) => ({
          systemLabel: labels.get(translation.systemId)!,
          targetLines: targetLines.get(translation.systemId) ?? [],
        }))
        .sort((left, right) => {
          const leftOrder = stableHash(`${blindSeed}\u0000${segmentId}\u0000${left.systemLabel}`);
          const rightOrder = stableHash(`${blindSeed}\u0000${segmentId}\u0000${right.systemLabel}`);
          return leftOrder - rightOrder || left.systemLabel.localeCompare(right.systemLabel);
        })
        .map((variant, index) => {
          const translatedText = variant.targetLines[line.index]?.text ?? '';
          return {
            systemLabel: variant.systemLabel,
            displayOrder: index + 1,
            translatedText,
            targetContextBefore: nearestNonBlankLine(variant.targetLines, line.index, -1),
            targetContextAfter: nearestNonBlankLine(variant.targetLines, line.index, 1),
            targetLineCount: variant.targetLines.length,
            targetBlankLineIndexes: variant.targetLines
              .filter((targetLine) => targetLine.isBlank)
              .map((targetLine) => targetLine.index),
            lineStructureMatches: hasSameLineStructure(sourceLines, variant.targetLines),
          };
        });

      return {
        schemaVersion: MQM_SCHEMA_VERSION,
        type: 'item' as const,
        batchId,
        segmentId,
        episodeNumber: candidate.episodeNumber,
        segmentIndex: line.index,
        titleJa: candidate.titleJa ?? null,
        sourceText: line.text,
        sourceContextBefore: nearestNonBlankLine(sourceLines, line.index, -1),
        sourceContextAfter: nearestNonBlankLine(sourceLines, line.index, 1),
        sourceLineCount: sourceLines.length,
        sourceBlankLineIndexes,
        variants,
      };
    });
}

function nearestNonBlankLine(
  lines: ReturnType<typeof splitTranslationLines>,
  fromIndex: number,
  direction: -1 | 1
): string | null {
  for (let index = fromIndex + direction; index >= 0 && index < lines.length; index += direction) {
    const text = lines[index]!.text;
    if (text.trim()) return text;
  }
  return null;
}

function hasSameLineStructure(
  sourceLines: ReturnType<typeof splitTranslationLines>,
  targetLines: ReturnType<typeof splitTranslationLines>
): boolean {
  if (sourceLines.length !== targetLines.length) return false;
  return sourceLines.every(
    (sourceLine, index) => sourceLine.isBlank === targetLines[index]?.isBlank
  );
}

export function serializeMqmBatchJsonl(batch: MqmBlindBatch): string {
  validateMqmBatch(batch);
  return [batch.manifest, ...batch.items].map((line) => JSON.stringify(line)).join('\n') + '\n';
}

export function parseMqmBatchJsonl(text: string): {
  manifest: MqmBlindManifest;
  items: MqmBlindItem[];
} {
  const lines = text.split(/\r?\n/).filter((line) => line.trim());
  if (lines.length === 0) throw new Error('MQM batch JSONL is empty');
  const parsed = lines.map((line, index) => {
    try {
      return JSON.parse(line) as unknown;
    } catch {
      throw new Error(`Invalid JSONL at line ${index + 1}`);
    }
  });
  const [manifest, ...items] = parsed;
  const checkedManifest = mqmManifestSchema.parse(manifest);
  const checkedItems = items.map((item) => mqmBlindItemSchema.parse(item));
  validateMqmBatch({ manifest: checkedManifest, items: checkedItems });
  return { manifest: checkedManifest, items: checkedItems };
}

export function validateMqmBatch(batch: Pick<MqmBlindBatch, 'manifest' | 'items'>): void {
  const { manifest, items } = batch;
  if (items.length !== manifest.itemCount) {
    throw new Error(
      `MQM manifest itemCount ${manifest.itemCount} does not match ${items.length} items`
    );
  }

  const segmentIds = new Set<string>();
  const systemLabels = new Set<string>();
  let expectedItemLabels: Set<string> | undefined;
  for (const item of items) {
    if (item.batchId !== manifest.batchId) {
      throw new Error('MQM batch items use a different batchId than the manifest');
    }
    if (segmentIds.has(item.segmentId)) {
      throw new Error(`MQM batch contains duplicate segmentId: ${item.segmentId}`);
    }
    segmentIds.add(item.segmentId);
    if (item.segmentIndex >= item.sourceLineCount) {
      throw new Error(`MQM segmentIndex exceeds sourceLineCount for ${item.segmentId}`);
    }
    validateLineIndexes(
      item.sourceBlankLineIndexes,
      item.sourceLineCount,
      'sourceBlankLineIndexes',
      item.segmentId
    );

    if (item.variants.length === 0) {
      throw new Error(`MQM item ${item.segmentId} has no blinded variants`);
    }
    if (item.variants.length !== manifest.systemCount) {
      throw new Error(`MQM item ${item.segmentId} does not match manifest systemCount`);
    }
    const itemLabels = new Set<string>();
    const displayOrders = item.variants
      .map((variant) => variant.displayOrder)
      .sort((left, right) => left - right);
    if (displayOrders.some((order, index) => order !== index + 1)) {
      throw new Error(`MQM item ${item.segmentId} has non-contiguous variant displayOrder values`);
    }

    for (const variant of item.variants) {
      if (itemLabels.has(variant.systemLabel)) {
        throw new Error(`MQM item ${item.segmentId} repeats blinded label ${variant.systemLabel}`);
      }
      itemLabels.add(variant.systemLabel);
      systemLabels.add(variant.systemLabel);
      validateLineIndexes(
        variant.targetBlankLineIndexes,
        variant.targetLineCount,
        'targetBlankLineIndexes',
        item.segmentId
      );
      if (
        variant.lineStructureMatches &&
        (variant.targetLineCount !== item.sourceLineCount ||
          !sameNumberArray(variant.targetBlankLineIndexes, item.sourceBlankLineIndexes))
      ) {
        throw new Error(
          `MQM variant ${variant.systemLabel} claims a line structure match for ${item.segmentId}`
        );
      }
    }
    if (!expectedItemLabels) {
      expectedItemLabels = itemLabels;
    } else if (!sameStringSet(itemLabels, expectedItemLabels)) {
      throw new Error(
        `MQM item ${item.segmentId} does not use the batch-wide blinded system labels`
      );
    }
  }

  if (systemLabels.size !== manifest.systemCount) {
    throw new Error(
      `MQM manifest systemCount ${manifest.systemCount} does not match ${systemLabels.size} labels`
    );
  }
}

function validateLineIndexes(
  indexes: number[],
  lineCount: number,
  field: string,
  segmentId: string
): void {
  const ordered = [...indexes].sort((left, right) => left - right);
  if (
    ordered.some((value, index) => value !== indexes[index]) ||
    new Set(indexes).size !== indexes.length ||
    indexes.some((index) => !Number.isInteger(index) || index < 0 || index >= lineCount)
  ) {
    throw new Error(`Invalid ${field} for MQM segment ${segmentId}`);
  }
}

function sameNumberArray(left: number[], right: number[]): boolean {
  return left.length === right.length && left.every((value, index) => value === right[index]);
}

function sameStringSet(left: ReadonlySet<string>, right: ReadonlySet<string>): boolean {
  return left.size === right.size && [...left].every((value) => right.has(value));
}

const mqmVariantSchema = z.object({
  systemLabel: z.string().regex(/^System [A-Z]+$/),
  displayOrder: z.number().int().positive(),
  translatedText: z.string(),
  targetContextBefore: z.string().nullable(),
  targetContextAfter: z.string().nullable(),
  targetLineCount: z.number().int().positive(),
  targetBlankLineIndexes: z.array(z.number().int().nonnegative()),
  lineStructureMatches: z.boolean(),
});

const mqmBlindItemSchema: z.ZodType<MqmBlindItem> = z.object({
  schemaVersion: z.literal(MQM_SCHEMA_VERSION),
  type: z.literal('item'),
  batchId: z.string().min(1),
  segmentId: z.string().min(1),
  episodeNumber: z.number().int().nonnegative(),
  segmentIndex: z.number().int().nonnegative(),
  titleJa: z.string().nullable(),
  sourceText: z.string(),
  sourceContextBefore: z.string().nullable(),
  sourceContextAfter: z.string().nullable(),
  sourceLineCount: z.number().int().positive(),
  sourceBlankLineIndexes: z.array(z.number().int().nonnegative()),
  variants: z.array(mqmVariantSchema).min(1),
});

const mqmManifestSchema: z.ZodType<MqmBlindManifest> = z.object({
  schemaVersion: z.literal(MQM_SCHEMA_VERSION),
  type: z.literal('manifest'),
  batchId: z.string().min(1),
  createdAt: z.string().datetime(),
  segmentation: z.literal('single-newline-v1'),
  sourceSystemIdsOmitted: z.literal(true),
  evaluationMode: z.enum(['acceptance', 'pilot']),
  benchmarkEvidence: z
    .object({
      artifactSchemaVersion: z.string().min(1),
      pipelineContractVersion: z.string().min(1),
      pipelineFingerprint: z.string().min(1),
    })
    .nullable(),
  itemCount: z.number().int().positive(),
  systemCount: z.number().int().positive(),
});

const CSV_COLUMNS = [
  'schema_version',
  'batch_id',
  'annotation_id',
  'annotator_id',
  'reviewer_kind',
  'reviewer_provider',
  'reviewer_route',
  'reviewer_model_name',
  'reviewer_returned_model_name',
  'reviewer_prompt_version',
  'reviewer_reasoning_effort',
  'segment_id',
  'episode_number',
  'segment_index',
  'system_label',
  'title_ja',
  'source_text',
  'source_context_before',
  'source_context_after',
  'translated_text',
  'target_context_before',
  'target_context_after',
  'status',
  'issues_json',
  'notes',
  'comparative_rank',
  'annotated_at',
] as const;

const LEGACY_REQUIRED_CSV_COLUMNS = CSV_COLUMNS.filter(
  (column) =>
    ![
      'reviewer_kind',
      'reviewer_provider',
      'reviewer_route',
      'reviewer_model_name',
      'reviewer_returned_model_name',
      'reviewer_prompt_version',
      'reviewer_reasoning_effort',
    ].includes(column)
);

export type MqmCsvRow = Record<(typeof CSV_COLUMNS)[number], string>;

export function buildMqmAnnotationTemplate(
  batch: Pick<MqmBlindBatch, 'manifest' | 'items'>,
  annotatorId = '',
  reviewer: MqmReviewer = { kind: 'human' }
): MqmCsvRow[] {
  return batch.items.flatMap((item) =>
    item.variants.map((variant) => ({
      schema_version: MQM_SCHEMA_VERSION,
      batch_id: item.batchId,
      annotation_id: annotatorId
        ? `${item.batchId}:${item.segmentId}:${variant.systemLabel.replace(' ', '-')}:${annotatorId}`
        : '',
      annotator_id: annotatorId,
      reviewer_kind: reviewer.kind,
      reviewer_provider: reviewer.kind === 'llm' ? reviewer.provider : '',
      reviewer_route: reviewer.kind === 'llm' ? reviewer.route : '',
      reviewer_model_name: reviewer.kind === 'llm' ? reviewer.modelName : '',
      reviewer_returned_model_name:
        reviewer.kind === 'llm' ? (reviewer.returnedModelName ?? '') : '',
      reviewer_prompt_version: reviewer.kind === 'llm' ? reviewer.promptVersion : '',
      reviewer_reasoning_effort: reviewer.kind === 'llm' ? reviewer.reasoningEffort : '',
      segment_id: item.segmentId,
      episode_number: String(item.episodeNumber),
      segment_index: String(item.segmentIndex),
      system_label: variant.systemLabel,
      title_ja: item.titleJa ?? '',
      source_text: item.sourceText,
      source_context_before: item.sourceContextBefore ?? '',
      source_context_after: item.sourceContextAfter ?? '',
      translated_text: variant.translatedText,
      target_context_before: variant.targetContextBefore ?? '',
      target_context_after: variant.targetContextAfter ?? '',
      status: 'draft',
      issues_json: '[]',
      notes: '',
      comparative_rank: '',
      annotated_at: '',
    }))
  );
}

export function serializeMqmAnnotationCsv(rows: MqmCsvRow[]): string {
  const header = CSV_COLUMNS.join(',');
  const body = rows.map((row) =>
    CSV_COLUMNS.map((column) => escapeCsv(row[column] ?? '')).join(',')
  );
  return [header, ...body].join('\n') + '\n';
}

export function parseMqmAnnotationCsv(
  text: string,
  options?: { defaultAnnotatorId?: string }
): MqmAnnotation[] {
  const records = parseCsv(text);
  if (records.length === 0) return [];
  const headers = records[0]!;
  const headerIndex = new Map(headers.map((header, index) => [header, index]));
  for (const required of LEGACY_REQUIRED_CSV_COLUMNS) {
    if (!headerIndex.has(required)) throw new Error(`MQM CSV is missing column: ${required}`);
  }

  return records
    .slice(1)
    .filter((row) => row.some((value) => value.trim()))
    .map((row, rowIndex) => {
      const value = (column: (typeof CSV_COLUMNS)[number]) => {
        const index = headerIndex.get(column);
        return index === undefined ? '' : (row[index] ?? '');
      };
      const annotatorId = value('annotator_id').trim() || options?.defaultAnnotatorId?.trim() || '';
      const batchId = value('batch_id').trim();
      const segmentId = value('segment_id').trim();
      const systemLabel = value('system_label').trim();
      const annotationId =
        value('annotation_id').trim() ||
        (annotatorId
          ? `${batchId}:${segmentId}:${systemLabel.replace(' ', '-')}:${annotatorId}`
          : '');
      const issuesText = value('issues_json').trim() || '[]';
      let issues: unknown;
      try {
        issues = JSON.parse(issuesText);
      } catch {
        throw new Error(`Invalid issues_json in MQM CSV row ${rowIndex + 2}`);
      }
      return mqmAnnotationSchema.parse({
        schemaVersion: value('schema_version').trim() || MQM_SCHEMA_VERSION,
        type: 'annotation',
        batchId,
        annotationId,
        annotatorId,
        reviewer: parseCsvReviewer(value),
        segmentId,
        episodeNumber: parseRequiredInt(value('episode_number'), 'episode_number', rowIndex),
        segmentIndex: parseRequiredInt(value('segment_index'), 'segment_index', rowIndex),
        systemLabel,
        titleJa: nullableCsv(value('title_ja')),
        sourceText: value('source_text'),
        sourceContextBefore: nullableCsv(value('source_context_before')),
        sourceContextAfter: nullableCsv(value('source_context_after')),
        translatedText: value('translated_text'),
        targetContextBefore: nullableCsv(value('target_context_before')),
        targetContextAfter: nullableCsv(value('target_context_after')),
        status: value('status').trim() || 'draft',
        issues,
        ...(value('notes').trim() ? { notes: value('notes') } : {}),
        ...(value('comparative_rank').trim()
          ? {
              comparativeRank: parseRequiredInt(
                value('comparative_rank'),
                'comparative_rank',
                rowIndex
              ),
            }
          : {}),
        ...(value('annotated_at').trim() ? { annotatedAt: value('annotated_at') } : {}),
      });
    });
}

export function serializeMqmAnnotationsJsonl(annotations: MqmAnnotation[]): string {
  return (
    annotations.map((annotation) => JSON.stringify(annotation)).join('\n') +
    (annotations.length ? '\n' : '')
  );
}

export function serializeMqmAnnotationsCsv(annotations: MqmAnnotation[]): string {
  const rows = annotations.map((annotation) => {
    const checked = mqmAnnotationSchema.parse(annotation);
    return {
      schema_version: checked.schemaVersion,
      batch_id: checked.batchId,
      annotation_id: checked.annotationId,
      annotator_id: checked.annotatorId,
      reviewer_kind: checked.reviewer.kind,
      reviewer_provider: checked.reviewer.kind === 'llm' ? checked.reviewer.provider : '',
      reviewer_route: checked.reviewer.kind === 'llm' ? checked.reviewer.route : '',
      reviewer_model_name: checked.reviewer.kind === 'llm' ? checked.reviewer.modelName : '',
      reviewer_returned_model_name:
        checked.reviewer.kind === 'llm' ? (checked.reviewer.returnedModelName ?? '') : '',
      reviewer_prompt_version:
        checked.reviewer.kind === 'llm' ? checked.reviewer.promptVersion : '',
      reviewer_reasoning_effort:
        checked.reviewer.kind === 'llm' ? checked.reviewer.reasoningEffort : '',
      segment_id: checked.segmentId,
      episode_number: String(checked.episodeNumber),
      segment_index: String(checked.segmentIndex),
      system_label: checked.systemLabel,
      title_ja: checked.titleJa ?? '',
      source_text: checked.sourceText,
      source_context_before: checked.sourceContextBefore ?? '',
      source_context_after: checked.sourceContextAfter ?? '',
      translated_text: checked.translatedText,
      target_context_before: checked.targetContextBefore ?? '',
      target_context_after: checked.targetContextAfter ?? '',
      status: checked.status,
      issues_json: JSON.stringify(checked.issues),
      notes: checked.notes ?? '',
      comparative_rank:
        checked.comparativeRank === undefined ? '' : String(checked.comparativeRank),
      annotated_at: checked.annotatedAt ?? '',
    } satisfies MqmCsvRow;
  });
  return serializeMqmAnnotationCsv(rows);
}

export function parseMqmAnnotationsJsonl(text: string): MqmAnnotation[] {
  return text
    .split(/\r?\n/)
    .filter((line) => line.trim())
    .map((line, index) => {
      try {
        return mqmAnnotationSchema.parse(JSON.parse(line));
      } catch (error) {
        throw new Error(
          `Invalid MQM annotation JSONL line ${index + 1}: ${error instanceof Error ? error.message : String(error)}`
        );
      }
    });
}

function parseCsvReviewer(value: (column: (typeof CSV_COLUMNS)[number]) => string): MqmReviewer {
  const kind = value('reviewer_kind').trim() || 'human';
  if (kind === 'human') return { kind: 'human' };
  return mqmReviewerSchema.parse({
    kind,
    provider: value('reviewer_provider').trim(),
    route: value('reviewer_route').trim(),
    modelName: value('reviewer_model_name').trim(),
    ...(value('reviewer_returned_model_name').trim()
      ? { returnedModelName: value('reviewer_returned_model_name').trim() }
      : {}),
    promptVersion: value('reviewer_prompt_version').trim(),
    reasoningEffort: value('reviewer_reasoning_effort').trim(),
  });
}

export function validateMqmAnnotationsAgainstBatch(
  annotations: MqmAnnotation[],
  batch: Pick<MqmBlindBatch, 'manifest' | 'items'>
): void {
  validateMqmBatch(batch);
  const expected = new Map<
    string,
    {
      item: MqmBlindItem;
      variant: MqmBlindVariant;
    }
  >();
  for (const item of batch.items) {
    for (const variant of item.variants) {
      expected.set(annotationLookupKey(item.batchId, item.segmentId, variant.systemLabel), {
        item,
        variant,
      });
    }
  }

  const annotationIds = new Set<string>();
  const annotatorItems = new Set<string>();
  const rankGroups = new Map<
    string,
    {
      annotations: MqmAnnotation[];
      expectedLabels: Set<string>;
    }
  >();
  for (const annotation of annotations) {
    mqmAnnotationSchema.parse(annotation);
    const key = annotationLookupKey(
      annotation.batchId,
      annotation.segmentId,
      annotation.systemLabel
    );
    const expectedRow = expected.get(key);
    if (!expectedRow) {
      throw new Error(
        `MQM annotation does not match a public blind item: ${annotation.segmentId} ${annotation.systemLabel}`
      );
    }
    if (annotationIds.has(annotation.annotationId)) {
      throw new Error(`MQM annotations repeat annotationId: ${annotation.annotationId}`);
    }
    annotationIds.add(annotation.annotationId);
    const annotatorKey = `${annotation.annotatorId}\u0000${key}`;
    if (annotatorItems.has(annotatorKey)) {
      throw new Error(
        `MQM annotator ${annotation.annotatorId} submitted duplicate item ${annotation.segmentId} ${annotation.systemLabel}`
      );
    }
    annotatorItems.add(annotatorKey);

    const { item, variant } = expectedRow;
    if (
      annotation.episodeNumber !== item.episodeNumber ||
      annotation.segmentIndex !== item.segmentIndex ||
      annotation.titleJa !== item.titleJa ||
      annotation.sourceText !== item.sourceText ||
      annotation.sourceContextBefore !== item.sourceContextBefore ||
      annotation.sourceContextAfter !== item.sourceContextAfter ||
      annotation.translatedText !== variant.translatedText ||
      annotation.targetContextBefore !== variant.targetContextBefore ||
      annotation.targetContextAfter !== variant.targetContextAfter
    ) {
      throw new Error(
        `MQM annotation content changed from public blind item: ${annotation.segmentId} ${annotation.systemLabel}`
      );
    }

    const rankGroupKey = `${annotation.annotatorId}\u0000${annotation.batchId}\u0000${annotation.segmentId}`;
    const group = rankGroups.get(rankGroupKey) ?? {
      annotations: [],
      expectedLabels: new Set(item.variants.map((candidate) => candidate.systemLabel)),
    };
    group.annotations.push(annotation);
    rankGroups.set(rankGroupKey, group);
  }

  for (const [groupKey, group] of rankGroups) {
    validateComparativeRanks(groupKey, group, batch.manifest.systemCount);
  }
}

/**
 * Import and scoring require a complete panel for each reviewer. Draft validation accepts
 * partial panels.
 */
export function validateMqmCompleteAnnotationCoverage(
  annotations: MqmAnnotation[],
  batch: Pick<MqmBlindBatch, 'manifest' | 'items'>
): void {
  validateMqmAnnotationsAgainstBatch(annotations, batch);

  const expectedKeys = new Set<string>();
  for (const item of batch.items) {
    for (const variant of item.variants) {
      expectedKeys.add(annotationLookupKey(item.batchId, item.segmentId, variant.systemLabel));
    }
  }
  const byAnnotator = new Map<string, MqmAnnotation[]>();
  for (const annotation of annotations) {
    const rows = byAnnotator.get(annotation.annotatorId) ?? [];
    rows.push(annotation);
    byAnnotator.set(annotation.annotatorId, rows);
  }

  for (const [annotatorId, rows] of byAnnotator) {
    if (rows.some((row) => row.status === 'draft')) {
      throw new Error(
        `MQM annotator ${annotatorId} has draft rows; import only a complete submission`
      );
    }
    const submittedKeys = new Set(
      rows.map((row) => annotationLookupKey(row.batchId, row.segmentId, row.systemLabel))
    );
    if (
      rows.length !== expectedKeys.size ||
      submittedKeys.size !== expectedKeys.size ||
      !sameStringSet(submittedKeys, expectedKeys)
    ) {
      throw new Error(
        `MQM annotator ${annotatorId} must submit every batch item and blinded system exactly once`
      );
    }
  }

  if (byAnnotator.size < 1) {
    throw new Error('MQM submission requires at least one complete reviewer');
  }
}

/** One complete human panel suffices for acceptance. */
export function validateMqmAcceptanceAnnotationCoverage(
  annotations: MqmAnnotation[],
  batch: Pick<MqmBlindBatch, 'manifest' | 'items'>
): void {
  validateMqmAnnotationsAgainstBatch(annotations, batch);
  const humanAnnotations = annotations.filter((annotation) => annotation.reviewer.kind === 'human');
  if (humanAnnotations.length === 0) {
    throw new Error('MQM acceptance requires at least one complete human reviewer');
  }
  validateMqmCompleteAnnotationCoverage(humanAnnotations, batch);
}

function validateComparativeRanks(
  groupKey: string,
  group: { annotations: MqmAnnotation[]; expectedLabels: Set<string> },
  systemCount: number
): void {
  const ranked = group.annotations.filter((annotation) => annotation.comparativeRank !== undefined);
  if (ranked.length === 0) return;

  if (ranked.length !== group.annotations.length) {
    throw new Error(`MQM comparative ranks must be supplied for every system in ${groupKey}`);
  }
  const submittedLabels = new Set(group.annotations.map((annotation) => annotation.systemLabel));
  if (
    group.annotations.length !== systemCount ||
    !sameStringSet(submittedLabels, group.expectedLabels)
  ) {
    throw new Error(`MQM comparative ranks require every blinded system in ${groupKey}`);
  }

  const ranks = ranked.map((annotation) => annotation.comparativeRank!);
  if (ranks.some((rank) => rank < 1 || rank > systemCount)) {
    throw new Error(`MQM comparative rank is outside 1..${systemCount} in ${groupKey}`);
  }
  if (new Set(ranks).size !== ranks.length) {
    throw new Error(`MQM comparative ranks must be unique in ${groupKey}`);
  }
  const ordered = [...ranks].sort((left, right) => left - right);
  if (ordered.some((rank, index) => rank !== index + 1)) {
    throw new Error(`MQM comparative ranks must cover 1..${systemCount} in ${groupKey}`);
  }
}

function annotationLookupKey(batchId: string, segmentId: string, systemLabel: string): string {
  return `${batchId}\u0000${segmentId}\u0000${systemLabel}`;
}

export interface MqmSystemScore {
  systemLabel: string;
  completedAnnotations: number;
  uniqueSegments: number;
  targetWords: number;
  totalPenalty: number;
  penaltyPerThousandWords: number | null;
  issueCounts: Record<keyof typeof MQM_SEVERITY_PENALTIES, number>;
  categoryCounts: Record<z.infer<typeof mqmCategorySchema>, number>;
}

export interface MqmInterAnnotatorCoverage {
  annotatorA: string;
  annotatorB: string;
  sharedCompletedItems: number;
  exactIssueSetMatches: number;
  exactIssueSetAgreement: number | null;
}

export interface MqmScoreSummary {
  schemaVersion: typeof MQM_SCHEMA_VERSION;
  completedAnnotations: number;
  systems: MqmSystemScore[];
  interAnnotatorCoverage: MqmInterAnnotatorCoverage[];
}

export function scoreMqmAnnotations(annotations: MqmAnnotation[]): MqmScoreSummary {
  if (annotations.length === 0) {
    throw new Error('MQM score requires at least one complete annotation');
  }
  if (annotations.some((annotation) => annotation.status === 'draft')) {
    throw new Error('MQM score refuses draft annotations; validate a complete submission first');
  }
  if (new Set(annotations.map((annotation) => annotation.annotatorId)).size < 1) {
    throw new Error('MQM score requires at least one complete reviewer');
  }
  const completed = annotations;
  const bySystem = new Map<string, MqmAnnotation[]>();
  for (const annotation of completed) {
    const list = bySystem.get(annotation.systemLabel) ?? [];
    list.push(annotation);
    bySystem.set(annotation.systemLabel, list);
  }

  const systems = [...bySystem.entries()]
    .map(([systemLabel, rows]) => summarizeSystem(systemLabel, rows))
    .sort((left, right) => {
      const leftRate = left.penaltyPerThousandWords ?? Number.POSITIVE_INFINITY;
      const rightRate = right.penaltyPerThousandWords ?? Number.POSITIVE_INFINITY;
      return leftRate - rightRate || left.systemLabel.localeCompare(right.systemLabel);
    });

  return {
    schemaVersion: MQM_SCHEMA_VERSION,
    completedAnnotations: completed.length,
    systems,
    interAnnotatorCoverage: buildInterAnnotatorCoverage(completed),
  };
}

function summarizeSystem(systemLabel: string, rows: MqmAnnotation[]): MqmSystemScore {
  const issueCounts: MqmSystemScore['issueCounts'] = { pass: 0, minor: 0, major: 0, critical: 0 };
  const categoryCounts: MqmSystemScore['categoryCounts'] = {
    accuracy: 0,
    fluency: 0,
    terminology: 0,
    style: 0,
    locale: 0,
    other: 0,
  };
  let totalPenalty = 0;
  for (const row of rows) {
    if (row.issues.length === 0) issueCounts.pass += 1;
    for (const issue of row.issues) {
      issueCounts[issue.severity] += 1;
      categoryCounts[issue.category] += 1;
      totalPenalty += MQM_SEVERITY_PENALTIES[issue.severity];
    }
  }
  const targetWords = rows.reduce((sum, row) => sum + countWords(row.translatedText), 0);
  return {
    systemLabel,
    completedAnnotations: rows.length,
    uniqueSegments: new Set(rows.map((row) => row.segmentId)).size,
    targetWords,
    totalPenalty,
    penaltyPerThousandWords: targetWords > 0 ? (totalPenalty / targetWords) * 1000 : null,
    issueCounts,
    categoryCounts,
  };
}

function buildInterAnnotatorCoverage(annotations: MqmAnnotation[]): MqmInterAnnotatorCoverage[] {
  const byAnnotator = new Map<string, Map<string, MqmAnnotation>>();
  for (const annotation of annotations) {
    const rows = byAnnotator.get(annotation.annotatorId) ?? new Map<string, MqmAnnotation>();
    rows.set(
      `${annotation.batchId}\u0000${annotation.segmentId}\u0000${annotation.systemLabel}`,
      annotation
    );
    byAnnotator.set(annotation.annotatorId, rows);
  }
  const annotators = [...byAnnotator.keys()].sort();
  const coverage: MqmInterAnnotatorCoverage[] = [];
  for (let left = 0; left < annotators.length; left += 1) {
    for (let right = left + 1; right < annotators.length; right += 1) {
      const leftId = annotators[left]!;
      const rightId = annotators[right]!;
      const leftRows = byAnnotator.get(leftId)!;
      const rightRows = byAnnotator.get(rightId)!;
      const sharedKeys = [...leftRows.keys()].filter((key) => rightRows.has(key));
      const exactIssueSetMatches = sharedKeys.filter((key) =>
        sameIssueSet(leftRows.get(key)!.issues, rightRows.get(key)!.issues)
      ).length;
      coverage.push({
        annotatorA: leftId,
        annotatorB: rightId,
        sharedCompletedItems: sharedKeys.length,
        exactIssueSetMatches,
        exactIssueSetAgreement:
          sharedKeys.length > 0 ? exactIssueSetMatches / sharedKeys.length : null,
      });
    }
  }
  return coverage;
}

function sameIssueSet(left: MqmIssue[], right: MqmIssue[]): boolean {
  const normalize = (issues: MqmIssue[]) =>
    issues
      .map((issue) =>
        JSON.stringify({
          category: issue.category,
          subcategory: issue.subcategory,
          severity: issue.severity,
          sourceSpan: issue.sourceSpan ?? null,
          targetSpan: issue.targetSpan ?? null,
        })
      )
      .sort();
  const leftValues = normalize(left);
  const rightValues = normalize(right);
  return (
    leftValues.length === rightValues.length &&
    leftValues.every((value, index) => value === rightValues[index])
  );
}

const mqmBenchmarkChunkPlanSchema = z.object({
  index: z.number().int().nonnegative(),
  sourceChars: z.number().int().positive(),
  startLineIndex: z.number().int().nonnegative(),
  endLineIndex: z.number().int().nonnegative(),
  separatorAfterSha256: z.string().regex(/^sha256:[a-f0-9]{64}$/),
  overlapSourceTailChars: z.number().int().nonnegative(),
});

const mqmBenchmarkInvocationProfileSchema = z.object({
  modelName: z.string().min(1),
  expectedProvider: z.enum(TRANSLATION_RUNTIME_PROVIDER_KINDS),
  requestedReasoning: z.enum(['off', 'low', 'high', 'xhigh']),
  providerEffectiveReasoning: z.enum(['off', 'low', 'medium', 'high', 'max']).nullable(),
  configuredMaxTokens: z.number().int().positive(),
  openRouterProviderHint: z.array(z.string().min(1)).nullable(),
});

const mqmBenchmarkArtifactSchema = z.object({
  manifest: z.object({
    schemaVersion: z.literal(BENCHMARK_ARTIFACT_VERSION),
    models: z.array(z.string()),
    samples: z.array(
      z.object({
        id: z.string().min(1),
        episodeNumber: z.number().int().nonnegative(),
        titleJa: z.string().nullable(),
        sourceText: z.string().min(1),
        sourceTruncated: z.boolean(),
      })
    ),
    pipeline: z.object({
      contractVersion: z.literal(BENCHMARK_PIPELINE_CONTRACT_VERSION),
      lineSegmentContract: z.literal('single-newline-v1'),
      chunking: z.object({
        version: z.string().min(1),
        thresholdChars: z.number().int().positive(),
        targetChunkChars: z.number().int().positive(),
        overlapTailChars: z.number().int().nonnegative(),
        truncationRecoveryMaxDepth: z.number().int().nonnegative(),
        reassembly: z.string().min(1),
      }),
      prompt: z.object({
        descriptor: z.object({
          version: z.string().min(1),
          providerBasePromptVersion: z.string().min(1),
          defaultGlobalPromptVersion: z.string().min(1),
          sourceLayoutInstructionVersion: z.string().min(1),
          chunkContinuityInstructionVersion: z.string().min(1),
          glossarySnapshot: z.literal('none'),
          contextSnapshot: z.literal('none'),
        }),
        defaultGlobalPromptSnapshot: z
          .string()
          .regex(/^default-global-prompt:sha256:[a-f0-9]{64}$/),
      }),
      invocationProfiles: z.array(mqmBenchmarkInvocationProfileSchema).min(1),
      repair: z
        .object({
          structural: z.boolean(),
          scriptResiduePolicy: z.string().optional(),
          glossaryTermsSha256: z
            .string()
            .regex(/^sha256:[a-f0-9]{64}$/)
            .nullable(),
        })
        .optional(),
      fingerprint: z.string().regex(/^sha256:[a-f0-9]{64}$/),
    }),
  }),
  results: z.array(
    z.object({
      sampleId: z.string().min(1),
      modelName: z.string().min(1),
      translatedText: z.string().nullable(),
      provider: z.string().min(1).nullable(),
      returnedModelName: z.string().min(1).nullable(),
      finishReason: z.string().min(1).nullable(),
      sourceTruncated: z.boolean(),
      warningCount: z.number().int().nonnegative().nullable(),
      errorCount: z.number().int().nonnegative().nullable(),
      qualityWarnings: z.array(mqmArtifactQualityWarningSchema).nullable(),
      chunkCount: z.number().int().positive().nullable(),
      chunkPlan: z.array(mqmBenchmarkChunkPlanSchema).nullable(),
      chunkFinishReasons: z.array(z.string().nullable()).nullable(),
      sourceLineCount: z.number().int().positive().nullable(),
      sourceBlankLineIndexes: z.array(z.number().int().nonnegative()).nullable(),
      sourceStartsWithNewline: z.boolean().nullable(),
      sourceEndsWithNewline: z.boolean().nullable(),
      translatedLineCount: z.number().int().positive().nullable(),
      translatedBlankLineIndexes: z.array(z.number().int().nonnegative()).nullable(),
      translatedStartsWithNewline: z.boolean().nullable(),
      translatedEndsWithNewline: z.boolean().nullable(),
      lineStructureMatches: z.boolean().nullable(),
      usageComplete: z.boolean().nullable(),
      rateLimited: z.boolean().nullable(),
      error: z.string().nullable(),
    })
  ),
});

type MqmBenchmarkArtifact = z.infer<typeof mqmBenchmarkArtifactSchema>;
type MqmPreparationMode = 'acceptance' | 'pilot';

/**
 * Pilot mode relaxes token-accounting completeness only. Both modes require versioned artifacts
 * and valid source, structure and provider evidence.
 */
export function benchmarkArtifactToMqmCandidates(
  input: unknown,
  options?: { mode?: MqmPreparationMode }
): MqmEpisodeCandidate[] {
  const mode = options?.mode ?? 'acceptance';
  const artifact = parseVersionedMqmBenchmarkArtifact(input);
  const models = artifact.manifest.models.map((model) => model.trim());
  if (models.length === 0 || models.some((model) => !model)) {
    throw new Error('MQM benchmark artifact requires at least one named manifest model');
  }
  if (new Set(models).size !== models.length) {
    throw new Error('MQM benchmark artifact manifest repeats a model name');
  }
  assertBenchmarkPipelineEvidence(artifact, models);

  const sampleById = new Map(artifact.manifest.samples.map((sample) => [sample.id, sample]));
  if (sampleById.size !== artifact.manifest.samples.length) {
    throw new Error('MQM benchmark artifact manifest repeats a sample id');
  }
  for (const sample of artifact.manifest.samples) {
    if (sample.sourceTruncated) {
      throw new Error(
        `MQM ${mode} preparation refuses truncated source sample ${sample.id}; rerun the benchmark without source truncation`
      );
    }
  }
  const profilesByModel = new Map(
    artifact.manifest.pipeline.invocationProfiles.map((profile) => [profile.modelName, profile])
  );
  const expectedModels = new Set(models);
  const bySampleAndModel = new Map<string, MqmSystemTranslation>();
  for (const result of artifact.results) {
    const modelName = result.modelName.trim();
    const sample = sampleById.get(result.sampleId);
    if (!sample) {
      throw new Error(`MQM benchmark result refers to an unknown sample: ${result.sampleId}`);
    }
    if (!expectedModels.has(modelName)) {
      throw new Error(`MQM benchmark result uses a model outside the manifest: ${modelName}`);
    }
    const profile = profilesByModel.get(modelName);
    if (!profile) {
      throw new Error(`MQM benchmark artifact is missing an invocation profile for ${modelName}`);
    }
    const key = `${result.sampleId}\u0000${modelName}`;
    if (bySampleAndModel.has(key)) {
      throw new Error(`MQM benchmark artifact repeats ${modelName} for ${result.sampleId}`);
    }
    const translation = assertMqmBenchmarkResultEligibility({ result, sample, profile, mode });
    bySampleAndModel.set(key, translation);
  }

  const benchmarkEvidence = {
    artifactSchemaVersion: artifact.manifest.schemaVersion,
    pipelineContractVersion: artifact.manifest.pipeline.contractVersion,
    pipelineFingerprint: artifact.manifest.pipeline.fingerprint,
  };
  const candidates: MqmEpisodeCandidate[] = artifact.manifest.samples.map((sample) => {
    const translations = models.map((modelName) => {
      const translation = bySampleAndModel.get(`${sample.id}\u0000${modelName}`);
      if (!translation) {
        throw new Error(`MQM benchmark is incomplete: missing ${modelName} for ${sample.id}`);
      }
      return translation;
    });
    return {
      episodeId: sample.id,
      episodeNumber: sample.episodeNumber,
      titleJa: sample.titleJa,
      sourceText: sample.sourceText,
      sourceTruncated: sample.sourceTruncated,
      benchmarkEvidence,
      translations,
    };
  });
  assertMqmPilotCandidateEligibility(candidates);
  return candidates;
}

function parseVersionedMqmBenchmarkArtifact(input: unknown): MqmBenchmarkArtifact {
  const manifest =
    input && typeof input === 'object' && !Array.isArray(input)
      ? (input as { manifest?: unknown }).manifest
      : undefined;
  const schemaVersion =
    manifest && typeof manifest === 'object' && !Array.isArray(manifest)
      ? (manifest as { schemaVersion?: unknown }).schemaVersion
      : undefined;
  if (schemaVersion !== BENCHMARK_ARTIFACT_VERSION) {
    throw new Error(
      `MQM acceptance preparation requires a ${BENCHMARK_ARTIFACT_VERSION} benchmark artifact with complete structural and quality evidence; unversioned or older artifacts fail closed, so rerun translation:benchmark`
    );
  }
  return mqmBenchmarkArtifactSchema.parse(input);
}

function assertBenchmarkPipelineEvidence(artifact: MqmBenchmarkArtifact, models: string[]): void {
  const profiles = artifact.manifest.pipeline.invocationProfiles;
  const profileModels = profiles.map((profile) => profile.modelName.trim());
  if (
    profileModels.length !== models.length ||
    new Set(profileModels).size !== profileModels.length ||
    !sameStringSet(new Set(profileModels), new Set(models))
  ) {
    throw new Error('MQM benchmark artifact invocation profiles must match the model set exactly');
  }
  const pipeline = artifact.manifest.pipeline;
  const fingerprint = benchmarkPipelineFingerprint({
    contractVersion: pipeline.contractVersion,
    lineSegmentContract: pipeline.lineSegmentContract,
    chunking: pipeline.chunking,
    prompt: pipeline.prompt,
    invocationProfiles: pipeline.invocationProfiles,
    ...(pipeline.repair ? { repair: pipeline.repair } : {}),
  } as Parameters<typeof benchmarkPipelineFingerprint>[0]);
  if (pipeline.fingerprint !== fingerprint) {
    throw new Error(
      'MQM benchmark artifact pipeline fingerprint does not match its recorded contract'
    );
  }
}

function assertMqmBenchmarkResultEligibility(input: {
  result: MqmBenchmarkArtifact['results'][number];
  sample: MqmBenchmarkArtifact['manifest']['samples'][number];
  profile: MqmBenchmarkArtifact['manifest']['pipeline']['invocationProfiles'][number];
  mode: MqmPreparationMode;
}): MqmSystemTranslation {
  const { result, sample, profile, mode } = input;
  const prefix = `MQM ${mode} preparation refuses ${result.modelName} for ${result.sampleId}`;
  if (!result.translatedText?.trim()) {
    throw new Error(
      `MQM benchmark is incomplete: ${result.modelName} has no translation for ${result.sampleId}`
    );
  }
  if (result.sourceTruncated !== sample.sourceTruncated || result.sourceTruncated) {
    throw new Error(`${prefix}: sourceTruncated evidence is missing or true`);
  }
  if (!result.provider || result.provider !== profile.expectedProvider) {
    throw new Error(`${prefix}: provider evidence does not match the recorded invocation profile`);
  }
  if (
    !result.returnedModelName ||
    !providerReturnedModelMatches(
      result.modelName,
      profile.expectedProvider,
      result.returnedModelName
    )
  ) {
    throw new Error(
      `${prefix}: upstream returned model evidence must match the expected provider route`
    );
  }
  if (result.finishReason !== 'stop') {
    throw new Error(
      `${prefix}: finishReason=${result.finishReason ?? 'null'} is not a terminal stop`
    );
  }
  if (result.error !== null || result.rateLimited !== false) {
    throw new Error(`${prefix}: benchmark execution did not finish cleanly`);
  }
  if (result.warningCount == null || result.errorCount == null || result.qualityWarnings == null) {
    throw new Error(`${prefix}: full quality-warning evidence is required`);
  }
  if (result.warningCount !== result.qualityWarnings.length) {
    throw new Error(`${prefix}: warningCount does not match the recorded quality warnings`);
  }
  const errorWarningCount = result.qualityWarnings.filter(
    (warning) => warning.severity === 'error'
  ).length;
  if (result.errorCount !== errorWarningCount) {
    throw new Error(`${prefix}: errorCount does not match error-severity quality warnings`);
  }
  if (result.errorCount > 0) {
    throw new Error(`${prefix}: benchmark reports ${result.errorCount} quality error(s)`);
  }
  const structuralWarning = result.qualityWarnings.find((warning) =>
    STRUCTURAL_WARNING_CODES.has(warning.code)
  );
  if (structuralWarning) {
    throw new Error(`${prefix}: benchmark reports ${structuralWarning.code}`);
  }
  if (
    result.chunkCount == null ||
    result.chunkPlan == null ||
    result.chunkFinishReasons == null ||
    result.chunkPlan.length !== result.chunkCount ||
    result.chunkFinishReasons.length !== result.chunkCount
  ) {
    throw new Error(`${prefix}: complete chunk execution evidence is required`);
  }
  if (
    result.chunkPlan.some(
      (chunk, index) => chunk.index !== index || chunk.endLineIndex < chunk.startLineIndex
    ) ||
    result.chunkFinishReasons.some((finishReason) => finishReason !== 'stop')
  ) {
    throw new Error(`${prefix}: chunk execution contains a non-terminal or inconsistent result`);
  }
  const expectedChunkPlan = buildBenchmarkChunkPlan(sample.sourceText);
  if (
    result.chunkCount !== expectedChunkPlan.length ||
    result.chunkPlan.some((chunk, index) => {
      const expected = expectedChunkPlan[index];
      return (
        !expected ||
        chunk.index !== expected.index ||
        chunk.sourceChars !== expected.sourceChars ||
        chunk.startLineIndex !== expected.startLineIndex ||
        chunk.endLineIndex !== expected.endLineIndex ||
        chunk.separatorAfterSha256 !== expected.separatorAfterSha256 ||
        chunk.overlapSourceTailChars !== expected.overlapSourceTailChars
      );
    })
  ) {
    throw new Error(`${prefix}: chunk plan does not match deterministic source splitting`);
  }
  if (mode === 'acceptance' && result.usageComplete !== true) {
    throw new Error(
      `${prefix}: acceptance requires complete token accounting; rerun or use --pilot for non-acceptance review`
    );
  }
  if (result.usageComplete == null) {
    throw new Error(`${prefix}: usageComplete evidence is required`);
  }
  if (
    result.lineStructureMatches !== true ||
    result.sourceLineCount == null ||
    result.sourceBlankLineIndexes == null ||
    result.sourceStartsWithNewline == null ||
    result.sourceEndsWithNewline == null ||
    result.translatedLineCount == null ||
    result.translatedBlankLineIndexes == null ||
    result.translatedStartsWithNewline == null ||
    result.translatedEndsWithNewline == null
  ) {
    throw new Error(`${prefix}: complete matching line-structure evidence is required`);
  }

  const source = getTranslationLineStructure(sample.sourceText);
  const target = getTranslationLineStructure(result.translatedText);
  if (
    result.sourceLineCount !== source.lineCount ||
    !sameNumberArray(result.sourceBlankLineIndexes, source.blankLineIndexes) ||
    result.sourceStartsWithNewline !== source.startsWithNewline ||
    result.sourceEndsWithNewline !== source.endsWithNewline
  ) {
    throw new Error(`${prefix}: benchmark source structure does not match the source text`);
  }
  if (
    result.translatedLineCount !== target.lineCount ||
    !sameNumberArray(result.translatedBlankLineIndexes, target.blankLineIndexes) ||
    result.translatedStartsWithNewline !== target.startsWithNewline ||
    result.translatedEndsWithNewline !== target.endsWithNewline ||
    !hasMatchingLineStructure(sample.sourceText, result.translatedText)
  ) {
    throw new Error(`${prefix}: benchmark target structure does not match the translation text`);
  }

  return {
    systemId: result.modelName.trim(),
    translatedText: result.translatedText,
    sourceLineCount: result.sourceLineCount,
    translatedLineCount: result.translatedLineCount,
    lineStructureMatches: result.lineStructureMatches,
    warningCount: result.warningCount,
    errorCount: result.errorCount,
    qualityWarnings: result.qualityWarnings,
    provider: result.provider,
    returnedModelName: result.returnedModelName,
    finishReason: result.finishReason,
    chunkCount: result.chunkCount,
    chunkFinishReasons: result.chunkFinishReasons,
    usageComplete: result.usageComplete,
    sourceBlankLineIndexes: result.sourceBlankLineIndexes,
    translatedBlankLineIndexes: result.translatedBlankLineIndexes,
    sourceStartsWithNewline: result.sourceStartsWithNewline,
    sourceEndsWithNewline: result.sourceEndsWithNewline,
    translatedStartsWithNewline: result.translatedStartsWithNewline,
    translatedEndsWithNewline: result.translatedEndsWithNewline,
  };
}

function parseRequiredInt(value: string, field: string, rowIndex: number): number {
  const parsed = Number(value);
  if (!Number.isInteger(parsed) || parsed < 0) {
    throw new Error(`Invalid ${field} in MQM CSV row ${rowIndex + 2}`);
  }
  return parsed;
}

function nullableCsv(value: string): string | null {
  return value.length > 0 ? value : null;
}

function countWords(text: string): number {
  return text.trim() ? text.trim().split(/\s+/u).length : 0;
}

function escapeCsv(value: string): string {
  return /[",\n\r]/.test(value) ? `"${value.replace(/"/g, '""')}"` : value;
}

function parseCsv(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let field = '';
  let quoted = false;
  for (let index = 0; index < text.length; index += 1) {
    const char = text[index]!;
    if (quoted) {
      if (char === '"' && text[index + 1] === '"') {
        field += '"';
        index += 1;
      } else if (char === '"') {
        quoted = false;
      } else {
        field += char;
      }
      continue;
    }
    if (char === '"') {
      quoted = true;
    } else if (char === ',') {
      row.push(field);
      field = '';
    } else if (char === '\n') {
      row.push(field);
      rows.push(row);
      row = [];
      field = '';
    } else if (char !== '\r') {
      field += char;
    }
  }
  if (quoted) throw new Error('Unterminated quoted field in MQM CSV');
  if (field.length > 0 || row.length > 0) {
    row.push(field);
    rows.push(row);
  }
  return rows;
}

function stableHash(value: string): number {
  let hash = 0x811c9dc5;
  for (let index = 0; index < value.length; index += 1) {
    hash ^= value.charCodeAt(index);
    hash = Math.imul(hash, 0x01000193);
  }
  return hash >>> 0;
}

function alphaLabel(index: number): string {
  let value = index;
  let label = '';
  do {
    label = String.fromCharCode(65 + (value % 26)) + label;
    value = Math.floor(value / 26) - 1;
  } while (value >= 0);
  return label;
}
