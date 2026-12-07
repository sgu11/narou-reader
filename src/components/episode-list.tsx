'use client';

import Link from 'next/link';
import { ListChecks, SlidersHorizontal, TriangleAlert } from 'lucide-react';
import type { EpisodeQualityFlag } from '@/modules/catalog/infra/episode-list-translations';
import { useNovelOfflineEpisodes } from '@/lib/offline/use-offline-status';
import {
  EpisodeWorkDialog,
  type EpisodeDownloadOptions,
  type EpisodeWorkDraft,
} from './episode-work-dialog';
import { useRouter, useSearchParams } from 'next/navigation';
import {
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type ReactNode,
} from 'react';
import { useTranslation } from '@/lib/i18n/client';
import { EpisodeDownloadMenu, EpisodePagination } from './episode-list-controls';
import { EpisodeListRow, type Episode } from './episode-list-row';
import { VirtualList } from './ui/virtual-list';

export type { Episode } from './episode-list-row';

interface BatchProgress {
  current: number;
  total: number;
  failed: number;
}

export interface BatchDownloadSummary {
  tone: 'info' | 'error';
  message: string;
}

interface Props {
  novelId: string;
  initialEpisodes: Episode[];
  qualityFlags?: EpisodeQualityFlag[];
  totalCount: number;
  onWorkChanged?: () => Promise<void>;
  onBatchDownload?: (episodes: Episode[], options?: EpisodeDownloadOptions) => void | Promise<void>;
  onCancelBatchDownload?: () => void;
  batchDownloading?: boolean;
  batchProgress?: BatchProgress | null;
  batchSummary?: BatchDownloadSummary | null;
  onDismissBatchSummary?: () => void;
  readingOnly?: boolean;
  workspace?: boolean;
  readingNumber?: number;
  toolbarStatus?: ReactNode;
  emptyContent?: ReactNode;
}

const PAGE_SIZE = 100;
const WIDE_LIST = '(min-width: 40rem)';
const SHORTFALL_FILTER = 'paragraph-shortfall';
type Filter =
  | 'all'
  | 'fetched'
  | 'translated'
  | 'untranslated'
  | 'pending'
  | typeof SHORTFALL_FILTER
  | 'uncollected'
  | 'offline'
  | 'quality'
  | 'residue';

function subscribeToWidth(onChange: () => void) {
  const media = window.matchMedia?.(WIDE_LIST);
  media?.addEventListener('change', onChange);
  return () => media?.removeEventListener('change', onChange);
}

function isWideList() {
  return window.matchMedia?.(WIDE_LIST).matches ?? false;
}

function getFilter(value: string | null, readingOnly: boolean, workspace: boolean): Filter {
  if (
    workspace &&
    (value === 'uncollected' ||
      value === 'offline' ||
      value === 'quality' ||
      value === 'residue' ||
      value === 'pending')
  )
    return value;
  if (
    value === 'untranslated' ||
    value === 'fetched' ||
    value === 'translated' ||
    value === SHORTFALL_FILTER
  )
    return value;
  return value === 'pending' && !readingOnly ? value : 'all';
}

function isPendingWork(episode: Episode) {
  const status = episode.translationWorkStatus ?? episode.translationStatus;
  return episode.fetchStatus !== 'fetched' || status === 'queued' || status === 'processing';
}

function changeLocation(filter: Filter, page = 0, episodeId?: string) {
  const url = new URL(window.location.href);
  if (filter === 'all') url.searchParams.delete('filter');
  else url.searchParams.set('filter', filter);

  if (page > 0) url.searchParams.set('page', String(page + 1));
  else url.searchParams.delete('page');

  if (episodeId) url.searchParams.set('episode', episodeId);
  else url.searchParams.delete('episode');

  url.hash = episodeId ? '' : 'episodes';
  if (url.href !== window.location.href) window.history.pushState(null, '', url);
}

