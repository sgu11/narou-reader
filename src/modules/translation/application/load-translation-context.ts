import { GLOSSARY_NAME_CATEGORIES, isGlossaryName } from '../domain/glossary-entry';
import { inArray, and, desc, eq, gt, isNotNull, lt, or, sql } from 'drizzle-orm';
import { getDb, type Database } from '@/lib/db/client';
import {
  episodes,
  novelGlossaryEntries,
  novels,
  translations,
  translationSessions,
} from '@/lib/db/schema';
import {
  extractEmphasisPhrasesFromHtml,
  extractRubyReadingsFromHtml,
} from '@/modules/source/domain/ruby-normalizer';
import type { TranslationContextPackEpisode } from './translation-context-pack';
import { decodeStoryRecap, type StoryRecap } from './translation-story-recap';

export async function loadConfirmedGlossaryTerms(
  novelId: string,
  db: Pick<Database, 'select'> = getDb()
) {
  const terms = await db
    .select({
      id: novelGlossaryEntries.id,
      placeBaseId: novelGlossaryEntries.placeBaseId,
      termJa: novelGlossaryEntries.termJa,
      termKo: novelGlossaryEntries.termKo,
      category: novelGlossaryEntries.category,
      importance: novelGlossaryEntries.importance,
      reading: novelGlossaryEntries.reading,
      notes: novelGlossaryEntries.notes,
    })
    .from(novelGlossaryEntries)
    .where(
      and(
        eq(novelGlossaryEntries.novelId, novelId),
        eq(novelGlossaryEntries.status, 'confirmed'),
        inArray(novelGlossaryEntries.category, GLOSSARY_NAME_CATEGORIES)
      )
    );
  return terms.filter(isGlossaryName);
}

export function extractEpisodeAuthorAnnotations(
  rawTextJa: string | null,
  sourceText: string | null
) {
  return {
    authorReadings: extractRubyReadingsFromHtml(rawTextJa),
    authorEmphasis: extractEmphasisPhrasesFromHtml(rawTextJa, sourceText),
  };
}

export async function loadEpisodeAuthorAnnotations(
  episodeId: string,
  sourceText: string,
  sourceChecksum: string
) {
  const [episode] = await getDb()
    .select({ rawTextJa: episodes.rawTextJa, sourceChecksum: episodes.rawHtmlChecksum })
    .from(episodes)
    .where(eq(episodes.id, episodeId))
    .limit(1);
  return extractEpisodeAuthorAnnotations(
    episode?.rawTextJa ?? null,
    (episode?.sourceChecksum ?? 'unknown') === sourceChecksum ? sourceText : null
  );
}

export async function loadRecentTranslationContext(input: {
  episodeId: string;
  novelId: string;
  sessionId?: string;
  provider: string;
  modelName: string;
  afterEpisodeNumber?: number;
  limit?: number;
}): Promise<TranslationContextPackEpisode[]> {
  const db = getDb();
  const current = db
    .select({ number: episodes.episodeNumber })
    .from(episodes)
    .where(and(eq(episodes.id, input.episodeId), eq(episodes.novelId, input.novelId)));

  const baseFilters = [
    eq(episodes.novelId, input.novelId),
    lt(episodes.episodeNumber, sql<number>`(${current})`),
    input.afterEpisodeNumber !== undefined
      ? gt(episodes.episodeNumber, input.afterEpisodeNumber)
      : undefined,
    eq(translations.targetLanguage, 'ko'),
    eq(translations.status, 'available'),
    eq(translations.sourceChecksum, episodes.rawHtmlChecksum),
    sql`${episodes.normalizedTextJa} ~ '[^[:space:]]'`,
    sql`${translations.translatedText} ~ '[^[:space:]]'`,
  ];

  const preferredEdition = input.sessionId
    ? eq(translations.sessionId, input.sessionId)
    : and(eq(translations.provider, input.provider), eq(translations.modelName, input.modelName));
  const rows = await db
    .selectDistinctOn([episodes.episodeNumber], {
      episodeNumber: episodes.episodeNumber,
      titleJa: episodes.titleJa,
      sourceText: episodes.normalizedTextJa,
      translatedText: translations.translatedText,
    })
    .from(episodes)
    .innerJoin(translations, eq(translations.episodeId, episodes.id))
    .where(
      and(
        ...baseFilters,
        input.sessionId
          ? or(eq(translations.sessionId, input.sessionId), eq(translations.isCanonical, true))
          : eq(translations.isCanonical, true)
      )
    )
    .orderBy(
      desc(episodes.episodeNumber),
      sql`${preferredEdition} desc nulls last`,
      desc(translations.createdAt),
      desc(translations.id)
    )
    .limit(input.limit ?? 2);

  return rows.flatMap((row) =>
    row.sourceText?.trim() && row.translatedText?.trim()
      ? [{ ...row, sourceText: row.sourceText, translatedText: row.translatedText }]
      : []
  );
}

export async function loadNovelStoryRecap(input: { novelId: string; episodeId: string }) {
  const db = getDb();
  const [[novel], [chapter]] = await Promise.all([
    db
      .select({
        synopsis: sql<
          string | null
        >`coalesce(nullif(btrim(${novels.summaryKo}), ''), ${novels.summaryJa})`,
      })
      .from(novels)
      .where(eq(novels.id, input.novelId))
      .limit(1),
    db
      .select({ number: episodes.episodeNumber })
      .from(episodes)
      .where(and(eq(episodes.id, input.episodeId), eq(episodes.novelId, input.novelId)))
      .limit(1),
  ]);
  if (!chapter) return { recap: null, synopsis: novel?.synopsis };
  const rows = await db
    .select({ summary: translationSessions.contextSummary })
    .from(translationSessions)
    .where(
      and(
        eq(translationSessions.novelId, input.novelId),
        lt(translationSessions.lastEpisodeNumber, chapter.number),
        isNotNull(translationSessions.contextSummary),
        sql`${translationSessions.contextSummary} like '{"version":1,%'`
      )
    )
    .orderBy(desc(translationSessions.lastEpisodeNumber), desc(translationSessions.updatedAt))
    .limit(8);

  const recap =
    rows
      .map(({ summary }) => decodeStoryRecap(summary))
      .filter(
        (candidate): candidate is StoryRecap =>
          candidate !== null && candidate.throughEpisode < chapter.number
      )
      .sort((a, b) => b.throughEpisode - a.throughEpisode)[0] ?? null;
  return { recap, synopsis: novel?.synopsis };
}
