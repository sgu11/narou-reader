import { and, asc, eq, isNull } from 'drizzle-orm';
import { getDb } from '@/lib/db/client';
import { episodes, novels } from '@/lib/db/schema';
import { lookupCachedTranslations } from '@/lib/translate-cache';
import { getReaderPayload } from '@/modules/reader/application/get-reader-payload';
import type { ReaderPayload } from '@/modules/reader/api/schemas';
import { buildParaPairs } from '@/modules/reader/domain/paragraph-alignment';
import { splitTranslationLines } from '@/modules/translation/domain/line-structure';
import type { V2AlignedPair, V2ReaderEpisodeResponse } from '../api/schemas';
import { getNovelGlossary } from './get-novel-glossary';
import { resolveSourceType } from './source-type';

export function buildAlignedPairs({
  episode,
  translation,
}: Pick<ReaderPayload, 'episode' | 'translation'>): V2AlignedPair[] {
  if (translation?.status !== 'available') return [];
  const sections = [
    ['preface', episode.prefaceJa, translation.translatedPreface],
    ['body', episode.sourceTextJa, translation.translatedText],
    ['afterword', episode.afterwordJa, translation.translatedAfterword],
  ] as const;
  if (!sections.some(([, , ko]) => ko?.trim())) return [];

  return sections.flatMap(([section, ja, ko]) => {
    const source = splitTranslationLines(ja ?? '').map(({ index, text }) => ({
      idx: String(index),
      text,
    }));
    return buildParaPairs(source, ko ?? '').rows.flatMap((row) => {
      if (row.kind === 'spacer') return [];
      return [
        {
          id: `${section}-${row.idx}`,
          section,
          lineIndex: row.ja ? Number(row.idx) : row.koLineIndexes[0],
          ja: row.ja,
          ko: row.ko,
        },
      ];
    });
  });
}

async function getNovelToc(novelId: string): Promise<V2ReaderEpisodeResponse['navigation']['toc']> {
  const rows = await getDb()
    .select({
      id: episodes.id,
      episodeNumber: episodes.episodeNumber,
      titleJa: episodes.titleJa,
    })
    .from(episodes)
    .where(and(eq(episodes.novelId, novelId), isNull(episodes.orphanedAt)))
    .orderBy(asc(episodes.episodeNumber), asc(episodes.id));

  const titles = rows.flatMap(({ titleJa }) => (titleJa ? [titleJa] : []));
  const cache = titles.length ? await lookupCachedTranslations(titles, { novelId }) : new Map();

  return rows.map((row) => ({
    id: row.id,
    episodeNumber: row.episodeNumber,
    titleJa: row.titleJa,
    titleKo: row.titleJa ? (cache.get(row.titleJa) ?? null) : null,
  }));
}

export async function getReaderEpisode(
  episodeId: string,
  primary?: string
): Promise<V2ReaderEpisodeResponse | null> {
  const payload = await getReaderPayload(episodeId, undefined, primary);
  if (!payload) return null;

  const [metadata, v2Glossary, toc] = await Promise.all([
    getDb()
      .select({
        sourceSite: novels.sourceSite,
        sourceUrl: novels.sourceUrl,
        coverImageUrl: novels.coverImageUrl,
      })
      .from(novels)
      .where(eq(novels.id, payload.novel.id))
      .limit(1),
    getNovelGlossary(payload.novel.id),
    getNovelToc(payload.novel.id),
  ]);
  const novel = metadata[0];
  return {
    ...payload,
    navigation: {
      ...payload.navigation,
      toc,
    },
    sourceType: resolveSourceType(
      novel?.sourceSite ?? null,
      payload.novel.sourceId,
      novel?.sourceUrl
    ),
    novelCoverImageUrl: novel?.coverImageUrl ?? null,
    v2Glossary,
    alignedPairs: buildAlignedPairs(payload),
  };
}
