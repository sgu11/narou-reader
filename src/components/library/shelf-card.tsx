'use client';

import Link from 'next/link';
import { ArrowRight } from 'lucide-react';
import { MiniProgress } from '@/components/mini-progress';
import { NovelCover } from '@/components/novel-cover';
import { ShelfOfflineIndicator } from '@/components/library/shelf-offline-indicator';
import { useTranslation } from '@/lib/i18n/client';
import type { LibraryItem } from '@/modules/library/api/schemas';

interface Props {
  item: LibraryItem;
}

export function ShelfCard({ item }: Props) {
  const { t, locale } = useTranslation();
  const title = locale === 'ko' && item.titleKo ? item.titleKo : item.titleJa;
  const total = item.totalEpisodes ?? item.statusOverview.fetchedEpisodes;
  const read = item.currentEpisodeNumber ?? 0;
  const pct = total && total > 0 ? Math.round((read / total) * 100) : 0;
  const translated = item.statusOverview.translatedEpisodes;
  const activeTranslations = item.statusOverview.activeTranslations;
  const translationBase =
    item.statusOverview.fetchedEpisodes > 0 ? item.statusOverview.fetchedEpisodes : (total ?? 0);
  const updatedDate = new Date(item.lastReadAt ?? item.subscribedAt).toLocaleDateString(
    locale === 'ko' ? 'ko-KR' : 'en-US',
    { timeZone: 'UTC' }
  );

  return (
    <article className="surface-card group relative flex h-full flex-col gap-3 rounded-xl p-4 transition-colors hover:border-border-strong hover:bg-surface-strong/70">
      {item.hasNewEpisodes ? (
        <span className="absolute -top-2 right-3.5 z-10 rounded-full bg-accent px-2 py-[3px] font-mono text-[9.5px] font-semibold tracking-wider text-accent-contrast shadow-card">
          {t('library.newBadge')}
        </span>
      ) : null}

      <div className="flex flex-1 items-start gap-3">
        <NovelCover
          jp={item.titleJa}
          kr={item.titleKo}
          coverImageUrl={item.coverImageUrl}
          width={76}
          height={108}
        />
        <div className="flex min-w-0 flex-1 flex-col">
          <h3 className="line-clamp-2 text-[14px] font-semibold leading-snug tracking-tight text-foreground">
            <Link
              href={`/novels/${item.novelId}`}
              className="after:absolute after:inset-0 after:rounded-xl focus-visible:outline-none focus-visible:after:outline-2 focus-visible:after:outline-offset-2 focus-visible:after:outline-accent"
            >
              {title}
              <span className="sr-only"> — {t('library.openNovel')}</span>
            </Link>
          </h3>
          {locale === 'ko' && item.titleKo ? (
            <div className="mt-0.5 line-clamp-1 font-jp text-[11px] leading-snug text-muted">
              {item.titleJa}
            </div>
          ) : null}
          {item.authorName ? (
            <div className="mt-1.5 truncate text-[11px] text-secondary">{item.authorName}</div>
          ) : null}
        </div>
      </div>

      <div className="space-y-1.5">
        <div className="flex items-center justify-between gap-2 font-mono text-[11px] text-secondary num-vert">
          <span>
            {read}/{total ?? '—'} {t('library.eps')}
          </span>
          <span>{pct}%</span>
        </div>
        <MiniProgress value={read} max={total && total > 0 ? total : 1} />
        {translationBase > 0 || activeTranslations > 0 ? (
          <div className="flex flex-wrap items-center justify-between gap-1.5 pt-0.5 text-[11px]">
            {translationBase > 0 ? (
              <span className="font-mono text-muted num-vert">
                {t('library.translatedShort', {
                  translated,
                  total: translationBase,
                })}
              </span>
            ) : (
              <span />
            )}
            {activeTranslations > 0 ? (
              <span className="inline-flex items-center gap-1 rounded-full border border-accent/35 bg-accent/10 px-2 py-0.5 text-[10.5px] font-medium text-accent">
                <span
                  aria-hidden="true"
                  className="size-1.5 animate-pulse rounded-full bg-accent"
                />
                {t('library.translatingCount', { count: activeTranslations })}
              </span>
            ) : null}
          </div>
        ) : null}
      </div>

      <ShelfOfflineIndicator novelId={item.novelId} />

      <div className="flex items-center justify-between gap-2 border-t border-border/70 pt-2.5 text-xs text-muted">
        <span className="truncate font-mono text-[11px] num-vert">{updatedDate}</span>
        <ArrowRight
          aria-hidden="true"
          className="size-3.5 shrink-0 text-muted transition-transform duration-150 group-hover:translate-x-0.5 group-hover:text-foreground"
        />
      </div>
    </article>
  );
}
