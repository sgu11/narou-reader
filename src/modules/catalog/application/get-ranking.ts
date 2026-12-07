import { and, eq, inArray } from "drizzle-orm";
import { getDb } from "@/lib/db/client";
import { novels } from "@/lib/db/schema";
import { getAdapter } from "@/modules/source/infra/registry";
import type { NovelMetadata, RankingPeriod } from "@/modules/source/domain/source-adapter";
import type { SyosetuNovelMetadata } from "@/modules/source/infra/syosetu-api";
import { buildNovelUrl } from "@/modules/source/domain/ncode";

export interface RankingItem {
  rank: number;
  ncode: string;
  title: string;
  authorName: string;
  totalEpisodes: number;
  isCompleted: boolean;
  sourceUrl: string;
  novelId: string | null;
}

export async function getRanking(
  period: RankingPeriod = "daily",
  limit: number = 20,
): Promise<RankingItem[]> {
  const adapter = getAdapter("syosetu");
  const ranked: NovelMetadata[] = await adapter.fetchRanking(period, limit);
  const db = getDb();
  const ncodes = [...new Set(ranked.map((item) => item.id))];

  const existingRows = ncodes.length === 0
    ? []
    : await db
      .select({
        id: novels.id,
        sourceId: novels.sourceId,
      })
      .from(novels)
      .where(
        and(
          eq(novels.sourceSite, "syosetu"),
          inArray(novels.sourceId, ncodes),
        ),
      );

  const existingByNcode = new Map(existingRows.map((row) => [row.sourceId, row.id]));

  return ranked.map((meta, index) => ({
    rank: index + 1,
    ncode: meta.id,
    title: meta.title,
    authorName: meta.authorName,
    totalEpisodes: meta.totalEpisodes ?? 0,
    isCompleted: meta.isCompleted ?? false,
    sourceUrl: buildNovelUrl(meta.id),
    novelId: existingByNcode.get(meta.id) ?? null,
  }));
}

export async function registerFromRanking(
  ncode: string,
  meta: SyosetuNovelMetadata,
): Promise<string> {
  const db = getDb();

  const [row] = await db
    .insert(novels)
    .values({
      sourceSite: "syosetu",
      sourceId: meta.ncode,
      sourceUrl: buildNovelUrl(meta.ncode),
      titleJa: meta.title,
      authorName: meta.authorName,
      summaryJa: meta.summary,
      isCompleted: meta.isCompleted,
      totalEpisodes: meta.totalEpisodes,
      sourceMetadataJson: meta.raw,
      lastSourceSyncAt: new Date(),
    })
    .onConflictDoNothing({
      target: [novels.sourceSite, novels.sourceId],
    })
    .returning({ id: novels.id });

  if (row) return row.id;

  const [existing] = await db
    .select({ id: novels.id })
    .from(novels)
    .where(and(eq(novels.sourceSite, "syosetu"), eq(novels.sourceId, meta.ncode)))
    .limit(1);

  if (!existing) {
    throw new Error("Failed to register ranked novel");
  }
  return existing.id;
}
