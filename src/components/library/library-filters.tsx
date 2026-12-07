'use client';

import Link from 'next/link';
import { useTranslation } from '@/lib/i18n/client';
import type { TranslationKey } from '@/lib/i18n';

import { shelfHref, type LibraryFilter, type LibrarySort } from '@/modules/library/api/shelf-query';

interface Props {
  counts: Record<LibraryFilter, number>;
  current: LibraryFilter;
  query?: string;
  sort?: LibrarySort;
}

const FILTERS: Array<{ key: LibraryFilter; label: TranslationKey }> = [
  { key: 'all', label: 'library.filterAll' },
  { key: 'reading', label: 'library.filterReading' },
  { key: 'new', label: 'library.filterNew' },
  { key: 'pending', label: 'library.filterPending' },
  { key: 'completed', label: 'library.filterCompleted' },
];

export function LibraryFilters({ counts, current, query = '', sort = 'recent' }: Props) {
  const { t } = useTranslation();

  return (
    <div className="flex flex-wrap gap-1.5">
      {FILTERS.map((f) => {
        const active = current === f.key;
        const href = shelfHref({ filter: f.key, query, sort });
        return (
          <Link
            key={f.key}
            href={href}
            aria-current={active ? 'page' : undefined}
            className={`inline-flex items-center gap-1.5 rounded-full px-3 py-1.5 text-[11.5px] transition-colors ${
              active
                ? 'selection-pill-active bg-deep text-accent-contrast'
                : 'border border-border text-secondary hover:bg-surface-strong'
            }`}
          >
            {f.key === 'pending' && counts.pending > 0 ? (
              <span
                aria-hidden="true"
                className={`size-1.5 rounded-full ${active ? 'bg-accent-contrast' : 'bg-accent'} animate-pulse`}
              />
            ) : null}
            <span>
              {t(f.label)} {counts[f.key]}
            </span>
          </Link>
        );
      })}
    </div>
  );
}
