import { mkdir, writeFile } from 'node:fs/promises';
import { dirname } from 'node:path';
import { and, asc, eq } from 'drizzle-orm';
import { getDb } from '@/lib/db/client';
import { episodes, novelGlossaryEntries } from '@/lib/db/schema';
import { providerHintFor, resolveRuntimeWorkloadProfile } from '@/lib/env';
import {
  buildBenchmarkManifest,
  runProductionShapedBenchmark,
  scoreBenchmarkTranslation,
  selectBenchmarkSamples,
  type BenchmarkChunkPlanEntry,
  type BenchmarkModelInvocationProfile,
} from '@/modules/translation/application/translation-benchmark';
import type { QualityWarning } from '@/modules/translation/application/quality-validation';
import { DEFAULT_GLOBAL_PROMPT } from '@/modules/translation/domain/default-prompt';
import {
  isTranslationProviderPreference,
  TRANSLATION_PROVIDER_PREFERENCES,
  type TranslationProviderPreference,
} from '@/modules/translation/domain/provider-routing';
import { createTranslationProvider } from '@/modules/translation/infra/translation-provider-factory';

interface BenchmarkResult {
  modelName: string;
  sampleId: string;
  episodeNumber: number;
  durationMs: number;
  inputTokens: number | null;
  outputTokens: number | null;
  provider: string | null;
  returnedModelName: string | null;
  finishReason: string | null;
  sourceTruncated: boolean;
  warningCount: number | null;
  errorCount: number | null;
  qualityWarnings: QualityWarning[] | null;
  chunkCount: number | null;
  chunkPlan: BenchmarkChunkPlanEntry[] | null;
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
  cacheHitTokens: number | null;
  cacheWriteTokens: number | null;
  cacheMissTokens: number | null;
  reasoningTokens: number | null;
  translatedText: string | null;
  rateLimited: boolean | null;
  repairMode: string | null;
  repairStructuralAttempted: boolean | null;
  repairStructuralAdopted: boolean | null;
  repairChunkAttempts: number | null;
  repairChunkAdoptions: number | null;
  repairGlossaryAttempted: boolean | null;
  repairGlossaryAdopted: boolean | null;
  repairGlossaryMissedBefore: string[] | null;
  repairGlossaryMissedAfter: string[] | null;
  repairExtraCalls: number | null;
  repairExtraInputTokens: number | null;
  repairExtraOutputTokens: number | null;
  error: string | null;
}

const USAGE = `Usage: pnpm translation:benchmark -- --novel-id <uuid> [--execute] [--provider ${TRANSLATION_PROVIDER_PREFERENCES.join('|')}] [--models a,b] [--limit 8] [--max-source-chars 24000] [--delay-ms 1000] [--repair] [--repair-glossary] [--out file.json]`;

function argValue(name: string): string | undefined {
  const index = process.argv.indexOf(name);
  if (index === -1) return undefined;
  return process.argv[index + 1];
}

function hasFlag(name: string): boolean {
  return process.argv.includes(name);
}

function parsePositiveInt(value: string | undefined, fallback: number): number {
  const parsed = value ? Number(value) : NaN;
  return Number.isInteger(parsed) && parsed > 0 ? parsed : fallback;
}

function parseNonNegativeInt(value: string | undefined, fallback: number): number {
  const parsed = value ? Number(value) : NaN;
  return Number.isInteger(parsed) && parsed >= 0 ? parsed : fallback;
}

function parseModels(value: string | undefined): string[] {
  const models = (value ?? 'deepseek/deepseek-v4-flash,deepseek/deepseek-v4-pro')
    .split(',')
    .map((model) => model.trim())
    .filter(Boolean);
  return models.length > 0 ? models : ['deepseek/deepseek-v4-flash'];
}

function isRateLimitError(message: string): boolean {
  return /\b429\b|rate limit|too many requests/i.test(message);
}

function buildInvocationProfiles(
  models: string[],
  providerPreference: TranslationProviderPreference
): BenchmarkModelInvocationProfile[] {
  return models.map((modelName) => {
    const profile = resolveRuntimeWorkloadProfile('translate', modelName, providerPreference);
    return {
      modelName,
      expectedProvider: profile.expectedProvider,
      requestedReasoning: profile.reasoning,
      providerEffectiveReasoning: profile.providerEffectiveReasoning,
      configuredMaxTokens: profile.maxTokens,
      openRouterProviderHint:
        profile.expectedProvider === 'openrouter'
          ? (providerHintFor(modelName)?.only ?? null)
          : null,
    };
  });
}

async function sleep(ms: number): Promise<void> {
  if (ms <= 0) return;
  await new Promise((resolve) => setTimeout(resolve, ms));
}

