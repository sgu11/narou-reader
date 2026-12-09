import { useMutation, useQuery } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';
import { useLayoutEffect, useRef, useState, type FormEvent } from 'react';
import { ApiError, v2Api } from '@v2/lib/api';
import { readerEpisodeOptions, useOnline } from '@v2/lib/offline-db';
import type {
  V2NovelDetailResponse,
  V2NovelEpisodeRow,
  V2ReaderEpisodeResponse,
} from '@v2/types/api';

type Edition = V2ReaderEpisodeResponse['translations'][number];
type ConfirmAction =
  | { kind: 'discardEdition'; episode: V2NovelEpisodeRow; edition: Edition }
  | { kind: 'discardModel'; modelName: string }
  | { kind: 'discardAll' }
  | { kind: 'retranslateAll' };
type TranslationAction =
  | ConfirmAction
  | { kind: 'request'; episode: V2NovelEpisodeRow; modelName: string; previousId?: string };

async function executeAction(novelId: string, action: TranslationAction) {
  switch (action.kind) {
    case 'request': {
      const result = await v2Api.requestEpisodeTranslation(action.episode.id, {
        modelName: action.modelName,
        replacesTranslationId: action.previousId,
      });
      return result.reused
        ? `${action.episode.episodeNumber}화에 이미 요청된 작업이 있습니다.`
        : `${action.episode.episodeNumber}화의 번역을 요청했습니다.`;
    }
    case 'retranslateAll': {
      const result = await v2Api.retranslateNovel(novelId);
      if (result.reused) return '이미 진행 중인 번역 세션이 있습니다.';
      const count = result.total ?? result.queued ?? 0;
      return count ? `${count}화의 재번역을 요청했습니다.` : '재번역할 회차가 없습니다.';
    }
    case 'discardEdition':
      return removedMessage(
        await v2Api.discardEpisodeEdition(action.episode.id, action.edition.id)
      );
    case 'discardModel':
      return removedMessage(
        await v2Api.discardNovelTranslations(novelId, { modelName: action.modelName })
      );
    case 'discardAll':
      return removedMessage(await v2Api.discardNovelTranslations(novelId, { all: true }));
  }
}

function removedMessage({ deletedCount }: { deletedCount: number }) {
  return deletedCount ? `번역판 ${deletedCount}개를 삭제했습니다.` : '삭제할 번역판이 없습니다.';
}

