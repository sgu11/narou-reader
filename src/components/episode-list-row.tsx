'use client';

import Link from 'next/link';
import { useEffect, useRef, useState } from 'react';
import { MoreHorizontal, Pencil, TriangleAlert } from 'lucide-react';
import { useTranslation } from '@/lib/i18n/client';
import { cn } from '@/lib/ui/cn';
import type { EpisodeListItem } from '@/modules/catalog/api/schemas';
import { EpisodeTranslationBadge } from './episode-translation-badge';
import { OfflineDownloadButton } from './offline-download-button';
import { EpisodeWorkAction } from './episode-work-action';
import { IconButton } from './ui/icon-button';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from './ui/dropdown-menu';
import type { EpisodeWorkDraft } from './episode-work-dialog';

export type Episode = EpisodeListItem & { translationProgressPercent?: number | null };

export interface EpisodeTitleEditor {
  value: string;
  saving: boolean;
  error?: boolean;
  onChange: (value: string) => void;
  onSave: () => void;
  onCancel: () => void;
}

interface Props {
  episode: Episode;
  novelId: string;
  readingOnly: boolean;
  workspace?: boolean;
  readingNow?: boolean;
  selecting?: boolean;
  selected?: boolean;
  savedOffline?: boolean;
  onSelect?: (checked: boolean) => void;
  onAction?: (action: EpisodeWorkDraft['action']) => void;
  readingHref: string;
  reviewHref: string;
  focusRequest?: number;
  virtualized: boolean;
  editor?: EpisodeTitleEditor;
  onEditTitle: () => void;
  onWorkChanged?: () => Promise<void>;
}

