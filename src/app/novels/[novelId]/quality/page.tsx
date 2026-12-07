import Link from 'next/link';
import { notFound } from 'next/navigation';
import { PageHeader } from '@/components/page-header';
import { QualityWarningTypes } from '@/components/quality/quality-warning-types';
import { QualityBadge } from '@/components/quality/quality-badge';
import { getLocale, t, type Locale, type TranslationKey } from '@/lib/i18n';
import { parseOffsetParam } from '@/lib/query-params';
import { isValidUuid } from '@/lib/validation';
import { getNovelById } from '@/modules/catalog/application/get-novel';
import {
  getWarningSummary,
  listWarnings,
} from '@/modules/translation/application/quality-warnings-aggregation';

interface Props {
  params: Promise<{ novelId: string }>;
  searchParams: Promise<{ code?: string; severity?: string; offset?: string }>;
}

const PAGE_SIZE = 50;
const CODE_LABEL_KEYS: Record<string, TranslationKey> = {
  EMPTY_OUTPUT: 'quality.code.EMPTY_OUTPUT',
  SUSPICIOUSLY_SHORT: 'quality.code.SUSPICIOUSLY_SHORT',
  SUSPICIOUSLY_LONG: 'quality.code.SUSPICIOUSLY_LONG',
  UNTRANSLATED_SEGMENTS: 'quality.code.UNTRANSLATED_SEGMENTS',
  PARAGRAPH_COUNT_MISMATCH: 'quality.code.PARAGRAPH_COUNT_MISMATCH',
  POSSIBLE_TRUNCATION: 'quality.code.POSSIBLE_TRUNCATION',
  GLOSSARY_MISMATCH: 'quality.code.GLOSSARY_MISMATCH',
  CHUNK_DUPLICATE_LINES: 'quality.code.CHUNK_DUPLICATE_LINES',
  LINE_OMISSION: 'quality.code.LINE_OMISSION',
  POSSIBLE_LINE_OMISSION: 'quality.code.POSSIBLE_LINE_OMISSION',
  JAPANESE_PUNCTUATION_LEAK: 'quality.code.JAPANESE_PUNCTUATION_LEAK',
  SEVERE_LINE_OMISSION: 'quality.code.SEVERE_LINE_OMISSION',
  STRUCTURAL_MISMATCH: 'quality.code.STRUCTURAL_MISMATCH',
  BLANK_LINE_STRUCTURE_MISMATCH: 'quality.code.BLANK_LINE_STRUCTURE_MISMATCH',
  API_TRUNCATION: 'quality.code.API_TRUNCATION',
};

function warningCodeLabel(locale: Locale, code: string): string {
  const key = CODE_LABEL_KEYS[code];
  return key ? t(locale, key) : code;
}

function isSeverity(s: string | undefined): s is 'info' | 'warning' | 'error' {
  return s === 'info' || s === 'warning' || s === 'error';
}

