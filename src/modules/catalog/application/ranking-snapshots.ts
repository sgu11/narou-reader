import { and, desc, eq, inArray, lt, sql } from "drizzle-orm";
import { getDb } from "@/lib/db/client";
import {
  rankingRankSnapshots,
  MAX_SNAPSHOTS_PER_KEY,
} from "@/lib/db/schema";
import type {
  RankingPeriod,
  SourceSite,
} from "@/modules/source/domain/source-adapter";
import { logger } from "@/lib/logger";

export interface RankSnapshotInput {
  sourceSite: SourceSite;
  period: RankingPeriod;
  sourceId: string;
  rank: number;
}

export async function loadLatestSnapshots(
  sourceSite: SourceSite,
  period: RankingPeriod,
  sourceIds: string[],
  fetchedBefore: Date,
): Promise<Map<string, number>> {
  if (sourceIds.length === 0) return new Map();
  const db = getDb();
  const rows = await db
    .select({
      sourceId: rankingRankSnapshots.sourceId,
      rank: rankingRankSnapshots.rank,
      fetchedAt: rankingRankSnapshots.fetchedAt,
    })
    .from(rankingRankSnapshots)
    .where(
      and(
        eq(rankingRankSnapshots.sourceSite, sourceSite),
        eq(rankingRankSnapshots.period, period),
        inArray(rankingRankSnapshots.sourceId, sourceIds),
        lt(rankingRankSnapshots.fetchedAt, fetchedBefore),
      ),
    )
    .orderBy(desc(rankingRankSnapshots.fetchedAt));

  const seen = new Set<string>();
  const out = new Map<string, number>();
  for (const row of rows) {
    if (seen.has(row.sourceId)) continue;
    seen.add(row.sourceId);
    out.set(row.sourceId, row.rank);
  }
  return out;
}

/**
 * Use the timestamp exposed in the ranking response. Persistence failures are handled
 * internally.
 */
export async function recordRankingSnapshots(
  inputs: RankSnapshotInput[],
  fetchedAt: Date,
): Promise<void> {
  if (inputs.length === 0) return;
  const db = getDb();
  try {
    await db.insert(rankingRankSnapshots).values(
      inputs.map((input) => ({
        sourceSite: input.sourceSite,
        period: input.period,
        sourceId: input.sourceId,
        rank: input.rank,
        fetchedAt,
      })),
    );

    const keys = new Set<string>();
    for (const input of inputs) {
      keys.add(`${input.sourceSite}::${input.period}`);
    }
    for (const key of keys) {
      const [sourceSite, period] = key.split("::") as [SourceSite, RankingPeriod];
      try {
        await db.execute(sql`
          DELETE FROM ${rankingRankSnapshots}
          WHERE source_site = ${sourceSite}
            AND period = ${period}
            AND id IN (
              SELECT id FROM (
                SELECT id,
                       ROW_NUMBER() OVER (
                         PARTITION BY source_id
                         ORDER BY fetched_at DESC
                       ) AS rn
                FROM ${rankingRankSnapshots}
                WHERE source_site = ${sourceSite}
                  AND period = ${period}
              ) ranked
              WHERE ranked.rn > ${MAX_SNAPSHOTS_PER_KEY}
            )
        `);
      } catch (err) {
        logger.warn("ranking snapshot prune failed (non-fatal)", {
          key,
          err: err instanceof Error ? err.message : String(err),
        });
      }
    }
  } catch (err) {
    logger.warn("ranking snapshot write failed (non-fatal)", {
      err: err instanceof Error ? err.message : String(err),
      count: inputs.length,
    });
  }
}

export function rankDelta(current: number, previous: number | undefined): number | null {
  if (previous == null) return null;
  if (previous === current) return null;
  return previous - current;
}