export function EpisodeListRow({
  episode,
  novelId,
  readingOnly,
  workspace = false,
  readingNow = false,
  selecting = false,
  selected: checked = false,
  savedOffline = false,
  onSelect,
  onAction,
  readingHref,
  reviewHref,
  focusRequest,
  virtualized,
  editor,
  onEditTitle,
  onWorkChanged,
}: Props) {
  const { t } = useTranslation();
  const [offlineFailure, setOfflineFailure] = useState<string | null>(null);
  const articleRef = useRef<HTMLElement>(null);
  const linkRef = useRef<HTMLAnchorElement>(null);
  const isReadable = episode.fetchStatus === 'fetched';
  const workStatus = episode.translationWorkStatus ?? episode.translationStatus;
  const isProcessing = (!readingOnly || workspace) && workStatus === 'processing';
  const showStatus =
    workspace ||
    !readingOnly ||
    !episode.hasTranslation ||
    !isReadable ||
    episode.paragraphShortfall;
  const selected = focusRequest !== undefined;

  useEffect(() => {
    if (focusRequest === undefined) return;
    const frame = requestAnimationFrame(() => {
      const article = articleRef.current;
      if (!article) return;
      if (!virtualized) article.scrollIntoView({ block: 'center', inline: 'nearest' });
      (linkRef.current ?? article).focus({ preventScroll: true });
    });
    return () => cancelAnimationFrame(frame);
  }, [focusRequest, virtualized]);

  const title = <EpisodeTitle episode={episode} compact={readingOnly} />;
  const busy = workStatus === 'queued' || workStatus === 'processing';
  const showMenu = workspace && isReadable && !selecting;
  const showOfflineButton = !workspace || savedOffline;

  return (
    <article
      ref={articleRef}
      tabIndex={-1}
      data-episode-number={episode.episodeNumber}
      data-episode-target={selected ? '' : undefined}
      className={cn(
        'group relative grid h-full min-h-12 grid-cols-[minmax(0,1fr)_auto] items-center gap-x-2 rounded-lg border border-border bg-surface px-2 py-0.5 transition-colors focus-visible:outline-2 focus-visible:outline-accent',
        (!readingOnly || workspace) && 'min-h-14 px-3 py-2 sm:grid-cols-[minmax(0,1fr)_auto_auto]',
        workspace && 'sm:grid-cols-[minmax(0,1fr)_minmax(9rem,auto)_minmax(5.5rem,auto)]',
        isReadable && 'hover:border-border-strong hover:bg-surface-strong',
        !isReadable && 'opacity-80',
        (selected || checked) && 'border-accent bg-accent/10'
      )}
    >
      <div className="flex min-w-0 items-center gap-1.5">
        {selecting && !episode.orphaned ? (
          <label className="flex size-11 shrink-0 items-center justify-center">
            <input
              type="checkbox"
              className="size-4 accent-accent"
              checked={checked}
              aria-label={t('episodeWork.selectOne', { number: episode.episodeNumber })}
              onChange={(event) => onSelect?.(event.target.checked)}
            />
          </label>
        ) : null}
        {editor ? (
          <EpisodeTitleInput editor={editor} titleJa={episode.titleJa} />
        ) : isReadable ? (
          <Link
            ref={linkRef}
            href={readingHref}
            prefetch={false}
            className={cn(
              'flex min-w-0 items-center gap-2 rounded-sm px-1 py-1 focus-visible:outline-2 focus-visible:outline-accent',
              readingOnly && !showStatus && 'min-h-11'
            )}
          >
            {title}
            {readingNow ? (
              <span className="shrink-0 text-[11px] text-accent">{t('episodeWork.reading')}</span>
            ) : null}
          </Link>
        ) : (
          <div className="flex min-w-0 items-center gap-2 px-1 py-1">{title}</div>
        )}
      </div>

      {showStatus ? (
        <EpisodeStatus
          episode={episode}
          readingOnly={readingOnly}
          workspace={workspace}
          reviewHref={reviewHref}
          workStatus={workStatus}
        />
      ) : null}

      <div
        className={cn(
          'col-start-2 row-start-1 flex items-center justify-end gap-1',
          showStatus && 'row-span-2',
          (!readingOnly || workspace) && 'sm:col-start-3 sm:row-span-1'
        )}
      >
        {!selecting && (!workspace || !episode.orphaned) ? (
          <EpisodeWorkAction episode={episode} novelId={novelId} onChanged={onWorkChanged} />
        ) : null}
        {!selecting && isReadable && showOfflineButton ? (
          <OfflineDownloadButton
            episodeId={episode.id}
            novelId={novelId}
            episodeNumber={episode.episodeNumber}
            titleJa={episode.titleJa}
            titleKo={episode.titleKo}
            hasTranslation={episode.hasTranslation}
            latestTranslationId={episode.latestTranslationId}
            size={readingOnly ? 'lg' : 'md'}
            onRowFailureChange={setOfflineFailure}
          />
        ) : null}
        {showMenu ? (
          <DropdownMenu modal={false}>
            <DropdownMenuTrigger asChild>
              <button
                type="button"
                className="inline-flex size-11 items-center justify-center rounded-full text-secondary hover:bg-surface-strong"
                aria-label={t('episodeWork.rowMenu', { number: episode.episodeNumber })}
              >
                <MoreHorizontal className="size-4" aria-hidden="true" />
              </button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end">
              <DropdownMenuItem className="min-h-11" onSelect={() => onAction?.('offline')}>
                {t('episodeWork.offline')}
              </DropdownMenuItem>
              {episode.hasTranslation && !episode.orphaned ? (
                <DropdownMenuItem
                  className="min-h-11"
                  disabled={busy}
                  onSelect={() => onAction?.('retranslate')}
                >
                  {t('episodeWork.retranslate')}
                </DropdownMenuItem>
              ) : null}
              {episode.hasResidueWarning && !episode.orphaned ? (
                <DropdownMenuItem
                  className="min-h-11"
                  disabled={busy}
                  onSelect={() => onAction?.('repair')}
                >
                  {t('episodeWork.repair')}
                </DropdownMenuItem>
              ) : null}
              {episode.hasTranslation ? (
                <DropdownMenuItem className="min-h-11" asChild>
                  <Link
                    href={`/reader/${episode.id}?review=${episode.paragraphShortfall ? 'novel' : 'episode'}`}
                    prefetch={false}
                  >
                    {t('episodeWork.compare')}
                  </Link>
                </DropdownMenuItem>
              ) : null}
              <DropdownMenuItem className="min-h-11" onSelect={onEditTitle}>
                {t('episodeList.editKoreanTitle')}
              </DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
        ) : null}
        {!workspace && !readingOnly && !editor ? (
          <IconButton
            icon={Pencil}
            label={t('episodeList.editKoreanTitle')}
            onClick={onEditTitle}
            className="size-8 rounded-full border-transparent bg-transparent text-muted hover:border-border hover:bg-surface-strong hover:text-foreground"
          />
        ) : null}
      </div>

      {isReadable && offlineFailure ? (
        <p
          role="alert"
          className="col-span-full row-start-3 min-w-0 break-words px-1 pb-1 text-xs text-error"
        >
          {offlineFailure}
        </p>
      ) : null}

      {isProcessing ? (
        <div className="absolute inset-x-0 bottom-0 h-0.5 bg-accent/20">
          <div className="h-full w-3/5 motion-safe:animate-pulse rounded-full bg-accent" />
        </div>
      ) : null}
    </article>
  );
}