async function main() {
  if (hasFlag('--help')) {
    console.log(USAGE);
    return;
  }
  const novelId = argValue('--novel-id');
  if (!novelId) {
    console.error(USAGE);
    process.exit(1);
  }

  const execute = hasFlag('--execute');
  const limit = parsePositiveInt(argValue('--limit'), 8);
  const maxSourceChars = parsePositiveInt(argValue('--max-source-chars'), 24_000);
  const models = parseModels(argValue('--models'));
  const providerArg = argValue('--provider') ?? 'auto';
  if (!isTranslationProviderPreference(providerArg)) {
    throw new Error(`Unsupported benchmark provider: ${providerArg}`);
  }
  const invocationProfiles = buildInvocationProfiles(models, providerArg);
  const outPath = argValue('--out');
  const delayMs = execute ? parseNonNegativeInt(argValue('--delay-ms'), 1000) : 0;

  const db = getDb();
  const rows = await db
    .select({
      id: episodes.id,
      episodeNumber: episodes.episodeNumber,
      titleJa: episodes.titleJa,
      sourceText: episodes.normalizedTextJa,
      prefaceText: episodes.prefaceJa,
      afterwordText: episodes.afterwordJa,
    })
    .from(episodes)
    .where(and(eq(episodes.novelId, novelId), eq(episodes.fetchStatus, 'fetched')))
    .orderBy(asc(episodes.episodeNumber));

  const samples = selectBenchmarkSamples(
    rows
      .filter((row) => row.sourceText?.trim())
      .map((row) => ({
        id: row.id,
        episodeNumber: row.episodeNumber,
        titleJa: row.titleJa,
        sourceText: row.sourceText!,
        prefaceText: row.prefaceText,
        afterwordText: row.afterwordText,
      })),
    { limit, maxSourceChars }
  );

  if (samples.length === 0) {
    console.error(`No fetched source episodes found for novel ${novelId}`);
    process.exit(1);
  }

  const repairStructural = hasFlag('--repair');
  const repairGlossary = hasFlag('--repair-glossary');
  const glossaryTerms = repairGlossary
    ? await db
        .select({
          termJa: novelGlossaryEntries.termJa,
          termKo: novelGlossaryEntries.termKo,
        })
        .from(novelGlossaryEntries)
        .where(
          and(
            eq(novelGlossaryEntries.novelId, novelId),
            eq(novelGlossaryEntries.status, 'confirmed')
          )
        )
    : [];
  const repairPolicy =
    repairStructural || repairGlossary
      ? {
          structural: repairStructural,
          glossaryTerms: glossaryTerms.length > 0 ? glossaryTerms : undefined,
        }
      : undefined;

  const manifest = buildBenchmarkManifest({
    novelId,
    models,
    samples,
    execute,
    invocationProfiles,
    repair: repairPolicy,
  });

  const results: BenchmarkResult[] = [];
  if (execute) {
    const providers = new Map(
      invocationProfiles.map((profile) => [
        profile.modelName,
        createTranslationProvider(profile.modelName, DEFAULT_GLOBAL_PROMPT, undefined, {
          providerKind: profile.expectedProvider,
          runtimeProfile: {
            reasoning: profile.requestedReasoning,
            maxTokens: profile.configuredMaxTokens,
            openRouterProviderHint:
              profile.expectedProvider === 'openrouter' && profile.openRouterProviderHint
                ? { only: profile.openRouterProviderHint }
                : null,
          },
        }),
      ])
    );
    for (let sampleIndex = 0; sampleIndex < samples.length; sampleIndex += 1) {
      const sample = samples[sampleIndex]!;
      for (let modelIndex = 0; modelIndex < models.length; modelIndex += 1) {
        const modelName = models[modelIndex]!;
        const startedAt = Date.now();
        try {
          const provider = providers.get(modelName);
          if (!provider) throw new Error(`No provider created for ${modelName}`);
          const execution = await runProductionShapedBenchmark({
            sample,
            provider,
            repair: repairPolicy,
          });
          const score = scoreBenchmarkTranslation({
            sample,
            translatedText: execution.result.translatedText,
            finishReason: execution.result.finishReason,
            chunkCount: execution.artifact.chunkCount,
            confirmedTerms: repairPolicy?.glossaryTerms,
          });
          results.push({
            modelName,
            sampleId: sample.id,
            episodeNumber: sample.episodeNumber,
            durationMs: Date.now() - startedAt,
            inputTokens: execution.result.inputTokens ?? null,
            outputTokens: execution.result.outputTokens ?? null,
            provider: execution.result.provider,
            returnedModelName: execution.result.returnedModelName ?? null,
            finishReason: score.finishReason,
            sourceTruncated: execution.artifact.sourceTruncated,
            warningCount: score.warningCount,
            errorCount: score.errorCount,
            qualityWarnings: score.warnings,
            chunkCount: execution.artifact.chunkCount,
            chunkPlan: execution.artifact.chunkPlan,
            chunkFinishReasons: execution.artifact.chunkFinishReasons,
            sourceLineCount: execution.artifact.sourceLineCount,
            sourceBlankLineIndexes: execution.artifact.sourceBlankLineIndexes,
            sourceStartsWithNewline: execution.artifact.sourceStartsWithNewline,
            sourceEndsWithNewline: execution.artifact.sourceEndsWithNewline,
            translatedLineCount: execution.artifact.translatedLineCount,
            translatedBlankLineIndexes: execution.artifact.translatedBlankLineIndexes,
            translatedStartsWithNewline: execution.artifact.translatedStartsWithNewline,
            translatedEndsWithNewline: execution.artifact.translatedEndsWithNewline,
            lineStructureMatches: execution.artifact.lineStructureMatches,
            usageComplete: execution.artifact.usageComplete,
            cacheHitTokens: execution.result.cacheHitTokens ?? null,
            cacheWriteTokens: execution.result.cacheWriteTokens ?? null,
            cacheMissTokens: execution.result.cacheMissTokens ?? null,
            reasoningTokens: execution.result.reasoningTokens ?? null,
            translatedText: execution.result.translatedText,
            rateLimited: false,
            repairMode: execution.artifact.repair?.mode ?? null,
            repairStructuralAttempted: execution.artifact.repair?.structuralAttempted ?? null,
            repairStructuralAdopted: execution.artifact.repair?.structuralAdopted ?? null,
            repairChunkAttempts: execution.artifact.repair?.chunkRepairAttempts ?? null,
            repairChunkAdoptions: execution.artifact.repair?.chunkRepairAdoptions ?? null,
            repairGlossaryAttempted: execution.artifact.repair?.glossaryAttempted ?? null,
            repairGlossaryAdopted: execution.artifact.repair?.glossaryAdopted ?? null,
            repairGlossaryMissedBefore: execution.artifact.repair?.glossaryMissedBefore ?? null,
            repairGlossaryMissedAfter: execution.artifact.repair?.glossaryMissedAfter ?? null,
            repairExtraCalls: execution.artifact.repair?.extraCalls ?? null,
            repairExtraInputTokens: execution.artifact.repair?.extraInputTokens ?? null,
            repairExtraOutputTokens: execution.artifact.repair?.extraOutputTokens ?? null,
            error: null,
          });
        } catch (error) {
          const message = error instanceof Error ? error.message : String(error);
          results.push({
            modelName,
            sampleId: sample.id,
            episodeNumber: sample.episodeNumber,
            durationMs: Date.now() - startedAt,
            inputTokens: null,
            outputTokens: null,
            provider: null,
            returnedModelName: null,
            finishReason: null,
            sourceTruncated: sample.sourceTruncated,
            warningCount: null,
            errorCount: null,
            qualityWarnings: null,
            chunkCount: null,
            chunkPlan: null,
            chunkFinishReasons: null,
            sourceLineCount: null,
            sourceBlankLineIndexes: null,
            sourceStartsWithNewline: null,
            sourceEndsWithNewline: null,
            translatedLineCount: null,
            translatedBlankLineIndexes: null,
            translatedStartsWithNewline: null,
            translatedEndsWithNewline: null,
            lineStructureMatches: null,
            usageComplete: null,
            cacheHitTokens: null,
            cacheWriteTokens: null,
            cacheMissTokens: null,
            reasoningTokens: null,
            translatedText: null,
            rateLimited: isRateLimitError(message),
            repairMode: null,
            repairStructuralAttempted: null,
            repairStructuralAdopted: null,
            repairChunkAttempts: null,
            repairChunkAdoptions: null,
            repairGlossaryAttempted: null,
            repairGlossaryAdopted: null,
            repairGlossaryMissedBefore: null,
            repairGlossaryMissedAfter: null,
            repairExtraCalls: null,
            repairExtraInputTokens: null,
            repairExtraOutputTokens: null,
            error: message,
          });
        }
        const isLast = sampleIndex === samples.length - 1 && modelIndex === models.length - 1;
        if (!isLast) await sleep(delayMs);
      }
    }
  }

  const payload = JSON.stringify({ manifest, results }, null, 2);
  if (outPath) {
    await mkdir(dirname(outPath), { recursive: true });
    await writeFile(outPath, `${payload}\n`, 'utf8');
    console.log(`[translation-benchmark] wrote ${outPath}`);
  } else {
    console.log(payload);
  }
  // Open postgres.js connections keep Node running after the benchmark artifact is written.
  process.exit(0);
}

main().catch((error) => {
  console.error('[translation-benchmark] failed', error);
  process.exit(1);
});
