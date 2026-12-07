'use client';

import { useCallback, useEffect, useState } from 'react';
import Link from 'next/link';
import { CheckCircle2, ChevronDown, ListOrdered, RotateCcw } from 'lucide-react';
import { PageHeader } from '@/components/page-header';
import { Button } from '@/components/ui/button';
import { ConfirmDialog } from '@/components/ui/confirm-dialog';
import { useTranslation } from '@/lib/i18n/client';
import type {
  BackgroundQueueJob,
  TranslationQueueItem,
  TranslationQueueTarget,
} from '@/modules/translation/domain/translation-queue';
import { recoverQueueSession, useTranslationQueue } from './queue-query';
import { QueueChapters } from './queue-chapters';

const pageSize = 25;
const targetKey = (target: TranslationQueueTarget) =>
  target.kind + '/' + target.id + (target.kind === 'session-episode' ? '/' + target.episodeId : '');
type CancelBody = { all: true } | { items: TranslationQueueTarget[] };

export function TranslationQueueView() {
  const { t } = useTranslation();
  const [offset, setOffset] = useState(0);
  const query = useTranslationQueue(pageSize, offset);
  const [targets, setTargets] = useState<TranslationQueueTarget[]>([]);
  const [expanded, setExpanded] = useState<string | null>(null);
  const [confirm, setConfirm] = useState<CancelBody | null>(null);
  const [confirmRecovery, setConfirmRecovery] = useState<TranslationQueueItem | null>(null);
  const [recoveringId, setRecoveringId] = useState<string | null>(null);
  const [feedback, setFeedback] = useState('');
  const data = query.data;
  const fresh = !!data && !query.isError && query.fetchStatus !== 'paused';

  useEffect(() => {
    if (!data || offset === 0 || data.items.length > 0) return;
    if (data.total === 0) {
      setOffset(0);
    } else {
      const clamped = Math.max(0, Math.floor((data.total - 1) / pageSize) * pageSize);
      if (clamped !== offset) setOffset(clamped);
    }
  }, [data, offset]);

  const pruneNonCancellable = useCallback(
    (sessionId: string, nonCancellableEpisodeIds: string[]) => {
      const blocked = new Set(nonCancellableEpisodeIds);
      setTargets((current) => {
        const next = current.filter(
          (target) =>
            !(
              target.kind === 'session-episode' &&
              target.id === sessionId &&
              blocked.has(target.episodeId)
            )
        );
        return next.length === current.length ? current : next;
      });
    },
    []
  );

  const selected = targets.filter((target) =>
    data?.items.some(
      (item) =>
        item.id === target.id &&
        (item.kind === target.kind ||
          (item.kind === 'session' && target.kind === 'session-episode'))
    )
  );
  const isSelected = (target: TranslationQueueTarget) =>
    selected.some((item) => targetKey(item) === targetKey(target));

  function toggle(target: TranslationQueueTarget) {
    setFeedback('');
    if (isSelected(target)) {
      setTargets(selected.filter((item) => targetKey(item) !== targetKey(target)));
      return;
    }
    const other = selected.filter((item) => target.kind !== 'session' || item.id !== target.id);
    if (other.length >= 100) {
      setFeedback(t('queue.selectionLimit'));
      return;
    }
    setTargets([...other, target]);
  }

  function changePage(next: number) {
    setOffset(next);
    setTargets([]);
    setExpanded(null);
  }

  async function cancel() {
    if (!confirm) return;
    try {
      const res = await fetch('/api/translations/queue/cancel', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(confirm),
        signal: AbortSignal.timeout(30_000),
      });
      if (!res.ok) throw new Error('Queue cancellation failed');
      const { cancelled } = (await res.json()) as { cancelled: number };
      setFeedback(cancelled ? t('queue.cancelled', { count: cancelled }) : t('queue.noChange'));
      setTargets([]);
      setOffset(0);
    } catch {
      setFeedback(t('queue.cancelError'));
    } finally {
      window.dispatchEvent(new Event('translation-queue-changed'));
    }
  }

  async function recoverStalled(item: TranslationQueueItem) {
    if (recoveringId || !fresh) return;
    setRecoveringId(item.id);
    setFeedback('');
    try {
      const result = await recoverQueueSession(item.id);
      if (result.status === 'resumed') {
        setFeedback(t('queue.recovered', { count: result.remaining }));
      } else if (result.status === 'closed_empty') {
        setFeedback(t('queue.recoverNone'));
      } else {
        setFeedback(t('queue.noChange'));
      }
      setTargets([]);
    } catch {
      setFeedback(t('queue.recoverError'));
    } finally {
      setRecoveringId(null);
      window.dispatchEvent(new Event('translation-queue-changed'));
    }
  }

  return (
    <>
      <PageHeader title={t('queue.title')} subtitle={t('queue.subtitle')} />
      {data && (
        <dl className="grid grid-cols-3 divide-x divide-border rounded-xl border border-border bg-surface/65 py-4">
          {(
            [
              ['running', data.running],
              ['queued', data.queued],
              ['remaining', data.remainingEpisodes],
            ] as const
          ).map(([key, value]) => (
            <div className="min-w-0 px-3 sm:px-6" key={key}>
              <dt className="text-xs font-medium text-secondary">{t(`queue.stat.${key}`)}</dt>
              <dd className="mt-1.5 text-2xl font-semibold tabular-nums sm:text-3xl">{value}</dd>
            </div>
          ))}
        </dl>
      )}
      {!fresh && (query.isError || query.fetchStatus === 'paused') ? (
        <div
          role="status"
          className="flex flex-wrap items-center gap-3 rounded-xl border border-border p-4 text-sm"
        >
          <span>{t('queue.unavailable')}</span>
          <Button onClick={() => void query.refetch()}>{t('queue.reload')}</Button>
        </div>
      ) : !data ? (
        <p role="status">{t('queue.loading')}</p>
      ) : null}
      {fresh && data.stalled > 0 && (
        <p className="rounded-lg border border-warning/40 bg-surface px-4 py-3 text-sm leading-relaxed">
          {t('queue.stalledHelp', { count: data.stalled })}
        </p>
      )}
      {feedback && (
        <p role="status" className="rounded-lg bg-surface px-4 py-3 text-sm">
          {feedback}
        </p>
      )}
      {data && data.total > 0 && (
        <>
          <div className="flex flex-wrap items-center justify-between gap-3">
            <h2 className="text-lg font-semibold">{t('queue.requests', { count: data.total })}</h2>
            <div className="flex flex-wrap gap-2">
              <Button
                disabled={!fresh || !selected.length}
                onClick={() => setConfirm({ items: selected })}
              >
                {t('queue.cancelSelected', { count: selected.length })}
              </Button>
              <Button
                variant="ghost"
                className="text-error"
                disabled={!fresh}
                onClick={() => setConfirm({ all: true })}
              >
                {t('queue.cancelAll')}
              </Button>
            </div>
          </div>
          <ul className="divide-y divide-border rounded-xl border border-border bg-surface/40">
            {data.items.map((item) => (
              <li key={targetKey(item)} className="space-y-3 px-3 py-4 sm:px-5">
                <QueueRow
                  item={item}
                  checked={isSelected(item)}
                  fresh={fresh}
                  recovering={recoveringId === item.id}
                  recoveryPending={recoveringId !== null}
                  onSelect={() => toggle({ kind: item.kind, id: item.id })}
                  onCancelRow={() => setConfirm({ items: [{ kind: item.kind, id: item.id }] })}
                  onRecoverStalled={() => setConfirmRecovery(item)}
                  expanded={expanded === item.id}
                  onExpand={() => setExpanded(expanded === item.id ? null : item.id)}
                />
                {item.kind === 'session' && expanded === item.id && (
                  <QueueChapters
                    id={item.id}
                    wholeSelected={isSelected(item)}
                    selected={isSelected}
                    toggle={toggle}
                    onSyncCancellable={pruneNonCancellable}
                  />
                )}
              </li>
            ))}
          </ul>
        </>
      )}
      {data && (offset > 0 || offset + pageSize < data.total) && (
        <div className="flex items-center justify-center gap-4 text-sm">
          <Button disabled={!offset} onClick={() => changePage(Math.max(0, offset - pageSize))}>
            {t('queue.prev')}
          </Button>
          {data.items.length > 0 && (
            <span>
              {offset + 1}–{offset + data.items.length} / {data.total}
            </span>
          )}
          <Button
            disabled={offset + pageSize >= data.total}
            onClick={() => changePage(offset + pageSize)}
          >
            {t('queue.next')}
          </Button>
        </div>
      )}
      {fresh && data.total === 0 && !data.backgroundJobs?.length && (
        <div className="space-y-3 rounded-xl border border-border px-6 py-10 text-center">
          <CheckCircle2 className="mx-auto size-7 text-accent" aria-hidden />
          <h2 className="font-semibold">{t('queue.empty')}</h2>
          <Link className="btn-pill btn-secondary" href="/library">
            {t('nav.library')}
          </Link>
        </div>
      )}
      {data?.backgroundJobs?.length ? <BackgroundJobs jobs={data.backgroundJobs} /> : null}
      <ConfirmDialog
        open={confirmRecovery !== null}
        onOpenChange={(open) => {
          if (!open) setConfirmRecovery(null);
        }}
        title={t('queue.recoverConfirmTitle')}
        description={t('queue.recoverConfirmDetail')}
        confirmLabel={t('queue.recoverStalled')}
        tone="danger"
        onConfirm={() => {
          if (confirmRecovery) void recoverStalled(confirmRecovery);
        }}
      />
      <ConfirmDialog
        open={!!confirm}
        onOpenChange={(open) => {
          if (!open) setConfirm(null);
        }}
        title={
          confirm && 'all' in confirm
            ? t('queue.confirmAll')
            : t('queue.confirmSelection', {
                count: confirm && 'items' in confirm ? confirm.items.length : 0,
              })
        }
        description={t('queue.confirmDetail')}
        tone="danger"
        confirmLabel={t('queue.confirmAction')}
        onConfirm={cancel}
      />
    </>
  );
}

