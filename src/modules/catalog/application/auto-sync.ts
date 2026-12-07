import { and, eq, inArray } from "drizzle-orm";
import { getDb } from "@/lib/db/client";
import { episodes, novels, subscriptions } from "@/lib/db/schema";
import { logger } from "@/lib/logger";
import { getActiveJobByKindAndEntity } from "@/modules/jobs/application/job-runs";
import { getJobQueue } from "@/modules/jobs/application/job-queue";
import { SYSTEM_OWNER_USER_ID } from "@/modules/translation/domain/constants";
import type { JobExecutionGuard } from "@/modules/jobs/application/job-queue";
import { discoverNewEpisodes, fetchPendingEpisodes } from "./ingest-episodes";

const AUTO_TRANSLATE_MAX_PER_RUN = 50;

const NOVEL_DELAY_MS = 1000;

export interface AutoSyncProgress {
  [key: string]: unknown;
  stage: string;
  processed: number;
  total: number;
  episodesDiscovered: number;
  episodesFetched: number;
  translationsQueued: number;
  failed: number;
}

export interface AutoSyncResult {
  novelsChecked: number;
  novelsWithNewEpisodes: number;
  episodesDiscovered: number;
  episodesFetched: number;
  translationsQueued: number;
  failed: number;
}

interface TranslateCandidate {
  id: string;
  episodeNumber: number;
  fetchStatus: string;
}

export function selectEpisodesToTranslate(
  candidates: TranslateCandidate[],
  cap: number,
): string[] {
  return candidates
    .filter((c) => c.fetchStatus === "fetched")
    .sort((a, b) => a.episodeNumber - b.episodeNumber)
    .slice(0, cap)
    .map((c) => c.id);
}

export async function autoSyncSubscribedNovels(
  onProgress?: (progress: AutoSyncProgress) => Promise<void>,
  ownerUserId: string = SYSTEM_OWNER_USER_ID,
  guard?: JobExecutionGuard,
): Promise<AutoSyncResult> {
  const db = getDb();

  const subscribed = await db
    .selectDistinct({
      novelId: novels.id,
      autoTranslate: subscriptions.autoTranslate,
    })
    .from(novels)
    .innerJoin(subscriptions, eq(subscriptions.novelId, novels.id))
    .where(eq(subscriptions.isActive, true));

  const total = subscribed.length;
  const result: AutoSyncResult = {
    novelsChecked: 0,
    novelsWithNewEpisodes: 0,
    episodesDiscovered: 0,
    episodesFetched: 0,
    translationsQueued: 0,
    failed: 0,
  };

  const queue = getJobQueue();

  for (const [index, novel] of subscribed.entries()) {
    try {
      const activeIngest = await getActiveJobByKindAndEntity({
        jobType: "catalog.ingest-all",
        entityType: "novel",
        entityId: novel.novelId,
      });
      if (activeIngest) {
        result.novelsChecked++;
        continue;
      }

      await guard?.assertLease();
      const { discovered, episodeIds } = await discoverNewEpisodes(novel.novelId, guard);
      result.episodesDiscovered += discovered;

      if (discovered > 0) {
        result.novelsWithNewEpisodes++;

        const fetchResult = await fetchPendingEpisodes(
          novel.novelId,
          AUTO_TRANSLATE_MAX_PER_RUN * 2,
          undefined,
          guard,
        );
        result.episodesFetched += fetchResult.fetched;

        await guard?.assertLease();
        await queue.enqueue(
          "catalog.translate-titles",
          { novelId: novel.novelId, ownerUserId },
          { entityType: "novel", entityId: novel.novelId },
        );

        if (novel.autoTranslate && episodeIds.length > 0) {
          const candidates = await db
            .select({
              id: episodes.id,
              episodeNumber: episodes.episodeNumber,
              fetchStatus: episodes.fetchStatus,
            })
            .from(episodes)
            .where(
              and(
                eq(episodes.novelId, novel.novelId),
                inArray(episodes.id, episodeIds),
              ),
            );

          const toTranslate = selectEpisodesToTranslate(
            candidates,
            AUTO_TRANSLATE_MAX_PER_RUN,
          );

          if (toTranslate.length > 0) {
            await guard?.assertLease();
            await queue.enqueue(
              "translation.bulk-translate-all",
              {
                novelId: novel.novelId,
                episodeIds: toTranslate,
                ownerUserId,
              },
              { entityType: "novel", entityId: novel.novelId },
            );
            result.translationsQueued += toTranslate.length;
          }
        }
      }

      result.novelsChecked++;
    } catch (error) {
      await guard?.assertLease();
      result.failed++;
      result.novelsChecked++;
      logger.warn("Auto-sync failed for novel", {
        novelId: novel.novelId,
        error: error instanceof Error ? error.message : "Unknown error",
      });
    }

    await guard?.assertLease();
    await onProgress?.({
      stage: "syncing",
      processed: index + 1,
      total,
      episodesDiscovered: result.episodesDiscovered,
      episodesFetched: result.episodesFetched,
      translationsQueued: result.translationsQueued,
      failed: result.failed,
    });

    if (index < subscribed.length - 1) {
      await new Promise((resolve) => setTimeout(resolve, NOVEL_DELAY_MS));
    }
  }

  return result;
}
