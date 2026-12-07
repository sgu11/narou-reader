import { describe, expect, it } from 'vitest';
import {
  BENCHMARK_ARTIFACT_VERSION,
  BENCHMARK_CHUNKING_CONTRACT,
  BENCHMARK_PIPELINE_CONTRACT_VERSION,
  buildBenchmarkManifest,
  defaultGlobalPromptSnapshot,
  runProductionShapedBenchmark,
  scoreBenchmarkTranslation,
  selectBenchmarkSamples,
  type BenchmarkModelInvocationProfile,
  type BenchmarkSample,
} from '@/modules/translation/application/translation-benchmark';
import type { TranslationProvider } from '@/modules/translation/domain/provider';
import { BENCHMARK_PROMPT_CONTRACT } from '@/modules/translation/domain/default-prompt';

describe('translation benchmark helpers', () => {
  const episodes = Array.from({ length: 6 }, (_, index) => ({
    id: `episode-${index + 1}`,
    episodeNumber: index + 1,
    titleJa: `第${index + 1}話`,
    sourceText: `${'本文。'.repeat(index === 4 ? 20 : index + 1)}\n\n続き。`,
    prefaceText: index === 1 ? '前書き' : null,
    afterwordText: null,
  }));

  const invocationProfiles: BenchmarkModelInvocationProfile[] = [
    {
      modelName: 'deepseek/deepseek-v4-flash',
      expectedProvider: 'deepseek-native',
      requestedReasoning: 'off',
      providerEffectiveReasoning: 'off',
      configuredMaxTokens: 4096,
      openRouterProviderHint: null,
    },
  ];

  it('selects early, middle, late, and long representative samples', () => {
    const samples = selectBenchmarkSamples(episodes, { limit: 4 });

    expect(samples.map((sample) => sample.reason)).toEqual(['early', 'middle', 'long', 'late']);
    expect(samples.map((sample) => sample.episodeNumber)).toEqual([1, 4, 5, 6]);
  });

  it('caps source text but keeps original source length', () => {
    const [sample] = selectBenchmarkSamples(
      [
        {
          id: 'long',
          episodeNumber: 1,
          titleJa: null,
          sourceText: 'あ'.repeat(5000),
        },
      ],
      { limit: 1, maxSourceChars: 1200 }
    );

    expect(sample.sourceText).toHaveLength(1200);
    expect(sample.sourceChars).toBe(5000);
    expect(sample.sampledSourceChars).toBe(1200);
    expect(sample.sourceTruncated).toBe(true);
  });

  it('deduplicates overlapping representative reasons and fills from spread', () => {
    const samples = selectBenchmarkSamples(episodes.slice(0, 3), { limit: 4 });

    expect(new Set(samples.map((sample) => sample.id)).size).toBe(samples.length);
    expect(samples.map((sample) => sample.episodeNumber)).toEqual([1, 2, 3]);
  });

  it('builds a deterministic manifest when generatedAt is provided', () => {
    const manifest = buildBenchmarkManifest({
      novelId: 'novel-1',
      models: ['deepseek/deepseek-v4-flash'],
      samples: selectBenchmarkSamples(episodes, { limit: 1 }),
      execute: false,
      invocationProfiles,
      generatedAt: '2026-07-03T00:00:00.000Z',
    });

    expect(manifest.generatedAt).toBe('2026-07-03T00:00:00.000Z');
    expect(manifest.execute).toBe(false);
    expect(manifest.models).toEqual(['deepseek/deepseek-v4-flash']);
    expect(manifest.schemaVersion).toBe(BENCHMARK_ARTIFACT_VERSION);
    expect(manifest.pipeline).toMatchObject({
      contractVersion: BENCHMARK_PIPELINE_CONTRACT_VERSION,
      lineSegmentContract: 'single-newline-v1',
      chunking: BENCHMARK_CHUNKING_CONTRACT,
      prompt: {
        descriptor: BENCHMARK_PROMPT_CONTRACT,
        defaultGlobalPromptSnapshot: defaultGlobalPromptSnapshot(),
      },
      invocationProfiles,
    });
    expect(manifest.pipeline.chunking).toMatchObject({
      thresholdChars: 7_500,
      targetChunkChars: 5_500,
    });
    expect(manifest.pipeline.prompt.descriptor.version).toBe('benchmark-prompt-contract-v11');
    expect(manifest.pipeline.fingerprint).toMatch(/^sha256:[a-f0-9]{64}$/);
    expect(JSON.stringify(manifest.pipeline)).not.toContain('일본 웹소설 한국어 번역 가이드라인');
  });

  it('fingerprints repair settings without embedding glossary terms in the manifest', () => {
    const input = {
      novelId: 'novel-1',
      models: ['deepseek/deepseek-v4-flash'],
      samples: [],
      execute: false,
      invocationProfiles,
    };
    const terms = [
      { termJa: 'リナ', termKo: '리나' },
      { termJa: '王都', termKo: '왕도' },
    ];
    const make = (glossaryTerms: typeof terms) =>
      buildBenchmarkManifest({
        ...input,
        repair: { structural: true, glossaryTerms },
      }).pipeline;
    expect(make(terms).fingerprint).toBe(make([...terms].reverse()).fingerprint);
    expect(make(terms).fingerprint).not.toBe(make(terms.slice(0, 1)).fingerprint);
    expect(make(terms).fingerprint).not.toBe(buildBenchmarkManifest(input).pipeline.fingerprint);
    expect(JSON.stringify(make(terms))).not.toContain('リナ');
    const sample = selectBenchmarkSamples([{ ...episodes[0], sourceText: 'リナが走った。' }], {
      limit: 1,
    })[0];
    expect(
      scoreBenchmarkTranslation({
        sample,
        translatedText: '그녀가 달렸다.',
        chunkCount: 1,
        confirmedTerms: terms,
      }).warnings.map(({ code }) => code)
    ).toContain('GLOSSARY_MISMATCH');
  });

  it('records the full SHA-256 prompt fingerprint', () => {
    expect(defaultGlobalPromptSnapshot()).toMatch(/^default-global-prompt:sha256:[a-f0-9]{64}$/);
  });

  it('scores translations with existing quality warnings', () => {
    const [sample] = selectBenchmarkSamples(episodes, { limit: 1 });
    const score = scoreBenchmarkTranslation({
      sample,
      translatedText: '',
      finishReason: 'stop',
      chunkCount: 1,
    });

    expect(score.errorCount).toBe(1);
    expect(score.sourceTruncated).toBe(false);
    expect(score.warnings[0]?.code).toBe('EMPTY_OUTPUT');
  });

  it('passes the executed chunk count into quality validation', () => {
    const [sample] = selectBenchmarkSamples(
      [
        {
          id: 'chunked',
          episodeNumber: 1,
          titleJa: null,
          sourceText: '원문 첫 줄이 충분히 깁니다.\n원문 둘째 줄도 충분히 깁니다.',
        },
      ],
      { limit: 1 }
    );
    const score = scoreBenchmarkTranslation({
      sample,
      translatedText:
        '같은 번역 줄이 충분히 길게 반복됩니다.\n같은 번역 줄이 충분히 길게 반복됩니다.',
      finishReason: 'stop',
      chunkCount: 2,
    });

    expect(score.warnings.some((warning) => warning.code === 'CHUNK_DUPLICATE_LINES')).toBe(true);
  });

  it('uses the production chunk, overlap, and exact separator contract', async () => {
    const source = Array.from({ length: 30 }, (_, index) => `本文${index + 1}`.repeat(500)).join(
      '\n\n'
    );
    const [sample] = selectBenchmarkSamples(
      [{ id: 'long', episodeNumber: 1, titleJa: null, sourceText: source }],
      { limit: 1, maxSourceChars: 30_000 }
    );
    const requests: Parameters<TranslationProvider['translate']>[0][] = [];
    const provider: TranslationProvider = {
      provider: 'fake',
      modelName: 'fake-model',
      async translate(request) {
        requests.push(request);
        return {
          translatedText: request.sourceText.replaceAll('本文', '본문'),
          provider: 'fake',
          modelName: 'fake-model',
          returnedModelName: 'fake-model',
          finishReason: 'stop',
        };
      },
    };

    const execution = await runProductionShapedBenchmark({ sample, provider });

    expect(execution.artifact.chunkCount).toBeGreaterThan(1);
    expect(execution.artifact.chunkPlan).toHaveLength(execution.artifact.chunkCount);
    expect(execution.artifact.chunkFinishReasons).toEqual(
      Array(execution.artifact.chunkCount).fill('stop')
    );
    expect(execution.artifact.lineStructureMatches).toBe(true);
    expect(execution.artifact.usageComplete).toBe(false);
    expect(requests[1]?.previousChunkSourceTail).toBeTruthy();
    expect(requests[1]?.previousChunkTranslation).toBeTruthy();
    expect(execution.result.translatedText).toContain('\n\n');
  });

  it('does not report partial chunk usage as an episode total', async () => {
    const source = Array.from({ length: 30 }, (_, index) => `本文${index + 1}`.repeat(500)).join(
      '\n'
    );
    const [sample] = selectBenchmarkSamples(
      [{ id: 'long', episodeNumber: 1, titleJa: null, sourceText: source }],
      { limit: 1, maxSourceChars: 30_000 }
    );
    let calls = 0;
    const provider: TranslationProvider = {
      provider: 'fake',
      modelName: 'fake-model',
      async translate(request) {
        calls += 1;
        return {
          translatedText: request.sourceText.replaceAll('本文', '본문'),
          provider: 'fake',
          modelName: 'fake-model',
          returnedModelName: 'fake-model',
          ...(calls === 1 ? { inputTokens: 100, outputTokens: 200, cacheHitTokens: 50 } : {}),
        };
      },
    };

    const execution = await runProductionShapedBenchmark({ sample, provider });

    expect(execution.artifact.chunkCount).toBeGreaterThan(1);
    expect(execution.artifact.usageComplete).toBe(false);
    expect(execution.result.inputTokens).toBeUndefined();
    expect(execution.result.outputTokens).toBeUndefined();
    expect(execution.result.cacheHitTokens).toBeUndefined();
  });
});

