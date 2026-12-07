'use client';

import Link from 'next/link';
import type { EpisodeDownloadOptions } from '@/components/episode-work-dialog';
import type { ActiveNovelSessionSummary } from '@/modules/translation/application/translation-queue';
import type { EpisodeQualityFlag } from '@/modules/catalog/infra/episode-list-translations';
import { useEffect, useRef, useState, useCallback, type ReactNode } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useRouter } from 'next/navigation';
import { Square } from 'lucide-react';
import { EpisodeList, type BatchDownloadSummary, type Episode } from '@/components/episode-list';
import { NovelJobRefresh } from '@/components/novel-job-refresh';
import { ConfirmDialog } from '@/components/ui/confirm-dialog';
import { useTranslation } from '@/lib/i18n/client';
import { apiJson } from '@/lib/http/api-client';
import { downloadEpisodeBatch } from '@/lib/offline/batch-download';
import { recoverQueueSession } from '@/components/queue/queue-query';

interface JobState {
  id: string;
  jobType: string;
  status: string;
  result: {
    processed?: number | null;
    total?: number | null;
    fetched?: number | null;
    failed?: number | null;
    queued?: number | null;
  } | null;
}

interface Props {
  novelId: string;
  initialEpisodes: Episode[];
  initialQualityFlags?: EpisodeQualityFlag[];
  totalCount: number;
  workspace?: boolean;
  readingNumber?: number;
  toolbarStatus?: ReactNode;
}

interface NovelLiveStatusResponse {
  job: JobState | null;
  activeSession?: ActiveNovelSessionSummary | null;
  episodes: Episode[];
  totalCount: number;
}

function hasActiveWork(episodes: Episode[], job: JobState | null) {
  if (job && (job.status === 'queued' || job.status === 'running')) {
    return true;
  }

  return episodes.some(
    (episode) =>
      episode.fetchStatus === 'fetching' ||
      (episode.translationWorkStatus ?? episode.translationStatus) === 'queued' ||
      (episode.translationWorkStatus ?? episode.translationStatus) === 'processing'
  );
}

