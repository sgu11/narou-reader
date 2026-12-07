'use client';

import { Fragment, useMemo, useState } from 'react';
import Link from 'next/link';
import { t, type Locale } from '@/lib/i18n/dictionaries';
import { normalizeNewlines } from '@/modules/translation/domain/line-structure';
import type { ReaderPayload, ReaderTranslationResult } from '@/modules/reader/api/schemas';
import { EditionDetails } from './edition-details';

interface Props {
  exitCompareHref: string;
  locale: Locale;
  sourceParagraphs: string[];
  primary: Pick<
    ReaderTranslationResult,
    'modelName' | 'translatedText' | 'origin' | 'completedAt' | 'isCanonical' | 'hasWarnings'
  >;
  compare: NonNullable<ReaderPayload['compareTranslation']>;
}

function shortModel(name: string | null): string {
  if (!name) return '—';
  return name.split('/').pop() ?? name;
}

export function splitNonBlank(text: string | null): string[] {
  if (!text) return [];
  return normalizeNewlines(text)
    .split('\n')
    .map((l) => l.trim())
    .filter((l) => l.length > 0);
}

export type CompareRow =
  | { kind: 'blank'; src: string }
  | { kind: 'content'; src: string; primary: string; compare: string };

export function buildRows(
  sourceParagraphs: string[],
  primary: string[],
  compare: string[]
): { rows: CompareRow[]; mismatch: boolean } {
  const rows: CompareRow[] = [];
  let pi = 0;
  let ci = 0;
  for (const src of sourceParagraphs) {
    if (src.trim() === '') {
      rows.push({ kind: 'blank', src });
      continue;
    }
    rows.push({
      kind: 'content',
      src,
      primary: primary[pi] ?? '',
      compare: compare[ci] ?? '',
    });
    pi += 1;
    ci += 1;
  }
  while (pi < primary.length || ci < compare.length) {
    rows.push({
      kind: 'content',
      src: '',
      primary: primary[pi] ?? '',
      compare: compare[ci] ?? '',
    });
    pi += 1;
    ci += 1;
  }
  const srcNonBlank = sourceParagraphs.filter((s) => s.trim() !== '').length;
  const mismatch = primary.length !== srcNonBlank || compare.length !== srcNonBlank;
  return { rows, mismatch };
}

export function ComparePane({
  exitCompareHref,
  locale,
  sourceParagraphs,
  primary,
  compare,
}: Props) {
  const [showSource, setShowSource] = useState(false);
  const { rows, mismatch, primaryCount, compareCount } = useMemo(() => {
    const primaryLines = splitNonBlank(primary.translatedText);
    const compareLines = splitNonBlank(compare.translatedText);
    return {
      ...buildRows(sourceParagraphs, primaryLines, compareLines),
      primaryCount: primaryLines.length,
      compareCount: compareLines.length,
    };
  }, [sourceParagraphs, primary.translatedText, compare.translatedText]);
  const srcNonBlank = sourceParagraphs.filter((s) => s.trim() !== '').length;

  return (
    <div className="space-y-4">
      <header className="flex flex-wrap items-center justify-between gap-3">
        <div className="text-xs text-muted">
          {t(locale, 'reader.compareSummary')}
          {mismatch && (
            <span className="ml-2 text-warning">
              {t(locale, 'reader.compareMismatch', {
                source: srcNonBlank,
                primaryModel: shortModel(primary.modelName),
                primaryCount,
                compareModel: shortModel(compare.modelName),
                compareCount,
              })}
            </span>
          )}
        </div>
        <div className="flex items-center gap-3">
          <button
            type="button"
            aria-pressed={showSource}
            onClick={() => setShowSource((show) => !show)}
            className="rounded-full border border-border px-3 py-1.5 text-xs text-secondary hover:bg-surface-strong aria-pressed:border-accent aria-pressed:text-accent"
          >
            {t(locale, 'reader.compareShowSource')}
          </button>
          <Link href={exitCompareHref} className="text-xs text-accent hover:underline">
            {t(locale, 'reader.exitCompare')}
          </Link>
        </div>
      </header>

      <div className="surface-card rounded-xl p-5">
        <div className="grid grid-cols-1 gap-x-4 text-sm leading-7 md:grid-cols-2">
          {[primary, compare].map((edition, index) => (
            <h3
              key={index}
              className="mb-3 hidden min-w-0 border-b border-border pb-2 text-xs text-foreground md:block"
            >
              <EditionDetails edition={edition} locale={locale} />
            </h3>
          ))}
          {rows.map((row, i) => {
            if (row.kind === 'blank') {
              return <div key={i} aria-hidden="true" className="h-4 col-span-full" />;
            }
            const titleAttr = row.src.length > 0 ? row.src : undefined;
            return (
              <Fragment key={i}>
                {showSource && row.src && (
                  <p
                    lang="ja"
                    className="col-span-full mb-2 border-l border-accent/30 pl-3 font-jp text-sm text-secondary [overflow-wrap:anywhere]"
                  >
                    {row.src}
                  </p>
                )}
                {(
                  [
                    [primary, row.primary],
                    [compare, row.compare],
                  ] as const
                ).map(([edition, text], column) => (
                  <div key={column} className="min-w-0 pb-3">
                    <div className="text-xs font-medium text-muted md:hidden">
                      <EditionDetails edition={edition} locale={locale} />
                    </div>
                    <p
                      lang="ko"
                      data-paragraph-index={i}
                      className="whitespace-pre-wrap [overflow-wrap:anywhere]"
                      title={titleAttr}
                    >
                      {text}
                    </p>
                  </div>
                ))}
              </Fragment>
            );
          })}
        </div>
      </div>
    </div>
  );
}
