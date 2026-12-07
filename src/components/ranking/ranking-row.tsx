'use client';

import Link from 'next/link';
import { ExternalLink } from 'lucide-react';
import { RankDelta } from '@/components/ranking/rank-delta';
import { R18Pill, SourcePill } from '@/components/source-pill';
import { useTranslation, type TranslationKey } from '@/lib/i18n/client';
import type { SourceSite } from '@/modules/source/domain/source-adapter';
import { RankingLibraryAction } from './ranking-library-action';

interface RankingRowItem {
  rank: number;
  site: SourceSite;
  sourceId: string;
  title: string;
  authorName: string;
  totalEpisodes: number | null;
  isCompleted: boolean | null;
  sourceUrl: string;
  novelId: string | null;
  rankDelta?: number | null;
}

interface Props {
  item: RankingRowItem;
  titleKo?: string;
  translating: boolean;
  onRegister: () => void;
  registering: boolean;
  showSourcePill?: boolean;
  subscribed?: boolean;
}

export function RankingRow({
  item,
  titleKo,
  translating,
  onRegister,
  registering,
  showSourcePill = true,
  subscribed,
}: Props) {
  const { t } = useTranslation();
  const krTitle = titleKo ?? item.title;
  const isTopThree = item.rank <= 3;
  const sourceName = t(`source.${item.site}` as TranslationKey);

  return (
    <div
      id={`ranking-${item.site}-${item.rank}`}
      tabIndex={-1}
      className="grid scroll-mt-28 grid-cols-[2.25rem_minmax(0,1fr)_auto] items-center gap-x-3 gap-y-2 border-b border-border py-3.5 sm:grid-cols-[2.75rem_minmax(0,1fr)_auto_auto] sm:gap-x-4"
    >
      <div className="flex flex-col items-end justify-center">
        <span
          className={`num-vert text-[17px] leading-none ${
            isTopThree ? 'font-semibold text-foreground' : 'font-medium text-secondary'
          }`}
        >
          {String(item.rank).padStart(2, '0')}
        </span>
        {item.rankDelta !== undefined ? (
          <span className="mt-1 block">
            <RankDelta delta={item.rankDelta} />
          </span>
        ) : null}
      </div>

      <div className="min-w-0">
        {showSourcePill || item.site === 'nocturne' ? (
          <div className="mb-1 flex flex-wrap items-center gap-1.5">
            {showSourcePill ? <SourcePill site={item.site} /> : null}
            {item.site === 'nocturne' ? <R18Pill /> : null}
          </div>
        ) : null}
        <div className="flex min-w-0 flex-col gap-0.5">
          {item.novelId ? (
            <Link
              href={`/novels/${item.novelId}`}
              className="line-clamp-2 text-[14px] font-medium leading-snug tracking-tight text-foreground transition-colors hover:text-accent hover:underline sm:truncate"
            >
              <span className="ranking-title" aria-busy={translating || undefined}>
                {krTitle}
              </span>
            </Link>
          ) : (
            <a
              href={item.sourceUrl}
              target="_blank"
              rel="noopener noreferrer"
              className="group/title inline-flex min-w-0 items-baseline gap-1.5 text-[14px] font-medium leading-snug tracking-tight text-foreground transition-colors hover:text-accent hover:underline"
            >
              <span className="line-clamp-2 sm:truncate">
                <span className="ranking-title" aria-busy={translating || undefined}>
                  {krTitle}
                </span>
              </span>
              <ExternalLink
                aria-hidden="true"
                className="size-3 shrink-0 text-muted/70 transition-colors group-hover/title:text-accent"
              />
              <span className="sr-only">{t('ranking.openSource', { source: sourceName })}</span>
            </a>
          )}
          {titleKo ? (
            <span className="truncate font-jp text-[11px] leading-tight text-muted">
              {item.title}
            </span>
          ) : null}
        </div>
        <div className="mt-1 flex flex-wrap items-center gap-x-1.5 text-[11px] text-muted">
          {item.isCompleted != null ? (
            <span
              className={`status-dot !mr-0 ${item.isCompleted ? 'completed' : 'serial'}`}
              aria-hidden
            />
          ) : null}
          <span className="truncate">{item.authorName}</span>
          {item.isCompleted != null ? (
            <>
              <span className="text-border-strong">·</span>
              <span>{item.isCompleted ? t('ranking.completed') : t('ranking.ongoing')}</span>
            </>
          ) : null}
          <span className="font-mono text-[10.5px] text-secondary sm:hidden num-vert">
            · {item.totalEpisodes ?? '—'} {t('ranking.eps')}
          </span>
        </div>
      </div>

      <span className="hidden font-mono text-xs text-secondary sm:inline num-vert">
        <strong className="font-sans text-xs font-semibold text-foreground">
          {item.totalEpisodes ?? '—'}
        </strong>{' '}
        {t('ranking.eps')}
      </span>

      <div className="flex shrink-0 flex-col items-end gap-1.5 sm:flex-row sm:items-center">
        <RankingLibraryAction
          novelId={item.novelId}
          onRegister={onRegister}
          registering={registering}
          subscribed={subscribed}
        />
      </div>
    </div>
  );
}
