import { notFound } from 'next/navigation';
import Link from 'next/link';
import { ChevronLeft, ChevronRight, CircleDashed } from 'lucide-react';
import { ChapterHeading } from '@/components/reader/chapter-heading';
import { QueueLink } from '@/components/queue/queue-link';
import { ComparePane } from '@/components/reader/compare-pane';
import { CompareControl } from '@/components/reader/compare-control';
import { InspectLinesControl } from '@/components/reader/inspect-lines-control';
import { SemanticAuditReaderProvider } from '@/components/reader/semantic-audit-panel';
import { ReaderText } from '@/components/reader/reader-text';
import { PacingBar } from '@/components/reader/pacing-bar';
import { StickyToolbar } from '@/components/reader/sticky-toolbar';
import { ReaderProgressBar } from '@/components/reader/progress-bar';
import { ToolbarOverflow } from '@/components/reader/toolbar-overflow';
import { ProgressTracker } from '@/components/progress-tracker';
import {
  SavedReaderNavigation,
  ReaderToolbarContent,
  ReaderFooterContent,
} from '@/components/reader/offline-controls';
import { ReaderSettings } from '@/components/reader-settings';
import { TranslationToggle } from '@/components/translation-toggle';
import { OfflineDownloadButton } from '@/components/offline-download-button';
import { OfflineStorageBar } from '@/components/offline-storage-bar';
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from '@/components/ui/tooltip';
import { getLocale, t } from '@/lib/i18n';
import { getReaderPayload } from '@/modules/reader/application/get-reader-payload';
import { readerHref } from '@/modules/reader/domain/reader-url';
import { normalizeNewlines } from '@/modules/translation/domain/line-structure';

interface Props {
  params: Promise<{ episodeId: string }>;
  searchParams: Promise<{
    compare?: string | string[];
    primary?: string | string[];
    review?: string | string[];
    mode?: string | string[];
    snapshot?: string | string[];
  }>;
}

const adjacentControlSize = 'size-9 shrink-0 min-[360px]:size-10 sm:size-8';
const adjacentControl = `relative inline-flex ${adjacentControlSize} items-center justify-center rounded-full border border-border bg-surface text-secondary transition-colors hover:bg-surface-strong hover:text-foreground`;
const disabledAdjacentControl = `inline-flex ${adjacentControlSize} items-center justify-center rounded-full border border-border/60 text-muted/45`;