function BackgroundJobs({ jobs }: { jobs: BackgroundQueueJob[] }) {
  const { locale, t } = useTranslation();
  return (
    <section aria-labelledby="queue-background-heading" className="space-y-2">
      <h2 id="queue-background-heading" className="text-lg font-semibold">
        {t('queue.backgroundJobs')}
      </h2>
      <ul className="divide-y divide-border rounded-xl border border-border bg-surface/40">
        {jobs.map((job) => {
          const title = (locale === 'ko' && job.novelTitleKo) || job.novelTitleJa;
          return (
            <li
              key={job.id}
              className="flex flex-wrap items-center justify-between gap-x-5 gap-y-2 px-3 py-3 sm:px-5"
            >
              <div className="min-w-0">
                <p className="text-sm font-semibold">{t(`queue.job.${job.jobType}`)}</p>
                <Link
                  href={
                    job.jobType === 'translation.glossary-repair'
                      ? `/novels/${job.novelId}/quality?code=GLOSSARY_MISMATCH`
                      : `/novels/${job.novelId}`
                  }
                  className="text-sm text-secondary hover:text-foreground hover:underline [overflow-wrap:anywhere]"
                >
                  {title}
                </Link>
              </div>
              <div className="flex shrink-0 items-center gap-2">
                {job.processed !== null && job.total !== null && job.total > 0 ? (
                  <span className="text-xs tabular-nums text-secondary">
                    {t('queue.backgroundProgress', { done: job.processed, total: job.total })}
                  </span>
                ) : null}
                <span
                  className={`rounded-full px-2 py-1 text-xs ${job.status === 'running' ? 'bg-accent/10 text-accent' : 'bg-surface-strong text-secondary'}`}
                >
                  {t(`queue.backgroundStatus.${job.status}`)}
                </span>
              </div>
            </li>
          );
        })}
      </ul>
    </section>
  );
}