describe('production-shaped benchmark repair measurement', () => {
  const makeSample = (sourceText: string): BenchmarkSample => ({
    id: 'repair-sample',
    episodeNumber: 1,
    titleJa: null,
    sourceText,
    sourceChars: sourceText.length,
    sampledSourceChars: sourceText.length,
    sourceTruncated: false,
    hasAuthorNotes: false,
    reason: 'early',
  });

  it('reports mode none when no repair policy is requested', async () => {
    const source = '本文その一。\n\n本文その二。';
    const provider: TranslationProvider = {
      provider: 'fake',
      modelName: 'fake-model',
      async translate(request) {
        return {
          translatedText: request.sourceText.replaceAll('本文', '본문'),
          provider: 'fake',
          modelName: 'fake-model',
          returnedModelName: 'fake-model',
          finishReason: 'stop',
        };
      },
    };

    const execution = await runProductionShapedBenchmark({
      sample: makeSample(source),
      provider,
    });

    expect(execution.artifact.repair?.mode).toBe('none');
    expect(execution.artifact.repair?.extraCalls).toBe(0);
  });

  it('measures episode-level structural repair adoption', async () => {
    const source = '本文その一。\n\n本文その二。\n\n本文その三。';
    const sample = makeSample(source);
    let calls = 0;
    const provider: TranslationProvider = {
      provider: 'fake',
      modelName: 'fake-model',
      async translate(request) {
        calls += 1;
        const ok = request.sourceText.replace(
          /[^\n]+/g,
          (line) => '가'.repeat(line.length - 1) + '.'
        );
        return {
          translatedText: calls === 1 ? ok.replaceAll('\n', '') : ok,
          provider: 'fake',
          modelName: 'fake-model',
          returnedModelName: 'fake-model',
          finishReason: 'stop',
          inputTokens: 100,
          outputTokens: 200,
        };
      },
    };

    const execution = await runProductionShapedBenchmark({
      sample,
      provider,
      repair: { structural: true },
    });

    expect(calls).toBe(2);
    expect(execution.artifact.repair?.mode).toBe('structural');
    expect(execution.artifact.repair?.structuralAttempted).toBe(true);
    expect(execution.artifact.repair?.structuralAdopted).toBe(true);
    expect(execution.artifact.repair?.extraCalls).toBe(1);
    expect(execution.artifact.repair?.extraInputTokens).toBe(100);
    expect(execution.artifact.repair?.extraOutputTokens).toBe(200);
    expect(execution.artifact.lineStructureMatches).toBe(true);
  });

  it('measures surgical [[line]] glossary revision adoption in a single call', async () => {
    const source = 'ハルカが来た。\n\n彼女は笑った。';
    const sample = makeSample(source);
    const provider: TranslationProvider = {
      provider: 'fake',
      modelName: 'fake-model',
      async translate(request) {
        const fixed = request.repairInstructions
          ? '[[1]] 하루카가 왔다.'
          : '그 여자아이가 왔다.\n\n그녀는 웃었다.';
        return {
          translatedText: fixed,
          provider: 'fake',
          modelName: 'fake-model',
          returnedModelName: 'fake-model',
          finishReason: 'stop',
        };
      },
    };

    const execution = await runProductionShapedBenchmark({
      sample,
      provider,
      repair: {
        structural: false,
        glossaryTerms: [{ termJa: 'ハルカ', termKo: '하루카' }],
      },
    });

    expect(execution.artifact.repair?.mode).toBe('glossary');
    expect(execution.artifact.repair?.glossaryAttempted).toBe(true);
    expect(execution.artifact.repair?.glossaryAdopted).toBe(true);
    expect(execution.artifact.repair?.glossaryMissedBefore).toEqual(['ハルカ']);
    expect(execution.artifact.repair?.glossaryMissedAfter).toEqual([]);
    expect(execution.artifact.repair?.extraCalls).toBe(1);
    expect(execution.result.translatedText).toBe('하루카가 왔다.\n\n그녀는 웃었다.');
  });
  it('keeps an unaligned glossary miss visible without launching a full-draft repair', async () => {
    const execution = await runProductionShapedBenchmark({
      sample: makeSample('ハルカが来た。\n\n彼女は笑った。'),
      provider: {
        provider: 'fake',
        modelName: 'fake-model',
        async translate(request) {
          expect(request.repairInstructions).toBeUndefined();
          return {
            translatedText: '그 여자아이가 와서 웃었다.',
            modelName: 'fake-model',
            provider: 'fake',
            finishReason: 'stop',
          };
        },
      },
      repair: { structural: false, glossaryTerms: [{ termJa: 'ハルカ', termKo: '하루카' }] },
    });
    expect(execution.artifact.repair).toMatchObject({
      glossaryAttempted: false,
      glossaryAdopted: false,
      glossaryMissedBefore: ['ハルカ'],
      extraCalls: 0,
    });
  });

  it('measures per-chunk structural repair adoption on chunked samples', async () => {
    const line = '本文を繰り返す。'.repeat(40);
    const source = Array.from({ length: 60 }, () => line).join('\n');
    const sample = makeSample(source);
    let calls = 0;
    const provider: TranslationProvider = {
      provider: 'fake',
      modelName: 'fake-model',
      async translate(request) {
        calls += 1;
        const ok = request.sourceText.replace(
          /[^\n]+/g,
          (line) => '가'.repeat(line.length - 1) + '.'
        );
        return {
          translatedText: calls % 2 === 1 ? ok.replaceAll('\n', '') : ok,
          provider: 'fake',
          modelName: 'fake-model',
          returnedModelName: 'fake-model',
          finishReason: 'stop',
          inputTokens: calls % 2 === 1 ? 100 : 250,
          outputTokens: calls % 2 === 1 ? 33 : 75,
        };
      },
    };

    const execution = await runProductionShapedBenchmark({
      sample,
      provider,
      repair: { structural: true },
    });

    expect(execution.artifact.chunkCount).toBeGreaterThan(1);
    expect(execution.artifact.repair?.mode).toBe('structural');
    expect(execution.artifact.repair?.chunkRepairAttempts).toBe(execution.artifact.chunkCount);
    expect(execution.artifact.repair?.chunkRepairAdoptions).toBe(execution.artifact.chunkCount);
    expect(execution.artifact.repair?.extraCalls).toBe(execution.artifact.chunkCount);
    expect(execution.artifact.repair?.extraInputTokens).toBe(250 * execution.artifact.chunkCount);
    expect(execution.result.inputTokens).toBe(350 * execution.artifact.chunkCount);
    expect(execution.result.outputTokens).toBe(108 * execution.artifact.chunkCount);
    expect(execution.artifact.lineStructureMatches).toBe(true);
  });

  it('passes activeReference and executes surgical missing-line repair when missingIndexedLineIds occur', async () => {
    const source = 'ハルカが来た。\n\n彼女は笑った。\n夜が明けた。';
    const sample = makeSample(source);
    const seenRequests: Parameters<TranslationProvider['translate']>[0][] = [];
    const provider: TranslationProvider = {
      provider: 'fake',
      modelName: 'fake-model',
      async translate(request) {
        seenRequests.push(request);
        if (seenRequests.length === 1) {
          return {
            translatedText: '하루카가 왔다.\n\n\n날이 밝았다.',
            missingIndexedLineIds: [2],
            provider: 'fake',
            modelName: 'fake-model',
            returnedModelName: 'fake-model',
            finishReason: 'stop',
          };
        }
        return {
          translatedText: '[2] 그녀는 웃었다.',
          provider: 'fake',
          modelName: 'fake-model',
          returnedModelName: 'fake-model',
          finishReason: 'stop',
        };
      },
    };

    const execution = await runProductionShapedBenchmark({
      sample,
      provider,
      repair: {
        structural: true,
        glossaryTerms: [{ termJa: 'ハルカ', termKo: '하루카' }],
      },
    });

    expect(seenRequests[0]?.activeReference).toContain('ハルカ → 하루카');
    expect(seenRequests[1]?.sourceText).toBe('[2] 彼女は笑った。');
    expect(seenRequests[1]?.temperatureOverride).toBe(0.3);
    expect(execution.result.translatedText).toBe('하루카가 왔다.\n\n그녀는 웃었다.\n날이 밝았다.');
    expect(execution.artifact.lineStructureMatches).toBe(true);
    expect(execution.artifact.repair?.extraCalls).toBe(1);
  });

  it('falls through to structural retry when surgical missing-line repair throws', async () => {
    const source = 'ハルカが来た。\n\n彼女は笑った。\n夜が明けた。';
    const sample = makeSample(source);
    let call = 0;
    const provider: TranslationProvider = {
      provider: 'fake',
      modelName: 'fake-model',
      async translate() {
        call += 1;
        if (call === 1) {
          return {
            translatedText: '하루카가 왔다.\n\n\n날이 밝았다.',
            missingIndexedLineIds: [2],
            provider: 'fake',
            modelName: 'fake-model',
            returnedModelName: 'fake-model',
            finishReason: 'stop',
          };
        }
        if (call === 2) {
          throw new Error('transient surgical repair error');
        }
        return {
          translatedText: '하루카가 왔다.\n\n그녀는 웃었다.\n날이 밝았다.',
          provider: 'fake',
          modelName: 'fake-model',
          returnedModelName: 'fake-model',
          finishReason: 'stop',
        };
      },
    };

    const execution = await runProductionShapedBenchmark({
      sample,
      provider,
      repair: { structural: true },
    });

    expect(call).toBe(3);
    expect(execution.artifact.repair?.structuralAttempted).toBe(true);
    expect(execution.artifact.repair?.structuralAdopted).toBe(true);
    expect(execution.result.translatedText).toBe('하루카가 왔다.\n\n그녀는 웃었다.\n날이 밝았다.');
  });
});
