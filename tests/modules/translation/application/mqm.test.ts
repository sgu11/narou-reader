import { describe, expect, it } from 'vitest';
import {
  benchmarkArtifactToMqmCandidates,
  buildMqmAnnotationTemplate,
  buildMqmBlindBatch,
  parseMqmAnnotationCsv,
  parseMqmAnnotationsJsonl,
  parseMqmBatchJsonl,
  scoreMqmAnnotations,
  serializeMqmAnnotationCsv,
  serializeMqmAnnotationsJsonl,
  serializeMqmAnnotationsCsv,
  serializeMqmBatchJsonl,
  validateMqmAcceptanceAnnotationCoverage,
  validateMqmAnnotationsAgainstBatch,
  validateMqmCompleteAnnotationCoverage,
  expectedProviderReturnedModelName,
  providerReturnedModelMatches,
} from '@/modules/translation/application/mqm';
import {
  buildBenchmarkChunkPlan,
  buildBenchmarkManifest,
  type BenchmarkModelInvocationProfile,
} from '@/modules/translation/application/translation-benchmark';

const candidates = [
  {
    episodeId: 'episode-1',
    episodeNumber: 12,
    titleJa: '十二話',
    sourceText: '先行\n\n次行\n三行',
    translations: [
      { systemId: 'model-a', translatedText: '앞줄\n\n둘째 줄\n셋째 줄' },
      { systemId: 'model-b', translatedText: '첫 줄\n\n두 번째 줄\n세 번째 줄' },
    ],
  },
];

function createBatch() {
  return buildMqmBlindBatch({
    batchId: 'batch-20260730',
    blindSeed: 'blind-seed-for-reviewers',
    candidates,
    createdAt: '2026-07-30T00:00:00.000Z',
  });
}

function completeAnnotations(batch: ReturnType<typeof createBatch>, annotatorId: string) {
  const rows = buildMqmAnnotationTemplate(batch, annotatorId);
  for (const row of rows) {
    row.status = 'completed';
    row.annotated_at = '2026-07-30T10:15:00.000Z';
  }
  return parseMqmAnnotationCsv(serializeMqmAnnotationCsv(rows));
}

describe('MQM blind batch', () => {
  it('uses stable segment IDs and keeps system identities out of public JSONL', () => {
    const batch = createBatch();
    const repeated = createBatch();
    const jsonl = serializeMqmBatchJsonl(batch);

    expect(batch.items.map((item) => item.segmentId)).toEqual([
      'episode-1:line:000000',
      'episode-1:line:000002',
      'episode-1:line:000003',
    ]);
    expect(batch.privateLabelMap).toEqual(repeated.privateLabelMap);
    expect(batch.items.map((item) => item.variants.map((variant) => variant.systemLabel))).toEqual(
      repeated.items.map((item) => item.variants.map((variant) => variant.systemLabel))
    );
    expect(jsonl).not.toContain('model-a');
    expect(jsonl).not.toContain('model-b');

    const parsed = parseMqmBatchJsonl(jsonl);
    expect(parsed.manifest.itemCount).toBe(3);
    expect(parsed.manifest.systemCount).toBe(2);
  });

  it('carries adjacent source and per-system target context', () => {
    const batch = createBatch();
    const item = batch.items[1]!;

    expect(item.titleJa).toBe('十二話');
    expect(item.sourceText).toBe('次行');
    expect(item.sourceContextBefore).toBe('先行');
    expect(item.sourceContextAfter).toBe('三行');
    expect(item.variants.every((variant) => variant.targetContextBefore)).toBe(true);
    expect(item.variants.every((variant) => variant.targetContextAfter)).toBe(true);
    expect(item.variants.every((variant) => variant.lineStructureMatches)).toBe(true);
  });

  it('rejects inconsistent manifest counts and malformed variant ordering', () => {
    const batch = createBatch();
    const wrongCount = serializeMqmBatchJsonl(batch).replace('"itemCount":3', '"itemCount":99');
    expect(() => parseMqmBatchJsonl(wrongCount)).toThrow(/itemCount/);

    const malformed = structuredClone(batch);
    malformed.items[0]!.variants[0]!.displayOrder = 2;
    expect(() => serializeMqmBatchJsonl(malformed)).toThrow(/displayOrder/);

    const labelMismatch = structuredClone(batch);
    labelMismatch.items[1]!.variants[1]!.systemLabel = 'System C';
    expect(() => serializeMqmBatchJsonl(labelMismatch)).toThrow(/batch-wide blinded system labels/);
  });

  it('rejects duplicate or incomplete system candidates before blinding', () => {
    const incomplete = [
      candidates[0]!,
      {
        ...candidates[0]!,
        episodeId: 'episode-2',
        episodeNumber: 13,
        translations: [candidates[0]!.translations[0]!],
      },
    ];
    expect(() =>
      buildMqmBlindBatch({
        batchId: 'batch-incomplete',
        blindSeed: 'seed',
        candidates: incomplete,
      })
    ).toThrow(/exact benchmark system set/);

    const duplicate = [
      {
        ...candidates[0]!,
        translations: [
          ...candidates[0]!.translations,
          { systemId: 'model-a', translatedText: '중복 번역' },
        ],
      },
    ];
    expect(() =>
      buildMqmBlindBatch({
        batchId: 'batch-duplicate',
        blindSeed: 'seed',
        candidates: duplicate,
      })
    ).toThrow(/repeats a systemId/);
  });

  it('refuses omitted or added target lines before creating line-indexed MQM items', () => {
    const omission = [
      {
        ...candidates[0]!,
        translations: [
          { systemId: 'model-a', translatedText: '앞줄\n\n셋째 줄' },
          candidates[0]!.translations[1]!,
        ],
      },
    ];
    expect(() =>
      buildMqmBlindBatch({
        batchId: 'batch-omission',
        blindSeed: 'seed',
        candidates: omission,
      })
    ).toThrow(/target line count/);

    const addition = [
      {
        ...candidates[0]!,
        translations: [
          { systemId: 'model-a', translatedText: '앞줄\n\n둘째 줄\n셋째 줄\n추가 줄' },
          candidates[0]!.translations[1]!,
        ],
      },
    ];
    expect(() =>
      buildMqmBlindBatch({
        batchId: 'batch-addition',
        blindSeed: 'seed',
        candidates: addition,
      })
    ).toThrow(/target line count/);
  });
});

