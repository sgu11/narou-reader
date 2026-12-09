import { useMutation, useQueryClient } from '@tanstack/react-query';
import { ArrowUpRight, Bookmark, RefreshCw } from 'lucide-react';
import { useEffect, useRef } from 'react';
import { ApiError, apiFetch } from '@v2/lib/api';
import { bootstrapKey, useOnline } from '@v2/lib/offline-db';
import type { V2NovelDetailResponse } from '@v2/types/api';

const actionClass =
  'inline-flex min-h-10 items-center gap-1.5 rounded-lg px-2 text-sm font-semibold text-[var(--ink-2)] hover:bg-[var(--bg-subtle)] hover:text-[var(--ink)] focus-visible:outline-2 focus-visible:outline-offset-2 disabled:cursor-not-allowed disabled:opacity-50';

export function NovelActions({
  novel,
  episodesVisible,
}: {
  novel: V2NovelDetailResponse['novel'];
  episodesVisible: boolean;
}) {
  const { novelId, sourceUrl, isSubscribed, totalEpisodes } = novel;
  const online = useOnline();
  const queryClient = useQueryClient();
  const pathId = encodeURIComponent(novelId);
  const checkedCount = useRef<number | null>(null);

  function refreshNovel() {
    return Promise.all([
      queryClient.invalidateQueries({
        queryKey: ['v2', 'novel-detail'],
        predicate: ({ queryKey }) => queryKey[3] === novelId,
      }),
      queryClient.invalidateQueries({ queryKey: ['v2', 'library-index'] }),
      queryClient.invalidateQueries({ queryKey: bootstrapKey }),
    ]);
  }

  const subscription = useMutation({
    networkMode: 'always',
    mutationFn: async (subscribe: boolean) => {
      try {
        await apiFetch(`/api/library/${pathId}/subscribe`, {
          method: subscribe ? 'POST' : 'DELETE',
        });
      } catch (error) {
        if (subscribe || !(error instanceof ApiError) || error.status !== 404) throw error;
      }
      return subscribe;
    },
    onSuccess: refreshNovel,
  });
  const refresh = useMutation({
    networkMode: 'always',
    mutationFn: () => apiFetch(`/api/novels/${pathId}/episodes?refresh=1`, { method: 'POST' }),
    onSuccess: async () => {
      await Promise.all([
        refreshNovel(),
        queryClient.invalidateQueries({ queryKey: ['v2', 'reader-episode'] }),
      ]);
    },
  });
  const { mutate: acknowledge } = useMutation({
    networkMode: 'always',
    retry: (failures, error) =>
      failures < 1 && (!(error instanceof ApiError) || error.status >= 500),
    mutationFn: (count: number) =>
      apiFetch<{ changed: boolean }>(`/api/v2/novels/${pathId}/episodes/checked`, {
        method: 'POST',
        body: JSON.stringify({ totalEpisodes: count }),
      }),
    onSuccess: ({ changed }) => (changed ? refreshNovel() : undefined),
  });

  useEffect(() => {
    if (!episodesVisible || !isSubscribed || !online) {
      checkedCount.current = null;
      return;
    }
    if (checkedCount.current === totalEpisodes) return;
    checkedCount.current = totalEpisodes;
    acknowledge(totalEpisodes);
  }, [acknowledge, episodesVisible, isSubscribed, online, totalEpisodes]);

  const busy = refresh.isPending || subscription.isPending;
  const error = subscription.error ?? refresh.error;
  const result = refresh.isSuccess
    ? '최신 목차를 불러왔습니다.'
    : subscription.isSuccess
      ? subscription.data
        ? '작품을 구독했습니다.'
        : '작품 구독을 해제했습니다.'
      : null;

  return (
    <div className="min-w-0 border-t border-[var(--rule)] pt-1.5">
      <div className="flex flex-wrap items-center gap-x-2" role="group" aria-label="작품 관리">
        {sourceUrl && /^https?:\/\//i.test(sourceUrl) ? (
          <a href={sourceUrl} target="_blank" rel="noreferrer" className={actionClass}>
            원본 사이트 <ArrowUpRight size={15} aria-hidden="true" />
          </a>
        ) : null}
        <button
          type="button"
          className={actionClass}
          disabled={!online || busy}
          onClick={() => {
            subscription.reset();
            refresh.mutate();
          }}
        >
          <RefreshCw
            size={14}
            aria-hidden="true"
            className={refresh.isPending ? 'motion-safe:animate-spin' : undefined}
          />
          {refresh.isPending ? '목차 갱신 중…' : '목차 갱신'}
        </button>
        <button
          type="button"
          className={actionClass}
          disabled={!online || busy}
          onClick={() => {
            refresh.reset();
            subscription.mutate(!isSubscribed);
          }}
        >
          <Bookmark size={14} fill={isSubscribed ? 'currentColor' : 'none'} aria-hidden="true" />
          {subscription.isPending ? '구독 변경 중…' : isSubscribed ? '구독 해제' : '구독하기'}
        </button>
      </div>
      {error ? (
        <p role="alert" className="mt-1 rounded-lg bg-[var(--shu-soft)] px-3 py-2 text-sm">
          {error.message}
        </p>
      ) : result ? (
        <p role="status" className="mt-1 text-sm text-[var(--ink-2)]">
          {result}
        </p>
      ) : null}
    </div>
  );
}
