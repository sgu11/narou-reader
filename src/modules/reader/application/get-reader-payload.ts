import { eq, and, lt, gt, desc, asc, inArray, sql } from 'drizzle-orm';
import { getDb } from '@/lib/db/client';
import { episodes, novels, readingProgress, translations } from '@/lib/db/schema';
import { resolveInstanceModel } from '@/lib/env';
import { lookupCachedTranslations } from '@/lib/translate-cache';
import { isValidUuid } from '@/lib/validation';
import { resolveUserId } from '@/modules/identity/application/resolve-user-context';
import { EPISODE_WORKER_MODELS } from '@/modules/translation/domain/episode-pipeline';
import { getServerModelSettings } from '@/modules/translation/application/server-model-settings';
import { lockedEpisodeTranslationModel } from '@/modules/translation/domain/provider-routing';
import { toTranslationAttempt } from '@/modules/translation/application/get-translation-attempt';
import { extractRubyEmphasis } from '@/modules/source/domain/ruby-normalizer';
import { countFlattenedSourceDots } from '../domain/korean-emphasis';
import { editionOrigin } from '../domain/edition-origin';
import { readerQualityWarningSchema, type ReaderPayload } from '../api/schemas';
import { warningArray } from '@/modules/translation/application/quality-warning-sql';