export function EpisodeList({
  novelId,
  initialEpisodes,
  qualityFlags,
  totalCount,
  onBatchDownload,
  onCancelBatchDownload,
  onWorkChanged,
  batchDownloading = false,
  batchProgress = null,
  batchSummary = null,
  onDismissBatchSummary,
  readingOnly = false,
  workspace = false,
  readingNumber,
  toolbarStatus,
  emptyContent,
}: Props) {
  const { t } = useTranslation();
  const router = useRouter();
  const params = useSearchParams();
  const wide = useSyncExternalStore(subscribeToWidth, isWideList, () => false);
  const sectionRef = useRef<HTMLElement>(null);
  const jumpErrorId = useId();
  const [jumpDraft, setJumpDraft] = useState('');
  const [jumpError, setJumpError] = useState<'invalid' | 'missing' | 'filtered' | null>(null);
  const [focusRequest, setFocusRequest] = useState(0);
  const [titleOverrides, setTitleOverrides] = useState<Record<string, string>>({});
  const [editing, setEditing] = useState<{ id: string; value: string } | null>(null);
  const [savingTitle, setSavingTitle] = useState(false);
  const [titleError, setTitleError] = useState(false);
  const [selecting, setSelecting] = useState(false);
  const [selected, setSelected] = useState<Set<string>>(() => new Set());
  const [draft, setDraft] = useState<EpisodeWorkDraft | null>(null);
  const [queued, setQueued] = useState<number | null>(null);
  const [scan, setScan] = useState<{ pending: boolean; message?: string; error?: true }>({
    pending: false,
  });
  const saved = useNovelOfflineEpisodes(novelId, workspace);
  const actionFocus = useRef<HTMLElement | null>(null);

  function openPlanner(next: EpisodeWorkDraft) {
    actionFocus.current =
      document.activeElement instanceof HTMLElement ? document.activeElement : null;
    setDraft(next);
  }

  function closePlanner() {
    setDraft(null);
    requestAnimationFrame(() => {
      if (actionFocus.current?.isConnected) actionFocus.current.focus();
      else sectionRef.current?.querySelector<HTMLElement>('[data-batch-work]')?.focus();
    });
  }

  async function scanTranslations() {
    setScan({ pending: true });
    try {
      const response = await fetch(`/api/novels/${novelId}/residue/scan`, { method: 'POST' });
      if (!response.ok) throw new Error();
      const { scanned, flagged } = await response.json();
      setScan({ pending: false, message: t('quality.residueScanned', { scanned, flagged }) });
      await onWorkChanged?.();
    } catch {
      setScan({ pending: false, message: t('episodeWork.scanFailed'), error: true });
    }
  }

  function toggleSelected(ids: string[], checked: boolean) {
    setSelected((previous) => {
      const next = new Set(previous);
      for (const id of ids) {
        if (checked) next.add(id);
        else next.delete(id);
      }
      return next;
    });
  }

  const groups = useMemo(() => {
    const all = initialEpisodes.map((episode) =>
      titleOverrides[episode.id] ? { ...episode, titleKo: titleOverrides[episode.id] } : episode
    );
    const actionable = new Map(
      qualityFlags
        ?.filter((flag) => flag.hasActionableWarning)
        .map(({ episodeId, editionId }) => [episodeId, editionId])
    );
    const hasActionableWarning = (episode: Episode) =>
      episode.hasResidueWarning ||
      (!!episode.latestTranslationId && actionable.get(episode.id) === episode.latestTranslationId);
    return {
      all,
      fetched: all.filter((episode) => episode.fetchStatus === 'fetched'),
      untranslated: all.filter(
        (episode) =>
          episode.fetchStatus === 'fetched' &&
          !episode.hasTranslation &&
          (workspace || !isPendingWork(episode))
      ),
      translated: all.filter((episode) => episode.translationStatus === 'available'),
      pending: all.filter(isPendingWork),
      uncollected: all.filter((episode) => !episode.orphaned && episode.fetchStatus !== 'fetched'),
      quality: all.filter(
        (episode) =>
          !episode.orphaned && (episode.paragraphShortfall || hasActionableWarning(episode))
      ),
      residue: all.filter((episode) => !episode.orphaned && episode.hasResidueWarning),
      offline: all.filter((episode) => saved?.has(episode.id)),
      [SHORTFALL_FILTER]: all.filter(
        (episode) => !episode.orphaned && episode.paragraphShortfall != null
      ),
    };
  }, [initialEpisodes, qualityFlags, titleOverrides, saved, workspace]);

  const filter = getFilter(params.get('filter'), readingOnly, workspace);
  const showQualityActions =
    workspace && (filter === 'quality' || filter === 'residue' || filter === SHORTFALL_FILTER);
  const showQualityLink =
    workspace &&
    ((qualityFlags?.length ?? 0) > 0 || groups.residue.length > 0 || showQualityActions);
  const episodes = groups[filter];
  const targetId = params.get('episode');
  const targetIndex = targetId ? episodes.findIndex((episode) => episode.id === targetId) : -1;
  useEffect(() => {
    if (targetId && targetIndex < 0) sectionRef.current?.scrollIntoView({ block: 'start' });
  }, [targetId, targetIndex]);
  const requestedPage = Number(params.get('page'));
  const totalPages = Math.max(1, Math.ceil(episodes.length / PAGE_SIZE));
  const page =
    targetIndex >= 0
      ? Math.floor(targetIndex / PAGE_SIZE)
      : Number.isSafeInteger(requestedPage) && requestedPage > 0
        ? Math.min(requestedPage, totalPages) - 1
        : 0;
  const start = page * PAGE_SIZE;
  const visible = episodes.slice(start, start + PAGE_SIZE);
  const pinnedIndex = targetIndex >= 0 ? targetIndex - start : undefined;
  const reviewOrigin = workspace || readingOnly ? 'novel' : 'workbench';

  const filters: { key: Filter; label: string }[] = [
    { key: 'all', label: t('episodeList.all') },
    { key: 'fetched', label: t('episodeList.fetched') },
    { key: 'untranslated', label: t('work.untranslated') },
    { key: 'translated', label: t('status.translated') },
    { key: SHORTFALL_FILTER, label: t('translation.paragraphShortfall') },
    { key: 'pending', label: t('episodeList.pending') },
  ];
  const sameReadableAndTranslated =
    groups.fetched.length === groups.translated.length &&
    groups.fetched.every((episode, index) => episode === groups.translated[index]);
  const workspaceFilters: typeof filters = [
    filters[0],
    { key: 'uncollected', label: t('episodeWork.uncollected') },
    filters[2],
    { key: 'quality', label: t('episodeWork.quality') },
    { key: 'offline', label: t('episodeWork.offlineFilter') },
  ];
  const filterLabels = [
    ...workspaceFilters,
    ...filters,
    { key: 'residue', label: t('quality.code.UNTRANSLATED_SEGMENTS') },
  ];
  const filterLabel =
    filterLabels.find((item) => item.key === filter)?.label ?? t('episodeList.all');
  const listedFilters = workspace
    ? workspaceFilters.some(({ key }) => key === filter)
      ? workspaceFilters
      : [...workspaceFilters, { key: filter, label: filterLabel }]
    : readingOnly
      ? filters.filter(({ key }) => {
          if (key === filter || key === 'all') return true;
          if (key === 'pending' || groups[key].length === 0) return false;
          if (key === SHORTFALL_FILTER) return true;
          return (
            groups[key].length < groups.all.length &&
            !(key === 'translated' && sameReadableAndTranslated)
          );
        })
      : filters;

  const readingHref = (episode: Episode) =>
    filter === SHORTFALL_FILTER
      ? `/reader/${episode.id}?review=${reviewOrigin}`
      : `/reader/${episode.id}`;

  function openPage(next: number, focusFirst = false) {
    setJumpError(null);
    const first = focusFirst ? episodes[next * PAGE_SIZE]?.id : undefined;
    changeLocation(filter, next, first);
  }

  const rawJump = jumpDraft.normalize('NFKC').trim();
  const jumpNumber = /^#?[0-9]+$/.test(rawJump) ? Number(rawJump.replace(/^#/, '')) : NaN;
  const jumpEpisode = groups.all.find((episode) => episode.episodeNumber === jumpNumber);

  function jumpToEpisode(targetFilter = filter) {
    if (!Number.isSafeInteger(jumpNumber) || jumpNumber < 1) {
      setJumpError('invalid');
    } else if (!jumpEpisode) {
      setJumpError('missing');
    } else if (!groups[targetFilter].includes(jumpEpisode)) {
      setJumpError('filtered');
    } else {
      changeLocation(targetFilter, 0, jumpEpisode.id);
      setFocusRequest((request) => request + 1);
      setJumpDraft('');
      setJumpError(null);
    }
  }

  async function saveTitle(id: string) {
    if (!editing || editing.id !== id || savingTitle) return;
    const titleKo = editing.value.trim();
    if (!titleKo) {
      setEditing(null);
      return;
    }
    setSavingTitle(true);
    setTitleError(false);
    try {
      const res = await fetch(`/api/novels/${novelId}/episode-titles`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ episodeId: id, titleKo }),
      });
      if (!res.ok) throw new Error();
      setTitleOverrides((prev) => ({ ...prev, [id]: titleKo }));
      setEditing((current) => (current?.id === id ? null : current));
    } catch {
      setTitleError(true);
    } finally {
      setSavingTitle(false);
    }
  }

  const pageIds = visible.filter((episode) => !episode.orphaned).map((episode) => episode.id);
  const defaultAction =
    filter === 'uncollected'
      ? 'collect'
      : filter === 'untranslated'
        ? 'translate'
        : filter === 'offline'
          ? 'offline'
          : filter === 'residue'
            ? 'repair'
            : filter === 'quality' || filter === SHORTFALL_FILTER || filter === 'translated'
              ? 'retranslate'
              : 'prepare';
  const visibleDraft: EpisodeWorkDraft = {
    action: defaultAction,
    label: filterLabel,
    ...(filter === 'offline'
      ? { episodeIds: groups.offline.map(({ id }) => id), fixedRange: false }
      : { filter }),
  };
  const pager = {
    page,
    totalPages,
    rangeStart: episodes.length > 0 ? start + 1 : 0,
    rangeEnd: start + visible.length,
    total: episodes.length,
  };

  return (
    <section
      ref={sectionRef}
      id="episodes"
      className="scroll-mt-28 space-y-2 sm:scroll-mt-16"
      aria-label={t('episodeList.workspace')}
    >
      <div className="space-y-1 rounded-xl border border-border bg-surface/80 p-2.5 shadow-card sm:px-3">
        <div
          role={workspace ? 'group' : 'toolbar'}
          aria-label={t('episodeList.controls')}
          className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1"
        >
          <h2 className="whitespace-nowrap text-lg font-normal">
            {t('novel.episodesHeading')}{' '}
            <span className="text-sm text-muted">
              ({filter === 'all' ? totalCount : `${episodes.length}/${totalCount}`})
            </span>
          </h2>
          {workspace && groups.all.length > 0 ? (
            <div className="ml-auto flex flex-wrap items-center gap-1.5">
              {showQualityLink ? (
                <Link
                  href={`/novels/${novelId}/quality`}
                  className="btn-pill btn-secondary min-h-11 px-2.5 text-xs sm:text-sm"
                >
                  <TriangleAlert aria-hidden="true" className="size-4 text-warning" />
                  {t('quality.title')}
                </Link>
              ) : null}
              <button
                type="button"
                aria-pressed={selecting}
                className="btn-pill btn-secondary min-h-11 px-2.5 text-xs sm:text-sm"
                onClick={() => {
                  setSelecting(!selecting);
                  setSelected(new Set());
                }}
              >
                <ListChecks aria-hidden="true" className="size-4" />
                {t(selecting ? 'episodeWork.finishSelection' : 'episodeWork.select')}
              </button>
              <button
                type="button"
                data-batch-work
                className="btn-pill btn-primary min-h-11 px-2.5 text-xs sm:text-sm"
                onClick={() => openPlanner(visibleDraft)}
              >
                <SlidersHorizontal aria-hidden="true" className="size-4" />
                {t('episodeWork.batch')}
              </button>
            </div>
          ) : null}
          {groups.all.length > 0 ? (
            <div
              className={
                workspace
                  ? 'order-3 flex w-full items-center justify-end gap-2'
                  : 'flex flex-wrap items-center gap-2'
              }
            >
              <form
                className="flex min-w-0 items-center gap-1"
                onSubmit={(event) => {
                  event.preventDefault();
                  jumpToEpisode();
                }}
              >
                <input
                  type="text"
                  inputMode="numeric"
                  value={jumpDraft}
                  onChange={(event) => {
                    setJumpDraft(event.target.value);
                    setJumpError(null);
                  }}
                  placeholder={t('novel.jumpToEpisode')}
                  aria-label={t('novel.jumpToEpisode')}
                  aria-invalid={jumpError !== null}
                  aria-describedby={jumpError ? jumpErrorId : undefined}
                  className="h-11 w-28 rounded-md border border-border bg-background/40 px-2 text-sm focus-visible:outline-2 focus-visible:outline-accent"
                />
                <button
                  type="submit"
                  className="min-h-11 min-w-11 rounded-md border border-border bg-surface px-2 text-xs hover:bg-surface-strong focus-visible:outline-2 focus-visible:outline-accent"
                >
                  {t('episodeList.go')}
                </button>
              </form>
              {!workspace && onBatchDownload && groups.fetched.length > 0 ? (
                <EpisodeDownloadMenu
                  pageEpisodes={visible.filter((episode) => episode.fetchStatus === 'fetched')}
                  fetchedEpisodes={groups.fetched}
                  translatedEpisodes={groups.translated.filter(
                    (episode) => episode.fetchStatus === 'fetched'
                  )}
                  busy={batchDownloading}
                  onDownload={onBatchDownload}
                />
              ) : null}
            </div>
          ) : null}
          {toolbarStatus}
          {groups.all.length > 0 && listedFilters.length > 1 ? (
            <div
              role="group"
              aria-label={t('episodeList.filters')}
              className={
                workspace
                  ? 'order-2 flex w-full flex-wrap items-center gap-1'
                  : 'flex flex-wrap items-center gap-x-1 gap-y-1.5'
              }
            >
              {listedFilters.map(({ key, label }) => (
                <button
                  key={key}
                  type="button"
                  onClick={() => {
                    setJumpError(null);
                    changeLocation(key);
                  }}
                  aria-pressed={filter === key}
                  className="min-h-11 rounded-full border border-border px-2.5 text-xs text-muted hover:bg-surface-strong hover:text-foreground aria-pressed:border-accent aria-pressed:bg-accent/10 aria-pressed:text-foreground"
                >
                  {label} {groups[key].length}
                </button>
              ))}
            </div>
          ) : null}
        </div>

        {showQualityActions ? (
          <div className="flex flex-wrap items-center gap-1.5 border-t border-border pt-2">
            {groups[SHORTFALL_FILTER].length > 0 && (
              <button
                type="button"
                className="btn-pill btn-secondary min-h-11 px-2.5 text-xs"
                onClick={() =>
                  openPlanner({
                    action: 'retranslate',
                    filter: SHORTFALL_FILTER,
                    label: t('translation.paragraphShortfall'),
                  })
                }
              >
                {t('ingest.bulkRetranslateShortfall')}
              </button>
            )}
            {groups.residue.length > 0 && (
              <button
                type="button"
                className="btn-pill btn-secondary min-h-11 px-2.5 text-xs"
                onClick={() =>
                  openPlanner({
                    action: 'repair',
                    filter: 'residue',
                    label: t('quality.code.UNTRANSLATED_SEGMENTS'),
                  })
                }
              >
                {t('episodeWork.repair')} · {groups.residue.length}
              </button>
            )}
            <button
              type="button"
              className="btn-pill btn-secondary min-h-11 px-2.5 text-xs"
              disabled={scan.pending}
              onClick={() => void scanTranslations()}
            >
              {scan.pending ? '…' : t('episodeWork.scan')}
            </button>
          </div>
        ) : null}
        {selecting && (
          <div className="flex flex-wrap items-center gap-2 border-t border-border py-1.5">
            <label className="flex min-h-11 items-center gap-1.5 text-xs">
              <input
                type="checkbox"
                className="size-4 accent-accent"
                disabled={!pageIds.length}
                checked={pageIds.length > 0 && pageIds.every((id) => selected.has(id))}
                onChange={(event) => toggleSelected(pageIds, event.target.checked)}
              />
              {t('episodeWork.selectPage')}
            </label>
            <span role="status" className="text-xs text-secondary">
              {t('episodeWork.selected', { count: selected.size })}
            </span>
            <button
              type="button"
              disabled={!selected.size}
              className="btn-pill btn-primary ml-auto min-h-11 px-2.5 text-xs disabled:opacity-50"
              onClick={() =>
                openPlanner({
                  action: defaultAction,
                  episodeIds: [...selected],
                  label: t('episodeWork.selected', { count: selected.size }),
                })
              }
            >
              {t('episodeWork.selectedWork')}
            </button>
          </div>
        )}
        {scan.message ? (
          <p role={scan.error ? 'alert' : 'status'} className="px-1 py-1 text-xs text-secondary">
            {scan.message}
          </p>
        ) : null}
        {queued !== null ? (
          <p role="status" className="px-1 py-1 text-xs text-secondary">
            {t('episodeWork.queued', { count: queued })}
          </p>
        ) : null}
        {jumpError ? (
          <div
            role="alert"
            id={jumpErrorId}
            className="flex flex-wrap items-center gap-x-2 px-1 text-xs text-error"
          >
            {t(`episodeList.jump.${jumpError}`, { number: jumpNumber })}
            {jumpError === 'filtered' ? (
              <button
                type="button"
                className="min-h-10 underline"
                onClick={() => jumpToEpisode('all')}
              >
                {t('episodeList.jumpFromAll')}
              </button>
            ) : null}
          </div>
        ) : null}
        {totalPages > 1 ? (
          <EpisodePagination {...pager} placement="top" onChange={openPage} />
        ) : null}
        {batchProgress ? (
          <div className="rounded-md border border-accent/20 bg-accent/5 p-2 text-xs text-muted">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <span>
                  {t('episodeList.downloading', {
                    current: batchProgress.current,
                    total: batchProgress.total,
                  })}
                </span>
                {batchProgress.failed > 0 ? (
                  <span className="text-error">
                    {t('episodeList.downloadFailures', { count: batchProgress.failed })}
                  </span>
                ) : null}
              </div>
              {onCancelBatchDownload ? (
                <button
                  type="button"
                  onClick={onCancelBatchDownload}
                  className="rounded-md border border-border px-2 py-0.5 text-xs font-medium text-foreground hover:bg-surface-strong"
                >
                  {t('work.downloadCancel')}
                </button>
              ) : null}
            </div>
            <progress
              className="mt-1 h-1 w-full accent-accent"
              aria-label={t('episodeList.offlineSave')}
              value={batchProgress.current}
              max={batchProgress.total}
            />
          </div>
        ) : null}
        {batchSummary && !batchProgress ? (
          <div
            role="status"
            className={`flex flex-wrap items-center justify-between gap-2 rounded-md border px-2.5 py-2 text-xs ${
              batchSummary.tone === 'error'
                ? 'border-error/35 bg-error/5 text-error'
                : 'border-border bg-background/60 text-secondary'
            }`}
          >
            <span>{batchSummary.message}</span>
            {onDismissBatchSummary ? (
              <button
                type="button"
                onClick={onDismissBatchSummary}
                className="rounded px-1.5 py-0.5 text-xs underline hover:text-foreground"
              >
                {t('work.dismiss')}
              </button>
            ) : null}
          </div>
        ) : null}
      </div>

      {visible.length > 0 ? (
        <VirtualList
          items={visible}
          columns={readingOnly && wide && !workspace ? 2 : 1}
          pinnedIndex={pinnedIndex}
          scrollRequest={focusRequest}
          estimateSize={() => (readingOnly ? 60 : 68)}
          getItemKey={(episode) => episode.id}
          renderItem={(episode, index, virtualized) => (
            <EpisodeListRow
              key={episode.id}
              episode={episode}
              novelId={novelId}
              readingOnly={readingOnly}
              workspace={workspace}
              readingNow={episode.episodeNumber === readingNumber}
              selecting={selecting}
              selected={selected.has(episode.id)}
              savedOffline={saved?.has(episode.id)}
              onSelect={(checked) => toggleSelected([episode.id], checked)}
              onAction={(action) =>
                openPlanner({
                  action,
                  episodeIds: [episode.id],
                  label: t('episodeWork.count', { count: episode.episodeNumber }),
                })
              }
              readingHref={readingHref(episode)}
              reviewHref={`/reader/${episode.id}?review=${reviewOrigin}`}
              focusRequest={index === pinnedIndex ? focusRequest : undefined}
              virtualized={virtualized}
              editor={
                editing?.id === episode.id
                  ? {
                      value: editing.value,
                      saving: savingTitle,
                      error: titleError,
                      onChange: (value) => setEditing({ id: episode.id, value }),
                      onSave: () => void saveTitle(episode.id),
                      onCancel: () => setEditing(null),
                    }
                  : undefined
              }
              onWorkChanged={onWorkChanged}
              onEditTitle={() => {
                setTitleError(false);
                setEditing({ id: episode.id, value: episode.titleKo ?? '' });
              }}
            />
          )}
          itemClassName="pb-1"
          ariaLabel={t('novel.episodesHeading')}
          getItemDisabled={(episode) => episode.fetchStatus !== 'fetched'}
          onActivate={(episode) => router.push(readingHref(episode))}
        />
      ) : (
        <div className="rounded-lg border border-border bg-surface p-6 text-center text-sm text-muted">
          {groups.all.length === 0
            ? (emptyContent ?? t(readingOnly ? 'novel.noPublishedEpisodes' : 'novel.noEpisodes'))
            : filter === SHORTFALL_FILTER
              ? t('translation.noParagraphShortfalls')
              : t('episodeList.noFilterResults')}
        </div>
      )}

      {workspace && draft && onBatchDownload ? (
        <EpisodeWorkDialog
          novelId={novelId}
          draft={draft}
          saved={saved}
          episodes={
            draft.episodeIds
              ? groups.all.filter(({ id }) => draft.episodeIds?.includes(id))
              : groups[draft.filter ?? filter]
          }
          readingNumber={readingNumber}
          batchDownloading={batchDownloading}
          onClose={closePlanner}
          onDownload={onBatchDownload}
          onQueued={(count) => {
            setQueued(count);
            setSelecting(false);
            setSelected(new Set());
            window.dispatchEvent(new Event('translation-queue-changed'));
            void onWorkChanged?.();
          }}
        />
      ) : null}
      {totalPages > 1 ? (
        <div className="rounded-xl border border-border bg-surface/80 p-2.5 sm:px-3">
          <EpisodePagination
            {...pager}
            placement="bottom"
            onChange={(next) => openPage(next, true)}
          />
        </div>
      ) : null}
    </section>
  );
}
