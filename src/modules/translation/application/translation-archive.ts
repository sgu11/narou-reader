import { and, desc, eq, ne, sql } from 'drizzle-orm';
import { getDb } from '@/lib/db/client';
import { episodes, translations } from '@/lib/db/schema';
import { lookupCachedTranslations } from '@/lib/translate-cache';

export const ARCHIVE_PAGE_SIZE = 20;

export async function getArchivedEpisodes(novelId: string, modelName: string, page: number) {
  const db = getDb();
  const selected = db
    .select({ id: translations.id })
    .from(translations)
    .where(
      and(
        eq(translations.episodeId, episodes.id),
        eq(translations.modelName, modelName),
        eq(translations.targetLanguage, 'ko'),
        eq(translations.status, 'available')
      )
    )
    .orderBy(desc(translations.isCanonical), desc(translations.createdAt), desc(translations.id))
    .limit(1)
    .as('archived_edition');
  const alternative = db
    .select({ id: translations.id, modelName: translations.modelName })
    .from(translations)
    .where(
      and(
        eq(translations.episodeId, episodes.id),
        ne(translations.id, selected.id),
        eq(translations.targetLanguage, 'ko'),
        eq(translations.status, 'available')
      )
    )
    .orderBy(desc(translations.isCanonical), desc(translations.createdAt), desc(translations.id))
    .limit(1)
    .as('archive_alternative');

  const rows = await db
    .select({
      id: episodes.id,
      number: episodes.episodeNumber,
      title: episodes.titleJa,
      edition: selected.id,
      alternative: alternative.id,
      alternativeModel: alternative.modelName,
    })
    .from(episodes)
    .innerJoinLateral(selected, sql`true`)
    .leftJoinLateral(alternative, sql`true`)
    .where(eq(episodes.novelId, novelId))
    .orderBy(episodes.episodeNumber, episodes.id)
    .limit(ARCHIVE_PAGE_SIZE + 1)
    .offset((page - 1) * ARCHIVE_PAGE_SIZE);
  const titleCache = await lookupCachedTranslations(
    rows.flatMap(({ title }) => (title ? [title] : [])),
    { novelId }
  );
  return rows.map((row) => ({
    ...row,
    titleKo: row.title ? (titleCache.get(row.title) ?? null) : null,
  }));
}
