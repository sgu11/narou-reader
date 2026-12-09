import { useMutation, useQuery } from '@tanstack/react-query';
import { liveQuery } from 'dexie';
import { ArrowDownToLine, BookOpenCheck, X } from 'lucide-react';
import { useEffect, useMemo, useRef, useState } from 'react';
import type {
  EpisodeWorkAction,
  EpisodeWorkPreview,
  EpisodeWorkSelection,
} from '../../../src/modules/translation/api/episode-work-schema';
import { MUSE_EPISODE_WORKER } from '../../../src/modules/translation/domain/episode-pipeline';
import { apiFetch } from '@v2/lib/api';
import { offlineDb, useOnline } from '@v2/lib/offline-db';
import { cacheOfflineReaderFonts } from '@v2/lib/offline-reader-fonts';
import { usePrefs } from '@v2/lib/prefs';
import type { V2NovelEpisodeRow, V2ReaderEpisodeResponse } from '@v2/types/api';

type Action = Exclude<EpisodeWorkAction, 'repair'> | 'offline';

const actions: Record<Action, { label: string; description: string; submit: string }> = {
  prepare: {
    label: '수집 후 번역',
    description: '원문을 수집하고 한국어판이 없는 회차를 번역합니다.',
    submit: '수집·번역 요청',
  },
  collect: {
    label: '원문 수집',
    description: '아직 원문이 없는 회차를 수집합니다.',
    submit: '수집 요청',
  },
  translate: {
    label: '미번역 회차 번역',
    description: '수집을 마친 회차의 첫 번역을 요청합니다.',
    submit: '번역 요청',
  },
  retranslate: {
    label: '기존 번역 재번역',
    description: '새 번역이 완성될 때까지 읽을 수 있는 기존 판본을 보존합니다.',
    submit: '재번역 요청',
  },
  offline: {
    label: '기기에 저장',
    description: '수집을 마친 회차의 현재 기본 판본을 이 기기에 저장합니다.',
    submit: '기기에 저장',
  },
};
const ranges = [10, 50, 'all'] as const;
const heading = 'font-[family-name:var(--font-serif)] text-xl font-bold leading-tight';
const labelStyle = 'flex flex-col gap-1.5 text-sm font-semibold';
const choice =
  'min-h-11 min-w-0 rounded-[9px] border border-[var(--rule-strong)] bg-[var(--bg-surface)] px-3 py-2 text-sm';
const control =
  'v2-btn-soft min-h-11 aria-pressed:border-[var(--ink)]! aria-pressed:bg-[var(--ink)]! aria-pressed:text-[var(--bg)]!';
const countFormatter = new Intl.NumberFormat('ko-KR');
const count = (value: number) => countFormatter.format(value);

export interface EpisodeWorkDraft {
  title: string;
  episodes: V2NovelEpisodeRow[];
  restrictToEpisodes: boolean;
  fixedRange?: boolean;
  action: Action;
}

interface EpisodeWorkDialogProps {
  novelId: string;
  profile: string | null;
  readingNumber: number | null;
  draft: EpisodeWorkDraft;
  onClose: () => void;
  onDone: (message: string, action: Action) => void;
}

class EpisodeWorkError extends Error {
  constructor(public readonly code?: string) {
    super(
      code === 'unsupported_model'
        ? '이 작업에서 사용할 수 없는 번역 모델입니다.'
        : code === 'plan_changed'
          ? '회차 상태가 바뀌었습니다. 갱신된 대상을 다시 확인해 주세요.'
          : code === 'active_work'
            ? '이 작품에 진행 중인 작업이 있습니다. 번역실에서 확인할 수 있습니다.'
            : '회차 작업을 요청하지 못했습니다. 다시 시도해 주세요.'
    );
  }
}

async function requestEpisodeWork<T>(
  novelId: string,
  selection: EpisodeWorkSelection,
  expected?: string,
  signal?: AbortSignal
) {
  const response = await fetch(`/api/novels/${encodeURIComponent(novelId)}/episode-work`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(expected ? { selection, expected } : { selection }),
    signal,
  });
  const body = await response.json().catch(() => null);
  if (!response.ok) throw new EpisodeWorkError(body?.code);
  if (!body) throw new EpisodeWorkError();
  return body as T;
}

