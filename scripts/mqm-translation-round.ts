import { createHash, randomBytes } from 'node:crypto';
import { chmod, mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { z } from 'zod';
import {
  buildBenchmarkChunkPlan,
  runProductionShapedBenchmark,
  scoreBenchmarkTranslation,
} from '@/modules/translation/application/translation-benchmark';
import {
  countRetryableIssues,
  shouldRetryTranslation,
} from '@/modules/translation/application/quality-validation';
import {
  buildMqmAnnotationTemplate,
  buildMqmBlindBatch,
  serializeMqmAnnotationCsv,
  serializeMqmBatchJsonl,
  type MqmEpisodeCandidate,
} from '@/modules/translation/application/mqm';
import { createTranslationProvider } from '@/modules/translation/infra/translation-provider-factory';
import { env, requireCpaApiUrl, type ReasoningEffort } from '@/lib/env';

const snapshotSchema = z.object({
  novelId: z.string().uuid(),
  novelTitle: z.string().min(1),
  episode: z.object({
    id: z.string().uuid(),
    episodeNumber: z.number().int().positive(),
    titleJa: z.string().nullable(),
    sourceText: z.string().min(1),
  }),
  baseline: z.object({
    provider: z.string().min(1),
    modelName: z.string().min(1),
    translatedText: z.string().min(1),
    promptVersion: z.string().min(1),
    promptFingerprint: z.string().min(1),
    globalPrompt: z.string().default(''),
    glossarySnapshot: z.string().default(''),
    contextPack: z.string().default(''),
  }),
});

interface TranslationReceipt {
  source: 'stored-baseline' | 'fresh-cpa';
  modelName: string;
  provider: string;
  returnedModelName: string | null;
  requestedReasoning: ReasoningEffort | null;
  providerEffectiveReasoning: 'low' | null;
  reasoningParameterMode: 'set' | 'omit' | null;
  finishReason: string | null;
  durationMs: number | null;
  inputTokens: number | null;
  outputTokens: number | null;
  reasoningTokens: number | null;
  warningCount: number;
  errorCount: number;
  lineStructureMatches: boolean;
  attemptCount: number;
  qualityRetryAdopted: boolean;
  reusedPriorReceipt: boolean;
}

const ROUND_MODEL_PROFILES = {
  'qwen3.8-max-preview': {
    requestedReasoning: 'low',
    providerEffectiveReasoning: 'low',
    reasoningParameterMode: 'set',
  },
  'gpt-5.6-luna': {
    requestedReasoning: 'off',
    providerEffectiveReasoning: null,
    reasoningParameterMode: 'omit',
  },
} as const satisfies Record<
  string,
  {
    requestedReasoning: ReasoningEffort;
    providerEffectiveReasoning: 'low' | null;
    reasoningParameterMode: 'set' | 'omit';
  }
>;

type RoundModelName = keyof typeof ROUND_MODEL_PROFILES;

function argValue(name: string): string | undefined {
  const index = process.argv.indexOf(name);
  return index === -1 ? undefined : process.argv[index + 1];
}

function requiredArg(name: string): string {
  const value = argValue(name)?.trim();
  if (!value) throw new Error(`Missing required argument: ${name}`);
  return value;
}

function requestedModels(): RoundModelName[] {
  const models = requiredArg('--models')
    .split(',')
    .map((value) => value.trim())
    .filter(Boolean);
  if (models.length === 0 || new Set(models).size !== models.length) {
    throw new Error('--models requires unique CPA model IDs');
  }
  for (const modelName of models) invocationProfileFor(modelName);
  return models as RoundModelName[];
}

async function main() {
  if (process.argv.includes('--help')) {
    console.log(
      'Usage: node mqm-translation-round.mjs --input private-snapshot.json --models qwen3.8-max-preview,gpt-5.6-luna --batch-id <id> --out-dir <dir> [--resume private-round.json]'
    );
    return;
  }
  const cpaApiUrl = requireCpaApiUrl(env.CPA_API_URL);
  if (!process.env.CPA_KEY) throw new Error('CPA_KEY is not configured');
  const snapshot = snapshotSchema.parse(JSON.parse(await readFile(requiredArg('--input'), 'utf8')));
  const models = requestedModels();
  const resumed = await readResumeArtifact(argValue('--resume'));
  const outDir = requiredArg('--out-dir');
  const privateDir = join(outDir, 'private');
  await mkdir(privateDir, { recursive: true, mode: 0o700 });
  await chmod(privateDir, 0o700);

  const sample = {
    ...snapshot.episode,
    sourceChars: snapshot.episode.sourceText.length,
    sampledSourceChars: snapshot.episode.sourceText.length,
    sourceTruncated: false,
    hasAuthorNotes: false,
    reason: 'spread' as const,
  };
  if (models.includes(snapshot.baseline.modelName as RoundModelName)) {
    throw new Error('--models cannot repeat the stored baseline model');
  }
  const contextPackSha256 = sha256(snapshot.baseline.contextPack);
  const invocationInputSha256 = sha256(
    JSON.stringify({
      sourceText: snapshot.episode.sourceText,
      globalPrompt: snapshot.baseline.globalPrompt,
      glossarySnapshot: snapshot.baseline.glossarySnapshot,
      contextPack: snapshot.baseline.contextPack,
    })
  );
  if (resumed) {
    const priorCandidate = resumed.candidates[0];
    const priorBaseline = priorCandidate?.translations.find(
      (translation) => translation.systemId === snapshot.baseline.modelName
    );
    const baselineContract = resumed.baselineContract;
    if (
      resumed.novelId !== snapshot.novelId ||
      priorCandidate?.episodeId !== snapshot.episode.id ||
      priorCandidate.sourceText !== snapshot.episode.sourceText ||
      priorBaseline?.translatedText !== snapshot.baseline.translatedText ||
      baselineContract?.modelName !== snapshot.baseline.modelName ||
      baselineContract.provider !== snapshot.baseline.provider ||
      baselineContract.promptVersion !== snapshot.baseline.promptVersion ||
      baselineContract.promptFingerprint !== snapshot.baseline.promptFingerprint ||
      baselineContract.contextPackSha256 !== contextPackSha256 ||
      (resumed.invocationInputSha256 !== undefined &&
        resumed.invocationInputSha256 !== invocationInputSha256)
    ) {
      throw new Error(
        '--resume artifact does not match the frozen source, baseline, or prompt context'
      );
    }
  }
  const blindSeed = resumed?.blindSeed ?? randomBytes(32).toString('hex');
  const packetCreatedAt =
    resumed?.packetCreatedAt ?? resumed?.generatedAt ?? new Date().toISOString();
  const baselineScore = scoreBenchmarkTranslation({
    sample,
    translatedText: snapshot.baseline.translatedText,
    finishReason: undefined,
    chunkCount: buildBenchmarkChunkPlan(sample.sourceText).length,
  });
  const baselineLineStructureMatches = !baselineScore.warnings.some(
    (warning) =>
      warning.code === 'PARAGRAPH_COUNT_MISMATCH' ||
      warning.code === 'BLANK_LINE_STRUCTURE_MISMATCH'
  );
  assertCleanResult({
    modelName: snapshot.baseline.modelName,
    finishReason: 'stop',
    warningCount: baselineScore.warningCount,
    errorCount: baselineScore.errorCount,
    lineStructureMatches: baselineLineStructureMatches,
  });
  const translations: MqmEpisodeCandidate['translations'] = [
    {
      systemId: snapshot.baseline.modelName,
      translatedText: snapshot.baseline.translatedText,
    },
  ];
  const receipts: TranslationReceipt[] = [
    {
      source: 'stored-baseline',
      modelName: snapshot.baseline.modelName,
      provider: snapshot.baseline.provider,
      returnedModelName: null,
      requestedReasoning: null,
      providerEffectiveReasoning: null,
      reasoningParameterMode: null,
      finishReason: null,
      durationMs: null,
      inputTokens: null,
      outputTokens: null,
      reasoningTokens: null,
      warningCount: baselineScore.warningCount,
      errorCount: baselineScore.errorCount,
      lineStructureMatches: baselineLineStructureMatches,
      attemptCount: 0,
      qualityRetryAdopted: false,
      reusedPriorReceipt: false,
    },
  ];

  for (const modelName of models) {
    const invocationProfile = invocationProfileFor(modelName);
    const priorReceipt = resumed?.receipts.find(
      (receipt) =>
        receipt.modelName === modelName &&
        receipt.source === 'fresh-cpa' &&
        receipt.finishReason === 'stop' &&
        receipt.warningCount === 0 &&
        receipt.errorCount === 0 &&
        receipt.lineStructureMatches
    );
    const priorTranslation = resumed?.candidates[0]?.translations.find(
      (translation) => translation.systemId === modelName
    );
    if (priorReceipt && priorTranslation?.translatedText) {
      translations.push(priorTranslation);
      receipts.push({
        ...priorReceipt,
        attemptCount: priorReceipt.attemptCount ?? 1,
        qualityRetryAdopted: priorReceipt.qualityRetryAdopted ?? false,
        reusedPriorReceipt: true,
        providerEffectiveReasoning: invocationProfile.providerEffectiveReasoning,
        reasoningParameterMode: invocationProfile.reasoningParameterMode,
      });
      continue;
    }
    const reasoning = invocationProfile.requestedReasoning;
    const provider = createTranslationProvider(
      modelName,
      snapshot.baseline.globalPrompt,
      snapshot.baseline.glossarySnapshot,
      {
        providerKind: 'cpa',
        runtimeProfile: { reasoning, maxTokens: 4096, openRouterProviderHint: null },
      }
    );
    const startedAt = Date.now();
    let execution = await runProductionShapedBenchmark({
      sample,
      provider,
      contextSummary: snapshot.baseline.contextPack || undefined,
    });
    let score = scoreBenchmarkTranslation({
      sample,
      translatedText: execution.result.translatedText,
      finishReason: execution.result.finishReason,
      chunkCount: execution.artifact.chunkCount,
    });
    const paidResults = [execution.result];
    let attemptCount = 1;
    let qualityRetryAdopted = false;
    if (
      shouldRetryTranslation({
        warnings: score.warnings,
        hadApiTruncation: execution.result.finishReason === 'length',
        isChunked: execution.artifact.chunkCount > 1,
        attempt: 0,
      })
    ) {
      const retry = await runProductionShapedBenchmark({
        sample,
        provider,
        contextSummary: snapshot.baseline.contextPack || undefined,
      });
      const retryScore = scoreBenchmarkTranslation({
        sample,
        translatedText: retry.result.translatedText,
        finishReason: retry.result.finishReason,
        chunkCount: retry.artifact.chunkCount,
      });
      paidResults.push(retry.result);
      attemptCount = 2;
      const originalIssues = countRetryableIssues(
        score.warnings,
        execution.result.finishReason === 'length'
      );
      const retryIssues = countRetryableIssues(
        retryScore.warnings,
        retry.result.finishReason === 'length'
      );
      if (retryIssues < originalIssues) {
        execution = retry;
        score = retryScore;
        qualityRetryAdopted = true;
      }
    }
    assertCleanResult({
      modelName,
      finishReason: execution.result.finishReason ?? null,
      warningCount: score.warningCount,
      errorCount: score.errorCount,
      lineStructureMatches: execution.artifact.lineStructureMatches,
    });
    translations.push({ systemId: modelName, translatedText: execution.result.translatedText });
    receipts.push({
      source: 'fresh-cpa',
      modelName,
      provider: execution.result.provider,
      returnedModelName: execution.result.returnedModelName ?? null,
      requestedReasoning: reasoning,
      providerEffectiveReasoning: invocationProfile.providerEffectiveReasoning,
      reasoningParameterMode: invocationProfile.reasoningParameterMode,
      finishReason: execution.result.finishReason ?? null,
      durationMs: Date.now() - startedAt,
      inputTokens: sumComplete(paidResults.map((result) => result.inputTokens)),
      outputTokens: sumComplete(paidResults.map((result) => result.outputTokens)),
      reasoningTokens: sumComplete(paidResults.map((result) => result.reasoningTokens)),
      warningCount: score.warningCount,
      errorCount: score.errorCount,
      lineStructureMatches: execution.artifact.lineStructureMatches,
      attemptCount,
      qualityRetryAdopted,
      reusedPriorReceipt: false,
    });
  }

  const candidate: MqmEpisodeCandidate = {
    episodeId: snapshot.episode.id,
    episodeNumber: snapshot.episode.episodeNumber,
    titleJa: snapshot.episode.titleJa,
    sourceText: snapshot.episode.sourceText,
    translations,
  };
  const privateRound = {
    schemaVersion: 'mqm-translation-calibration-round-v1',
    generatedAt: new Date().toISOString(),
    evaluationMode: 'pilot',
    novelId: snapshot.novelId,
    novelTitle: snapshot.novelTitle,
    blindSeed,
    packetCreatedAt,
    invocationInputSha256,
    route: {
      provider: 'cpa',
      endpoint: cpaApiUrl,
    },
    baselineContract: {
      modelName: snapshot.baseline.modelName,
      provider: snapshot.baseline.provider,
      promptVersion: snapshot.baseline.promptVersion,
      promptFingerprint: snapshot.baseline.promptFingerprint,
      exactPromptSnapshotAvailable:
        !!snapshot.baseline.globalPrompt || !!snapshot.baseline.glossarySnapshot,
      contextPackSha256,
    },
    receipts,
    candidates: [candidate],
  };
  await writePrivate(join(privateDir, 'translation-round.json'), privateRound);

  const batch = buildMqmBlindBatch({
    batchId: requiredArg('--batch-id'),
    blindSeed,
    candidates: [candidate],
    evaluationMode: 'pilot',
    createdAt: packetCreatedAt,
  });
  await writePrivate(join(outDir, 'mqm-batch.jsonl'), serializeMqmBatchJsonl(batch));
  await writePrivate(
    join(outDir, 'human-review.csv'),
    serializeMqmAnnotationCsv(buildMqmAnnotationTemplate(batch, 'human-reviewer'))
  );
  await writePrivate(join(privateDir, 'label-map.json'), {
    schemaVersion: batch.manifest.schemaVersion,
    batchId: batch.manifest.batchId,
    evaluationMode: batch.manifest.evaluationMode,
    privateLabelMap: batch.privateLabelMap,
  });
  console.log(
    `[mqm-translation-round] PILOT ONLY packet prepared: ${batch.manifest.itemCount} segments × ${batch.manifest.systemCount} systems`
  );
  console.log(`[mqm-translation-round] output directory: ${outDir}`);
}

function invocationProfileFor(modelName: string): (typeof ROUND_MODEL_PROFILES)[RoundModelName] {
  if (!(modelName in ROUND_MODEL_PROFILES)) {
    throw new Error(`Unsupported MQM translation-round model: ${modelName}`);
  }
  return ROUND_MODEL_PROFILES[modelName as RoundModelName];
}

function assertCleanResult(input: {
  modelName: string;
  finishReason: string | null;
  warningCount: number;
  errorCount: number;
  lineStructureMatches: boolean;
}): void {
  if (
    input.finishReason !== 'stop' ||
    input.warningCount !== 0 ||
    input.errorCount !== 0 ||
    !input.lineStructureMatches
  ) {
    throw new Error(
      `Refusing MQM packet: ${input.modelName} failed the clean-result gate ` +
        `(finish=${input.finishReason ?? 'missing'}, warnings=${input.warningCount}, ` +
        `errors=${input.errorCount}, lineStructure=${input.lineStructureMatches})`
    );
  }
}

function sumComplete(values: Array<number | null | undefined>): number | null {
  return values.every((value): value is number => typeof value === 'number')
    ? values.reduce((total, value) => total + value, 0)
    : null;
}

async function readResumeArtifact(path: string | undefined): Promise<{
  novelId: string;
  blindSeed?: string;
  generatedAt?: string;
  packetCreatedAt?: string;
  invocationInputSha256?: string;
  baselineContract?: {
    modelName?: string;
    provider?: string;
    promptVersion?: string;
    promptFingerprint?: string;
    contextPackSha256?: string;
  };
  receipts: TranslationReceipt[];
  candidates: MqmEpisodeCandidate[];
} | null> {
  if (!path) return null;
  const value = JSON.parse(await readFile(path, 'utf8')) as {
    novelId?: string;
    blindSeed?: string;
    generatedAt?: string;
    packetCreatedAt?: string;
    invocationInputSha256?: string;
    baselineContract?: {
      modelName?: string;
      provider?: string;
      promptVersion?: string;
      promptFingerprint?: string;
      contextPackSha256?: string;
    };
    receipts?: TranslationReceipt[];
    candidates?: MqmEpisodeCandidate[];
  };
  if (!value.novelId || !Array.isArray(value.receipts) || !Array.isArray(value.candidates)) {
    throw new Error('Invalid --resume translation round artifact');
  }
  return {
    novelId: value.novelId,
    ...(value.blindSeed ? { blindSeed: value.blindSeed } : {}),
    ...(value.generatedAt ? { generatedAt: value.generatedAt } : {}),
    ...(value.packetCreatedAt ? { packetCreatedAt: value.packetCreatedAt } : {}),
    ...(value.invocationInputSha256 ? { invocationInputSha256: value.invocationInputSha256 } : {}),
    ...(value.baselineContract ? { baselineContract: value.baselineContract } : {}),
    receipts: value.receipts,
    candidates: value.candidates,
  };
}

async function writePrivate(path: string, value: string | object): Promise<void> {
  const content = typeof value === 'string' ? value : `${JSON.stringify(value, null, 2)}\n`;
  await writeFile(path, content, { encoding: 'utf8', mode: 0o600 });
  await chmod(path, 0o600);
}

function sha256(value: string): string {
  return `sha256:${createHash('sha256').update(value).digest('hex')}`;
}

main().catch((error) => {
  console.error(
    `[mqm-translation-round] ${error instanceof Error ? error.message : String(error)}`
  );
  process.exit(1);
});
