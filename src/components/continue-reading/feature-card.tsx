import Link from 'next/link';
import { MiniProgress } from '@/components/mini-progress';
import { NovelCover } from '@/components/novel-cover';
import { RemoveContinueReadingButton } from './remove-continue-reading-button';
import { getLocale, t } from '@/lib/i18n';

interface ContinueItem {
  novelId: string;
  episodeId: string;
  episodeNumber: number;
  titleJa: string;
  titleKo: string | null;
  coverImageUrl: string | null;
  episodeTitle: string | null;
  episodeTitleKo: string | null;
  lastReadAt: string;
}

interface Props {
  item: ContinueItem;
  progress?: number;
}

function formatEpisodeLine(episodeNumber: number, epTitle: string | null): string {
  const trimmed = epTitle?.trim();
  if (!trimmed) return `#${episodeNumber}`;
  const normalized = trimmed.normalize('NFKC');
  if (
    normalized === String(episodeNumber) ||
    normalized === `#${episodeNumber}` ||
    normalized === `제${episodeNumber}화` ||
    normalized === `제 ${episodeNumber}화`
  ) {
    return `#${episodeNumber}`;
  }
  return `#${episodeNumber} · ${trimmed}`;
}

export async function FeatureCard({ item, progress = 0 }: Props) {
  const locale = await getLocale();
  const krTitle = locale === 'ko' && item.titleKo ? item.titleKo : item.titleJa;
  const epTitle = locale === 'ko' && item.episodeTitleKo ? item.episodeTitleKo : item.episodeTitle;
  const novelHref = `/novels/${item.novelId}`;
  const episodeLine = formatEpisodeLine(item.episodeNumber, epTitle);

  return (
    <article className="surface-card relative overflow-hidden rounded-xl">
      <div className="flex flex-col gap-4 p-4 pr-12 sm:flex-row sm:items-center sm:gap-5 sm:p-5 sm:pr-12">
        <div className="flex min-w-0 flex-1 items-start gap-4">
          <Link
            href={novelHref}
            aria-label={krTitle}
            className="shrink-0 self-start rounded-sm transition-opacity hover:opacity-85"
          >
            <NovelCover
              jp={item.titleJa}
              kr={item.titleKo}
              coverImageUrl={item.coverImageUrl}
              width={88}
              height={126}
            />
          </Link>
          <div className="flex min-w-0 flex-1 flex-col">
            <div className="font-mono text-[10.5px] tracking-wider text-accent">
              {t(locale, 'home.nowReading')}
            </div>
            <h3 className="mt-1 mb-0.5 line-clamp-2 text-xl font-semibold leading-snug tracking-tight text-foreground sm:text-[22px]">
              <Link
                href={novelHref}
                className="transition-colors hover:text-accent hover:underline"
              >
                {krTitle}
              </Link>
            </h3>
            {locale === 'ko' && item.titleKo ? (
              <div className="line-clamp-1 font-jp text-xs text-muted">{item.titleJa}</div>
            ) : null}
            <div className="mt-3 max-w-md space-y-1.5">
              <div className="flex items-center justify-between gap-2 text-xs text-secondary">
                <span className="truncate">{episodeLine}</span>
                <span className="shrink-0 font-mono text-[11px] num-vert">{progress}%</span>
              </div>
              <MiniProgress value={progress} />
            </div>
          </div>
        </div>

        <div className="flex items-center justify-between gap-3 border-t border-border/70 pt-3 sm:shrink-0 sm:flex-col sm:items-end sm:justify-center sm:border-t-0 sm:border-l sm:pl-5 sm:pt-0">
          <Link href={`/reader/${item.episodeId}`} className="btn-pill btn-primary text-xs">
            {t(locale, 'home.continueAction')}
          </Link>
          <span className="font-mono text-[11px] text-muted num-vert">
            {new Date(item.lastReadAt).toLocaleDateString(locale === 'ko' ? 'ko-KR' : 'en-US')}
          </span>
        </div>
      </div>
      <RemoveContinueReadingButton novelId={item.novelId} title={krTitle} />
    </article>
  );
}