export async function getReaderPayload(
  episodeId: string,
  compareParam?: string,
  primaryParam?: string,
  resolvedUserId?: string,
  originalOnly = false
): Promise<ReaderPayload | null> {
  const db = getDb();

  const [episode] = await db.select().from(episodes).where(eq(episodes.id, episodeId)).limit(1);

  if (!episode) return null;

  const [novel] = await db.select().from(novels).where(eq(novels.id, episode.novelId)).limit(1);

  if (!novel) return null;

  const navigationColumns = {
    id: episodes.id,
    episodeNumber: episodes.episodeNumber,
    titleJa: episodes.titleJa,
    fetchStatus: episodes.fetchStatus,
  };

  const [[prevRow], [nextRow]] = await Promise.all([
    db
      .select(navigationColumns)
      .from(episodes)
      .where(
        and(
          eq(episodes.novelId, episode.novelId),
          lt(episodes.episodeNumber, episode.episodeNumber)
        )
      )
      .orderBy(desc(episodes.episodeNumber))
      .limit(1),
    db
      .select(navigationColumns)
      .from(episodes)
      .where(
        and(
          eq(episodes.novelId, episode.novelId),
          gt(episodes.episodeNumber, episode.episodeNumber)
        )
      )
      .orderBy(asc(episodes.episodeNumber))
      .limit(1),
  ]);

  const prevEpisode = prevRow ?? null;
  const nextEpisode = nextRow ?? null;

  const prevEpisodeId = prevEpisode?.id ?? null;
  const nextEpisodeId = nextEpisode?.id ?? null;

  const translationMeta = originalOnly
    ? []
    : await db
        .select({
          id: translations.id,
          status: translations.status,
          isCanonical: translations.isCanonical,
          provider: translations.provider,
          modelName: translations.modelName,
          replacesTranslationId: translations.replacesTranslationId,
          promptFingerprint: translations.promptFingerprint,
          sourceChecksum: translations.sourceChecksum,
          qualityRepair: translations.qualityRepair,
          hasWarnings: sql<boolean>`jsonb_array_length(${warningArray(translations.qualityWarnings)}) > 0`,
          errorMessage: translations.errorMessage,
          errorCode: translations.errorCode,
          completedAt: translations.completedAt,
          processingStartedAt: translations.processingStartedAt,
        })
        .from(translations)
        .where(and(eq(translations.episodeId, episodeId), eq(translations.targetLanguage, 'ko')))
        .orderBy(desc(translations.createdAt), desc(translations.id));

  const pendingTranslation =
    translationMeta.find((r) => r.status === 'queued' || r.status === 'processing') ?? null;
  const available = translationMeta.filter((row) => row.status === 'available');
  const requestedPrimary =
    primaryParam && isValidUuid(primaryParam)
      ? available.find((row) => row.id === primaryParam.toLowerCase())
      : undefined;
  const canonicalAvailable = available.find((row) => row.isCanonical);
  const chosenMeta =
    requestedPrimary ??
    canonicalAvailable ??
    available[0] ??
    pendingTranslation ??
    translationMeta[0] ??
    null;
  const latest = translationMeta[0];
  const observedAttempt = pendingTranslation ?? (latest?.status === 'failed' ? latest : null);
  const candidates = available.filter((row) => row.id !== chosenMeta?.id);
  const compareMeta = compareParam
    ? (candidates.find((row) => row.id === compareParam.toLowerCase()) ??
      candidates.find((row) => row.modelName === compareParam))
    : undefined;

  const textIds = [chosenMeta?.id, compareMeta?.id].filter((id): id is string => !!id);
  const textRows = textIds.length
    ? await db
        .select({
          id: translations.id,
          translatedText: translations.translatedText,
          translatedPreface: translations.translatedPreface,
          translatedAfterword: translations.translatedAfterword,
          qualityWarnings: translations.qualityWarnings,
        })
        .from(translations)
        .where(inArray(translations.id, textIds))
    : [];
  const textById = new Map(textRows.map((r) => [r.id, r]));
  const chosenText = chosenMeta ? textById.get(chosenMeta.id) : undefined;
  const compareText = compareMeta ? textById.get(compareMeta.id) : undefined;
  const qualityWarnings = Array.isArray(chosenText?.qualityWarnings)
    ? chosenText.qualityWarnings.flatMap((value) => {
        const warning = readerQualityWarningSchema.safeParse(value);
        return warning.success ? [warning.data] : [];
      })
    : [];
  const editionMetadata = (row: (typeof translationMeta)[number]) => ({
    isCanonical: row.isCanonical,
    origin: editionOrigin(row),
    hasWarnings: row.hasWarnings ?? false,
    completedAt: row.completedAt?.toISOString() ?? null,
  });

  const userId = resolvedUserId ?? (await resolveUserId());
  const settings = await getServerModelSettings();
  const lockedModel = lockedEpisodeTranslationModel(novel.sourceSite);
  const configuredModel =
    lockedModel ??
    resolveInstanceModel(settings?.workloadOverrides?.translate, settings?.modelName);

  const workerChoices =
    settings.provider === 'opencode-go' ? [...EPISODE_WORKER_MODELS] : settings.favoriteModels;

  const titleSourcesForLookup = [
    episode.titleJa,
    prevEpisode?.titleJa,
    nextEpisode?.titleJa,
  ].filter((title): title is string => Boolean(title?.trim()));
  const titleCache =
    titleSourcesForLookup.length > 0
      ? await lookupCachedTranslations(titleSourcesForLookup, { novelId: novel.id })
      : new Map<string, string>();
  const getTitleKo = (titleJa: string | null) =>
    titleJa ? (titleCache.get(titleJa) ?? null) : null;

  const [progressRow] = await db
    .select({
      currentEpisodeId: readingProgress.currentEpisodeId,
      currentLanguage: readingProgress.currentLanguage,
      lastReadAt: readingProgress.lastReadAt,
      scrollAnchor: readingProgress.scrollAnchor,
      progressPercent: readingProgress.progressPercent,
    })
    .from(readingProgress)
    .where(and(eq(readingProgress.userId, userId), eq(readingProgress.novelId, novel.id)))
    .limit(1);

  const isSameEpisode = progressRow?.currentEpisodeId === episodeId;
  const progress = progressRow
    ? {
        currentLanguage: progressRow.currentLanguage,
        lastReadAt: isSameEpisode ? progressRow.lastReadAt.toISOString() : undefined,
        scrollAnchor: isSameEpisode ? progressRow.scrollAnchor : null,
        progressPercent: isSameEpisode ? progressRow.progressPercent : null,
      }
    : null;

  return {
    novel: {
      id: novel.id,
      titleJa: novel.titleJa,
      titleKo: novel.titleKo ?? null,
      titleNormalized: novel.titleNormalized,
      sourceId: novel.sourceId,
      updateScheduleText: novel.updateScheduleText ?? null,
    },
    episode: {
      id: episode.id,
      episodeNumber: episode.episodeNumber,
      titleJa: episode.titleJa,
      titleKo: getTitleKo(episode.titleJa),
      sourceTextJa: episode.normalizedTextJa,
      fetchStatus: episode.fetchStatus,
      sourceChecksum: episode.rawHtmlChecksum ?? null,
      sourceEmphasisJa:
        novel.sourceSite === 'syosetu'
          ? extractRubyEmphasis(episode.rawTextJa, episode.normalizedTextJa)
          : undefined,
      legacySourceDotCounts:
        novel.sourceSite === 'syosetu' &&
        episode.rawTextJa &&
        episode.rawTextJa === episode.normalizedTextJa
          ? countFlattenedSourceDots(episode.rawTextJa)
          : undefined,
      prefaceJa: episode.prefaceJa ?? null,
      afterwordJa: episode.afterwordJa ?? null,
    },
    translation: chosenMeta
      ? {
          id: chosenMeta.id,
          status: chosenMeta.status,
          translatedText: chosenText?.translatedText ?? null,
          translatedPreface: chosenText?.translatedPreface ?? null,
          translatedAfterword: chosenText?.translatedAfterword ?? null,
          provider: chosenMeta.provider,
          modelName: chosenMeta.modelName,
          errorMessage: chosenMeta.errorMessage,
          ...editionMetadata(chosenMeta),
          qualityWarnings,
          hasWarnings: qualityWarnings.length > 0,
          sourceChecksum: chosenMeta.sourceChecksum,
          canRepairLines:
            chosenMeta.id === (canonicalAvailable ?? available[0])?.id &&
            !episode.orphanedAt &&
            Boolean(
              episode.rawHtmlChecksum &&
              episode.rawHtmlChecksum !== 'unknown' &&
              episode.rawHtmlChecksum === chosenMeta.sourceChecksum
            ),
        }
      : null,
    translations: available.map((t) => ({
      id: t.id,
      modelName: t.modelName,
      ...editionMetadata(t),
    })),
    compareTranslation:
      compareMeta && compareText
        ? {
            modelName: compareMeta.modelName,
            ...editionMetadata(compareMeta),
            translatedText: compareText.translatedText,
            translatedPreface: compareText.translatedPreface ?? null,
            translatedAfterword: compareText.translatedAfterword ?? null,
          }
        : null,
    pendingTranslation: pendingTranslation
      ? {
          status: pendingTranslation.status as 'queued' | 'processing',
          modelName: pendingTranslation.modelName,
          progressEstimate: null,
        }
      : null,
    translationAttempt: observedAttempt ? toTranslationAttempt(observedAttempt) : null,
    configuredModel,
    favoriteModels: lockedModel ? [] : workerChoices,
    navigation: {
      prevEpisodeId,
      nextEpisodeId,
      prev: prevEpisode ? { ...prevEpisode, titleKo: getTitleKo(prevEpisode.titleJa) } : null,
      next: nextEpisode ? { ...nextEpisode, titleKo: getTitleKo(nextEpisode.titleJa) } : null,
      totalEpisodes: novel.totalEpisodes ?? null,
      toc: [],
    },
    progress,
    glossary: [],
    styleGuide: null,
  };
}
