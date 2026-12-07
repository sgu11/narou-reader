'use client';

import { useState } from 'react';
import {
  CheckboxItem as DropdownMenuCheckboxItem,
  ItemIndicator,
} from '@radix-ui/react-dropdown-menu';
import {
  Check,
  ChevronFirst,
  ChevronLast,
  ChevronLeft,
  ChevronRight,
  Download,
} from 'lucide-react';
import { useTranslation } from '@/lib/i18n/client';
import type { Episode } from './episode-list-row';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from './ui/dropdown-menu';
import { IconButton } from './ui/icon-button';

interface PaginationProps {
  page: number;
  totalPages: number;
  rangeStart: number;
  rangeEnd: number;
  total: number;
  placement: 'top' | 'bottom';
  onChange: (page: number) => void;
}

export function EpisodePagination({
  page,
  totalPages,
  rangeStart,
  rangeEnd,
  total,
  placement,
  onChange,
}: PaginationProps) {
  const { t } = useTranslation();
  const atStart = page === 0;
  const atEnd = page === totalPages - 1;
  const buttonClass = 'size-11 shrink-0 disabled:opacity-35 disabled:hover:bg-surface';
  return (
    <nav
      aria-label={t(
        placement === 'top' ? 'episodeList.paginationTop' : 'episodeList.paginationBottom'
      )}
      className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1"
    >
      <span className="text-xs tabular-nums text-muted">
        {rangeStart}–{rangeEnd} / {total}
      </span>
      <div className="flex items-center gap-1">
        <IconButton
          icon={ChevronFirst}
          label={t('episodeList.firstPage')}
          className={buttonClass}
          disabled={atStart}
          onClick={() => onChange(0)}
        />
        <IconButton
          icon={ChevronLeft}
          label={t('episodeList.previousPage')}
          className={buttonClass}
          disabled={atStart}
          onClick={() => onChange(page - 1)}
        />
        <span
          className="min-w-12 px-1 text-center text-sm tabular-nums text-muted"
          aria-current="page"
          aria-label={t('episodeList.currentPage', { page: page + 1, total: totalPages })}
          aria-live={placement === 'top' ? 'polite' : undefined}
        >
          {page + 1}/{totalPages}
        </span>
        <IconButton
          icon={ChevronRight}
          label={t('episodeList.nextPage')}
          className={buttonClass}
          disabled={atEnd}
          onClick={() => onChange(page + 1)}
        />
        <IconButton
          icon={ChevronLast}
          label={t('episodeList.lastPage')}
          className={buttonClass}
          disabled={atEnd}
          onClick={() => onChange(totalPages - 1)}
        />
      </div>
    </nav>
  );
}

interface DownloadMenuProps {
  pageEpisodes: Episode[];
  translatedEpisodes: Episode[];
  fetchedEpisodes: Episode[];
  busy: boolean;
  onDownload: (episodes: Episode[], options?: { skipSaved?: boolean }) => void | Promise<void>;
}

export function EpisodeDownloadMenu({
  pageEpisodes,
  translatedEpisodes,
  fetchedEpisodes,
  busy,
  onDownload,
}: DownloadMenuProps) {
  const { t } = useTranslation();
  const [skipSaved, setSkipSaved] = useState(true);
  const options = [
    { label: t('episodeList.downloadPage'), episodes: pageEpisodes },
    { label: t('episodeList.downloadTranslated'), episodes: translatedEpisodes },
    { label: t('episodeList.downloadAll'), episodes: fetchedEpisodes },
  ];
  return (
    <DropdownMenu modal={false}>
      <DropdownMenuTrigger asChild>
        <button
          type="button"
          className="inline-flex min-h-11 items-center gap-1.5 whitespace-nowrap rounded-md border border-border bg-surface px-2.5 text-xs text-foreground hover:bg-surface-strong focus-visible:outline-2 focus-visible:outline-accent"
        >
          <Download aria-hidden="true" className="size-4" />
          {t('episodeList.offlineSave')}
        </button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end">
        <DropdownMenuCheckboxItem
          checked={skipSaved}
          onCheckedChange={setSkipSaved}
          onSelect={(event) => event.preventDefault()}
          className="flex min-h-11 cursor-default items-center gap-2 rounded-md px-2.5 py-1.5 text-sm outline-none data-[highlighted]:bg-surface-strong data-[highlighted]:text-foreground focus-visible:ring-2 focus-visible:ring-accent"
        >
          <span
            aria-hidden="true"
            className="inline-flex size-4 shrink-0 items-center justify-center"
          >
            <ItemIndicator>
              <Check className="size-4 text-accent" />
            </ItemIndicator>
          </span>
          <span>{t('work.downloadSkipSaved')}</span>
        </DropdownMenuCheckboxItem>
        <DropdownMenuSeparator />
        {options.map(({ label, episodes }) => (
          <DropdownMenuItem
            key={label}
            disabled={busy || episodes.length === 0}
            onSelect={() => void onDownload(episodes, { skipSaved })}
            className="min-h-11"
          >
            {label} ({episodes.length})
          </DropdownMenuItem>
        ))}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