function useSavedEpisodeIds(profile: string | null) {
  const [snapshot, setSnapshot] = useState<{ ids?: Set<string>; failed?: true }>();
  useEffect(() => {
    if (!profile) return;
    const subscription = liveQuery(() =>
      offlineDb.downloadedEpisodes.where('profileId').equals(profile).primaryKeys()
    ).subscribe({
      next: (keys) => setSnapshot({ ids: new Set(keys.map(([, episode]) => episode)) }),
      error: () => setSnapshot({ failed: true }),
    });
    return () => subscription.unsubscribe();
  }, [profile]);
  return snapshot;
}

function summarizeOffline({
  saved,
  skipped,
  failed,
  stopped,
}: {
  saved: number;
  skipped: number;
  failed: number;
  stopped: 'cancelled' | 'quota' | 'offline' | null;
}) {
  const stats = [
    `${count(saved)}화 저장`,
    skipped ? `${count(skipped)}화 이미 저장됨` : '',
    failed ? `${count(failed)}화 실패` : '',
  ].filter(Boolean);
  const prefix = {
    cancelled: '저장을 중지했습니다.',
    quota: '저장 공간이 부족해 중지했습니다.',
    offline: '네트워크 연결이 끊겨 저장을 중지했습니다.',
  };
  return stopped ? `${prefix[stopped]} ${stats.join(' · ')}` : stats.join(' · ');
}