export default async function NovelQualityPage({ params, searchParams }: Props) {
  const [{ novelId }, query, locale] = await Promise.all([params, searchParams, getLocale()]);
  if (!isValidUuid(novelId)) notFound();
  const code = typeof query.code === 'string' ? query.code : undefined;
  const severity = isSeverity(query.severity) ? query.severity : undefined;
  const offset = parseOffsetParam(typeof query.offset === 'string' ? query.offset : null);
  const qualityPath = `/novels/${novelId}/quality`;
  const pageHref = (nextOffset: number, nextSeverity = severity ?? null) => {
    const params = new URLSearchParams();
    if (code) params.set('code', code);
    if (nextSeverity) params.set('severity', nextSeverity);
    if (nextOffset > 0) params.set('offset', String(nextOffset));
    return params.size ? `${qualityPath}?${params}` : qualityPath;
  };

  const novel = await getNovelById(novelId);
  if (!novel) notFound();

  const [summary, list] = await Promise.all([
    getWarningSummary({ novelId }),
    listWarnings({
      novelId,
      code,
      severity,
      limit: PAGE_SIZE,
      offset,
    }),
  ]);

  const rows = summary.byCode.map((row) => ({
    ...row,
    label: warningCodeLabel(locale, row.code),
  }));
  if (!rows.some((row) => row.code === 'UNTRANSLATED_SEGMENTS')) {
    rows.push({
      code: 'UNTRANSLATED_SEGMENTS',
      severity: 'warning',
      count: 0,
      lastSeenAt: null,
      label: t(locale, 'quality.code.UNTRANSLATED_SEGMENTS'),
    });
  }

  const novelTitle = locale === 'ko' && novel.titleKo ? novel.titleKo : novel.titleJa;

  return (
    <main className="frame-paper paper-grain flex flex-1 flex-col">
      <div className="mx-auto flex w-full max-w-4xl flex-col gap-6 px-4 py-6 sm:px-8 md:py-10">
        <PageHeader
          backLink={
            <Link
              href={`/novels/${novelId}?filter=quality#episodes`}
              className="text-sm text-secondary transition-colors hover:text-foreground"
            >
              ← {novelTitle}
            </Link>
          }
          title={t(locale, 'quality.title')}
          subtitle={
            summary.total > 0 ? t(locale, 'quality.summary', { count: summary.total }) : undefined
          }
        />

        <QualityWarningTypes key={novelId} novelId={novelId} rows={rows} selectedCode={code} />

        {summary.total === 0 ? (
          <p className="surface-card rounded-xl p-5 text-sm text-secondary">
            {t(locale, 'quality.noWarnings')}
          </p>
        ) : (
          <>
            <section className="surface-card space-y-3 rounded-xl p-4 sm:p-5">
              <p className="text-xs text-muted">{t(locale, 'quality.bySeverityNote')}</p>
              <div className="grid grid-cols-3 gap-3 sm:gap-4">
                <Link
                  href={pageHref(0, severity === 'error' ? null : 'error')}
                  aria-current={severity === 'error' ? 'page' : undefined}
                  className="rounded-lg border border-error/25 bg-error/10 p-3 text-center text-error transition-colors hover:border-current aria-[current=page]:border-current"
                >
                  <div className="text-2xl font-semibold num-vert">{summary.bySeverity.error}</div>
                  <div className="mt-0.5 text-xs font-medium">{t(locale, 'quality.errors')}</div>
                </Link>
                <Link
                  href={pageHref(0, severity === 'warning' ? null : 'warning')}
                  aria-current={severity === 'warning' ? 'page' : undefined}
                  className="rounded-lg border border-warning/25 bg-warning/10 p-3 text-center text-warning transition-colors hover:border-current aria-[current=page]:border-current"
                >
                  <div className="text-2xl font-semibold num-vert">
                    {summary.bySeverity.warning}
                  </div>
                  <div className="mt-0.5 text-xs font-medium">{t(locale, 'quality.warnings')}</div>
                </Link>
                <Link
                  href={pageHref(0, severity === 'info' ? null : 'info')}
                  aria-current={severity === 'info' ? 'page' : undefined}
                  className="rounded-lg border border-border-strong bg-surface-strong/70 p-3 text-center text-secondary transition-colors hover:border-foreground aria-[current=page]:border-foreground"
                >
                  <div className="text-2xl font-semibold text-foreground num-vert">
                    {summary.bySeverity.info}
                  </div>
                  <div className="mt-0.5 text-xs font-medium">{t(locale, 'quality.info')}</div>
                </Link>
              </div>
            </section>

            {(code || severity) && (
              <div>
                <Link
                  href={`/novels/${novelId}/quality`}
                  className="btn-pill btn-secondary text-xs"
                >
                  {t(locale, 'quality.clearFilter')}
                </Link>
              </div>
            )}

            <section className="surface-card space-y-3 rounded-xl p-5">
              <header className="flex flex-wrap items-baseline justify-between gap-2">
                <div>
                  <h2 className="text-sm font-semibold text-foreground">
                    {t(locale, 'quality.episodesHeading')}
                  </h2>
                  <p className="text-xs text-muted">{t(locale, 'quality.episodesNote')}</p>
                </div>
                <span className="font-mono text-xs text-muted num-vert">
                  {t(locale, 'quality.episodesUnit', { count: list.items.length })}
                  {list.nextOffset !== null ? '+' : ''}
                </span>
              </header>
              <ul className="divide-y divide-border/70">
                {list.items.map((item) => {
                  const displayTitle =
                    (locale === 'ko' && item.episodeTitleKo) || item.episodeTitleJa;
                  return (
                    <li
                      key={item.translationId}
                      className="flex items-center justify-between gap-3 py-2.5"
                    >
                      <Link
                        href={`/reader/${item.episodeId}?review=quality&primary=${item.translationId}`}
                        className="flex min-w-0 items-center gap-3 text-foreground transition-colors hover:text-accent"
                      >
                        <span className="shrink-0 font-mono text-xs text-muted num-vert">
                          #{item.episodeNumber}
                        </span>
                        <span className="truncate text-sm">{displayTitle}</span>
                      </Link>
                      <div className="flex shrink-0 items-center gap-2">
                        <span
                          className="hidden font-mono text-xs text-muted sm:inline"
                          title={item.modelName}
                        >
                          {item.modelName.split('/').pop()}
                        </span>
                        <QualityBadge warnings={item.warnings} locale={locale} />
                      </div>
                    </li>
                  );
                })}
                {list.items.length === 0 && (
                  <li className="py-4 text-sm text-muted">{t(locale, 'quality.empty')}</li>
                )}
              </ul>
            </section>
            {(offset > 0 || list.nextOffset !== null) && (
              <div className="flex justify-between gap-3">
                {offset > 0 && (
                  <Link
                    href={pageHref(Math.max(0, offset - PAGE_SIZE))}
                    className="btn-pill btn-secondary min-h-11"
                  >
                    {t(locale, 'episodeList.previousPage')}
                  </Link>
                )}
                {list.nextOffset !== null && (
                  <Link
                    href={pageHref(list.nextOffset)}
                    className="btn-pill btn-secondary ml-auto min-h-11"
                  >
                    {t(locale, 'episodeList.nextPage')}
                  </Link>
                )}
              </div>
            )}
          </>
        )}
      </div>
    </main>
  );
}