export function TranslationManagement({
  detail,
  profile,
  refresh,
}: {
  detail: V2NovelDetailResponse;
  profile: string | null;
  refresh: () => Promise<unknown>;
}) {
  const { novel, episodes, activeSession, translatedByModel } = detail;
  const preferred =
    episodes.find(({ id }) => id === novel.currentEpisodeId) ??
    episodes.find(({ translationStatus }) => translationStatus === 'available') ??
    episodes[0];
  const [selectedId, setSelectedId] = useState(preferred?.id);
  const [number, setNumber] = useState(preferred?.episodeNumber.toString() ?? '');
  const [invalidEpisode, setInvalidEpisode] = useState(false);
  const [archiveModel, setArchiveModel] = useState('');
  const [confirmation, setConfirmation] = useState<ConfirmAction | null>(null);
  const online = useOnline();
  const selected = episodes.find(({ id }) => id === selectedId);
  const mutation = useMutation({
    networkMode: 'always',
    mutationFn: (action: TranslationAction) => executeAction(novel.novelId, action),
    onSuccess: async () => {
      setConfirmation(null);
      await refresh();
    },
  });
  const disabled = !online || mutation.isPending;
  const novelWorking = Boolean(activeSession) || novel.activeTranslationCount > 0;
  const modelAvailable = translatedByModel.some(({ modelName }) => modelName === archiveModel);
  const error =
    mutation.error instanceof ApiError && mutation.error.status === 409
      ? '이미 번역 작업이 진행 중입니다. 작업이 끝난 뒤 다시 시도해 주세요.'
      : mutation.error?.message;

  function viewEpisode(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const target = episodes.find(({ episodeNumber }) => episodeNumber === Number(number));
    setInvalidEpisode(!target);
    if (target) {
      mutation.reset();
      setSelectedId(target.id);
    }
  }

  function confirm(action: ConfirmAction) {
    mutation.reset();
    setConfirmation(action);
  }

  return (
    <section className="space-y-3 border-t border-[var(--rule)] pt-4" aria-label="번역 보관함">
      <h2 className="font-[family-name:var(--font-serif)] text-lg font-bold">번역 보관함</h2>
      {!online ? <p className="text-sm">번역 작업은 온라인에서 할 수 있습니다.</p> : null}
      {error && !confirmation ? (
        <p className="v2-error" role="alert">
          {error}
        </p>
      ) : null}
      {mutation.data ? (
        <p className="text-sm text-[var(--jade)]" role="status">
          {mutation.data}
        </p>
      ) : null}
      {episodes.length ? (
        <form className="flex flex-wrap items-end gap-2" onSubmit={viewEpisode}>
          <label className="flex flex-col gap-1 text-sm font-semibold">
            회차 번호
            <input
              className="sort-sel tnum w-28"
              type="number"
              inputMode="numeric"
              min={1}
              step={1}
              required
              value={number}
              readOnly={mutation.isPending}
              onChange={(event) => {
                setNumber(event.target.value);
                setInvalidEpisode(false);
              }}
            />
          </label>
          <button type="submit" className="v2-btn-soft" disabled={mutation.isPending}>
            판본 보기
          </button>
        </form>
      ) : null}
      {invalidEpisode ? (
        <p className="v2-error" role="alert">
          해당 번호의 회차가 없습니다.
        </p>
      ) : null}
      {selected ? (
        <EpisodeEditions
          key={selected.id}
          episode={selected}
          profile={profile}
          disabled={disabled}
          online={online}
          onRequest={(action) => mutation.mutate(action)}
          onDiscard={(edition) => confirm({ kind: 'discardEdition', episode: selected, edition })}
        />
      ) : null}
      {novel.translatedEpisodes > 0 ? (
        <details className="rounded-[10px] border border-[var(--rule)] p-3">
          <summary className="cursor-pointer text-sm font-semibold">작품 단위 작업</summary>
          {novelWorking ? (
            <p className="mt-2 text-sm">
              현재 번역 작업이 끝난 뒤 작품 단위 작업을 할 수 있습니다.
            </p>
          ) : null}
          <div className="mt-3 flex flex-wrap items-end gap-2">
            <label className="flex min-w-0 max-w-full flex-col gap-1 text-sm font-semibold">
              보관 모델
              <select
                className="sort-sel max-w-full"
                value={modelAvailable ? archiveModel : ''}
                onChange={(event) => setArchiveModel(event.target.value)}
              >
                <option value="">모델 선택</option>
                {translatedByModel.map(({ modelName, translatedEpisodes }) => (
                  <option key={modelName} value={modelName}>
                    {modelName} · {translatedEpisodes.toLocaleString('ko-KR')}화
                  </option>
                ))}
              </select>
            </label>
            <button
              type="button"
              className="v2-btn-soft text-[var(--shu)]!"
              disabled={disabled || novelWorking || !modelAvailable}
              onClick={() => confirm({ kind: 'discardModel', modelName: archiveModel })}
            >
              선택 모델 번역 삭제
            </button>
          </div>
          <div className="mt-3 flex flex-wrap gap-2">
            <button
              type="button"
              className="v2-btn-soft"
              disabled={disabled || novelWorking}
              onClick={() => confirm({ kind: 'retranslateAll' })}
            >
              기존 번역 일괄 재번역
            </button>
            <button
              type="button"
              className="v2-btn-soft text-[var(--shu)]!"
              disabled={disabled || novelWorking}
              onClick={() => confirm({ kind: 'discardAll' })}
            >
              작품 전체 번역 삭제
            </button>
          </div>
        </details>
      ) : null}
      {confirmation ? (
        <TranslationConfirmation
          action={confirmation}
          novelTitle={novel.titleKo || novel.titleJa}
          error={error}
          pending={mutation.isPending}
          online={online}
          blocked={confirmation.kind !== 'discardEdition' && novelWorking}
          onCancel={() => {
            mutation.reset();
            setConfirmation(null);
          }}
          onConfirm={() => mutation.mutate(confirmation)}
        />
      ) : null}
    </section>
  );
}

