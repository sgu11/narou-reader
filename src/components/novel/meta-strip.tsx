import Link from 'next/link';
import { getLocale, t } from '@/lib/i18n';

interface Props {
  novelId?: string;
  totalEpisodes: number | null;
  fetchedEpisodes: number;
  translatedEpisodes: number;
  activeTranslations: number;
  orphanedEpisodes?: number;
}

export async function MetaStrip({
  novelId,
  totalEpisodes,
  fetchedEpisodes,
  translatedEpisodes,
  activeTranslations,
  orphanedEpisodes = 0,
}: Props) {
  const locale = await getLocale();
  const baseCount = fetchedEpisodes > 0 ? fetchedEpisodes : (totalEpisodes ?? 0);
  const coveragePct =
    baseCount > 0 ? Math.min(100, Math.round((translatedEpisodes / baseCount) * 100)) : 0;
  const remainingCount = Math.max(0, baseCount - translatedEpisodes);

  const cells = [
    {
      label: t(locale, 'novel.metaEpisodes'),
      value: totalEpisodes != null ? String(totalEpisodes) : t(locale, 'novel.metaUnknown'),
      sub:
        orphanedEpisodes > 0
          ? `${fetchedEpisodes} ${t(locale, 'status.fetched').toLowerCase()} · ${t(locale, 'novel.metaOrphaned', { count: orphanedEpisodes })}`
          : `${fetchedEpisodes} ${t(locale, 'status.fetched').toLowerCase()}`,
    },
    {
      label: t(locale, 'novel.metaTranslated'),
      value: String(translatedEpisodes),
      sub:
        activeTranslations > 0
          ? t(locale, 'novel.metaActiveTranslations', { count: activeTranslations })
          : remainingCount > 0
            ? t(locale, 'novel.metaRemaining', { count: remainingCount })
            : t(locale, 'novel.metaAllTranslated'),
    },
    {
      label: t(locale, 'novel.metaCoverage'),
      value: baseCount > 0 ? `${coveragePct}%` : t(locale, 'novel.metaUnknown'),
      sub: null,
      linkHref: novelId ? `/novels/${novelId}/quality` : undefined,
      linkLabel: novelId ? t(locale, 'novel.qualityLink') : undefined,
    },
  ];

  return (
    <dl className="grid grid-cols-3 divide-x divide-border border-y border-border">
      {cells.map((c) => (
        <div key={c.label} className="min-w-0 px-2.5 py-3 sm:px-5 sm:py-4">
          <dt className="text-xs font-medium text-secondary">{c.label}</dt>
          <dd>
            <div className="font-serif text-2xl font-normal tabular-nums text-foreground sm:text-[28px]">
              {c.value}
            </div>
            {c.sub ? <div className="text-[11px] leading-snug text-muted">{c.sub}</div> : null}
            {c.linkHref && c.linkLabel ? (
              <Link
                href={c.linkHref}
                className="inline-flex min-h-8 items-center text-[11px] leading-snug text-accent underline-offset-2 transition-colors hover:text-accent-hover hover:underline"
              >
                {c.linkLabel} →
              </Link>
            ) : null}
          </dd>
        </div>
      ))}
    </dl>
  );
}
