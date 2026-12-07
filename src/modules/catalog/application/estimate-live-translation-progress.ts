import { and, desc, eq, isNotNull, sql } from "drizzle-orm";
import { getDb } from "@/lib/db/client";
import { episodes, translations } from "@/lib/db/schema";

export interface LiveProgressInput {
  modelName: string;
  sourceChars: number | null;
  processingStartedAt: Date | null;
}

export interface LiveProgressEstimate {
  progressPercent: number;
}

interface TimingSample {
  modelName: string;
  durationMs: number;
  sourceChars: number;
}

const SAMPLE_LIMIT = 500;

export async function estimateLiveTranslationProgress(
  inputs: LiveProgressInput[],
): Promise<Array<LiveProgressEstimate | null>> {
  const actionable = inputs.some(
    (input) => input.processingStartedAt && (input.sourceChars ?? 0) > 0,
  );
  if (!actionable) return inputs.map(() => null);

  const db = getDb();
  const rows = await db
    .select({
      modelName: translations.modelName,
      durationMs: translations.durationMs,
      sourceChars: sql<number>`char_length(${episodes.normalizedTextJa})`,
    })
    .from(translations)
    .innerJoin(episodes, eq(translations.episodeId, episodes.id))
    .where(
      and(
        eq(translations.targetLanguage, "ko"),
        eq(translations.status, "available"),
        isNotNull(translations.durationMs),
      ),
    )
    .orderBy(desc(translations.completedAt))
    .limit(SAMPLE_LIMIT);

  const allSamples = rows
    .map((row): TimingSample | null => {
      const durationMs = row.durationMs;
      const sourceChars = Number(row.sourceChars);
      if (!durationMs || durationMs <= 0 || !Number.isFinite(sourceChars) || sourceChars <= 0) {
        return null;
      }
      return { modelName: row.modelName, durationMs, sourceChars };
    })
    .filter((row): row is TimingSample => row !== null);

  if (allSamples.length === 0) return inputs.map(() => null);

  const samplesByModel = new Map<string, TimingSample[]>();
  for (const sample of allSamples) {
    const samples = samplesByModel.get(sample.modelName) ?? [];
    samples.push(sample);
    samplesByModel.set(sample.modelName, samples);
  }

  return inputs.map((input) => {
    if (!input.processingStartedAt || (input.sourceChars ?? 0) <= 0) return null;
    const modelSamples = samplesByModel.get(input.modelName) ?? [];
    const samples = modelSamples.length >= 3 ? modelSamples : allSamples;
    return estimateFromSamples(input.sourceChars!, input.processingStartedAt, samples);
  });
}

export function estimateFromSamples(
  sourceChars: number,
  processingStartedAt: Date,
  samples: TimingSample[],
): LiveProgressEstimate | null {
  const similar = samples.filter(
    (sample) => sample.sourceChars >= sourceChars * 0.5 && sample.sourceChars <= sourceChars * 2,
  );
  const chosen = similar.length >= 3 ? similar : samples;
  const rates = chosen
    .filter((sample) => sample.sourceChars > 0 && sample.durationMs > 0)
    .map((sample) => sample.durationMs / sample.sourceChars);

  if (rates.length === 0) return null;

  const estimatedTotalMs = Math.max(1000, Math.round(sourceChars * median(rates)));
  const elapsedMs = Math.max(0, Date.now() - processingStartedAt.getTime());
  return {
    progressPercent: Math.max(1, Math.min(99, Math.round((elapsedMs / estimatedTotalMs) * 100))),
  };
}

function median(values: number[]): number {
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 0
    ? (sorted[mid - 1] + sorted[mid]) / 2
    : sorted[mid];
}