function EpisodeEditions({
  episode,
  profile,
  disabled,
  online,
  onRequest,
  onDiscard,
}: {
  episode: V2NovelEpisodeRow;
  profile: string | null;
  disabled: boolean;
  online: boolean;
  onRequest: (action: Extract<TranslationAction, { kind: 'request' }>) => void;
  onDiscard: (edition: Edition) => void;
}) {
  const [model, setModel] = useState('');
  const query = useQuery({
    ...readerEpisodeOptions(profile, episode.id),
    enabled: online && profile !== null,
  });
  const data = query.data;
  const models = data ? [...new Set([data.configuredModel, ...data.favoriteModels])] : [];
  const modelName = models.includes(model) ? model : (models[0] ?? '');
  const previousId =
    data?.translation?.status === 'available' && data.translation.modelName === modelName
      ? data.translation.id
      : data?.translations.find((edition) => edition.modelName === modelName)?.id;
  const attemptStatus = data?.translationAttempt?.status ?? data?.translation?.status;
  const working = attemptStatus === 'queued' || attemptStatus === 'processing';
  const busy = disabled || working || query.isError || data?.fromOffline === true;

  return (
    <div className="space-y-3 rounded-[10px] border border-[var(--rule)] p-3">
      <h3 className="text-sm font-bold">
        {episode.episodeNumber}화
        {episode.titleKo || episode.titleJa ? ` · ${episode.titleKo || episode.titleJa}` : ''}
      </h3>
      {query.error ? (
        <p className="v2-error" role="alert">
          {query.error.message}
        </p>
      ) : null}
      {online && query.isPending ? <p role="status">판본을 불러오는 중…</p> : null}
      {data?.fromOffline ? (
        <p className="text-sm">저장된 판본입니다. 서버에 연결되면 관리할 수 있습니다.</p>
      ) : null}
      {data ? (
        <>
          {data.translations.length ? (
            <ul className="divide-y divide-[var(--rule)]">
              {data.translations.map((edition) => (
                <li
                  key={edition.id}
                  className="flex flex-wrap items-center justify-between gap-2 py-2"
                >
                  <div className="min-w-0">
                    <p className="break-all text-sm font-semibold">
                      {edition.modelName}
                      {edition.isCanonical ? ' · 대표' : ''}
                    </p>
                    {edition.completedAt ? (
                      <time
                        className="tnum text-xs text-[var(--ink-2)]"
                        dateTime={edition.completedAt}
                      >
                        {new Date(edition.completedAt).toLocaleString('ko-KR')}
                      </time>
                    ) : null}
                  </div>
                  <div className="flex gap-2">
                    <Link
                      to="/reader/$episodeId"
                      params={{ episodeId: episode.id }}
                      search={{ primary: edition.id }}
                      className="v2-btn-soft"
                    >
                      판본 읽기
                    </Link>
                    <button
                      type="button"
                      className="v2-btn-soft text-[var(--shu)]!"
                      disabled={busy}
                      onClick={() => onDiscard(edition)}
                    >
                      판본 삭제
                    </button>
                  </div>
                </li>
              ))}
            </ul>
          ) : (
            <p className="text-sm text-[var(--ink-2)]">저장된 번역판이 없습니다.</p>
          )}
          {working ? (
            <p className="text-sm">이 회차의 번역이 대기 중이거나 진행 중입니다.</p>
          ) : null}
          {data.episode.sourceTextJa ? (
            <div className="flex flex-wrap items-end gap-2">
              <label className="flex min-w-0 max-w-full flex-col gap-1 text-sm font-semibold">
                번역 모델
                <select
                  className="sort-sel max-w-full"
                  value={modelName}
                  disabled={busy}
                  onChange={(event) => setModel(event.target.value)}
                >
                  {models.map((name) => (
                    <option key={name}>{name}</option>
                  ))}
                </select>
              </label>
              <button
                type="button"
                className="v2-btn-soft"
                disabled={busy || !modelName}
                onClick={() =>
                  onRequest({
                    kind: 'request',
                    episode,
                    modelName,
                    previousId,
                  })
                }
              >
                {data.translations.length ? '이 회차 재번역' : '이 회차 번역'}
              </button>
            </div>
          ) : (
            <p className="text-sm text-[var(--ink-2)]">
              이 회차의 원문을 수집하면 번역할 수 있습니다.
            </p>
          )}
        </>
      ) : null}
    </div>
  );
}

function TranslationConfirmation({
  action,
  novelTitle,
  error,
  pending,
  online,
  blocked,
  onCancel,
  onConfirm,
}: {
  action: ConfirmAction;
  novelTitle: string;
  error?: string;
  pending: boolean;
  online: boolean;
  blocked: boolean;
  onCancel: () => void;
  onConfirm: () => void;
}) {
  const dialogRef = useRef<HTMLDialogElement>(null);
  useLayoutEffect(() => {
    const dialog = dialogRef.current!;
    dialog.showModal();
    return () => dialog.close();
  }, []);

  const retranslate = action.kind === 'retranslateAll';
  const scope =
    action.kind === 'discardEdition'
      ? `${action.episode.episodeNumber}화의 ${action.edition.modelName} 판본`
      : action.kind === 'discardModel'
        ? `《${novelTitle}》의 ${action.modelName} 번역`
        : `《${novelTitle}》의 전체 번역`;
  return (
    <dialog
      ref={dialogRef}
      aria-label={retranslate ? '일괄 재번역 확인' : '번역 삭제 확인'}
      onCancel={(event) => {
        event.preventDefault();
        if (!pending) onCancel();
      }}
      className="v2-glass-strong fixed inset-0 m-auto w-[min(28rem,calc(100%-2rem))] rounded-[16px] p-4 text-[var(--ink)] backdrop:bg-black/55"
    >
      <p className="break-words text-sm leading-relaxed">
        {retranslate
          ? `《${novelTitle}》에서 이미 번역된 회차를 기본 세션 모델로 다시 번역합니다.`
          : `${scope}을 영구 삭제합니다.`}
      </p>
      {error || blocked ? (
        <p className="v2-error mt-2" role="alert">
          {error ?? '현재 번역 작업이 끝난 뒤 다시 시도해 주세요.'}
        </p>
      ) : null}
      <div className="mt-4 flex justify-end gap-2">
        <button
          type="button"
          autoFocus
          className="v2-btn-soft"
          disabled={pending}
          onClick={onCancel}
        >
          취소
        </button>
        <button
          type="button"
          className={retranslate ? 'v2-btn-primary' : 'v2-btn-danger disabled:opacity-50'}
          disabled={pending || !online || blocked}
          onClick={onConfirm}
        >
          {pending ? '처리 중…' : retranslate ? '재번역 요청' : '삭제'}
        </button>
      </div>
    </dialog>
  );
}