function EpisodeTitle({ episode, compact }: { episode: Episode; compact: boolean }) {
  const { t } = useTranslation();
  const number = String(episode.episodeNumber);
  const titleKo = episode.titleKo?.trim() ?? '';
  const titleJa = episode.titleJa?.trim() ?? '';
  const ko = titleKo.normalize('NFKC') === number ? '' : titleKo;
  const ja = [number, ko.normalize('NFKC')].includes(titleJa.normalize('NFKC')) ? '' : titleJa;
  const primary = ko || ja;
  const distinctNumber = compact && /^[0-9]+$/.test(primary.normalize('NFKC'));

  return (
    <>
      <span className="shrink-0 font-mono text-sm text-foreground">#{number}</span>
      {primary ? (
        <span className="min-w-0">
          <span
            lang={distinctNumber ? undefined : ko ? 'ko' : 'ja'}
            className="block text-sm leading-snug [overflow-wrap:anywhere]"
          >
            {distinctNumber ? t('episodeList.numberTitle', { title: primary }) : primary}
          </span>
          {ko && ja ? (
            <span
              lang="ja"
              className="block text-xs leading-snug text-muted/60 [overflow-wrap:anywhere]"
            >
              {ja}
            </span>
          ) : null}
        </span>
      ) : null}
    </>
  );
}

function EpisodeTitleInput({
  editor,
  titleJa,
}: {
  editor: EpisodeTitleEditor;
  titleJa: string | null;
}) {
  const { t } = useTranslation();
  return (
    <div className="flex min-w-0 flex-col gap-1">
      <input
        type="text"
        aria-label={t('episodeList.editKoreanTitle')}
        value={editor.value}
        onChange={(event) => editor.onChange(event.target.value)}
        autoFocus
        onKeyDown={(event) => {
          if (event.key === 'Enter' && !event.nativeEvent.isComposing) {
            event.preventDefault();
            editor.onSave();
          } else if (event.key === 'Escape') {
            editor.onCancel();
          }
        }}
        className="w-full rounded-sm border border-border bg-background px-2 py-1 text-sm focus-visible:outline-2 focus-visible:outline-accent"
      />
      <div className="flex min-w-0 items-center gap-2 text-xs">
        <button
          type="button"
          disabled={editor.saving}
          onClick={editor.onSave}
          className="text-accent hover:underline disabled:opacity-50"
        >
          {editor.saving ? '…' : t('glossary.save')}
        </button>
        <button type="button" onClick={editor.onCancel} className="text-muted hover:underline">
          {t('glossary.cancel')}
        </button>
        <span lang="ja" className="ml-auto truncate text-muted/60">
          {titleJa}
        </span>
      </div>
      {editor.error ? (
        <span role="alert" className="text-xs text-error">
          {t('episodeWork.titleFailed')}
        </span>
      ) : null}
    </div>
  );
}