export function NovelLiveSection({
  novelId,
  initialEpisodes,
  initialQualityFlags,
  totalCount,
  workspace = false,
  readingNumber,
  toolbarStatus,
}: Props) {
  const router = useRouter();
  const queryClient = useQueryClient();
  const { t } = useTranslation();
  const initialActive = hasActiveWork(initialEpisodes, null);
  const statusRef = useRef<{ episodes: Episode[]; job: JobState | null }>({
    episodes: initialEpisodes,
    job: null,
  });
  const [sseFallback, setSseFallback] = useState(true);
  const [cancelling, setCancelling] = useState(false);
  const [confirmStopOpen, setConfirmStopOpen] = useState(false);
  const [cancelMessage, setCancelMessage] = useState<string | null>(null);
  const [recovering, setRecovering] = useState(false);
  const recoveryInFlight = useRef(false);
  const [recoveryFeedback, setRecoveryFeedback] = useState<{ message: string; error?: true }>();
  const hadActiveWork = useRef(initialActive);

  const batchController = useRef<AbortController | null>(null);
  const [batchProgress, setBatchProgress] = useState<{
    current: number;
    total: number;
    failed: number;
  } | null>(null);
  const [batchSummary, setBatchSummary] = useState<BatchDownloadSummary | null>(null);

  useEffect(
    () => () => {
      batchController.current?.abort();
      batchController.current = null;
    },
    []
  );

  const cancelBatchDownload = useCallback(() => batchController.current?.abort(), []);

  const batchDownload = useCallback(
    async (episodes: Episode[], options?: EpisodeDownloadOptions) => {
      if (batchController.current || !episodes.length) return;
      const controller = new AbortController();
      batchController.current = controller;
      setBatchSummary(null);
      setBatchProgress({ current: 0, total: episodes.length, failed: 0 });

      try {
        const result = await downloadEpisodeBatch({
          novelId,
          episodes,
          mode: options?.mode ?? (options?.skipSaved ? 'skip-saved' : 'all'),
          language: options?.language,
          signal: controller.signal,
          onProgress: (progress) => {
            if (batchController.current === controller && !progress.done && progress.total > 0) {
              setBatchProgress(progress);
            }
          },
        });
        if (batchController.current !== controller) return;
        const counts = { saved: result.downloaded, skipped: result.skipped, failed: result.failed };
        if (result.cancelled) {
          setBatchSummary({ tone: 'info', message: t('work.downloadCancelled', counts) });
        } else if (result.quotaExceeded) {
          setBatchSummary({ tone: 'error', message: t('work.downloadQuotaReached', counts) });
        } else if (result.failed) {
          setBatchSummary({ tone: 'error', message: t('work.downloadFailedSummary', counts) });
        } else if (result.total === 0) {
          setBatchSummary({ tone: 'info', message: t('work.downloadAllSaved') });
        } else {
          setBatchSummary({ tone: 'info', message: t('work.downloadComplete', counts) });
        }
      } catch {
        if (batchController.current === controller) {
          setBatchSummary({ tone: 'error', message: t('offline.downloadFailed') });
        }
      } finally {
        if (batchController.current === controller) {
          batchController.current = null;
          setBatchProgress(null);
        }
      }
    },
    [novelId, t]
  );

  const liveInterval = () =>
    hasActiveWork(statusRef.current.episodes, statusRef.current.job)
      ? sseFallback
        ? 5000
        : 30000
      : false;

  const { data: liveStatusData, refetch: refetchLiveStatus } = useQuery({
    queryKey: ['novel', novelId, 'live-status'],
    queryFn: () =>
      apiJson<NovelLiveStatusResponse>(`/api/novels/${novelId}/live-status`, { cache: 'no-store' }),
    refetchOnMount: 'always',
    refetchInterval: liveInterval,
  });

  const { data: qualityFlags, refetch: refetchQualityFlags } = useQuery({
    queryKey: ['novel', novelId, 'episode-quality'],
    queryFn: ({ signal }) =>
      apiJson<EpisodeQualityFlag[]>(`/api/novels/${novelId}/episode-work`, {
        cache: 'no-store',
        signal,
      }),
    enabled: workspace,
    initialData: initialQualityFlags,
    staleTime: 5000,
    refetchInterval: liveInterval,
  });
  const refreshLive = useCallback(async () => {
    await Promise.all([
      refetchLiveStatus({ cancelRefetch: false }),
      workspace ? refetchQualityFlags({ cancelRefetch: false }) : undefined,
    ]);
  }, [refetchLiveStatus, refetchQualityFlags, workspace]);

  const discovery = useQuery({
    queryKey: ['novel', novelId, 'discover-episode-list'],
    queryFn: () =>
      apiJson<Pick<NovelLiveStatusResponse, 'episodes' | 'totalCount'>>(
        `/api/novels/${novelId}/episodes`,
        { method: 'POST' }
      ),
    enabled: (liveStatusData?.totalCount ?? totalCount) === 0,
    retry: false,
    staleTime: Infinity,
  });
  const episodeData = liveStatusData?.totalCount
    ? liveStatusData
    : totalCount === 0
      ? (discovery.data ?? liveStatusData)
      : undefined;
  const episodes = episodeData?.episodes ?? initialEpisodes;
  const job = liveStatusData?.job ?? null;
  const count = episodeData?.totalCount ?? totalCount;
  const currentlyActive = hasActiveWork(episodes, job);
  const keepSseOpen = currentlyActive;
  const activeSession = liveStatusData?.activeSession;

  useEffect(() => {
    if (count !== totalCount) {
      void queryClient.invalidateQueries({ queryKey: ['reading-preparation', novelId] });
    }
  }, [count, novelId, queryClient, totalCount]);

  useEffect(() => {
    const refresh = () => {
      void refreshLive();
    };
    window.addEventListener('translation-queue-changed', refresh);
    return () => window.removeEventListener('translation-queue-changed', refresh);
  }, [refreshLive]);

  async function recoverSession(id: string) {
    if (recoveryInFlight.current) return;
    recoveryInFlight.current = true;
    setRecovering(true);
    setRecoveryFeedback(undefined);
    try {
      const result = await recoverQueueSession(id);
      if (result.status === 'resumed') {
        setRecoveryFeedback({ message: t('novel.sessionRecovered', { count: result.remaining }) });
      } else {
        setRecoveryFeedback({
          message: t(
            result.status === 'closed_empty' ? 'novel.sessionClosed' : 'novel.sessionNotRecoverable'
          ),
        });
      }
    } catch {
      setRecoveryFeedback({ message: t('novel.sessionRecoverFailed'), error: true });
    } finally {
      window.dispatchEvent(new Event('translation-queue-changed'));
      recoveryInFlight.current = false;
      setRecovering(false);
    }
  }

  async function executeStop() {
    if (cancelling) return;
    setCancelling(true);
    setCancelMessage(null);
    try {
      const res = await fetch(`/api/novels/${novelId}/cancel`, {
        method: 'POST',
      });
      if (res.ok) {
        const data = await res.json();
        setCancelMessage(
          t('status.stoppedSummary', {
            jobs: data.cancelledJobs ?? 0,
            translations: data.cancelledTranslations ?? 0,
          })
        );
        window.dispatchEvent(new Event('translation-queue-changed'));
        router.refresh();
      } else {
        setCancelMessage(t('status.stopFailed'));
      }
    } catch {
      setCancelMessage(t('status.stopFailed'));
    } finally {
      setCancelling(false);
    }
  }

  useEffect(() => {
    statusRef.current = { episodes, job };
    if (hadActiveWork.current && !currentlyActive) {
      void queryClient.invalidateQueries({ queryKey: ['reading-preparation', novelId] });
      router.refresh();
    }
    hadActiveWork.current = currentlyActive;
  }, [currentlyActive, episodes, job, novelId, queryClient, router]);

  useEffect(() => {
    if (!keepSseOpen) return;

    let sse: EventSource | null = null;
    let fallbackTimer: number | null = null;
    const scheduleFallback = () => {
      fallbackTimer = window.setTimeout(() => setSseFallback(true), 0);
    };

    if (typeof window !== 'undefined' && typeof window.EventSource !== 'undefined') {
      try {
        sse = new EventSource(`/api/novels/${novelId}/events`);
        sse.onopen = () => {
          setSseFallback(false);
        };
        const handleChange = () => {
          if (document.visibilityState === 'visible') {
            void refreshLive();
          }
        };
        sse.addEventListener('novel.episodes.changed', handleChange);
        sse.addEventListener('novel.job.changed', handleChange);
        sse.onerror = () => {
          if (sse?.readyState === EventSource.CLOSED) {
            setSseFallback(true);
          }
        };
      } catch {
        scheduleFallback();
      }
    } else {
      scheduleFallback();
    }

    return () => {
      if (fallbackTimer != null) window.clearTimeout(fallbackTimer);
      if (sse) sse.close();
    };
  }, [keepSseOpen, novelId, refreshLive]);

  const showInlineStop = workspace && (!job || Boolean(activeSession)) && currentlyActive;

  return (
    <section className="space-y-4">
      {workspace && job && !activeSession ? <NovelJobRefresh novelId={novelId} job={job} /> : null}
      {workspace && activeSession ? (
        <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-accent/25 bg-accent/8 p-3 text-xs">
          <div role="status" className="space-y-1 text-secondary">
            <p>
              {activeSession.status === 'stalled'
                ? t('work.sessionStalled', {
                    done: activeSession.completedEpisodes,
                    total: activeSession.totalEpisodes,
                  })
                : t('work.sessionProgress', {
                    done: activeSession.completedEpisodes,
                    total: activeSession.totalEpisodes,
                    model: activeSession.modelName.split('/').pop() ?? activeSession.modelName,
                  })}
            </p>
            {activeSession.failedEpisodes > 0 ? (
              <p className="text-error">
                {t('queue.failedCount', { count: activeSession.failedEpisodes })}
              </p>
            ) : null}
          </div>
          <div className="flex flex-wrap items-center gap-2">
            {activeSession.status === 'stalled' ? (
              <button
                type="button"
                className="btn-pill btn-primary min-h-11 text-xs disabled:opacity-50"
                disabled={recovering}
                onClick={() => void recoverSession(activeSession.id)}
              >
                {t(recovering ? 'novel.sessionRecovering' : 'novel.sessionRecover')}
              </button>
            ) : null}
            <Link href="/queue" className="btn-pill btn-secondary min-h-11 text-xs">
              {t('work.queue')}
            </Link>
          </div>
        </div>
      ) : null}
      {recoveryFeedback ? (
        <p
          role={recoveryFeedback.error ? 'alert' : 'status'}
          className={`text-sm ${recoveryFeedback.error ? 'text-error' : 'text-secondary'}`}
        >
          {recoveryFeedback.message}
        </p>
      ) : null}
      {showInlineStop ? (
        <div className="flex items-center justify-between rounded-md border border-border bg-surface px-3 py-2">
          <span className="font-mono text-[10.5px] uppercase tracking-wider text-muted">
            {t('status.activeBackground')}
          </span>
          <button
            type="button"
            onClick={() => setConfirmStopOpen(true)}
            disabled={cancelling}
            className="inline-flex items-center gap-1.5 rounded-full border border-error/40 px-3 py-1 font-mono text-[10.5px] uppercase tracking-wider text-error transition-colors hover:bg-error/10 disabled:opacity-40"
          >
            <Square aria-hidden="true" className="size-2.5 fill-current" />
            <span>{cancelling ? '…' : t('status.stop')}</span>
          </button>
        </div>
      ) : null}
      {cancelMessage ? (
        <p className="font-mono text-[10.5px] uppercase tracking-wider text-muted">
          {cancelMessage}
        </p>
      ) : null}

      <EpisodeList
        novelId={novelId}
        initialEpisodes={episodes}
        qualityFlags={qualityFlags}
        totalCount={count}
        onWorkChanged={async () => {
          await refreshLive();
          if (workspace) router.refresh();
        }}
        onBatchDownload={batchDownload}
        onCancelBatchDownload={cancelBatchDownload}
        batchDownloading={batchProgress !== null}
        batchProgress={batchProgress}
        batchSummary={batchSummary}
        onDismissBatchSummary={() => setBatchSummary(null)}
        readingOnly
        workspace={workspace}
        readingNumber={readingNumber}
        toolbarStatus={toolbarStatus}
        emptyContent={
          discovery.isError ? (
            <div className="flex flex-wrap items-center justify-center gap-2">
              <span role="alert" className="text-error">
                {t('novel.discoverEpisodesFailed')}
              </span>
              <button
                type="button"
                className="btn-pill btn-secondary min-h-10"
                onClick={() => void discovery.refetch()}
              >
                {t('library.retry')}
              </button>
            </div>
          ) : discovery.isFetching || discovery.isPending ? (
            <span role="status">{t('novel.discoveringEpisodes')}</span>
          ) : undefined
        }
      />

      <ConfirmDialog
        open={confirmStopOpen}
        onOpenChange={setConfirmStopOpen}
        title={t('ingest.stopConfirmTitle')}
        description={t('status.confirmStop')}
        confirmLabel={t('status.stop')}
        tone="danger"
        busy={cancelling}
        onConfirm={executeStop}
      />
    </section>
  );
}
