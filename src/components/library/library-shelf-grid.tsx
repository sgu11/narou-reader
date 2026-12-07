'use client';

import { useEffect, useRef, useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { Search, X } from 'lucide-react';
import { LibraryFilters } from './library-filters';
import { ShelfCard } from '@/components/library/shelf-card';
import { useTranslation } from '@/lib/i18n/client';
import { shelfHref, type LibrarySort, type ShelfQuery } from '@/modules/library/api/shelf-query';
import type { LibraryItem } from '@/modules/library/api/schemas';

interface Props {
  items: LibraryItem[];
  view: ShelfQuery;
  counts: Record<ShelfQuery['filter'], number>;
  page: number;
  totalPages: number;
}

export function LibraryShelfGrid({ items, view, counts, page, totalPages }: Props) {
  const { t } = useTranslation();
  const router = useRouter();
  const input = useRef<HTMLInputElement>(null);
  const [query, setQuery] = useState(view.query);
  const [sort, setSort] = useState(view.sort);
  const draft = { filter: view.filter, query, sort };
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);

  function cancelSearch() {
    if (timer.current !== null) clearTimeout(timer.current);
    timer.current = null;
  }

  useEffect(() => {
    const restoreInputs = () => {
      cancelSearch();
      const params = new URLSearchParams(window.location.search);
      setQuery(params.get('q') ?? '');
      const restoredSort = params.get('sort');
      setSort(restoredSort === 'title' || restoredSort === 'unread' ? restoredSort : 'recent');
    };
    const handleLinkClick = (event: MouseEvent) => {
      if (
        timer.current === null ||
        event.button !== 0 ||
        event.ctrlKey ||
        event.metaKey ||
        event.shiftKey ||
        event.altKey
      )
        return;
      const link = event.target instanceof Element ? event.target.closest('a[href]') : null;
      if (link instanceof HTMLAnchorElement && (!link.target || link.target === '_self'))
        cancelSearch();
    };
    document.addEventListener('click', handleLinkClick, true);
    window.addEventListener('popstate', restoreInputs);
    return () => {
      cancelSearch();
      document.removeEventListener('click', handleLinkClick, true);
      window.removeEventListener('popstate', restoreInputs);
    };
  }, []);

  useEffect(() => {
    if (input.current !== document.activeElement) setQuery(view.query);
  }, [view.query]);
  useEffect(() => {
    setSort(view.sort);
  }, [view.sort]);

  function navigate(next: ShelfQuery) {
    cancelSearch();
    router.replace(shelfHref(next), { scroll: false });
  }

  function queueSearch(value: string) {
    cancelSearch();
    timer.current = setTimeout(() => navigate({ ...draft, query: value }), 250);
  }

  function clearSearch() {
    setQuery('');
    navigate({ ...draft, query: '' });
    input.current?.focus();
  }

  return (
    <section aria-labelledby="shelf-heading" className="mt-8">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h2 id="shelf-heading" className="text-lg font-semibold">
            {t('library.shelfHeading')}
          </h2>
          <p className="mt-1 text-sm text-muted">
            {t('library.subscribedSummary', {
              count: counts.all,
              newCount: counts.new,
            })}
          </p>
        </div>
        <LibraryFilters counts={counts} current={view.filter} query={query} sort={sort} />
      </div>

      {counts.all === 0 ? (
        <div className="surface-card mt-10 rounded-xl p-8 text-center text-sm text-muted">
          <p>{t('library.empty')}</p>
          <p className="mt-2">
            <Link
              href="/register"
              className="text-accent transition-colors hover:text-accent-hover"
            >
              {t('library.emptyAction')}
            </Link>{' '}
            {t('library.emptyHint')}
          </p>
        </div>
      ) : (
        <div className="mt-5 space-y-6">
          <form
            action="/library"
            method="get"
            onSubmit={(event) => {
              event.preventDefault();
              navigate(draft);
            }}
            className="flex flex-wrap items-center justify-between gap-2.5"
          >
            {view.filter !== 'all' && <input type="hidden" name="filter" value={view.filter} />}
            <div className="relative min-w-0 flex-1 sm:max-w-xs">
              <Search
                aria-hidden="true"
                className="pointer-events-none absolute left-3 top-1/2 size-3.5 -translate-y-1/2 text-muted"
              />
              <input
                type="search"
                name="q"
                ref={input}
                value={query}
                onChange={(event) => {
                  setQuery(event.currentTarget.value);
                  if (!(event.nativeEvent as InputEvent).isComposing)
                    queueSearch(event.currentTarget.value);
                }}
                onCompositionStart={cancelSearch}
                onCompositionEnd={(event) => queueSearch(event.currentTarget.value)}
                placeholder={t('library.searchPlaceholder')}
                aria-label={t('library.searchPlaceholder')}
                className="min-h-9 w-full rounded-full border border-border bg-surface pl-8 pr-8 text-xs text-foreground placeholder:text-muted transition-colors focus:border-border-strong focus:outline-none"
              />
              {query ? (
                <button
                  type="button"
                  onClick={clearSearch}
                  aria-label={t('library.clearSearch')}
                  className="absolute right-2 top-1/2 inline-flex size-6 -translate-y-1/2 items-center justify-center rounded-full text-muted hover:bg-surface-strong hover:text-foreground"
                >
                  <X aria-hidden="true" className="size-3.5" />
                </button>
              ) : null}
            </div>

            <label className="inline-flex items-center gap-2 text-xs text-muted">
              <span className="sr-only">{t('library.sortLabel')}</span>
              <select
                name="sort"
                aria-label={t('library.sortLabel')}
                value={sort}
                onChange={(event) => {
                  const nextSort = event.currentTarget.value as LibrarySort;
                  setSort(nextSort);
                  navigate({ ...draft, sort: nextSort });
                }}
                className="min-h-9 rounded-full border border-border bg-surface px-3 py-1 text-xs text-foreground transition-colors hover:border-border-strong focus:border-border-strong focus:outline-none"
              >
                <option value="recent">{t('library.sortRecent')}</option>
                <option value="title">{t('library.sortTitle')}</option>
                <option value="unread">{t('library.sortUnread')}</option>
              </select>
            </label>
          </form>

          {items.length === 0 ? (
            <div className="surface-card rounded-xl p-8 text-center text-sm text-muted">
              <p>{t(view.query ? 'library.noSearchMatches' : 'library.noFilterMatches')}</p>
              {view.query ? (
                <button
                  type="button"
                  onClick={clearSearch}
                  className="btn-pill btn-secondary mt-3 text-xs"
                >
                  {t('library.clearSearch')}
                </button>
              ) : null}
            </div>
          ) : (
            <div className="grid gap-5 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4">
              {items.map((item) => (
                <ShelfCard key={item.novelId} item={item} />
              ))}
            </div>
          )}
        </div>
      )}
      {totalPages > 1 ? (
        <nav
          aria-label={t('library.pagination')}
          className="mt-8 flex items-center justify-center gap-4 text-sm"
        >
          {page > 1 ? (
            <Link
              href={shelfHref(draft, page - 1)}
              className="rounded-md border border-border px-3 py-1.5 text-secondary transition-colors hover:bg-surface-strong"
            >
              {t('library.previousPage')}
            </Link>
          ) : (
            <span className="rounded-md border border-border px-3 py-1.5 text-muted opacity-50">
              {t('library.previousPage')}
            </span>
          )}
          <span className="font-mono text-xs text-muted">
            {t('library.pageSummary', { page, total: totalPages })}
          </span>
          {page < totalPages ? (
            <Link
              href={shelfHref(draft, page + 1)}
              className="rounded-md border border-border px-3 py-1.5 text-secondary transition-colors hover:bg-surface-strong"
            >
              {t('library.nextPage')}
            </Link>
          ) : (
            <span className="rounded-md border border-border px-3 py-1.5 text-muted opacity-50">
              {t('library.nextPage')}
            </span>
          )}
        </nav>
      ) : null}
    </section>
  );
}
