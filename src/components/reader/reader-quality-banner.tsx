'use client';

import { TriangleAlert } from 'lucide-react';
import { dictionaries, type TranslationKey } from '@/lib/i18n/dictionaries';
import { useTranslation } from '@/lib/i18n/client';
import type { ReaderQualityWarning } from '@/modules/reader/api/schemas';
import {
  readerLineKey,
  warningLines,
  type ReaderLine,
} from '@/modules/reader/domain/warning-lines';
import { readerQualityBannerId } from './reader-paragraphs';
import { SemanticAuditTrigger } from './semantic-audit-panel';

const severityClass = {
  info: 'bg-surface-strong text-secondary',
  warning: 'bg-warning/10 text-warning',
  error: 'bg-error/10 text-error',
};

export function ReaderQualityBanner({
  episodeId,
  warnings,
  jumpToLine,
}: {
  episodeId: string;
  warnings: ReaderQualityWarning[];
  jumpToLine: (line: ReaderLine) => void;
}) {
  const { t } = useTranslation();
  const id = readerQualityBannerId(episodeId);
  return (
    <section
      id={id}
      aria-labelledby={id + '-heading'}
      className="mb-5 scroll-mt-28 rounded-xl border border-warning/30 bg-warning/5 px-4 py-3 text-sm"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 id={id + '-heading'} className="flex items-center gap-2 font-medium text-foreground">
          <TriangleAlert aria-hidden="true" className="size-4 text-warning" />
          {t('reader.qualityWarning')}
        </h2>
        <SemanticAuditTrigger jumpToLine={jumpToLine} className="btn-pill btn-secondary text-xs" />
      </div>
      <ul className="mt-2 divide-y divide-warning/15">
        {warnings.map(({ code, message, severity }, index) => {
          const key = `quality.code.${code}` as TranslationKey;
          const label = Object.hasOwn(dictionaries.en, key) ? t(key) : code;
          return (
            <li key={index} className="space-y-1 py-2">
              <p className="flex flex-wrap items-center gap-2 text-xs font-medium">
                {label}
                <span className={`rounded-full px-2 py-0.5 ${severityClass[severity]}`}>
                  {t(`quality.badge.${severity}`)}
                </span>
              </p>
              <p className="text-xs leading-relaxed text-secondary [overflow-wrap:anywhere]">
                {message}
              </p>
              <div className="flex flex-wrap gap-1.5 empty:hidden">
                {warningLines(message).map((position) => (
                  <button
                    key={readerLineKey(position)}
                    type="button"
                    onClick={() => jumpToLine(position)}
                    className="rounded-full border border-warning/30 px-2.5 py-1 text-xs font-medium text-foreground hover:bg-warning/15 focus-visible:outline-2 focus-visible:outline-warning"
                  >
                    {t(`reader.warningLine.${position.section}`, { line: position.line })}
                  </button>
                ))}
              </div>
            </li>
          );
        })}
      </ul>
    </section>
  );
}