export function EpisodeWorkDialog({
  novelId,
  profile,
  readingNumber,
  draft,
  onClose,
  onDone,
}: EpisodeWorkDialogProps) {
  const dialog = useRef<HTMLDialogElement>(null);
  const online = useOnline();
  const { readerFont } = usePrefs();
  const [action, setAction] = useState<Action>(draft.action);
  const [limit, setLimit] = useState<EpisodeWorkSelection['limit']>(draft.fixedRange ? 'all' : 10);
  const [onlyAfter, setOnlyAfter] = useState(false);
  const [modelName, setModelName] = useState('');
  const [reasoning, setReasoning] = useState<'default' | 'low'>('default');
  const [onlyKorean, setOnlyKorean] = useState(false);
  const [progress, setProgress] = useState(0);
  const savedEpisodes = useSavedEpisodeIds(action === 'offline' ? profile : null);
  const downloadController = useRef<AbortController | null>(null);

  useEffect(() => {
    const modal = dialog.current;
    modal?.showModal();
    return () => {
      downloadController.current?.abort();
      modal?.close();
    };
  }, []);

  const selectedIds = useMemo(
    () => (draft.restrictToEpisodes ? draft.episodes.map(({ id }) => id) : undefined),
    [draft]
  );
  const after = onlyAfter ? (readingNumber ?? undefined) : undefined;
  const translates = action === 'prepare' || action === 'translate' || action === 'retranslate';
  const selection: EpisodeWorkSelection | null =
    action === 'offline'
      ? null
      : {
          action,
          limit,
          after,
          episodeIds: selectedIds,
          ...(translates ? { modelName: modelName || undefined, reasoning } : {}),
        };
  const scopeTooLarge = Boolean(selectedIds && selectedIds.length > 20_000);
  const previewQuery = useQuery({
    queryKey: ['v2', 'episode-work-preview', profile, novelId, selection],
    queryFn: ({ signal }) =>
      requestEpisodeWork<EpisodeWorkPreview>(novelId, selection!, undefined, signal),
    networkMode: 'always',
    enabled: online && selection !== null && !scopeTooLarge,
    placeholderData: (previous, query) => (query?.queryKey[3] === novelId ? previous : undefined),
    staleTime: 0,
    refetchOnWindowFocus: false,
    retry: false,
  });
  const localTargets = useMemo(() => {
    if (action !== 'offline' || !savedEpisodes?.ids) return;
    const scope = draft.episodes.filter(
      (episode) => after === undefined || episode.episodeNumber > after
    );
    const eligible = scope.filter(
      ({ id, fetchStatus, translationStatus }) =>
        fetchStatus === 'fetched' &&
        (!onlyKorean || translationStatus === 'available') &&
        !savedEpisodes.ids?.has(id)
    );
    const targets = limit === 'all' ? eligible : eligible.slice(0, limit);
    return { targets, available: eligible.length, excluded: scope.length - eligible.length };
  }, [action, after, draft, limit, onlyKorean, savedEpisodes]);

  const preview =
    online && !previewQuery.isFetching && !previewQuery.isPlaceholderData && !previewQuery.isError
      ? previewQuery.data
      : undefined;
  const worker = previewQuery.data;
  const availableModels = worker?.availableModels ?? [];
  const defaultModel = modelName ? availableModels[0] : worker?.model;
  const customModels =
    modelName && !availableModels.includes(modelName)
      ? [modelName, ...availableModels]
      : availableModels.filter((model) => model === modelName || model !== defaultModel);
  const submit = useMutation({
    networkMode: 'always',
    mutationFn: ({ planned, expected }: { planned: EpisodeWorkSelection; expected: string }) =>
      requestEpisodeWork<{ queued: number }>(novelId, planned, expected),
    onSuccess: ({ queued }) =>
      onDone(
        queued ? `${count(queued)}화의 작업을 요청했습니다.` : '처리할 회차가 없습니다.',
        action
      ),
    onError: (error) => {
      if (error instanceof EpisodeWorkError && error.code === 'plan_changed')
        void previewQuery.refetch();
    },
  });
  const download = useMutation({
    networkMode: 'always',
    mutationFn: async ({ targets, owner }: { targets: V2NovelEpisodeRow[]; owner: string }) => {
      const controller = new AbortController();
      downloadController.current = controller;
      const { signal } = controller;
      let saved = 0;
      let skipped = 0;
      let failed = 0;
      let stopped: 'quota' | 'offline' | null = null;

      setProgress(0);
      try {
        for (const { id } of targets) {
          if (signal.aborted) break;
          if (!navigator.onLine) {
            stopped = 'offline';
            break;
          }
          try {
            const alreadySaved = await offlineDb.downloadedEpisodes
              .where('[profileId+episodeId]')
              .equals([owner, id])
              .count();
            if (alreadySaved) {
              skipped++;
              continue;
            }
            const data = await apiFetch<V2ReaderEpisodeResponse>(
              `/api/v2/reader/episodes/${encodeURIComponent(id)}`,
              { signal }
            );
            if (signal.aborted) break;
            if (
              data.novel.id !== novelId ||
              data.episode.id !== id ||
              !data.episode.sourceTextJa?.trim() ||
              (onlyKorean &&
                (data.translation?.status !== 'available' ||
                  !data.translation.translatedText?.trim()))
            ) {
              failed++;
              continue;
            }
            await offlineDb.downloadedEpisodes.put({
              profileId: owner,
              episodeId: id,
              novelId,
              edition: 'default',
              savedAt: Date.now(),
              data: { ...data, progress: null },
            });
            saved++;
          } catch (error) {
            if (signal.aborted) break;
            failed++;
            if (error instanceof Error && error.name === 'QuotaExceededError') {
              stopped = 'quota';
              break;
            }
          } finally {
            setProgress((processed) => processed + 1);
          }
        }
        if (saved) void cacheOfflineReaderFonts(readerFont);
        return {
          saved,
          skipped,
          failed,
          stopped: signal.aborted ? ('cancelled' as const) : stopped,
        };
      } finally {
        downloadController.current = null;
      }
    },
    onSuccess: (result) => onDone(summarizeOffline(result), 'offline'),
  });

  const busy = submit.isPending || download.isPending;
  const targets = action === 'offline' ? localTargets?.targets.length : preview?.total;
  const numbers =
    action === 'offline'
      ? localTargets?.targets.slice(0, 8).map(({ episodeNumber }) => episodeNumber)
      : preview?.numbers;
  const available = action === 'offline' ? localTargets?.available : preview?.available;
  const excluded = action === 'offline' ? localTargets?.excluded : preview?.excluded;
  const requestReady = Boolean(online && !busy && targets && (action !== 'offline' || profile));
  const currentAction = actions[action];
  return (
    <dialog
      ref={dialog}
      aria-labelledby="episode-work-title"
      aria-describedby="episode-work-scope"
      onCancel={(event) => {
        event.preventDefault();
        if (!busy) onClose();
      }}
      className="v2-glass-strong fixed inset-0 z-50 m-auto max-h-[calc(100dvh-1.5rem)] w-[min(35rem,calc(100%-1.5rem))] overflow-hidden rounded-[18px] border-[var(--rule-strong)]! p-0 text-[var(--ink)] backdrop:bg-black/55"
    >
      <div className="flex max-h-[calc(100dvh-1.5rem)] min-h-0 flex-col">
        <header className="flex shrink-0 items-start justify-between gap-3 border-b border-[var(--rule)] px-4 py-3.5 sm:px-5">
          <div className="min-w-0">
            <h2 id="episode-work-title" className={heading}>
              회차 작업
            </h2>
            <p id="episode-work-scope" className="tnum mt-1 text-sm text-[var(--ink-2)]">
              {draft.title}
            </p>
          </div>
          <button
            type="button"
            className="v2-btn-soft size-11 shrink-0 p-0!"
            aria-label="닫기"
            disabled={busy}
            onClick={onClose}
          >
            <X size={18} aria-hidden="true" />
          </button>
        </header>
        <div className="min-h-0 overflow-y-auto overscroll-contain px-4 py-4 sm:px-5">
          <fieldset disabled={busy} className="grid gap-3.5">
            <label className={labelStyle}>
              작업 종류
              <select
                className={choice}
                value={action}
                onChange={(event) => {
                  submit.reset();
                  setAction(event.target.value as Action);
                }}
              >
                {Object.entries(actions).map(([value, { label }]) => (
                  <option key={value} value={value}>
                    {label}
                  </option>
                ))}
              </select>
            </label>
            <p className="-mt-2 text-sm text-[var(--ink-2)]">{currentAction.description}</p>
            {!draft.fixedRange ? (
              <div className="grid gap-2">
                <div role="group" aria-label="작업 회차 수" className="flex flex-wrap gap-2">
                  {ranges.map((range) => (
                    <button
                      key={range}
                      type="button"
                      className={control}
                      aria-pressed={limit === range}
                      onClick={() => setLimit(range)}
                    >
                      {range === 'all' ? '전체' : `앞 ${range}화`}
                    </button>
                  ))}
                </div>
                {readingNumber != null ? (
                  <label className="flex min-h-10 items-center gap-2 text-sm">
                    <input
                      type="checkbox"
                      className="size-4 accent-[var(--ink)]"
                      checked={onlyAfter}
                      onChange={(event) => setOnlyAfter(event.target.checked)}
                    />
                    {count(readingNumber)}화 다음부터
                  </label>
                ) : null}
              </div>
            ) : null}
            {translates ? (
              <div className="grid gap-2 sm:grid-cols-[minmax(0,1fr)_auto]">
                {availableModels.length > 1 && !worker?.modelLocked ? (
                  <label className={labelStyle}>
                    번역 모델
                    <select
                      className={choice}
                      value={modelName}
                      onChange={(event) => {
                        submit.reset();
                        setModelName(event.target.value);
                      }}
                    >
                      <option value="">
                        {defaultModel ? `기본 모델 · ${defaultModel}` : '기본 모델'}
                      </option>
                      {customModels.map((model) => (
                        <option key={model} value={model}>
                          {model}
                        </option>
                      ))}
                    </select>
                  </label>
                ) : worker?.model ? (
                  <div className="min-w-0 text-sm">
                    <p className="font-semibold">번역 모델</p>
                    <p className="mt-1 break-all text-[var(--ink-2)]">{worker.model}</p>
                  </div>
                ) : null}
                <label className={labelStyle}>
                  추론 수준
                  <select
                    className={choice}
                    value={reasoning}
                    onChange={(event) => {
                      submit.reset();
                      setReasoning(event.target.value === 'low' ? 'low' : 'default');
                    }}
                  >
                    <option value="default">기본값</option>
                    <option value="low">낮음</option>
                  </select>
                </label>
                {reasoning === 'low' && worker?.model === MUSE_EPISODE_WORKER ? (
                  <p className="text-xs text-[var(--ink-2)] sm:col-span-2">
                    Muse는 모델 기본 추론 설정을 사용합니다.
                  </p>
                ) : null}
              </div>
            ) : null}
            {action === 'offline' ? (
              <label className="flex min-h-10 items-center gap-2 text-sm">
                <input
                  type="checkbox"
                  className="size-4 accent-[var(--ink)]"
                  checked={onlyKorean}
                  onChange={(event) => setOnlyKorean(event.target.checked)}
                />
                번역 완료분만 저장
              </label>
            ) : null}
          </fieldset>
          <div
            className="tnum mt-4 rounded-xl border border-[var(--rule)] bg-[var(--bg-subtle)] p-3 text-sm"
            role="status"
            aria-live="polite"
          >
            {download.isPending ? (
              <div className="grid gap-2">
                <p>
                  저장 처리 {count(progress)}/{count(download.variables?.targets.length ?? 0)}화
                </p>
                <progress
                  aria-label="오프라인 저장 진행"
                  className="w-full accent-[var(--ink)]"
                  value={progress}
                  max={download.variables?.targets.length ?? 1}
                />
              </div>
            ) : !online ? (
              '네트워크에 다시 연결해 주세요.'
            ) : action !== 'offline' && scopeTooLarge ? (
              '한 번에 지정할 수 있는 회차는 최대 20,000화입니다. 검색 범위를 줄이거나 작품 전체로 작업해 주세요.'
            ) : action === 'offline' && savedEpisodes?.failed ? (
              '이 기기의 저장소를 읽을 수 없습니다.'
            ) : action !== 'offline' && previewQuery.isError ? (
              <div className="flex flex-wrap items-center justify-between gap-2">
                <p>{previewQuery.error.message}</p>
                <button
                  type="button"
                  className="v2-btn-soft"
                  onClick={() => void previewQuery.refetch()}
                >
                  다시 확인
                </button>
              </div>
            ) : targets == null ? (
              '작업 대상을 확인하는 중…'
            ) : (
              <>
                <p className="font-semibold">
                  {targets ? `실행 대상 ${count(targets)}화` : '조건에 맞는 작업 대상이 없습니다.'}
                </p>
                <p className="mt-1 text-[var(--ink-2)]">
                  가능한 회차 {count(available ?? 0)}화 · 제외 {count(excluded ?? 0)}화
                  {preview?.busy ? ` · 이미 작업 중 ${count(preview.busy)}화 포함` : ''}
                </p>
                {action === 'prepare' && targets > 0 && preview ? (
                  <p className="mt-1 text-[var(--ink-2)]">
                    원문 수집 {count(preview.collect)}화 · 첫 번역 {count(preview.translate)}화
                  </p>
                ) : null}
                {numbers?.length ? (
                  <p className="mt-1 break-words text-[var(--ink-2)]">
                    {numbers.map((number) => `${count(number)}화`).join(', ')}
                    {targets > numbers.length ? ` 외 ${count(targets - numbers.length)}화` : ''}
                  </p>
                ) : null}
              </>
            )}
          </div>
          {submit.error || download.error ? (
            <p role="alert" className="mt-3 border-l-2 border-[var(--shu)] pl-3 text-sm">
              {(submit.error ?? download.error)?.message}
            </p>
          ) : null}
        </div>
        <footer className="flex shrink-0 flex-wrap justify-end gap-2 border-t border-[var(--rule)] px-4 py-3 sm:px-5">
          <button
            type="button"
            className="v2-btn-soft min-h-11"
            disabled={submit.isPending}
            onClick={download.isPending ? () => downloadController.current?.abort() : onClose}
          >
            {download.isPending ? '저장 중지' : '취소'}
          </button>
          <button
            type="button"
            className="v2-btn-primary min-h-11"
            disabled={!requestReady}
            onClick={() => {
              if (!requestReady) return;
              if (action === 'offline' && localTargets && profile) {
                download.mutate({ targets: localTargets.targets, owner: profile });
              } else if (selection && preview?.signature) {
                submit.mutate({ planned: selection, expected: preview.signature });
              }
            }}
          >
            {action === 'offline' ? (
              <ArrowDownToLine size={16} aria-hidden="true" />
            ) : (
              <BookOpenCheck size={16} aria-hidden="true" />
            )}
            {busy ? '처리 중…' : currentAction.submit}
          </button>
        </footer>
      </div>
    </dialog>
  );
}
