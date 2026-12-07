import Link from 'next/link';
import { redirect } from 'next/navigation';
import { FeatureCard } from '@/components/continue-reading/feature-card';
import { SecondaryCard } from '@/components/continue-reading/secondary-card';
import { LibraryShelfGrid } from '@/components/library/library-shelf-grid';
import { PageAutoRefresh } from '@/components/page-auto-refresh';
import { DownloadedLibrarySection } from '@/components/library/downloaded-library-section';
import { getLocale, t } from '@/lib/i18n';
import { logger } from '@/lib/logger';
import {
  DEFAULT_LIBRARY_PAGE_SIZE,
  getLibrary,
  getContinueReading,
  isLibraryFilter,
} from '@/modules/library/application/get-library';
import { shelfHref, type ShelfQuery } from '@/modules/library/api/shelf-query';

interface Props {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}

export default async function LibraryPage({ searchParams }: Props) {
  const locale = await getLocale();
  const { filter: filterParam, page: pageParam, q, sort } = await searchParams;
  const view: ShelfQuery = {
    filter: typeof filterParam === 'string' && isLibraryFilter(filterParam) ? filterParam : 'all',
    sort: sort === 'title' || sort === 'unread' ? sort : 'recent',
    query: typeof q === 'string' ? q.trim() : '',
  };
  const { filter } = view;
  const requestedPage = Number(pageParam ?? '1');
  const maxPage = Math.floor(Number.MAX_SAFE_INTEGER / DEFAULT_LIBRARY_PAGE_SIZE);
  const page =
    Number.isSafeInteger(requestedPage) && requestedPage > 0 && requestedPage <= maxPage
      ? requestedPage
      : 1;
  const offset = (page - 1) * DEFAULT_LIBRARY_PAGE_SIZE;

  const [library, recent] = await Promise.all([
    getLibrary({
      limit: DEFAULT_LIBRARY_PAGE_SIZE,
      offset,
      ...view,
      locale,
      includeFilterCounts: true,
    }),
    filter === 'all' && !view.query && page === 1
      ? getContinueReading().catch((error: unknown) => {
          logger.error('Failed to load reading positions', {
            error: error instanceof Error ? error.message : 'Unknown error',
          });
          return null;
        })
      : Promise.resolve([]),
  ]);
  const [featured, ...otherRecent] = recent ?? [];
  const counts = library.filterCounts!;
  const visible = library.items;
  const totalPages = Math.max(1, Math.ceil(library.totalCount / DEFAULT_LIBRARY_PAGE_SIZE));

  if (page > totalPages) redirect(shelfHref(view, totalPages));

  const hasActiveLibraryWork =
    counts.pending > 0 || visible.some((item) => item.statusOverview.activeTranslations > 0);

  return (
    <main className="frame-paper paper-grain flex flex-1 flex-col">
      <PageAutoRefresh enabled={hasActiveLibraryWork} intervalMs={15000} />
      <div className="mx-auto w-full max-w-6xl px-4 py-8 sm:px-8 md:py-10">
        <header className="flex flex-wrap items-center justify-between gap-4">
          <div>
            <h1 className="m-0 text-3xl font-semibold tracking-tight text-foreground">
              {t(locale, 'library.heading')}
            </h1>
            <p className="mt-1 text-sm text-muted">{t(locale, 'library.sharedHint')}</p>
          </div>
          <div className="flex flex-wrap gap-2">
            {/* eslint-disable-next-line @next/next/no-html-link-for-pages -- The offline service worker serves document navigations only. */}
            <a href="/offline" className="btn-pill btn-secondary text-sm">
              {t(locale, 'offline.onDevice')}
            </a>
            <Link href="/stats" className="btn-pill btn-secondary text-sm">
              {t(locale, 'library.readingStats')}
            </Link>
            <Link href="/register" className="btn-pill btn-primary text-sm">
              {t(locale, 'home.addNovel')}
            </Link>
          </div>
        </header>

        {featured || recent === null ? (
          <section aria-labelledby="continue-heading" className="mt-8 space-y-3">
            <h2 id="continue-heading" className="text-lg font-semibold">
              {t(locale, 'home.continueReading')}
            </h2>
            {featured ? (
              <FeatureCard
                key={featured.novelId}
                item={featured}
                progress={featured.progressPercent}
              />
            ) : (
              <div className="surface-card flex flex-wrap items-center gap-3 rounded-lg p-4 text-sm">
                {t(locale, 'library.progressError')}
                <a href="/library" className="btn-pill btn-secondary">
                  {t(locale, 'library.retry')}
                </a>
              </div>
            )}
            {otherRecent.length > 0 ? (
              <div
                className={`grid gap-3 ${
                  otherRecent.length <= 2
                    ? 'sm:grid-cols-2'
                    : otherRecent.length === 3
                      ? 'sm:grid-cols-2 lg:grid-cols-3'
                      : 'sm:grid-cols-2 lg:grid-cols-4'
                }`}
              >
                {otherRecent.map((item) => (
                  <SecondaryCard key={item.episodeId} item={item} progress={item.progressPercent} />
                ))}
              </div>
            ) : null}
          </section>
        ) : null}

        <DownloadedLibrarySection />
        <LibraryShelfGrid
          key={view.filter}
          items={visible}
          view={view}
          counts={counts}
          page={page}
          totalPages={totalPages}
        />
      </div>
    </main>
  );
}
