'use client';

import { useEffect, useState } from 'react';
import { useTranslation } from '@/lib/i18n/client';
import type { TranslationQueueTarget } from '@/modules/translation/domain/translation-queue';
import { useQueueChapters } from './queue-query';

const pageSize = 20;

interface Props {
  id: string;
  wholeSelected: boolean;
  selected: (target: TranslationQueueTarget) => boolean;
  toggle: (target: TranslationQueueTarget) => void;
  onSyncCancellable?: (sessionId: string, nonCancellableEpisodeIds: string[]) => void;
}

export function QueueChapters({ id, wholeSelected, selected, toggle, onSyncCancellable }: Props) {
  const { t, locale } = useTranslation();
  const [offset, setOffset] = useState<number | null>(null);
  const query = useQueueChapters(id, offset, pageSize);
  const page = query.data;

  useEffect(() => {
    if (!page || !onSyncCancellable) return;
    const nonCancellable = page.items
      .filter((chapter) => !chapter.cancellable)
      .map((chapter) => chapter.episodeId);
    if (nonCancellable.length > 0) {
      onSyncCancellable(id, nonCancellable);
    }
  }, [id, onSyncCancellable, page]);

  if (query.isError || query.fetchStatus === 'paused') {
    return (
      <button type="button" className="btn-pill btn-secondary" onClick={() => void query.refetch()}>
        {t('queue.reload')}
      </button>
    );
  }
  if (!page) return <p className="text-sm text-muted">{t('queue.loading')}</p>;
  return (
    <div className="rounded-lg border border-border bg-background/60 px-3">
      <ul className="divide-y divide-border">
        {page.items.map((chapter) => {
          const target = { kind: 'session-episode', id, episodeId: chapter.episodeId } as const;
          const episode = t('queue.chapter', {
            number: chapter.episodeNumber ?? chapter.index + 1,
          });
          const title = (locale === 'ko' && chapter.titleKo) || chapter.titleJa;
          return (
            <li key={chapter.episodeId}>
              <label className="flex min-h-11 items-center gap-2.5 py-1.5 text-sm">
                <input
                  type="checkbox"
                  checked={
                    (wholeSelected &&
                      chapter.status !== 'finished' &&
                      chapter.status !== 'skipped') ||
                    (chapter.cancellable && selected(target))
                  }
                  disabled={!chapter.cancellable || wholeSelected}
                  aria-label={t('queue.select', { item: episode })}
                  onChange={() => toggle(target)}
                  className="size-4 shrink-0 accent-accent"
                />
                <span className="shrink-0 font-semibold tabular-nums">{episode}</span>
                <span className="min-w-0 flex-1 break-all text-secondary">{title}</span>
                <span
                  className={
                    'shrink-0 text-xs ' +
                    (chapter.outcome === 'failed' ? 'text-error' : 'text-muted')
                  }
                >
                  {t(`queue.status.${chapter.outcome ?? chapter.status}`)}
                </span>
              </label>
            </li>
          );
        })}
      </ul>
      {(page.offset > 0 || page.offset + page.items.length < page.total) && (
        <div className="flex flex-wrap items-center justify-between gap-2 border-t border-border py-2 text-xs">
          <button
            type="button"
            disabled={!page.offset}
            onClick={() => setOffset(Math.max(0, page.offset - pageSize))}
            className="btn-pill btn-secondary"
          >
            {t('queue.prev')}
          </button>
          {page.items.length > 0 && (
            <span>
              {page.offset + 1}–{page.offset + page.items.length} / {page.total}
            </span>
          )}
          <button
            type="button"
            disabled={page.offset + page.items.length >= page.total}
            onClick={() => setOffset(page.offset + page.items.length)}
            className="btn-pill btn-secondary"
          >
            {t('queue.next')}
          </button>
        </div>
      )}
    </div>
  );
}
