import { NovelCover } from '@/components/novel-cover';
import { SubscribeButton } from '@/components/subscribe-button';
import { NovelSynopsis } from '@/components/novel/novel-synopsis';
import { getLocale, t } from '@/lib/i18n';

interface NovelHeroProps {
  novelId: string;
  novel: {
    titleJa: string;
    titleKo: string | null;
    sourceId: string;
    authorName: string | null;
    summaryJa: string | null;
    summaryKo: string | null;
    coverImageUrl: string | null;
    isCompleted: boolean | null;
    sourceUrl: string;
  };
  subscribed: boolean;
}

export async function NovelHero({ novelId, novel, subscribed }: NovelHeroProps) {
  const locale = await getLocale();
  const krTitle = locale === 'ko' && novel.titleKo ? novel.titleKo : novel.titleJa;

  return (
    <section className="grid grid-cols-[5rem_minmax(0,1fr)] items-start gap-x-3 gap-y-2 sm:grid-cols-[5rem_minmax(0,1fr)_auto]">
      <NovelCover
        jp={novel.titleJa}
        kr={novel.titleKo}
        coverImageUrl={novel.coverImageUrl}
        width={80}
        height={112}
      />
      <div className="min-w-0 self-center">
        <div className="flex flex-wrap items-center gap-2 font-mono text-xs tracking-wider text-muted">
          <span>{novel.sourceId}</span>
          {novel.isCompleted != null ? (
            <span>
              · {novel.isCompleted ? t(locale, 'novel.completed') : t(locale, 'novel.ongoing')}
            </span>
          ) : null}
        </div>
        <h1 className="my-1 font-serif text-2xl font-normal leading-tight tracking-tight text-foreground [overflow-wrap:anywhere] sm:text-3xl">
          {krTitle}
        </h1>
        {locale === 'ko' && novel.titleKo ? (
          <div lang="ja" className="font-jp text-sm text-secondary">
            {novel.titleJa}
          </div>
        ) : null}
        {novel.authorName ? (
          <div className="font-jp text-sm text-muted">
            {t(locale, 'novel.by')} {novel.authorName}
          </div>
        ) : null}
      </div>
      <div className="col-span-full flex flex-wrap items-center gap-x-3 gap-y-1 sm:col-span-1 sm:flex-col sm:items-end sm:self-center">
        <SubscribeButton novelId={novelId} initialSubscribed={subscribed} />
        <a
          href={novel.sourceUrl}
          target="_blank"
          rel="noreferrer"
          className="py-1 text-xs text-secondary hover:text-foreground hover:underline"
        >
          {t(locale, 'novel.viewOnSyosetu')} →
        </a>
      </div>
      <NovelSynopsis
        novelId={novelId}
        titleKo={novel.titleKo}
        summaryKo={novel.summaryKo}
        summaryJa={novel.summaryJa}
      />
    </section>
  );
}