function EpisodeStatus({
  episode,
  readingOnly,
  workspace,
  reviewHref,
  workStatus,
}: {
  episode: Episode;
  readingOnly: boolean;
  reviewHref: string;
  workStatus: Episode['translationStatus'];
  workspace: boolean;
}) {
  const { t } = useTranslation();
  const shortfall = episode.paragraphShortfall;
  const fetchLabel = {
    pending: readingOnly ? t('episodeList.notCollected') : t('status.fetchPending'),
    fetching: t('status.fetchFetching'),
    fetched: t('status.fetched'),
    failed: t('status.fetchFailed'),
  }[episode.fetchStatus];

  return (
    <div
      className={cn(
        'col-start-1 row-start-2 flex min-w-0 flex-wrap items-center gap-1.5 px-1 pb-1 text-xs text-muted',
        (!readingOnly || workspace) && 'sm:col-start-2 sm:row-start-1 sm:justify-end sm:p-0'
      )}
    >
      {(!readingOnly || workspace) && episode.hasTranslation ? (
        <span className="rounded-full bg-success/10 px-2 py-0.5 text-success">
          {workspace ? t('status.translated') : 'KO'}
        </span>
      ) : null}
      {episode.fetchStatus !== 'fetched' || (!readingOnly && !episode.hasTranslation) ? (
        <span className={cn(episode.fetchStatus === 'failed' && 'text-error')}>{fetchLabel}</span>
      ) : !episode.hasTranslation ? (
        <span>{t(workspace ? 'work.untranslated' : 'episodeList.originalOnly')}</span>
      ) : null}
      {shortfall ? (
        <Link
          href={reviewHref}
          prefetch={false}
          className="inline-flex min-w-0 items-center gap-1 rounded-full border border-warning/40 bg-warning/10 px-2 py-0.5 text-secondary hover:bg-warning/20 focus-visible:outline-2 focus-visible:outline-accent"
        >
          <TriangleAlert aria-hidden="true" className="size-3 shrink-0 text-warning" />
          <span>
            {t('translation.paragraphShortfall')}
            {readingOnly
              ? ''
              : ` · ${t('translation.paragraphCounts', {
                  source: shortfall.sourceParagraphs,
                  target: shortfall.translatedParagraphs,
                })}`}
          </span>
        </Link>
      ) : null}
      {workspace && episode.hasResidueWarning ? (
        <span className="rounded-full bg-warning/10 px-2 py-0.5 text-secondary">
          {t('quality.code.UNTRANSLATED_SEGMENTS')}
        </span>
      ) : null}
      {workStatus === 'processing' ? (
        <EpisodeTranslationBadge
          episodeId={episode.id}
          label={t('status.translationProcessing')}
          percent={episode.translationProgressPercent ?? null}
        />
      ) : null}
      {workStatus === 'queued' ? (
        <span className="rounded-full bg-accent/10 px-2 py-0.5 text-accent">
          {t('status.translationQueued')}
        </span>
      ) : null}
      {(!readingOnly || workspace) && workStatus === 'failed' ? (
        <span className="rounded-full bg-error/10 px-2 py-0.5 text-error">
          {t('status.translationFailed')}
        </span>
      ) : null}
      {!readingOnly && episode.translationModel && episode.hasTranslation ? (
        <span className="max-w-32 truncate sm:max-w-52" title={episode.translationModel}>
          {episode.translationModel.split('/').pop()}
        </span>
      ) : null}
    </div>
  );
}
