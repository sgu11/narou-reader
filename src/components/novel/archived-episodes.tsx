import Link from 'next/link';
import { getLocale, t } from '@/lib/i18n';
import {
  ARCHIVE_PAGE_SIZE,
  getArchivedEpisodes,
} from '@/modules/translation/application/translation-archive';

export async function ArchivedEpisodes({
  novelId,
  model,
  page,
}: {
  novelId: string;
  model: string;
  page: number;
}) {
  const [locale, entries] = await Promise.all([
    getLocale(),
    getArchivedEpisodes(novelId, model, page),
  ]);
  const href = (next: number) =>
    `/novels/${novelId}?tab=editions&model=${encodeURIComponent(model)}&editionPage=${next}#archived-episodes`;
  return (
    <section
      id="archived-episodes"
      aria-label={model}
      className="scroll-mt-28 rounded-xl border border-border bg-surface p-4 sm:scroll-mt-16"
    >
      <h2 className="break-all font-semibold">{model}</h2>
      {entries.length ? (
        <ul className="mt-2 divide-y divide-border">
          {entries.slice(0, ARCHIVE_PAGE_SIZE).map((entry) => {
            const read = `/reader/${entry.id}?primary=${entry.edition}&review=editions`;
            const titleKo = locale === 'ko' ? entry.titleKo : null;
            return (
              <li key={entry.id} className="flex flex-wrap items-center justify-between gap-2 py-2">
                <Link
                  href={read}
                  prefetch={false}
                  className="flex min-h-11 min-w-0 items-center gap-2 rounded-md px-1 hover:underline"
                >
                  <span className="shrink-0 text-sm text-secondary">#{entry.number}</span>
                  <span lang={titleKo ? 'ko' : 'ja'} className="[overflow-wrap:anywhere]">
                    {titleKo || entry.title}
                  </span>
                </Link>
                {entry.alternative ? (
                  <Link
                    href={read + '&compare=' + entry.alternative}
                    prefetch={false}
                    title={entry.alternativeModel ?? undefined}
                    className="btn-pill btn-secondary min-h-11 text-sm"
                  >
                    {t(locale, 'episodeWork.compare')}
                  </Link>
                ) : null}
              </li>
            );
          })}
        </ul>
      ) : (
        <p className="my-3 text-sm text-muted">{t(locale, 'episodeList.noFilterResults')}</p>
      )}
      {page > 1 || entries.length > ARCHIVE_PAGE_SIZE ? (
        <div className="mt-2 flex gap-2">
          {page > 1 ? (
            <Link className="btn-pill btn-secondary min-h-11 text-sm" href={href(page - 1)}>
              {t(locale, 'episodeList.previousPage')}
            </Link>
          ) : null}
          {entries.length > ARCHIVE_PAGE_SIZE ? (
            <Link className="btn-pill btn-secondary min-h-11 text-sm" href={href(page + 1)}>
              {t(locale, 'episodeList.nextPage')}
            </Link>
          ) : null}
        </div>
      ) : null}
    </section>
  );
}
