import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';
import { Download, Languages, RotateCcw } from 'lucide-react';
import { useEffect, useId, useRef, useState, type FormEvent } from 'react';
import { ApiError, apiFetch, v2Api } from '@v2/lib/api';
import { useOnline } from '@v2/lib/offline-db';
import type { V2ReaderEpisodeResponse } from '@v2/types/api';

type Attempt = NonNullable<V2ReaderEpisodeResponse['translationAttempt']>;

const translationStatus = {
  queued: '번역 대기 중',
  processing: '번역 중',
  available: '번역 완료',
  failed: '번역 실패',
} satisfies Record<Attempt['status'], string>;

const failureLabel = {
  rate_limited: '번역 제공자의 요청 한도를 넘었습니다.',
  cancelled: '번역 요청이 취소되었습니다.',
  interrupted: '번역 작업이 중단되었습니다.',
  incomplete: '번역 결과가 완성되지 않았습니다.',
  residue_rejected: '잔여 일본어 교정이 품질 검사를 통과하지 못했습니다.',
  residue_failed: '잔여 일본어 교정을 완료하지 못했습니다.',
  translation_error: '번역 중 오류가 발생했습니다.',
  missing: '대기열에서 이 번역 요청을 찾을 수 없습니다.',
} satisfies Record<NonNullable<Attempt['failure']>, string>;

const active = (attempt?: Attempt | null) =>
  attempt?.status === 'queued' || attempt?.status === 'processing';

export function ReaderCollection({
  episode,
  novelId,
  profileId,
  fromOffline,
}: {
  episode: V2ReaderEpisodeResponse['episode'];
  novelId: string;
  profileId: string;
  fromOffline: boolean;
}) {
  const online = useOnline();
  const client = useQueryClient();
  const collecting = episode.fetchStatus === 'fetching';
  const collect = useMutation({
    networkMode: 'always',
    mutationFn: () => v2Api.collectEpisode(novelId, episode.id),
    onSettled: () =>
      Promise.all([
        client.invalidateQueries({ queryKey: ['v2', 'reader-episode', profileId, episode.id] }),
        client.invalidateQueries({ queryKey: ['v2', 'novel-detail', profileId, novelId] }),
        client.invalidateQueries({ queryKey: ['v2', 'library-index', profileId] }),
      ]),
  });
  return (
    <section className="empty-state mx-auto max-w-md" aria-label="회차 원문">
      <p className="font-semibold text-[var(--ink)]">
        {collecting || collect.isPending
          ? '원문을 수집하고 있습니다.'
          : episode.fetchStatus === 'failed'
            ? '이 회차의 원문 수집에 실패했습니다.'
            : '아직 수집된 원문이 없습니다.'}
      </p>
      {collect.error ? (
        <p role="alert" className="v2-error">
          {collect.error.message}
        </p>
      ) : null}
      {!online || fromOffline ? (
        <p>서버에 연결하면 원문을 수집할 수 있습니다.</p>
      ) : (
        <button
          type="button"
          className="v2-btn-primary mx-auto"
          disabled={collecting || collect.isPending}
          onClick={() => collect.mutate()}
        >
          <Download size={16} aria-hidden="true" />
          {collecting || collect.isPending
            ? '수집 중…'
            : episode.fetchStatus === 'failed' || collect.isError
              ? '수집 다시 시도'
              : '이 회차 원문 수집'}
        </button>
      )}
    </section>
  );
}