function QueueRow({
  item,
  checked,
  fresh,
  recovering,
  recoveryPending,
  onSelect,
  onCancelRow,
  onRecoverStalled,
  expanded,
  onExpand,
}: {
  item: TranslationQueueItem;
  checked: boolean;
  fresh: boolean;
  recovering: boolean;
  recoveryPending: boolean;
  onSelect: () => void;
  onCancelRow: () => void;
  onRecoverStalled: () => void;
  expanded: boolean;
  onExpand: () => void;
}) {
  const { t, locale } = useTranslation();
  const title = (locale === 'ko' && item.novelTitleKo) || item.novelTitleJa;
  const kind =
    item.kind === 'episode' && item.episodeNumber !== null
      ? t('queue.chapter', { number: item.episodeNumber })
      : t(`queue.kind.${item.kind}`);
  return (
    <div className="flex items-start gap-3">
      <label className="flex min-h-9 w-6 shrink-0 items-center justify-center">
        <input
          type="checkbox"
          className="size-4 accent-accent"
          aria-label={t('queue.select', { item: title + ' · ' + kind })}
          checked={checked}
          onChange={onSelect}
        />
      </label>
      <div className="min-w-0 flex-1">
        <div className="flex flex-nowrap items-start justify-between gap-x-3">
          <Link
            href={`/novels/${item.novelId}#episodes`}
            className="min-w-0 flex-1 break-words text-base font-semibold hover:underline"
          >
            {title}
          </Link>
          <span className="inline-flex shrink-0 items-center gap-1.5 whitespace-nowrap pt-0.5 text-xs font-semibold">
            <span
              aria-hidden
              className={
                'size-1.5 rounded-full ' +
                (item.status === 'running'
                  ? 'bg-accent'
                  : item.status === 'stalled'
                    ? 'bg-error'
                    : 'bg-warning')
              }
            />
            {t(`queue.status.${item.status}`)}
          </span>
        </div>
        <div className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-1 text-xs leading-5 text-secondary">
          <span>{kind}</span>
          {item.priority != null && (
            <span className="rounded bg-surface-strong px-1.5 font-semibold">
              {t(`queue.priority.${item.priority}`)}
            </span>
          )}
          {item.kind === 'session' && item.episodeNumber !== null && (
            <span>{t('queue.currentChapter', { number: item.episodeNumber })}</span>
          )}
          {item.modelName && <span className="break-all">{item.modelName}</span>}
          {item.kind !== 'episode' && (
            <span>
              {t(item.kind === 'batch' ? 'queue.admittedCount' : 'queue.processedCount', {
                done: item.completedEpisodes,
                total: item.totalEpisodes,
              })}
            </span>
          )}
          {item.failedEpisodes > 0 && (
            <span className="text-error">
              {t('queue.failedCount', { count: item.failedEpisodes })}
            </span>
          )}
          {item.skippedEpisodes > 0 && (
            <span>{t('queue.skippedCount', { count: item.skippedEpisodes })}</span>
          )}
        </div>
        <div className="mt-2 flex flex-wrap items-center gap-2">
          {item.kind === 'session' && (
            <button
              type="button"
              onClick={onExpand}
              aria-expanded={expanded}
              className="inline-flex min-h-8 items-center gap-1.5 rounded-md px-1 text-xs font-semibold text-accent hover:underline"
            >
              <ListOrdered className="size-3.5" aria-hidden />
              {t('queue.chapters')}
              <ChevronDown className={'size-3.5 ' + (expanded ? 'rotate-180' : '')} aria-hidden />
            </button>
          )}
          {item.kind === 'session' && item.status === 'stalled' && (
            <button
              type="button"
              disabled={!fresh || recoveryPending}
              onClick={onRecoverStalled}
              className="inline-flex min-h-8 items-center gap-1 rounded-md border border-accent/40 bg-accent/10 px-2.5 text-xs font-medium text-accent hover:bg-accent/20 disabled:opacity-50"
            >
              <RotateCcw className="size-3" aria-hidden />
              {recovering ? t('queue.recovering') : t('queue.recoverStalled')}
            </button>
          )}
          <button
            type="button"
            disabled={!fresh || recovering}
            onClick={onCancelRow}
            className="inline-flex min-h-8 items-center rounded-md px-2 text-xs font-medium text-error hover:bg-error/10 disabled:opacity-50"
          >
            {t('queue.cancelOne')}
          </button>
        </div>
      </div>
    </div>
  );
}
