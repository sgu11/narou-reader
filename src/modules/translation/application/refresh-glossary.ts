import { GLOSSARY_NAME_CATEGORIES, isGlossaryName } from '../domain/glossary-entry';
import { and, desc, eq, gt, gte, inArray, isNotNull, lte } from 'drizzle-orm';
import { getDb } from '@/lib/db/client';
import { episodes } from '@/lib/db/schema/episodes';
import { novels } from '@/lib/db/schema/novels';
import { novelGlossaryEntries, translations } from '@/lib/db/schema/translations';
import { logger } from '@/lib/logger';
import { glossaryKey } from '../domain/glossary-evidence';
import { extractGlossaryTerms, type ExtractGlossaryBatchCache } from './extract-glossary';
import { assertNoActiveGlossarySession } from './glossary-session-guard';
import type { JobExecutionGuard } from '@/modules/jobs/application/job-queue';
import {
  selectCanonicalGlossaryRows,
  type GlossaryTranslationCandidate,
} from './glossary-translation-sampling';
import { stratifiedEpisodeSample } from './sample-strategy';

const MAX_SAMPLE_SIZE = 20;
const DEFAULT_SAMPLE_SIZE = 10;

export interface GlossaryRefreshPayload {
  novelId: string;
  ownerUserId?: string;
  /** Exact session membership takes precedence over the numeric episode range. */
  episodeIds?: string[];
  sessionId?: string;
  sinceEpisodeNumber?: number;
  sampleSize?: number;
  batchIndex?: number;
  batchCount?: number;
}

export interface GlossaryRefreshProgress {
  stage: 'sampling' | 'extracting' | 'completed';
  processed: number;
  total: number;
}

export interface GlossaryRefreshResult {
  episodesSampled: number;
  entriesAdded: number;
  entriesSkipped: number;
}

export function resolveGlossaryRefreshSampleSize(input: {
  sampleSize?: number;
  sinceEpisodeNumber?: number;
}): number {
  const requested = Math.max(input.sampleSize ?? DEFAULT_SAMPLE_SIZE, 1);
  return Math.min(requested, MAX_SAMPLE_SIZE);
}

export interface GlossaryRefreshSampleRow {
  episodeId: string;
  episodeNumber: number;
  translationId: string;
}

export interface GlossaryRefreshCandidateRow
  extends GlossaryRefreshSampleRow, GlossaryTranslationCandidate {}

export interface GlossaryRefreshSamplingOptions {
  episodeIds?: string[];
  sessionId?: string;
  completedAtThrough?: Date;
}

export function selectGlossaryRefreshSample<T extends GlossaryRefreshCandidateRow>(
  rows: T[],
  sampleSize: number
): T[] {
  return stratifiedEpisodeSample(selectCanonicalGlossaryRows(rows), sampleSize);
}

/**
 * Advances to the sampling start only after a successful global refresh. The inclusive query
 * can revisit the boundary.
 */
export function resolveGlossaryRefreshCursorThrough(input: {
  refreshStartedAt: Date;
  sampledCount: number;
  hadExtractionFailure: boolean;
  isGlobalIncrementalRefresh?: boolean;
}): Date | undefined {
  return input.isGlobalIncrementalRefresh !== false &&
    input.sampledCount > 0 &&
    !input.hadExtractionFailure
    ? input.refreshStartedAt
    : undefined;
}

export function isGlobalIncrementalGlossaryRefresh(payload: GlossaryRefreshPayload): boolean {
  return (
    payload.sinceEpisodeNumber === undefined &&
    payload.sessionId === undefined &&
    payload.episodeIds === undefined
  );
}