describe('MQM annotation import and scoring', () => {
  it('round-trips contextual CSV and validates spans and timestamps', () => {
    const batch = createBatch();
    const rows = buildMqmAnnotationTemplate(batch, 'annotator-a');
    const row = rows[0]!;
    row.status = 'completed';
    row.annotated_at = '2026-07-30T10:15:00.000Z';
    row.issues_json = JSON.stringify([
      {
        category: 'accuracy',
        subcategory: 'mistranslation',
        severity: 'major',
        sourceSpan: { start: 0, end: 2 },
        targetSpan: { start: 0, end: 1 },
      },
    ]);

    const csv = serializeMqmAnnotationCsv(rows);
    expect(csv).toContain('title_ja');
    expect(csv).toContain('source_context_before');
    expect(csv).toContain('target_context_after');
    const annotations = parseMqmAnnotationCsv(csv);
    expect(annotations[0]).toMatchObject({
      annotatorId: 'annotator-a',
      status: 'completed',
      titleJa: '十二話',
      sourceContextAfter: '次行',
    });
    validateMqmAnnotationsAgainstBatch(annotations, batch);

    const invalidSpan = rows.map((existing) => ({ ...existing }));
    invalidSpan[0]!.issues_json = JSON.stringify([
      {
        category: 'accuracy',
        subcategory: 'mistranslation',
        severity: 'minor',
        sourceSpan: { start: 0, end: 99 },
      },
    ]);
    expect(() => parseMqmAnnotationCsv(serializeMqmAnnotationCsv(invalidSpan))).toThrow(
      /sourceSpan/
    );

    const invalidTime = rows.map((existing) => ({ ...existing }));
    invalidTime[0]!.annotated_at = 'tomorrow';
    expect(() => parseMqmAnnotationCsv(serializeMqmAnnotationCsv(invalidTime))).toThrow();

    const missingCompletedTime = rows.map((existing) => ({ ...existing }));
    missingCompletedTime[0]!.annotated_at = '';
    expect(() => parseMqmAnnotationCsv(serializeMqmAnnotationCsv(missingCompletedTime))).toThrow(
      /annotatedAt/
    );
  });

  it('requires imported source and target content to match the public batch', () => {
    const batch = createBatch();
    const rows = buildMqmAnnotationTemplate(batch, 'annotator-a');
    const annotations = parseMqmAnnotationCsv(serializeMqmAnnotationCsv(rows));
    const tampered = structuredClone(annotations);
    tampered[0]!.translatedText = '바꾼 번역';

    expect(() => validateMqmAnnotationsAgainstBatch(tampered, batch)).toThrow(/content changed/);
  });

  it('validates comparative ranks per annotator and source segment', () => {
    const batch = createBatch();
    const rows = buildMqmAnnotationTemplate(batch, 'annotator-a');
    for (const row of rows.slice(0, 2)) {
      row.status = 'completed';
      row.annotated_at = '2026-07-30T10:15:00.000Z';
    }
    rows[0]!.comparative_rank = '1';
    rows[1]!.comparative_rank = '1';
    const duplicateRank = parseMqmAnnotationCsv(serializeMqmAnnotationCsv(rows));
    expect(() => validateMqmAnnotationsAgainstBatch(duplicateRank, batch)).toThrow(
      /must be unique/
    );

    rows[1]!.comparative_rank = '3';
    const outOfBoundsRank = parseMqmAnnotationCsv(serializeMqmAnnotationCsv(rows));
    expect(() => validateMqmAnnotationsAgainstBatch(outOfBoundsRank, batch)).toThrow(
      /outside 1\.\.2/
    );
  });

  it('produces portable annotation JSONL and inter-annotator coverage', () => {
    const batch = createBatch();
    const rows = buildMqmAnnotationTemplate(batch, 'annotator-a');
    rows[0]!.status = 'completed';
    rows[0]!.annotated_at = '2026-07-30T10:15:00.000Z';
    rows[0]!.issues_json = JSON.stringify([
      {
        category: 'accuracy',
        subcategory: 'mistranslation',
        severity: 'major',
      },
    ]);
    const [first] = parseMqmAnnotationCsv(serializeMqmAnnotationCsv(rows));
    const second = {
      ...first!,
      annotationId: `${first!.annotationId}:second`,
      annotatorId: 'annotator-b',
      issues: [],
    };
    const jsonl = serializeMqmAnnotationsJsonl([first!, second]);
    const parsed = parseMqmAnnotationsJsonl(jsonl);
    const score = scoreMqmAnnotations(parsed);

    expect(score.completedAnnotations).toBe(2);
    expect(score.systems[0]!.totalPenalty).toBe(5);
    expect(score.systems[0]!.issueCounts.pass).toBe(1);
    expect(score.systems[0]!.categoryCounts.accuracy).toBe(1);
    expect(score.interAnnotatorCoverage).toEqual([
      {
        annotatorA: 'annotator-a',
        annotatorB: 'annotator-b',
        sharedCompletedItems: 1,
        exactIssueSetMatches: 0,
        exactIssueSetAgreement: 0,
      },
    ]);
  });

  it('serializes validated annotations back to the CLI CSV contract', () => {
    const batch = createBatch();
    const rows = buildMqmAnnotationTemplate(batch, 'annotator-a');
    rows[0]!.issues_json = JSON.stringify([
      {
        category: 'accuracy',
        subcategory: 'mistranslation',
        severity: 'major',
        comment: 'wrong meaning',
      },
    ]);
    const annotations = parseMqmAnnotationCsv(serializeMqmAnnotationCsv(rows));

    expect(parseMqmAnnotationCsv(serializeMqmAnnotationsCsv(annotations))).toEqual(annotations);
  });

  it('keeps row validation draft-friendly and accepts one complete human reviewer', () => {
    const batch = createBatch();
    const draftRows = buildMqmAnnotationTemplate(batch, 'annotator-a');
    const drafts = parseMqmAnnotationCsv(serializeMqmAnnotationCsv(draftRows));
    expect(() => validateMqmAnnotationsAgainstBatch(drafts, batch)).not.toThrow();
    expect(() => validateMqmCompleteAnnotationCoverage(drafts, batch)).toThrow(/draft rows/);
    expect(() => scoreMqmAnnotations(drafts)).toThrow(/draft annotations/);
    expect(() => scoreMqmAnnotations([])).toThrow(/at least one complete annotation/);

    const completeA = completeAnnotations(batch, 'annotator-a');
    expect(() => validateMqmCompleteAnnotationCoverage(completeA, batch)).not.toThrow();
    expect(() => validateMqmAcceptanceAnnotationCoverage(completeA, batch)).not.toThrow();
    expect(() => scoreMqmAnnotations(completeA)).not.toThrow();
    expect(() => validateMqmCompleteAnnotationCoverage(completeA.slice(1), batch)).toThrow(
      /every batch item and blinded system exactly once/
    );

    const completeB = completeAnnotations(batch, 'annotator-b');
    expect(() =>
      validateMqmCompleteAnnotationCoverage([...completeA, ...completeB], batch)
    ).not.toThrow();

    expect(() =>
      validateMqmAcceptanceAnnotationCoverage([...completeA, ...completeB], batch)
    ).not.toThrow();
    const adjudicated = [...completeA, ...completeB].map((annotation) => ({
      ...annotation,
      status: 'adjudicated' as const,
    }));
    expect(() => validateMqmAcceptanceAnnotationCoverage(adjudicated, batch)).not.toThrow();

    const llmRows = buildMqmAnnotationTemplate(batch, 'llm-reviewer', {
      kind: 'llm',
      provider: 'cpa',
      route: 'https://cpa.example.com/v1',
      modelName: 'gpt-5.6-luna',
      returnedModelName: 'gpt-5.6-luna',
      promptVersion: 'mqm-review-v1',
      reasoningEffort: 'high',
    });
    for (const row of llmRows) {
      row.status = 'completed';
      row.annotated_at = '2026-07-31T10:15:00.000Z';
    }
    const llmAnnotations = parseMqmAnnotationCsv(serializeMqmAnnotationCsv(llmRows));
    expect(() => validateMqmCompleteAnnotationCoverage(llmAnnotations, batch)).not.toThrow();
    expect(() => validateMqmAcceptanceAnnotationCoverage(llmAnnotations, batch)).toThrow(
      /human reviewer/
    );
    expect(
      parseMqmAnnotationCsv(serializeMqmAnnotationsCsv(llmAnnotations))[0]!.reviewer
    ).toMatchObject({ kind: 'llm', modelName: 'gpt-5.6-luna', reasoningEffort: 'high' });
  });

  it('defaults legacy mqm-v1 JSONL annotations to human provenance', () => {
    const [annotation] = completeAnnotations(createBatch(), 'legacy-human');
    const legacy = structuredClone(annotation!);
    delete (legacy as Partial<typeof legacy>).reviewer;

    expect(parseMqmAnnotationsJsonl(`${JSON.stringify(legacy)}\n`)[0]!.reviewer).toEqual({
      kind: 'human',
    });
  });
});

