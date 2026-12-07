import { eq } from 'drizzle-orm';
import { getDb } from '@/lib/db/client';
import { novels } from '@/lib/db/schema';
import { logger } from '@/lib/logger';
import { getResidueEdition, ResidueConflict } from './residue-edition';
import {
  EpisodeAlreadyScheduledError,
  requestTranslation,
  TranslationEpisodeNotFoundError,
} from './request-translation';
import { parseResidueCursor, scanNovelResidue } from './scan-novel-residue';

export interface NovelResidueRepairSummary {
  scanned: number;
  queued: number;
  skippedUnrepairable: number;
  alreadyQueued: number;
  failed: number;
}

export async function queueNovelResidueRepairs(
  novelId: string,
  userId: string,
  flaggedOnly = false,
  selectedEditions?: ReadonlyMap<string, string>
): Promise<NovelResidueRepairSummary | null> {
  const [novel] = await getDb()
    .select({ id: novels.id })
    .from(novels)
    .where(eq(novels.id, novelId));
  if (!novel) return null;

  const summary: NovelResidueRepairSummary = {
    scanned: 0,
    queued: 0,
    skippedUnrepairable: 0,
    alreadyQueued: 0,
    failed: 0,
  };
  const episodeIds = selectedEditions ? [...selectedEditions.keys()] : undefined;
  let after: ReturnType<typeof parseResidueCursor> = null;
  do {
    const page = await scanNovelResidue(novelId, after, flaggedOnly, episodeIds);
    summary.scanned += page.checked;
    for (const finding of page.findings) {
      if (
        !finding.repairable ||
        (selectedEditions && selectedEditions.get(finding.episodeId) !== finding.translationId)
      ) {
        summary.skippedUnrepairable++;
        continue;
      }
      try {
        const edition = await getResidueEdition(finding.episodeId);
        if (!edition?.report.repairable || edition.translationId !== finding.translationId) {
          summary.skippedUnrepairable++;
          continue;
        }
        const result = await requestTranslation(
          finding.episodeId,
          undefined,
          userId,
          edition.translationId,
          undefined,
          false,
          { ...edition.reference, requireSelected: true }
        );
        if (result.status === 'failed') summary.failed++;
        else if (result.reused) summary.alreadyQueued++;
        else summary.queued++;
      } catch (error) {
        if (error instanceof EpisodeAlreadyScheduledError) {
          summary.alreadyQueued++;
        } else if (
          error instanceof ResidueConflict ||
          error instanceof TranslationEpisodeNotFoundError
        ) {
          summary.skippedUnrepairable++;
        } else {
          summary.failed++;
          logger.warn('Could not queue saved translation residue repair', {
            novelId,
            episodeId: finding.episodeId,
          });
        }
      }
    }
    after = page.next ? parseResidueCursor(page.next) : null;
  } while (after);
  return summary;
}
