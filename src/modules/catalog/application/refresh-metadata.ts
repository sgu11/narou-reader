import { eq } from "drizzle-orm";
import { getDb } from "@/lib/db/client";
import { novels, subscriptions } from "@/lib/db/schema";
import { getAdapter } from "@/modules/source/infra/registry";
import type { SourceSite } from "@/modules/source/domain/source-adapter";
import { translateNovelMetadata } from "./translate-novel-metadata";
import { logger } from "@/lib/logger";
import type { JobExecutionGuard } from "@/modules/jobs/application/job-queue";

interface RefreshProgress {
  [key: string]: unknown;
  stage: string;
  processed: number;
  total: number;
  updated: number;
  failed: number;
}

export async function refreshSubscribedNovelMetadata(
  onProgress?: (progress: RefreshProgress) => Promise<void>,
  guard?: JobExecutionGuard,
): Promise<{ processed: number; total: number; updated: number; failed: number }> {
  const db = getDb();

  const subscribedNovels = await db
    .selectDistinct({
      id: novels.id,
      sourceSite: novels.sourceSite,
      sourceId: novels.sourceId,
      totalEpisodes: novels.totalEpisodes,
      isCompleted: novels.isCompleted,
    })
    .from(novels)
    .innerJoin(subscriptions, eq(subscriptions.novelId, novels.id))
    .where(eq(subscriptions.isActive, true));

  const total = subscribedNovels.length;
  let processed = 0;
  let updated = 0;
  let failed = 0;

  for (const novel of subscribedNovels) {
    try {
      const adapter = getAdapter(novel.sourceSite as SourceSite);
      await guard?.assertLease();
      const metadata = await adapter.fetchNovelMetadata(novel.sourceId);

      const hasChanges =
        metadata.totalEpisodes !== novel.totalEpisodes ||
        metadata.isCompleted !== novel.isCompleted;

      if (hasChanges) {
        await guard?.assertLease();
        await db
          .update(novels)
          .set({
            titleJa: metadata.title,
            authorName: metadata.authorName,
            summaryJa: metadata.summary,
            isCompleted: metadata.isCompleted,
            totalEpisodes: metadata.totalEpisodes,
            sourceMetadataJson: metadata.raw,
            lastSourceSyncAt: new Date(),
            updatedAt: new Date(),
          })
          .where(eq(novels.id, novel.id));
        await translateNovelMetadata(novel.id, guard);
        updated++;
      } else {
        await guard?.assertLease();
        await db
          .update(novels)
          .set({ lastSourceSyncAt: new Date(), updatedAt: new Date() })
          .where(eq(novels.id, novel.id));
      }

      processed++;
    } catch (err) {
      await guard?.assertLease();
      failed++;
      processed++;
      logger.warn("Failed to refresh metadata", {
        novelId: novel.id,
        ncode: novel.sourceId,
        error: err instanceof Error ? err.message : "Unknown error",
      });
    }

    await guard?.assertLease();
    await onProgress?.({
      stage: "refreshing",
      processed,
      total,
      updated,
      failed,
    });

    if (processed < total) {
      await new Promise((resolve) => setTimeout(resolve, 1000));
    }
  }

  return { processed, total, updated, failed };
}
