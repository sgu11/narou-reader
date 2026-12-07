import { GLOSSARY_NAME_CATEGORIES, isGlossaryName } from '../domain/glossary-entry';
import { inArray, eq, and } from 'drizzle-orm';
import { getDb } from '@/lib/db/client';
import { novelGlossaryEntries } from '@/lib/db/schema';
import { logger } from '@/lib/logger';
import type { JobExecutionGuard } from '@/modules/jobs/application/job-queue';
import { lockGlossaryMutationAndAssertNoActiveSession } from './glossary-session-guard';
import { pairedGlossaryLines } from './validate-terms';
import { sourceContainsGlossaryTerm } from '../domain/glossary-matching';

export const REINFORCE_DELTA = 0.2;
export const WEAKEN_DELTA = 0.1;
export const REVIEW_THRESHOLD = 0.8;
/** @deprecated Use REVIEW_THRESHOLD. Crossing the threshold makes a term ready for review. */
export const PROMOTE_THRESHOLD = REVIEW_THRESHOLD;
export const MIN_CONFIDENCE = 0.0;

export interface PromoteResult {
  reinforced: number;
  readyForReview: number;
  weakened: number;
  unchanged: number;
}

export interface PromoteCandidate {
  id: string;
  termJa: string;
  termKo: string;
  confidence: number | null;
}

export type PromoteUpdate =
  | {
      kind: 'ready-for-review' | 'reinforced';
      id: string;
      confidence: number;
      status: 'suggested';
    }
  | {
      kind: 'weakened';
      id: string;
      confidence: number;
    };

function normalize(s: string): string {
  return s.replace(/\s+/g, '').toLowerCase();
}

export function planPromotions(
  entries: PromoteCandidate[],
  sourceText: string,
  translatedText: string,
  _episodeNumber: number
): { updates: PromoteUpdate[]; counts: PromoteResult } {
  void _episodeNumber;
  const counts: PromoteResult = {
    reinforced: 0,
    readyForReview: 0,
    weakened: 0,
    unchanged: 0,
  };

  const pairs = pairedGlossaryLines(sourceText, translatedText);
  if (!pairs.length) {
    counts.unchanged = entries.length;
    return { updates: [], counts };
  }

  const updates: PromoteUpdate[] = [];

  for (const entry of entries) {
    const ja = entry.termJa.trim();
    const ko = normalize(entry.termKo);
    if (!ja || !ko) {
      counts.unchanged += 1;
      continue;
    }

    const rows = pairs.filter((line) => sourceContainsGlossaryTerm(line.ja, ja));
    if (!rows.length) {
      counts.unchanged += 1;
      continue;
    }

    const current = entry.confidence ?? 0;
    if (rows.some((line) => line.ko.includes(ko))) {
      const next = Math.min(1, current + REINFORCE_DELTA);
      const readyForReview = current < REVIEW_THRESHOLD && next >= REVIEW_THRESHOLD;
      updates.push({
        kind: readyForReview ? 'ready-for-review' : 'reinforced',
        id: entry.id,
        confidence: next,
        status: 'suggested',
      });
      if (readyForReview) counts.readyForReview += 1;
      else counts.reinforced += 1;
    } else {
      const next = Math.max(MIN_CONFIDENCE, current - WEAKEN_DELTA);
      updates.push({ kind: 'weakened', id: entry.id, confidence: next });
      counts.weakened += 1;
    }
  }

  return { updates, counts };
}

export async function promoteSuggestedEntries(
  novelId: string,
  sourceText: string,
  translatedText: string,
  episodeNumber: number,
  guard?: JobExecutionGuard
): Promise<PromoteResult> {
  const db = getDb();

  const counts = await db.transaction(async (tx) => {
    await lockGlossaryMutationAndAssertNoActiveSession(tx, novelId);
    const suggested = await tx
      .select({
        id: novelGlossaryEntries.id,
        termJa: novelGlossaryEntries.termJa,
        category: novelGlossaryEntries.category,
        termKo: novelGlossaryEntries.termKo,
        confidence: novelGlossaryEntries.confidence,
      })
      .from(novelGlossaryEntries)
      .where(
        and(
          eq(novelGlossaryEntries.novelId, novelId),
          eq(novelGlossaryEntries.status, 'suggested'),
          inArray(novelGlossaryEntries.category, GLOSSARY_NAME_CATEGORIES)
        )
      );

    if (suggested.length === 0) {
      return { reinforced: 0, readyForReview: 0, weakened: 0, unchanged: 0 };
    }

    const { updates, counts: nextCounts } = planPromotions(
      suggested.filter(isGlossaryName),
      sourceText,
      translatedText,
      episodeNumber
    );

    for (const update of updates) {
      await guard?.assertLease();
      if (update.kind === 'weakened') {
        await tx
          .update(novelGlossaryEntries)
          .set({ confidence: update.confidence, updatedAt: new Date() })
          .where(eq(novelGlossaryEntries.id, update.id));
      } else {
        await tx
          .update(novelGlossaryEntries)
          .set({
            confidence: update.confidence,
            status: update.status,
            updatedAt: new Date(),
          })
          .where(eq(novelGlossaryEntries.id, update.id));
      }
    }

    return nextCounts;
  });

  if (counts.readyForReview > 0) {
    logger.info('Glossary suggestions reached review threshold', {
      novelId,
      episodeNumber,
      ...counts,
    });
  }

  return counts;
}
