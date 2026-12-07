import Link from 'next/link';

interface Props {
  episodeListHref: string;
  novelTitleJa: string;
  novelTitleKo: string | null;
  currentEpisodeNumber: number;
  totalEpisodes: number | null;
}

export function ReaderProgressBar({
  episodeListHref,
  novelTitleJa,
  novelTitleKo,
  currentEpisodeNumber,
  totalEpisodes,
}: Props) {
  const pct =
    totalEpisodes !== null && totalEpisodes >= currentEpisodeNumber && totalEpisodes > 0
      ? Math.round((currentEpisodeNumber / totalEpisodes) * 100)
      : null;

  return (
    <div className="border-b border-border/60">
      <div className="mx-auto flex max-w-6xl items-center justify-between gap-x-3 px-3 py-1.5 sm:px-6">
        <Link
          href={episodeListHref}
          prefetch={false}
          scroll={false}
          className="flex min-w-0 items-baseline gap-1.5 text-secondary transition-colors hover:text-foreground"
        >
          <span aria-hidden className="shrink-0 text-xs">
            ←
          </span>
          <span className="truncate text-[13px] font-medium tracking-tight text-foreground">
            {novelTitleKo ?? novelTitleJa}
          </span>
          {novelTitleKo ? (
            <span className="hidden truncate font-jp text-[11px] text-muted sm:inline">
              {novelTitleJa}
            </span>
          ) : null}
        </Link>
        <span className="shrink-0 font-mono text-[10.5px] tracking-wider text-muted num-vert">
          #{currentEpisodeNumber}
          {pct !== null ? ` / ${totalEpisodes} · ${pct}%` : null}
        </span>
      </div>
      {pct !== null ? (
        <div className="h-[2px] w-full overflow-hidden bg-border/60">
          <div className="h-full bg-accent/65 transition-[width]" style={{ width: `${pct}%` }} />
        </div>
      ) : null}
    </div>
  );
}