export async function sampleRecentTranslations(
  novelId: string,
  sampleSize: number,
  sinceEpisodeNumber?: number,
  options?: GlossaryRefreshSamplingOptions
): Promise<GlossaryRefreshSampleRow[]> {
  const db = getDb();

  const [novel] = await db
    .select({ glossaryLastRefreshedAt: novels.glossaryLastRefreshedAt })
    .from(novels)
    .where(eq(novels.id, novelId))
    .limit(1);

  const filters = [
    eq(episodes.novelId, novelId),
    eq(translations.status, 'available'),
    eq(translations.targetLanguage, 'ko'),
    isNotNull(translations.translatedText),
  ];
  const exactEpisodeIds = options?.episodeIds ? Array.from(new Set(options.episodeIds)) : undefined;
  if (exactEpisodeIds) {
    if (exactEpisodeIds.length === 0) return [];
    filters.push(inArray(episodes.id, exactEpisodeIds));
  } else if (sinceEpisodeNumber !== undefined) {
    filters.push(gt(episodes.episodeNumber, sinceEpisodeNumber));
  } else if (novel?.glossaryLastRefreshedAt) {
    filters.push(gte(translations.completedAt, novel.glossaryLastRefreshedAt));
  }
  if (options?.sessionId) {
    filters.push(eq(translations.sessionId, options.sessionId));
  }
  if (options?.completedAtThrough) {
    filters.push(lte(translations.completedAt, options.completedAtThrough));
  }

  const rows = await db
    .select({
      episodeId: episodes.id,
      episodeNumber: episodes.episodeNumber,
      translationId: translations.id,
      isCanonical: translations.isCanonical,
      completedAt: translations.completedAt,
      createdAt: translations.createdAt,
    })
    .from(translations)
    .innerJoin(episodes, eq(translations.episodeId, episodes.id))
    .where(and(...filters))
    .orderBy(
      desc(episodes.episodeNumber),
      desc(translations.isCanonical),
      desc(translations.completedAt)
    );

  const selected = exactEpisodeIds
    ? selectCanonicalGlossaryRows(rows)
    : selectGlossaryRefreshSample(rows, sampleSize);
  return selected.map(({ episodeId, episodeNumber, translationId }) => ({
    episodeId,
    episodeNumber,
    translationId,
  }));
}

export async function refreshGlossary(
  payload: GlossaryRefreshPayload,
  onProgress?: (p: GlossaryRefreshProgress) => Promise<void> | void,
  guard?: JobExecutionGuard
): Promise<GlossaryRefreshResult> {
  const db = getDb();
  const size = resolveGlossaryRefreshSampleSize(payload);
  const refreshStartedAt = new Date();

  await assertNoActiveGlossarySession(payload.novelId);

  await guard?.assertLease();
  await onProgress?.({ stage: 'sampling', processed: 0, total: size });

  const sample = await sampleRecentTranslations(payload.novelId, size, payload.sinceEpisodeNumber, {
    episodeIds: payload.episodeIds,
    sessionId: payload.sessionId,
    completedAtThrough: refreshStartedAt,
  });

  let batchCache: ExtractGlossaryBatchCache | undefined;
  if (sample.length > 1) {
    const existingSnapshot = (
      await db
        .select({
          termJa: novelGlossaryEntries.termJa,
          category: novelGlossaryEntries.category,
          termKo: novelGlossaryEntries.termKo,
          status: novelGlossaryEntries.status,
        })
        .from(novelGlossaryEntries)
        .where(
          and(
            eq(novelGlossaryEntries.novelId, payload.novelId),
            inArray(novelGlossaryEntries.category, GLOSSARY_NAME_CATEGORIES)
          )
        )
    ).filter(isGlossaryName);
    batchCache = {
      existingSnapshot,
      seenTerms: new Set(existingSnapshot.map((entry) => glossaryKey(entry.termJa))),
      extraReviewsRemaining: 2,
    };
  }

  let added = 0;
  let skipped = 0;
  for (const [index, row] of sample.entries()) {
    await guard?.assertLease();
    await onProgress?.({
      stage: 'extracting',
      processed: index,
      total: sample.length,
    });
    try {
      const result = await extractGlossaryTerms(
        {
          novelId: payload.novelId,
          episodeId: row.episodeId,
          episodeNumber: row.episodeNumber,
          translationId: row.translationId,
        },
        guard,
        batchCache
      );
      added += result.imported;
      skipped += result.skipped;
    } catch (err) {
      await guard?.assertLease();
      logger.warn('Glossary extraction failed; retrying refresh batch', {
        novelId: payload.novelId,
        episodeId: row.episodeId,
        err: err instanceof Error ? err.message : String(err),
      });
      throw err;
    }
  }

  const cursorThrough = resolveGlossaryRefreshCursorThrough({
    refreshStartedAt,
    sampledCount: sample.length,
    hadExtractionFailure: false,
    isGlobalIncrementalRefresh: isGlobalIncrementalGlossaryRefresh(payload),
  });
  if (cursorThrough) {
    await guard?.assertLease();
    await db
      .update(novels)
      .set({ glossaryLastRefreshedAt: cursorThrough, updatedAt: new Date() })
      .where(eq(novels.id, payload.novelId));
  }

  await guard?.assertLease();
  await onProgress?.({
    stage: 'completed',
    processed: sample.length,
    total: sample.length,
  });

  return {
    episodesSampled: sample.length,
    entriesAdded: added,
    entriesSkipped: skipped,
  };
}
