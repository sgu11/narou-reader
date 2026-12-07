import Link from 'next/link';
import { notFound } from 'next/navigation';
import { Bookmark } from 'lucide-react';
import { FailedJobsBanner } from '@/components/failed-jobs-banner';
import { ArchivedEpisodes } from '@/components/novel/archived-episodes';
import { NovelHero } from '@/components/novel/novel-hero';
import { NovelWorkMenu } from '@/components/novel/novel-work-menu';
import { NovelLiveSection } from '@/components/novel-live-section';
import { NovelGlossaryEditor } from '@/components/novel-glossary-editor';
import { NovelTranslationInventory } from '@/components/novel-translation-inventory';
import { getLocale, t } from '@/lib/i18n';
import { isValidUuid } from '@/lib/validation';
import { getEpisodesByNovelId, getNovelById } from '@/modules/catalog/application/get-novel';
import { listEpisodeQualityFlags } from '@/modules/catalog/infra/episode-list-translations';
import { getDb } from '@/lib/db/client';
import { ARCHIVE_PAGE_SIZE } from '@/modules/translation/application/translation-archive';
import { resolveUserId } from '@/modules/identity/application/resolve-user-context';
import { listRecentFailedNovelJobs } from '@/modules/jobs/application/job-runs';
import { getContinueReading } from '@/modules/library/application/get-library';
import { isSubscribed, markEpisodesChecked } from '@/modules/library/application/subscribe';

interface Props {
  params: Promise<{ novelId: string }>;
  searchParams: Promise<{ tab?: string; model?: string; editionPage?: string }>;
}

export default async function NovelDetailPage({ params, searchParams }: Props) {
  const [{ novelId }, search] = await Promise.all([params, searchParams]);
  if (!isValidUuid(novelId)) notFound();
  const tab = search.tab === 'glossary' || search.tab === 'editions' ? search.tab : 'episodes';

  const [locale, novel, { episodes, totalCount }, [recent], subscribed, failedJobs, qualityFlags] =
    await Promise.all([
      getLocale(),
      getNovelById(novelId),
      getEpisodesByNovelId(novelId),
      getContinueReading(novelId),
      isSubscribed(novelId),
      tab !== 'editions'
        ? resolveUserId().then((id) => listRecentFailedNovelJobs(novelId, id))
        : [],
      tab === 'episodes' ? listEpisodeQualityFlags(getDb(), novelId) : [],
    ]);
  if (!novel) notFound();
  if (subscribed && tab === 'episodes')
    void markEpisodesChecked(novelId, novel.totalEpisodes).catch(() => {});

  const base = `/novels/${novelId}`;
  const firstReadable = episodes.find((episode) => episode.fetchStatus === 'fetched');
  const episodeId = recent?.episodeId ?? firstReadable?.id;
  const overview = novel.statusOverview;
  const published = novel.totalEpisodes ?? totalCount;
  const exportLanguage =
    overview.translatedEpisodes > 0 ? 'ko' : overview.fetchedEpisodes > 0 ? 'ja' : undefined;
  const archiveModel = overview.translatedByModel.find(
    ({ modelName }) => modelName === search.model
  );
  const requestedArchivePage = Number(search.editionPage);
  const archivePage = Number.isSafeInteger(requestedArchivePage)
    ? Math.max(
        1,
        Math.min(
          requestedArchivePage,
          Math.ceil((archiveModel?.translatedEpisodes ?? 0) / ARCHIVE_PAGE_SIZE)
        )
      )
    : 1;
  const nav = [
    { key: 'episodes', name: t(locale, 'episodeWork.episodesTab'), href: base },
    { key: 'glossary', name: t(locale, 'episodeWork.glossaryTab'), href: base + '?tab=glossary' },
    { key: 'editions', name: t(locale, 'episodeWork.editionTab'), href: base + '?tab=editions' },
  ];

  return (
    <main className="frame-paper paper-grain flex flex-1 flex-col">
      <div className="mx-auto flex w-full max-w-6xl flex-col gap-3 px-4 py-4 sm:px-8">
        <Link href="/library" className="text-sm text-secondary hover:text-foreground">
          ← {t(locale, 'novel.backToLibrary')}
        </Link>
        <NovelHero novelId={novelId} novel={novel} subscribed={subscribed} />
        <div className="flex flex-wrap items-center gap-2">
          {episodeId ? (
            <Link href={`/reader/${episodeId}`} className="btn-pill btn-primary min-h-11">
              {recent
                ? `#${recent.episodeNumber} ${t(locale, 'home.continueAction')}`
                : t(locale, 'novel.openFirstEpisode')}
            </Link>
          ) : null}
          {recent && totalCount > 0 ? (
            <Link
              href={`${base}?episode=${encodeURIComponent(recent.episodeId)}#episodes`}
              className="btn-pill btn-secondary min-h-11 text-sm"
            >
              <Bookmark aria-hidden="true" className="size-3.5 text-accent" />
              {t(locale, 'novel.jumpToCurrent', { episode: recent.episodeNumber })}
            </Link>
          ) : null}
          <NovelWorkMenu
            novelId={novelId}
            coverUrl={novel.coverImageUrl}
            exportLanguage={exportLanguage}
          />
        </div>
        {published > 0 ? (
          <div className="flex flex-wrap items-center gap-x-4 gap-y-2 rounded-lg border border-border bg-surface/70 px-3 py-2 text-xs text-secondary">
            <span>
              {t(locale, 'episodeWork.ko')}{' '}
              <strong className="text-foreground">
                {overview.translatedEpisodes}/{published}
              </strong>
            </span>
            <progress
              aria-label={t(locale, 'episodeWork.ko')}
              max={Math.max(published, overview.translatedEpisodes)}
              value={overview.translatedEpisodes}
              className="h-1.5 w-20 flex-1 accent-accent sm:max-w-56"
            />
            <span>{t(locale, 'status.fetchedCount', { count: overview.fetchedEpisodes })}</span>
          </div>
        ) : null}
        <nav
          aria-label={t(locale, 'episodeWork.novelMenu')}
          className="flex gap-4 border-b border-border-strong sm:gap-6"
        >
          {nav.map(({ key, name, href }) => (
            <Link
              key={key}
              href={href}
              scroll={false}
              aria-current={key === tab ? 'page' : undefined}
              className="inline-flex min-h-11 items-center border-b-2 border-transparent px-1 text-sm font-medium text-secondary hover:text-foreground aria-[current=page]:border-accent aria-[current=page]:font-semibold aria-[current=page]:text-accent"
            >
              {name}
            </Link>
          ))}
        </nav>
        {tab !== 'editions' ? <FailedJobsBanner jobs={failedJobs} /> : null}
        {tab === 'episodes' ? (
          <NovelLiveSection
            key={novelId}
            novelId={novelId}
            initialEpisodes={episodes}
            initialQualityFlags={qualityFlags}
            totalCount={totalCount}
            workspace
            readingNumber={recent?.episodeNumber}
          />
        ) : tab === 'glossary' ? (
          <NovelGlossaryEditor novelId={novelId} initiallyOpen />
        ) : (
          <>
            <NovelTranslationInventory
              novelId={novelId}
              translatedEpisodes={overview.translatedEpisodes}
              translatedByModel={overview.translatedByModel}
            />
            {archiveModel ? (
              <ArchivedEpisodes
                novelId={novelId}
                model={archiveModel.modelName}
                page={archivePage}
              />
            ) : null}
          </>
        )}
      </div>
    </main>
  );
}
