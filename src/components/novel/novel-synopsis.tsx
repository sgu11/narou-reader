'use client';

import { useEffect } from 'react';
import { useRouter } from 'next/navigation';
import { useQuery } from '@tanstack/react-query';
import { ChevronDown } from 'lucide-react';
import { apiJson } from '@/lib/http/api-client';
import { useTranslation } from '@/lib/i18n/client';

export function NovelSynopsis({
  novelId,
  titleKo,
  summaryJa,
  summaryKo,
}: {
  novelId: string;
  titleKo: string | null;
  summaryJa: string | null;
  summaryKo: string | null;
}) {
  const { locale, t } = useTranslation();
  const router = useRouter();
  const translate = locale === 'ko' && !!summaryJa?.trim() && !summaryKo?.trim();
  const translation = useQuery({
    queryKey: ['novel', novelId, 'translate-synopsis', summaryJa],
    queryFn: () =>
      apiJson<{ summaryKo: string | null; titleKo: string | null }>(
        `/api/novels/${novelId}/synopsis`,
        { method: 'POST' }
      ),
    enabled: translate,
    staleTime: Infinity,
    retry: false,
  });
  const revisedTitle = translation.data?.titleKo;
  useEffect(() => {
    if (locale === 'ko' && revisedTitle && revisedTitle !== titleKo) router.refresh();
  }, [locale, revisedTitle, router, titleKo]);

  const localized = locale === 'ko' ? summaryKo?.trim() || translation.data?.summaryKo : null;
  const summary = localized || summaryJa;
  if (!summary?.trim()) return null;
  const busy = translate && (translation.isPending || translation.isFetching);
  const lang = localized ? 'ko' : 'ja';
  return (
    <div className="col-span-full text-sm text-secondary sm:col-start-2">
      {busy && (
        <p role="status" className="mb-1 text-xs text-muted">
          {t('novel.translatingSynopsis')}
        </p>
      )}
      <details className="group">
        <summary
          aria-label={t('novel.synopsis')}
          className="cursor-pointer list-none rounded-sm focus-visible:outline-2 focus-visible:outline-accent [&::-webkit-details-marker]:hidden"
        >
          <span className="line-clamp-2 leading-snug [overflow-wrap:anywhere] group-open:hidden">
            <span lang={lang} className="novel-synopsis-text" aria-busy={busy || undefined}>
              {summary}
            </span>
          </span>
          <span className="mt-0.5 inline-flex items-center gap-1 text-xs text-accent">
            <span className="group-open:hidden">{t('novel.synopsisMore')}</span>
            <span className="hidden group-open:inline">{t('novel.synopsisLess')}</span>
            <ChevronDown aria-hidden="true" className="size-3 group-open:rotate-180" />
          </span>
        </summary>
        <p className="mt-1 whitespace-pre-line leading-relaxed [overflow-wrap:anywhere]">
          <span lang={lang} className="novel-synopsis-text" aria-busy={busy || undefined}>
            {summary}
          </span>
        </p>
      </details>
      {translate && translation.isError && !busy && (
        <div className="mt-1.5 flex flex-wrap items-center gap-2 text-xs">
          <span role="alert" className="text-error">
            {t('novel.synopsisTranslationFailed')}
          </span>
          <button
            type="button"
            className="btn-pill btn-secondary min-h-9"
            onClick={() => void translation.refetch()}
          >
            {t('library.retry')}
          </button>
        </div>
      )}
    </div>
  );
}
