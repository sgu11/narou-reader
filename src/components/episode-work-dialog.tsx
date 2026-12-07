'use client';

import { useEffect, useMemo, useRef, useState } from 'react';
import { Dialog, DialogContent, DialogDescription, DialogTitle } from '@/components/ui/dialog';
import { useTranslation } from '@/lib/i18n/client';
import { isOfflineEpisodeOutdated, type BatchDownloadMode } from '@/lib/offline/batch-download';
import type { OfflineEpisode } from '@/lib/offline/types';
import type {
  EpisodeWorkAction,
  EpisodeWorkPreview,
  EpisodeWorkSelection,
} from '@/modules/translation/api/episode-work-schema';
import { MUSE_EPISODE_WORKER } from '@/modules/translation/domain/episode-pipeline';
import type { Episode } from './episode-list-row';

type Action = EpisodeWorkAction | 'offline';
const actions = ['prepare', 'collect', 'translate', 'offline', 'retranslate', 'repair'] as const;
const ranges = [10, 50, 'all'] as const;
const descriptions = {
  prepare: 'episodeWork.usePrepare',
  collect: 'episodeWork.useCollect',
  translate: 'episodeWork.useTranslate',
  offline: 'episodeWork.useOffline',
  retranslate: 'episodeWork.useRetranslate',
  repair: 'episodeWork.useRepair',
} as const;

export interface EpisodeWorkDraft {
  action: Action;
  episodeIds?: string[];
  fixedRange?: boolean;
  filter?: EpisodeWorkSelection['filter'];
  label: string;
}

export interface EpisodeDownloadOptions {
  skipSaved?: boolean;
  mode?: BatchDownloadMode;
  language?: 'ja' | 'ko';
}

interface Props {
  novelId: string;
  draft: EpisodeWorkDraft;
  episodes: Episode[];
  saved: ReadonlyMap<string, OfflineEpisode> | null;
  readingNumber?: number;
  batchDownloading: boolean;
  onClose: () => void;
  onDownload: (episodes: Episode[], options: EpisodeDownloadOptions) => void;
  onQueued: (count: number) => void;
}

