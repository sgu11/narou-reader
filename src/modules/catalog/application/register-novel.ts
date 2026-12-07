import { and, eq } from 'drizzle-orm';
import { getDb } from '@/lib/db/client';
import { novels } from '@/lib/db/schema';
import { logger } from '@/lib/logger';
import { getAdapter } from '@/modules/source/infra/registry';
import type { NovelMetadata, SourceSite } from '@/modules/source/domain/source-adapter';
import { translateNovelMetadata } from './translate-novel-metadata';

export interface RegisterNovelResult {
  novel: {
    id: string;
    sourceSite: SourceSite;
    sourceId: string;
    sourceUrl: string;
    titleJa: string;
    titleKo: string | null;
    authorName: string | null;
    summaryJa: string | null;
    isCompleted: boolean | null;
    totalEpisodes: number | null;
  };
  isNew: boolean;
}

export async function registerNovel(
  id: string,
  site: SourceSite = 'syosetu',
  { translateMetadata = true }: { translateMetadata?: boolean } = {}
): Promise<RegisterNovelResult> {
  const adapter = getAdapter(site);
  const metadata = await adapter.fetchNovelMetadata(id);
  const result = await upsertNovel(site, metadata);
  if (translateMetadata) {
    translateNovelMetadata(result.novel.id).catch((err) => {
      logger.warn('Metadata translation failed (non-fatal)', {
        novelId: result.novel.id,
        err: err instanceof Error ? err.message : String(err),
      });
    });
  }
  return result;
}

async function upsertNovel(
  site: SourceSite,
  metadata: NovelMetadata
): Promise<RegisterNovelResult> {
  const db = getDb();
  const adapter = getAdapter(site);
  const sourceUrl = adapter.buildNovelUrl(metadata.id);

  const values = {
    sourceSite: site,
    sourceId: metadata.id,
    sourceUrl,
    titleJa: metadata.title,
    authorName: metadata.authorName,
    summaryJa: metadata.summary,
    isCompleted: metadata.isCompleted,
    totalEpisodes: metadata.totalEpisodes,
    sourceMetadataJson: metadata.raw as never,
    lastSourceSyncAt: new Date(),
  };

  const [inserted] = await db
    .insert(novels)
    .values(values)
    .onConflictDoNothing({
      target: [novels.sourceSite, novels.sourceId],
    })
    .returning();

  const [novel] = inserted
    ? [inserted]
    : await db
        .update(novels)
        .set({ ...values, updatedAt: new Date() })
        .where(and(eq(novels.sourceSite, site), eq(novels.sourceId, metadata.id)))
        .returning();

  if (!novel) {
    throw new Error('Failed to register novel');
  }

  return {
    novel: {
      id: novel.id,
      sourceSite: novel.sourceSite as SourceSite,
      sourceId: novel.sourceId,
      sourceUrl: novel.sourceUrl,
      titleJa: novel.titleJa,
      titleKo: novel.titleKo ?? null,
      authorName: novel.authorName,
      summaryJa: novel.summaryJa,
      isCompleted: novel.isCompleted,
      totalEpisodes: novel.totalEpisodes,
    },
    isNew: Boolean(inserted),
  };
}