describe('benchmark conversion', () => {
  const sourceText = '日本語\n\n次行';
  const profiles: BenchmarkModelInvocationProfile[] = ['model-a', 'model-b'].map((modelName) => ({
    modelName,
    expectedProvider: 'openrouter',
    requestedReasoning: 'off',
    providerEffectiveReasoning: null,
    configuredMaxTokens: 4096,
    openRouterProviderHint: null,
  }));

  it('normalizes only the explicit native DeepSeek route identity', () => {
    expect(expectedProviderReturnedModelName('deepseek/deepseek-v4-flash', 'deepseek-native')).toBe(
      'deepseek-v4-flash'
    );
    expect(expectedProviderReturnedModelName('deepseek/deepseek-v4-flash', 'openrouter')).toBe(
      'deepseek/deepseek-v4-flash'
    );
    expect(providerReturnedModelMatches('kimi-k3', 'cpa', 'k3')).toBe(true);
    expect(providerReturnedModelMatches('grok-4.5', 'cpa', 'grok-4.5-build')).toBe(true);
    expect(providerReturnedModelMatches('gpt-5.6-sol', 'cpa', 'other')).toBe(false);
  });

  interface FixtureBenchmarkResult {
    sampleId: string;
    modelName: string;
    translatedText: string | null;
    provider: string | null;
    returnedModelName: string | null;
    finishReason: string | null;
    sourceTruncated: boolean;
    warningCount: number | null;
    errorCount: number | null;
    qualityWarnings: Array<{
      code: string;
      message: string;
      severity: 'info' | 'warning' | 'error';
    }> | null;
    chunkCount: number | null;
    chunkPlan: Array<{
      index: number;
      sourceChars: number;
      startLineIndex: number;
      endLineIndex: number;
      separatorAfterSha256: string;
      overlapSourceTailChars: number;
    }> | null;
    chunkFinishReasons: Array<string | null> | null;
    sourceLineCount: number | null;
    sourceBlankLineIndexes: number[] | null;
    sourceStartsWithNewline: boolean | null;
    sourceEndsWithNewline: boolean | null;
    translatedLineCount: number | null;
    translatedBlankLineIndexes: number[] | null;
    translatedStartsWithNewline: boolean | null;
    translatedEndsWithNewline: boolean | null;
    lineStructureMatches: boolean | null;
    usageComplete: boolean | null;
    rateLimited: boolean | null;
    error: string | null;
  }

  function completeArtifact(): {
    manifest: ReturnType<typeof buildBenchmarkManifest>;
    results: FixtureBenchmarkResult[];
  } {
    const manifest = buildBenchmarkManifest({
      novelId: 'novel-1',
      models: ['model-a', 'model-b'],
      samples: [
        {
          id: 'episode-1',
          episodeNumber: 1,
          titleJa: null,
          sourceText,
          sourceChars: sourceText.length,
          sampledSourceChars: sourceText.length,
          sourceTruncated: false,
          hasAuthorNotes: false,
          reason: 'early',
        },
      ],
      execute: true,
      invocationProfiles: profiles,
      generatedAt: '2026-07-30T00:00:00.000Z',
    });
    const result = (modelName: string, translatedText: string): FixtureBenchmarkResult => ({
      sampleId: 'episode-1',
      modelName,
      translatedText,
      provider: 'openrouter',
      returnedModelName: modelName,
      finishReason: 'stop',
      sourceTruncated: false,
      warningCount: 0,
      errorCount: 0,
      qualityWarnings: [],
      chunkCount: 1,
      chunkPlan: buildBenchmarkChunkPlan(sourceText),
      chunkFinishReasons: ['stop'],
      sourceLineCount: 3,
      sourceBlankLineIndexes: [1],
      sourceStartsWithNewline: false,
      sourceEndsWithNewline: false,
      translatedLineCount: 3,
      translatedBlankLineIndexes: [1],
      translatedStartsWithNewline: false,
      translatedEndsWithNewline: false,
      lineStructureMatches: true,
      usageComplete: true,
      rateLimited: false,
      error: null,
    });
    return {
      manifest,
      results: [
        result('model-a', '한국어\n\n다음 줄'),
        result('model-b', '다른 한국어\n\n다음 줄'),
      ],
    };
  }

  it('fails closed for unversioned artifacts and missing model results', () => {
    const unversioned = completeArtifact() as unknown as {
      manifest: Record<string, unknown>;
      results: unknown[];
    };
    delete unversioned.manifest.schemaVersion;
    expect(() => benchmarkArtifactToMqmCandidates(unversioned)).toThrow(
      /unversioned or older artifacts fail closed/i
    );

    const incomplete = completeArtifact();
    incomplete.results[1]!.translatedText = null;
    expect(() => benchmarkArtifactToMqmCandidates(incomplete)).toThrow(/incomplete/);
  });

  it('refuses omission, addition, structural warnings, error warnings, and truncation evidence', () => {
    const omission = completeArtifact();
    omission.results[0]!.translatedText = '한국어\n\n';
    omission.results[0]!.translatedLineCount = 2;
    omission.results[0]!.translatedBlankLineIndexes = [1];
    expect(() => benchmarkArtifactToMqmCandidates(omission)).toThrow(
      /target structure does not match/i
    );

    const addition = completeArtifact();
    addition.results[0]!.translatedText = '한국어\n\n다음 줄\n추가 줄';
    addition.results[0]!.translatedLineCount = 4;
    addition.results[0]!.translatedBlankLineIndexes = [1];
    expect(() => benchmarkArtifactToMqmCandidates(addition)).toThrow(
      /target structure does not match/i
    );

    const structuralWarning = completeArtifact();
    structuralWarning.results[0]!.warningCount = 1;
    structuralWarning.results[0]!.qualityWarnings = [
      {
        code: 'PARAGRAPH_COUNT_MISMATCH',
        message: 'different line count',
        severity: 'warning',
      },
    ];
    expect(() => benchmarkArtifactToMqmCandidates(structuralWarning)).toThrow(
      /reports PARAGRAPH_COUNT_MISMATCH/
    );

    const errorWarning = completeArtifact();
    errorWarning.results[0]!.warningCount = 1;
    errorWarning.results[0]!.errorCount = 1;
    errorWarning.results[0]!.qualityWarnings = [
      {
        code: 'EMPTY_OUTPUT',
        message: 'empty output',
        severity: 'error',
      },
    ];
    expect(() => benchmarkArtifactToMqmCandidates(errorWarning)).toThrow(/reports 1 quality error/);

    const truncated = completeArtifact();
    truncated.manifest.samples[0]!.sourceTruncated = true;
    truncated.results.forEach((result) => {
      result.sourceTruncated = true;
    });
    expect(() => benchmarkArtifactToMqmCandidates(truncated)).toThrow(
      /refuses truncated source sample/i
    );
  });

  it('fails closed on length finishes and incomplete acceptance usage, while explicit pilot stays non-acceptance', () => {
    const length = completeArtifact();
    length.results[0]!.finishReason = 'length';
    length.results[0]!.chunkFinishReasons = ['length'];
    expect(() => benchmarkArtifactToMqmCandidates(length)).toThrow(
      /finishReason=length is not a terminal stop/
    );

    const partialUsage = completeArtifact();
    partialUsage.results[0]!.usageComplete = false;
    expect(() => benchmarkArtifactToMqmCandidates(partialUsage)).toThrow(
      /acceptance requires complete token accounting/
    );

    const candidatesForPilot = benchmarkArtifactToMqmCandidates(partialUsage, { mode: 'pilot' });
    const pilotBatch = buildMqmBlindBatch({
      batchId: 'pilot-batch',
      blindSeed: 'seed',
      candidates: candidatesForPilot,
      evaluationMode: 'pilot',
    });
    expect(pilotBatch.manifest).toMatchObject({
      evaluationMode: 'pilot',
      benchmarkEvidence: {
        pipelineFingerprint: partialUsage.manifest.pipeline.fingerprint,
      },
    });
    expect(pilotBatch.privateBenchmarkEvidence?.results[0]?.usageComplete).toBe(false);
  });

  it('rejects a provider-returned model that differs from the requested system', () => {
    const mismatchedModel = completeArtifact();
    mismatchedModel.results[0]!.returnedModelName = 'routed-model-alias';

    expect(() => benchmarkArtifactToMqmCandidates(mismatchedModel)).toThrow(
      /upstream returned model evidence must match the expected provider route/i
    );
  });

  it('rejects a chunk plan that does not match deterministic source splitting', () => {
    const tampered = completeArtifact();
    tampered.results[0]!.chunkPlan![0]!.sourceChars -= 1;

    expect(() => benchmarkArtifactToMqmCandidates(tampered)).toThrow(
      /chunk plan does not match deterministic source splitting/i
    );
  });

  it('uses complete structurally aligned benchmark text as MQM candidates and retains only private provider evidence', () => {
    const artifact = completeArtifact();
    const converted = benchmarkArtifactToMqmCandidates(artifact);
    const batch = buildMqmBlindBatch({
      batchId: 'acceptance-batch',
      blindSeed: 'seed',
      candidates: converted,
    });

    expect(converted).toEqual([
      {
        episodeId: 'episode-1',
        episodeNumber: 1,
        titleJa: null,
        sourceText,
        sourceTruncated: false,
        benchmarkEvidence: expect.objectContaining({
          pipelineFingerprint: artifact.manifest.pipeline.fingerprint,
        }),
        translations: [
          expect.objectContaining({ systemId: 'model-a', translatedText: '한국어\n\n다음 줄' }),
          expect.objectContaining({
            systemId: 'model-b',
            translatedText: '다른 한국어\n\n다음 줄',
          }),
        ],
      },
    ]);
    expect(serializeMqmBatchJsonl(batch)).not.toContain('model-a');
    expect(batch.privateBenchmarkEvidence?.results).toHaveLength(2);
    expect(batch.privateBenchmarkEvidence?.results[0]).toMatchObject({
      provider: 'openrouter',
      finishReason: 'stop',
      chunkCount: 1,
    });
  });
});