export function ReaderTranslation({
  data,
  profileId,
  fromOffline,
  changingEdition,
}: {
  data: V2ReaderEpisodeResponse;
  profileId: string;
  fromOffline: boolean;
  changingEdition: boolean;
}) {
  const { episode, novel, translation, translations, configuredModel, favoriteModels } = data;
  const client = useQueryClient();
  const online = useOnline();
  const dialog = useRef<HTMLDialogElement>(null);
  const heading = useId();
  const [selectedModel, setSelectedModel] = useState('');
  const [requested, setRequested] = useState<Attempt>();
  const lastAttempt = requested ?? data.translationAttempt;
  const attemptStatus = useQuery<Attempt>({
    queryKey: ['v2', 'reader-translation-status', profileId, episode.id, lastAttempt?.id],
    enabled: online && !fromOffline && active(lastAttempt),
    staleTime: Infinity,
    refetchInterval: (query) =>
      active(query.state.data ?? lastAttempt) ? (query.state.error ? 8_000 : 2_500) : false,
    queryFn: async ({ signal }) => {
      if (!lastAttempt) throw new Error('확인할 번역 요청이 없습니다.');
      const url = `/api/translations/episodes/${encodeURIComponent(episode.id)}/status?translationId=${encodeURIComponent(lastAttempt.id)}`;
      try {
        return await apiFetch<Attempt>(url, {
          cache: 'no-store',
          signal: AbortSignal.any([signal, AbortSignal.timeout(10_000)]),
        });
      } catch (error) {
        if (error instanceof ApiError && error.status === 404)
          return { ...lastAttempt, status: 'failed', failure: 'missing' } satisfies Attempt;
        throw error;
      }
    },
  });
  const attempt = attemptStatus.data ?? lastAttempt;
  const completedId = attempt?.status === 'available' ? attempt.id : undefined;
  const isDisplayed = translation?.id === completedId;
  const isWatching = active(attempt);
  const models = [...new Set([configuredModel, ...favoriteModels].filter(Boolean))];
  const model = models.includes(selectedModel) ? selectedModel : (models[0] ?? '');
  const existing =
    translation?.status === 'available' && translation.modelName === model
      ? translation
      : translations.find((edition) => edition.modelName === model);
  const request = useMutation({
    networkMode: 'always',
    mutationFn: async (modelName: string) => {
      const replacement =
        translation?.status === 'available' && translation.modelName === modelName
          ? translation
          : translations.find((edition) => edition.modelName === modelName);
      const receipt = await v2Api.requestEpisodeTranslation(episode.id, {
        modelName,
        replacesTranslationId: replacement?.id,
      });
      return {
        id: receipt.translationId,
        status: receipt.status,
        modelName,
        replacesTranslationId: replacement?.id,
        startedAt: null,
        completedAt: null,
        failure: null,
      } satisfies Attempt;
    },
    onSuccess: (receipt) => {
      setRequested(receipt);
      dialog.current?.close();
      void client.invalidateQueries({ queryKey: ['v2', 'translation-queue'] });
      void client.invalidateQueries({ queryKey: ['v2', 'inspector-queue'] });
    },
  });

  useEffect(() => {
    if (!completedId || fromOffline) return;
    void client.invalidateQueries({ queryKey: ['v2', 'reader-episode', profileId, episode.id] });
    void client.invalidateQueries({ queryKey: ['v2', 'novel-detail', profileId, novel.id] });
    void client.invalidateQueries({ queryKey: ['v2', 'library-index', profileId] });
    void client.invalidateQueries({ queryKey: ['v2', 'translation-queue'] });
  }, [client, completedId, episode.id, fromOffline, novel.id, profileId]);

  if (!online || fromOffline) return null;
  const hasEdition = translation?.status === 'available' || translations.length > 0;
  const canRequest = Boolean(episode.sourceTextJa?.trim() && model && !changingEdition);
  const action = hasEdition ? '번역 작업' : '이 회차 번역';
  const failure =
    attempt?.status === 'failed' && attempt.failure ? failureLabel[attempt.failure] : null;

  function open(preferred?: string) {
    setSelectedModel(preferred ?? '');
    request.reset();
    dialog.current?.showModal();
  }

  function submit(event: FormEvent) {
    event.preventDefault();
    if (canRequest && !isWatching && !request.isPending) request.mutate(model);
  }

  return (
    <>
      {canRequest ? (
        <button
          type="button"
          className="v2-btn-soft"
          disabled={isWatching || request.isPending}
          onClick={() => open()}
        >
          <Languages size={14} aria-hidden="true" />
          {action}
        </button>
      ) : null}
      {attempt && !(attempt.status === 'available' && isDisplayed) ? (
        <div className="flex w-full flex-wrap items-center justify-center gap-x-2 gap-y-1 text-xs text-[var(--ink-2)]">
          <p role="status" className="min-w-0 [overflow-wrap:anywhere]">
            {attemptStatus.isError && isWatching
              ? '번역 상태를 다시 확인하고 있습니다.'
              : translationStatus[attempt.status]}
            {failure ? ` · ${failure}` : null}
            {attempt.modelName ? ` · ${attempt.modelName}` : null}
          </p>
          {completedId ? (
            <Link
              className="v2-btn-soft"
              to="/reader/$episodeId"
              params={{ episodeId: episode.id }}
              search={{ primary: completedId }}
              resetScroll={false}
            >
              새 판본 열기
            </Link>
          ) : null}
          {attempt.status === 'failed' &&
          canRequest &&
          attempt.failure !== 'residue_failed' &&
          attempt.failure !== 'residue_rejected' ? (
            <button type="button" className="v2-btn-soft" onClick={() => open(attempt.modelName)}>
              <RotateCcw size={13} aria-hidden="true" />
              번역 다시 시도
            </button>
          ) : null}
        </div>
      ) : null}
      {canRequest ? (
        <dialog
          ref={dialog}
          aria-labelledby={heading}
          onCancel={(event) => {
            if (request.isPending) event.preventDefault();
          }}
          className="v2-glass-strong fixed inset-0 z-50 m-auto max-h-[min(38rem,90dvh)] w-[min(25rem,calc(100%-2rem))] overflow-y-auto rounded-2xl p-5 text-left text-[var(--ink)] backdrop:bg-black/55"
        >
          <form onSubmit={submit} className="space-y-4">
            <h2
              className="border-b border-[var(--rule)] pb-3 font-[family-name:var(--font-serif)] text-lg font-bold"
              id={heading}
            >
              {episode.episodeNumber}화 번역
            </h2>
            <label className="grid gap-2 text-sm font-semibold">
              번역 모델
              <select
                autoFocus
                value={model}
                disabled={request.isPending}
                onChange={(event) => setSelectedModel(event.target.value)}
                className="w-full min-w-0 rounded-[10px] border border-[var(--rule-strong)] bg-[var(--bg-surface)] p-2.5 text-sm"
              >
                {models.map((id) => (
                  <option key={id} value={id}>
                    {id}
                  </option>
                ))}
              </select>
            </label>
            {existing ? (
              <p className="text-sm leading-relaxed text-[var(--ink-2)]">
                번역이 완료되면 이 모델의 기존 판본을 새 판본으로 교체합니다.
              </p>
            ) : null}
            {request.error ? (
              <p role="alert" className="v2-error">
                {request.error instanceof ApiError && request.error.status === 409
                  ? '이 회차에는 이미 예약된 번역 작업이 있습니다. 번역실에서 확인할 수 있습니다.'
                  : request.error.message}
              </p>
            ) : null}
            <div className="flex flex-wrap justify-end gap-2">
              <button
                type="button"
                className="v2-btn-soft"
                disabled={request.isPending}
                onClick={() => dialog.current?.close()}
              >
                돌아가기
              </button>
              <button
                type="submit"
                className="v2-btn-primary"
                disabled={isWatching || request.isPending}
              >
                {request.isPending ? '요청 중…' : existing ? '재번역 요청' : '번역 요청'}
              </button>
            </div>
          </form>
        </dialog>
      ) : null}
    </>
  );
}