export function EpisodeWorkDialog({
  novelId,
  draft,
  episodes,
  saved,
  readingNumber,
  batchDownloading,
  onClose,
  onDownload,
  onQueued,
}: Props) {
  const { t } = useTranslation();
  const [action, setAction] = useState(draft.action);
  const [limit, setLimit] = useState<EpisodeWorkSelection['limit']>(
    (draft.fixedRange ?? !!(draft.fixedRange ?? !!draft.episodeIds)) ? 'all' : 10
  );
  const [after, setAfter] = useState(false);
  const [language, setLanguage] = useState<'ja' | 'ko'>(
    draft.episodeIds?.length === 1 && !episodes[0]?.hasTranslation ? 'ja' : 'ko'
  );
  const [update, setUpdate] = useState(false);
  const [modelName, setModelName] = useState<string>();
  const [reasoning, setReasoning] =
    useState<NonNullable<EpisodeWorkSelection['reasoning']>>('default');
  const [worker, setWorker] =
    useState<Pick<EpisodeWorkPreview, 'model' | 'availableModels' | 'modelLocked'>>();
  const [retry, setRetry] = useState(0);
  const [result, setResult] = useState<{
    key: string;
    preview?: EpisodeWorkPreview;
    unsupportedModel?: boolean;
  }>({ key: '' });
  const [feedback, setFeedback] = useState<
    'active' | 'changed' | 'submitFailed' | 'unsupportedModel' | null
  >(null);
  const [pending, setPending] = useState(false);
  const submitting = useRef(false);
  const apiPath = `/api/novels/${novelId}/episode-work`;
  const cursor = after ? readingNumber : undefined;
  const translates = action === 'prepare' || action === 'translate' || action === 'retranslate';
  const selection =
    action === 'offline'
      ? ''
      : JSON.stringify({
          action,
          limit,
          after: cursor,
          episodeIds: draft.episodeIds,
          filter: draft.filter,
          ...(translates ? { modelName, reasoning } : {}),
        } satisfies EpisodeWorkSelection);
  const key = selection ? selection + ':' + retry : '';

  useEffect(() => {
    if (!selection) return;
    const controller = new AbortController();
    fetch(apiPath, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: `{"selection":${selection}}`,
      signal: controller.signal,
    })
      .then(async (response) => {
        if (!response.ok) {
          const body = await response.json();
          if (!controller.signal.aborted)
            setResult({ key, unsupportedModel: body.code === 'unsupported_model' });
          return;
        }
        const preview = (await response.json()) as EpisodeWorkPreview;
        if (!controller.signal.aborted) {
          if (preview.model) {
            const { model, availableModels, modelLocked } = preview;
            setWorker({ model, availableModels, modelLocked });
          }
          setResult({ key, preview });
        }
      })
      .catch(() => {
        if (!controller.signal.aborted) setResult({ key });
      });
    return () => controller.abort();
  }, [apiPath, key, selection]);

  const local = useMemo(() => {
    const scope = episodes.filter((ep) => cursor === undefined || ep.episodeNumber > cursor);
    const eligible = scope.filter((ep) => {
      if (ep.fetchStatus !== 'fetched' || (language === 'ko' && !ep.hasTranslation)) return false;
      const prior = saved?.get(ep.id);
      if (!prior) return true;
      return (
        update && (language === 'ja' ? prior.hasTranslation : isOfflineEpisodeOutdated(prior, ep))
      );
    });
    const targets = limit === 'all' ? eligible : eligible.slice(0, limit);
    return {
      targets,
      total: targets.length,
      available: eligible.length,
      excluded: scope.length - eligible.length,
      busy: 0,
      numbers: targets.slice(0, 8).map((ep) => ep.episodeNumber),
    };
  }, [episodes, cursor, language, saved, update, limit]);

  const preview =
    action === 'offline' ? (saved ? local : null) : result.key === key ? result.preview : null;
  const serverPreview = action === 'offline' || result.key !== key ? undefined : result.preview;
  const failed = action !== 'offline' && result.key === key && !result.preview;

  async function submit() {
    if (!preview?.total || submitting.current) return;
    if (action === 'offline') {
      if (batchDownloading) return;
      onDownload(local.targets, { mode: update ? 'outdated-or-unsaved' : 'unsaved', language });
      onClose();
      return;
    }
    if (!serverPreview) return;
    submitting.current = true;
    setPending(true);
    setFeedback(null);
    try {
      const response = await fetch(apiPath, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: `{"selection":${selection},"expected":${JSON.stringify(serverPreview.signature)}}`,
      });
      const body = await response.json();
      if (response.ok) {
        onQueued(body.queued);
        onClose();
      } else if (body.code === 'plan_changed') {
        setFeedback('changed');
        setRetry((value) => value + 1);
      } else if (body.code === 'active_work') {
        setFeedback('active');
      } else if (body.code === 'unsupported_model') {
        setFeedback('unsupportedModel');
      } else {
        setFeedback('submitFailed');
      }
    } catch {
      setFeedback('submitFailed');
    } finally {
      submitting.current = false;
      setPending(false);
    }
  }

  const pill =
    'min-h-11 rounded-lg border border-border bg-background px-2.5 text-sm hover:bg-surface-strong aria-pressed:border-accent aria-pressed:bg-accent/12 aria-pressed:font-semibold aria-pressed:text-accent';
  const title = t(('episodeWork.' + action) as `episodeWork.${Action}`);
  const shown = preview?.numbers
    .map((number) => t('episodeWork.count', { count: number }))
    .join(', ');
  const models = worker?.availableModels ?? [];
  const selectedWorker = worker?.modelLocked
    ? worker.model
    : (modelName ?? models[0] ?? worker?.model);
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open && !pending) onClose();
      }}
    >
      <DialogContent className="flex max-h-[90dvh] flex-col overflow-hidden p-0 max-sm:inset-x-0 max-sm:bottom-0 max-sm:top-auto max-sm:w-full max-sm:translate-x-0 max-sm:translate-y-0 max-sm:rounded-t-2xl">
        <div className="shrink-0 border-b border-border px-5 py-3">
          <DialogTitle>{t('episodeWork.title')}</DialogTitle>
          <DialogDescription className="mt-1">{t(descriptions[action])}</DialogDescription>
        </div>
        <div className="min-h-0 overflow-y-auto px-5 py-3">
          <fieldset disabled={pending} className="space-y-3">
            <div
              role="group"
              aria-label={t('episodeWork.actions')}
              className="grid grid-cols-2 gap-2 min-[360px]:grid-cols-3"
            >
              {actions.map((kind) => (
                <button
                  key={kind}
                  type="button"
                  className={pill}
                  aria-pressed={action === kind}
                  onClick={() => {
                    setAction(kind);
                    setFeedback(null);
                  }}
                >
                  {t(('episodeWork.' + kind) as `episodeWork.${Action}`)}
                </button>
              ))}
            </div>
            <div className="space-y-1">
              <p className="text-xs font-semibold text-secondary">
                {t('episodeWork.range', { filter: draft.label })}
              </p>
              {!(draft.fixedRange ?? !!draft.episodeIds) ? (
                <div className="grid grid-cols-3 gap-2">
                  {ranges.map((range) => (
                    <button
                      key={range}
                      type="button"
                      className={pill}
                      aria-pressed={range === limit}
                      onClick={() => setLimit(range)}
                    >
                      {range === 'all'
                        ? t('episodeWork.all')
                        : t('episodeWork.count', { count: range })}
                    </button>
                  ))}
                </div>
              ) : null}
            </div>
            {readingNumber && !(draft.fixedRange ?? !!draft.episodeIds) ? (
              <label className="flex min-h-10 items-center gap-2 text-sm">
                <input
                  type="checkbox"
                  className="size-4 accent-accent"
                  checked={after}
                  onChange={(e) => setAfter(e.target.checked)}
                />
                {t('episodeWork.after', { number: readingNumber })}
              </label>
            ) : null}
            {translates ? (
              <div className="space-y-2">
                {!worker?.modelLocked && models.length > 1 ? (
                  <label className="grid gap-1 text-sm">
                    {t('episodeWork.chooseModel')}
                    <select
                      className="min-h-11 w-full min-w-0 rounded-lg border border-border bg-background px-2"
                      value={selectedWorker}
                      onChange={(event) => {
                        const value = event.target.value;
                        setModelName(value === models[0] ? undefined : value);
                        setFeedback(null);
                      }}
                    >
                      {models.map((name) => (
                        <option key={name} value={name}>
                          {name}
                        </option>
                      ))}
                    </select>
                  </label>
                ) : worker?.model ? (
                  <p className="break-all text-sm text-secondary">
                    {t('episodeWork.model', { model: worker.model })}
                  </p>
                ) : null}
                <div
                  role="group"
                  aria-label={t('episodeWork.reasoning')}
                  className="flex flex-wrap gap-1.5"
                >
                  {(['default', 'low'] as const).map((value) => (
                    <button
                      key={value}
                      type="button"
                      aria-pressed={reasoning === value}
                      className={pill}
                      onClick={() => {
                        setReasoning(value);
                        setFeedback(null);
                      }}
                    >
                      {t(`episodeWork.reasoning.${value}`)}
                    </button>
                  ))}
                </div>
                {reasoning === 'low' && selectedWorker === MUSE_EPISODE_WORKER ? (
                  <p className="text-xs text-secondary">{t('episodeWork.museReasoning')}</p>
                ) : null}
              </div>
            ) : null}
            {action === 'offline' ? (
              <div className="space-y-1">
                <label className="grid gap-1 text-sm">
                  {t('episodeWork.language')}
                  <select
                    className="min-h-11 rounded-lg border border-border bg-background px-2"
                    value={language}
                    onChange={(event) => setLanguage(event.target.value === 'ja' ? 'ja' : 'ko')}
                  >
                    <option value="ko">{t('episodeWork.ko')}</option>
                    <option value="ja">{t('episodeWork.ja')}</option>
                  </select>
                </label>
                <label className="flex min-h-11 items-center gap-2 text-sm">
                  <input
                    type="checkbox"
                    className="size-4 accent-accent"
                    checked={update}
                    onChange={(e) => setUpdate(e.target.checked)}
                  />
                  {t('episodeWork.refresh')}
                </label>
              </div>
            ) : null}
          </fieldset>
          <div
            role="status"
            className="mt-3 space-y-1 rounded-lg border border-accent/20 bg-accent/8 p-3 text-sm"
          >
            {preview ? (
              <>
                <p className="font-semibold">
                  {t('episodeWork.summary', { action: title, count: preview.total })}
                </p>
                {action === 'prepare' && serverPreview ? (
                  <p>
                    {t('readingPrep.preview', {
                      collect: serverPreview.collect,
                      translate: serverPreview.translate,
                      total: serverPreview.total,
                    })}
                  </p>
                ) : null}
                <p className="text-secondary">
                  {t('episodeWork.counts', {
                    available: preview.available,
                    excluded: preview.excluded,
                    busy: preview.busy,
                  })}
                </p>
                <p className="text-secondary">
                  {shown
                    ? preview.total > preview.numbers.length
                      ? t('episodeWork.moreTargets', {
                          numbers: shown,
                          remaining: preview.total - preview.numbers.length,
                        })
                      : shown
                    : t('episodeWork.none')}
                </p>
              </>
            ) : failed ? (
              <p>
                {t(
                  result.unsupportedModel
                    ? 'episodeWork.unsupportedModel'
                    : 'episodeWork.previewFailed'
                )}
              </p>
            ) : action === 'offline' ? (
              <p>{t('episodeWork.noSavedAccess')}</p>
            ) : (
              <p>{t('episodeWork.loading')}</p>
            )}
          </div>
          {feedback ? (
            <p role="alert" className="mt-2 text-sm text-error">
              {t(`episodeWork.${feedback}`)}
            </p>
          ) : null}
          {action === 'offline' && batchDownloading ? (
            <p className="mt-2 text-sm">{t('episodeWork.busyOffline')}</p>
          ) : null}
        </div>
        <div className="flex shrink-0 flex-wrap justify-end gap-2 border-t border-border bg-surface px-5 pt-3 pb-[max(0.75rem,env(safe-area-inset-bottom))]">
          <button
            type="button"
            className="btn-pill btn-secondary min-h-11 text-sm"
            disabled={pending}
            onClick={onClose}
          >
            {t('common.cancel')}
          </button>
          {failed ? (
            <button
              type="button"
              className="btn-pill btn-primary min-h-11 text-sm"
              onClick={() => setRetry((value) => value + 1)}
            >
              {t('library.retry')}
            </button>
          ) : (
            <button
              type="button"
              className="btn-pill btn-primary min-h-11 text-sm disabled:opacity-50"
              disabled={pending || !preview?.total || (action === 'offline' && batchDownloading)}
              onClick={() => void submit()}
            >
              {pending ? '…' : t(action === 'offline' ? 'episodeWork.save' : 'episodeWork.submit')}
            </button>
          )}
        </div>
      </DialogContent>
    </Dialog>
  );
}