export default async function ReaderPage({ params, searchParams }: Props) {
  const locale = await getLocale();
  const { episodeId } = await params;
  const search = await searchParams;
  const review = typeof search.review === 'string' ? search.review : undefined;
  const payload = await getReaderPayload(
    episodeId,
    typeof search.compare === 'string' ? search.compare : undefined,
    typeof search.primary === 'string' ? search.primary : undefined,
    undefined,
    search.snapshot === 'original'
  );

  if (!payload) {
    notFound();
  }

  const {
    novel,
    episode,
    translation,
    translations: availableTranslations,
    translationAttempt,
    configuredModel,
    favoriteModels,
    navigation,
    progress,
  } = payload;
  const paragraphs = episode.sourceTextJa?.trim()
    ? normalizeNewlines(episode.sourceTextJa).split('\n')
    : [];
  const preface = episode.prefaceJa ? normalizeNewlines(episode.prefaceJa).split('\n') : [];
  const afterword = episode.afterwordJa ? normalizeNewlines(episode.afterwordJa).split('\n') : [];
  const hasAvailableTranslation = translation?.status === 'available';
  const qualityReview = review === 'quality';
  const omissionReview = review === 'novel' || review === 'workbench';
  const archiveReview = review === 'editions';
  const reviewMode = qualityReview || omissionReview || archiveReview || review === 'episode';
  const listParams = new URLSearchParams({ episode: episode.id });
  if (omissionReview) listParams.set('filter', 'paragraph-shortfall');
  const episodeListHref = qualityReview
    ? `/novels/${novel.id}/quality`
    : archiveReview
      ? `/novels/${novel.id}?tab=editions&model=${encodeURIComponent(translation?.modelName ?? '')}#archived-episodes`
      : `/novels/${novel.id}?${listParams}`;
  const requestedMode = search.mode === 'ko' || search.mode === 'ja' ? search.mode : null;
  const initialReaderLanguage =
    requestedMode ??
    progress?.currentLanguage ??
    (locale === 'ko' && hasAvailableTranslation ? 'ko' : 'ja');

  const initialTranslation =
    translation?.status === 'available' && translation.modelName
      ? {
          id: translation.id,
          translatedText: normalizeOptionalText(translation.translatedText),
          translatedPreface: normalizeOptionalText(translation.translatedPreface),
          translatedAfterword: normalizeOptionalText(translation.translatedAfterword),
          modelName: translation.modelName,
          isCanonical: translation.isCanonical,
          hasWarnings: translation.hasWarnings,
          origin: translation.origin,
          completedAt: translation.completedAt,
          sourceChecksum: translation.sourceChecksum,
          canRepairLines: translation.canRepairLines,
          qualityWarnings: translation.qualityWarnings,
        }
      : null;

  const initialMode = initialTranslation ? (reviewMode ? 'both' : initialReaderLanguage) : 'ja';
  const visibleMode =
    initialMode === 'ko' && !initialTranslation?.translatedText ? 'ja' : initialMode;
  const exitCompareHref = payload.compareTranslation
    ? readerHref(episodeId, { primary: initialTranslation?.id, review })
    : undefined;
  const compareControl = {
    episodeId,
    exitCompareHref,
    review,
  };
  const previousEpisodeLabel = t(locale, 'reader.previousEpisode');
  const nextEpisodeLabel = t(locale, 'reader.nextEpisode');
  const notCollected = t(locale, 'episodeList.notCollected');
  const previousUncollected = isUncollected(navigation.prev);
  const nextUncollected = isUncollected(navigation.next);
  const nextControlLabel = nextUncollected
    ? `${nextEpisodeLabel} · ${notCollected}`
    : nextEpisodeLabel;

  return (
    <div
      data-reader-episode-id={episodeId}
      data-reader-translation-id={initialTranslation?.id ?? ''}
      className="frame-paper paper-grain flex min-h-screen flex-col"
    >
      {!reviewMode && !exitCompareHref && paragraphs.length > 0 ? (
        <ProgressTracker
          episodeId={episodeId}
          lastReadAt={progress?.lastReadAt ?? null}
          initialTranslationId={initialTranslation?.id ?? null}
          initialLanguage={visibleMode === 'ja' ? 'ja' : 'ko'}
          initialScrollAnchor={progress?.scrollAnchor ?? null}
          initialProgressPercent={progress?.progressPercent ?? null}
        />
      ) : null}
      <PacingBar />

      <SemanticAuditReaderProvider
        reviewMode={reviewMode}
        key={`${episodeId}:${reviewMode}:${initialTranslation?.id ?? ''}`}
        episodeId={episodeId}
        initialMode={visibleMode}
        initialTranslation={initialTranslation}
        initialEditions={availableTranslations}
        lastReadAt={progress?.lastReadAt ?? null}
        restoreSession={!reviewMode && !exitCompareHref && !requestedMode}
      >
        <SavedReaderNavigation
          novelId={novel.id}
          episodeNumber={episode.episodeNumber}
          previousId={navigation.prevEpisodeId}
          nextId={navigation.nextEpisodeId}
        >
          <StickyToolbar>
            <ReaderToolbarContent
              novelId={novel.id}
              novelTitle={(locale === 'ko' && novel.titleKo) || novel.titleJa}
              episodeNumber={episode.episodeNumber}
            >
              <ReaderProgressBar
                episodeListHref={episodeListHref}
                novelTitleJa={novel.titleJa}
                novelTitleKo={novel.titleKo}
                currentEpisodeNumber={episode.episodeNumber}
                totalEpisodes={navigation.totalEpisodes}
              />
              <TranslationToggle
                episodeId={episodeId}
                review={review}
                sourceChecksum={episode.sourceChecksum}
                configuredModel={configuredModel}
                favoriteModels={favoriteModels}
                initialAttempt={translationAttempt}
                previousControl={
                  navigation.prevEpisodeId ? (
                    <TooltipProvider>
                      <Tooltip>
                        <TooltipTrigger asChild>
                          <Link
                            href={`/reader/${navigation.prevEpisodeId}`}
                            prefetch={true}
                            aria-label={
                              previousUncollected
                                ? `${previousEpisodeLabel} · ${notCollected}`
                                : previousEpisodeLabel
                            }
                            className={adjacentControl}
                          >
                            <ChevronLeft aria-hidden="true" className="size-4" />
                            {previousUncollected && (
                              <CircleDashed
                                aria-hidden="true"
                                className="absolute right-0.5 top-0.5 size-2 text-muted"
                              />
                            )}
                          </Link>
                        </TooltipTrigger>
                        <TooltipContent>
                          {previousEpisodeLabel}
                          {previousUncollected ? ` · ${notCollected}` : null}
                        </TooltipContent>
                      </Tooltip>
                    </TooltipProvider>
                  ) : (
                    <span
                      role="link"
                      aria-label={previousEpisodeLabel}
                      aria-disabled="true"
                      className={disabledAdjacentControl}
                    >
                      <ChevronLeft aria-hidden="true" className="size-4" />
                    </span>
                  )
                }
                nextControl={
                  navigation.nextEpisodeId ? (
                    <TooltipProvider>
                      <Tooltip>
                        <TooltipTrigger asChild>
                          <Link
                            href={`/reader/${navigation.nextEpisodeId}`}
                            prefetch={true}
                            aria-label={nextControlLabel}
                            className={adjacentControl}
                          >
                            <ChevronRight aria-hidden="true" className="size-4" />
                            {nextUncollected && (
                              <CircleDashed
                                aria-hidden="true"
                                className="absolute right-0.5 top-0.5 size-2 text-muted"
                              />
                            )}
                          </Link>
                        </TooltipTrigger>
                        <TooltipContent>{nextControlLabel}</TooltipContent>
                      </Tooltip>
                    </TooltipProvider>
                  ) : (
                    <span
                      role="link"
                      aria-label={nextEpisodeLabel}
                      aria-disabled="true"
                      className={disabledAdjacentControl}
                    >
                      <ChevronRight aria-hidden="true" className="size-4" />
                    </span>
                  )
                }
              >
                <ReaderSettings />
                <ToolbarOverflow
                  menuItems={
                    <>
                      <OfflineDownloadButton
                        episodeId={episodeId}
                        novelId={novel.id}
                        episodeNumber={episode.episodeNumber}
                        titleJa={episode.titleJa}
                        titleKo={episode.titleKo}
                        hasTranslation={hasAvailableTranslation}
                        presentation="menuItem"
                      />
                      <QueueLink menuItem />
                      <CompareControl {...compareControl} menuItem />
                      <InspectLinesControl menuItem />
                    </>
                  }
                  menuFooter={<OfflineStorageBar />}
                >
                  <OfflineDownloadButton
                    episodeId={episodeId}
                    novelId={novel.id}
                    episodeNumber={episode.episodeNumber}
                    titleJa={episode.titleJa}
                    titleKo={episode.titleKo}
                    hasTranslation={hasAvailableTranslation}
                  />
                  <QueueLink />
                  <CompareControl {...compareControl} />
                  <InspectLinesControl />
                </ToolbarOverflow>
              </TranslationToggle>
            </ReaderToolbarContent>
          </StickyToolbar>

          <div
            data-reader-grid
            className="mx-auto grid w-full max-w-6xl flex-1 gap-8 px-5 py-7 sm:px-6 sm:py-10 lg:px-12"
          >
            <main className="reader-area mx-auto w-full">
              {reviewMode ? (
                <Link
                  href={episodeListHref}
                  prefetch={false}
                  scroll={false}
                  className="mb-5 inline-block text-sm text-secondary hover:text-foreground"
                >
                  ←{' '}
                  {t(
                    locale,
                    qualityReview
                      ? 'quality.title'
                      : archiveReview
                        ? 'episodeWork.editionTab'
                        : omissionReview
                          ? 'translation.backToOmissionList'
                          : 'episodeWork.episodesTab'
                  )}
                </Link>
              ) : null}
              {payload.compareTranslation && initialTranslation && exitCompareHref && (
                <div className="mb-8">
                  <ComparePane
                    exitCompareHref={exitCompareHref}
                    locale={locale}
                    sourceParagraphs={paragraphs}
                    primary={initialTranslation}
                    compare={payload.compareTranslation}
                  />
                </div>
              )}

              <ChapterHeading
                episodeNumber={episode.episodeNumber}
                titleJa={episode.titleJa}
                titleKo={episode.titleKo}
                locale={locale}
                charCount={
                  typeof episode.sourceTextJa === 'string' ? episode.sourceTextJa.length : null
                }
              />

              {paragraphs.length > 0 ? (
                <ReaderText
                  episodeId={episodeId}
                  paragraphs={paragraphs}
                  sourceEmphasis={episode.sourceEmphasisJa}
                  legacySourceDotCounts={episode.legacySourceDotCounts}
                  preface={preface}
                  afterword={afterword}
                  reviewMode={reviewMode}
                />
              ) : (
                <div className="surface-card rounded-xl p-8 text-center text-sm text-muted">
                  {t(locale, 'reader.noContent')}
                </div>
              )}

              <ReaderFooterContent novelId={novel.id} episodeNumber={episode.episodeNumber}>
                <footer className="mt-10 grid grid-cols-2 gap-2 border-t border-border pt-5 sm:grid-cols-3 sm:gap-4 sm:[reading-flow:grid-rows]">
                  {(['previous', 'next'] as const).map((direction) => {
                    const isPrevious = direction === 'previous';
                    const adjacent = isPrevious ? navigation.prev : navigation.next;
                    const label = t(locale, isPrevious ? 'reader.previous' : 'reader.next');
                    const position = isPrevious
                      ? 'col-start-1'
                      : 'col-start-2 text-right sm:col-start-3';
                    if (!adjacent) {
                      return (
                        <span
                          key={direction}
                          className={`${position} row-start-1 self-center px-3 text-xs text-muted`}
                        >
                          {isPrevious ? label : t(locale, 'reader.endOfNovel')}
                        </span>
                      );
                    }

                    const titleKo = locale === 'ko' ? adjacent.titleKo : null;
                    const title = titleKo || adjacent.titleJa;
                    return (
                      <Link
                        key={direction}
                        href={`/reader/${adjacent.id}`}
                        prefetch={true}
                        className={`${position} row-start-1 flex min-h-14 min-w-0 flex-col justify-center gap-1 rounded-lg border border-border bg-surface px-3 py-2 text-foreground transition-colors hover:bg-surface-strong`}
                      >
                        <span className="font-mono text-[10px] uppercase tracking-wide text-muted">
                          {isPrevious ? `← ${label}` : `${label} →`}
                        </span>
                        <span
                          lang={titleKo ? 'ko' : adjacent.titleJa ? 'ja' : undefined}
                          className="line-clamp-2 font-serif text-sm [overflow-wrap:anywhere]"
                        >
                          {title ?? `#${adjacent.episodeNumber}`}
                        </span>
                        {isUncollected(adjacent) && (
                          <span className="text-xs text-muted">{notCollected}</span>
                        )}
                      </Link>
                    );
                  })}
                  <div className="col-span-2 flex min-w-0 flex-col items-center justify-center text-center sm:col-span-1 sm:col-start-2 sm:row-start-1">
                    <Link
                      href={episodeListHref}
                      prefetch={false}
                      scroll={false}
                      className="inline-flex min-h-11 items-center rounded-lg px-3 text-sm text-secondary transition-colors hover:bg-surface-strong hover:text-foreground"
                    >
                      {t(locale, qualityReview ? 'quality.title' : 'reader.episodeList')}
                    </Link>
                    {novel.updateScheduleText ? (
                      <p className="max-w-[14rem] text-xs leading-snug text-muted">
                        {novel.updateScheduleText}
                      </p>
                    ) : null}
                  </div>
                </footer>
              </ReaderFooterContent>
            </main>
          </div>
        </SavedReaderNavigation>
      </SemanticAuditReaderProvider>
    </div>
  );
}

function normalizeOptionalText(text: string | null) {
  return text === null ? null : normalizeNewlines(text);
}

function isUncollected(episode: { fetchStatus?: string } | null) {
  return Boolean(episode?.fetchStatus && episode.fetchStatus !== 'fetched');
}
