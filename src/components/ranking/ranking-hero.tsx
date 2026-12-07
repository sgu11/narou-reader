'use client';

import { NovelCover } from '@/components/novel-cover';
import { RankDelta } from '@/components/ranking/rank-delta';
import { R18Pill, SourcePill } from '@/components/source-pill';
import { useTranslation, type TranslationKey } from '@/lib/i18n/client';
import type { SourceSite } from '@/modules/source/domain/source-adapter';
import { RankingLibraryAction } from './ranking-library-action';

interface RankingHeroItem {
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
  item: RankingHeroItem;
  titleKo?: string;
  translating: boolean;
  onRegister: () => void;
  registering: boolean;
  subscribed?: boolean;
}

export function RankingHero({
  item,
  titleKo,
  translating,
  onRegister,
  registering,
  subscribed,
}: Props) {
  const { t } = useTranslation();
  const krTitle = titleKo ?? item.title;

  return (
    <article className="surface-card grid items-center gap-5 rounded-xl p-5 sm:gap-6 sm:p-6 md:grid-cols-[104px_1fr_auto]">
      <NovelCover
        jp={item.title}
        kr={titleKo ?? null}
        width={104}
        height={148}
        ncode={item.sourceId}
      />
      <div className="flex min-w-0 flex-col gap-2.5">
        <div className="flex flex-wrap items-center gap-2.5 text-muted">
          <span className="text-2xl font-semibold leading-none tracking-tight text-foreground num-vert">
            #{item.rank}
          </span>
          {item.rankDelta !== undefined ? <RankDelta delta={item.rankDelta} /> : null}
          <SourcePill site={item.site} />
          {item.site === 'nocturne' ? <R18Pill /> : null}
          <span className="font-mono text-[10.5px] text-muted">{item.sourceId}</span>
        </div>

        <h2 className="m-0 flex flex-col gap-1">
          <span className="text-xl font-semibold leading-snug tracking-tight text-foreground">
            <span className="ranking-title" aria-busy={translating || undefined}>
              {krTitle}
            </span>
          </span>
          {titleKo ? (
            <span className="font-jp text-[13px] leading-snug text-muted">{item.title}</span>
          ) : null}
        </h2>

        <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-secondary">
          <span>{item.authorName}</span>
          {item.totalEpisodes != null ? (
            <span className="font-mono text-[11px] text-muted num-vert">
              <strong className="mr-1 font-sans text-xs font-semibold text-foreground">
                {item.totalEpisodes}
              </strong>
              {t('ranking.eps')}
            </span>
          ) : null}
          {item.isCompleted != null ? (
            <span className="font-mono text-[11px] text-muted">
              {item.isCompleted ? t('ranking.completed') : t('ranking.ongoing')}
            </span>
          ) : null}
        </div>
      </div>
      <div className="flex flex-wrap items-center gap-2 md:flex-col md:items-end md:self-center">
        <RankingLibraryAction
          novelId={item.novelId}
          onRegister={onRegister}
          registering={registering}
          subscribed={subscribed}
        />
        <a
          href={item.sourceUrl}
          target="_blank"
          rel="noopener noreferrer"
          className="btn-pill btn-secondary text-xs"
        >
          {t('novel.viewOnSource', { source: t(`source.${item.site}` as TranslationKey) })} →
        </a>
      </div>
    </article>
  );
}
