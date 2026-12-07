'use client';

import { useState, useCallback, useEffect } from 'react';
import { AnimatePresence, motion, useReducedMotion } from 'motion/react';
import { Check, Download, RefreshCw } from 'lucide-react';
import { DropdownMenuItem } from '@/components/ui/dropdown-menu';
import { Dialog, DialogContent, DialogDescription, DialogTitle } from '@/components/ui/dialog';
import { useOptionalReaderMode } from './reader/reader-mode';
import { IconButton } from '@/components/ui/icon-button';
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from '@/components/ui/tooltip';
import { downloadEpisode } from '@/lib/offline/download-episode';
import { removeOfflineEpisode } from '@/lib/offline/remove-episode';
import { useTranslation } from '@/lib/i18n/client';
import { useOfflineEpisodeStatus } from '@/lib/offline/use-offline-status';
import { cn } from '@/lib/ui/cn';
import { reduceMotionTransition } from '@/lib/ui/motion';

const MotionIconButton = motion.create(IconButton);

interface Props {
  episodeId: string;
  novelId: string;
  episodeNumber: number;
  titleJa: string | null;
  titleKo: string | null;
  hasTranslation: boolean;
  latestTranslationId?: string | null;
  size?: 'sm' | 'md' | 'lg';
  presentation?: 'toolbar' | 'menuItem';
  onRowFailureChange?: (failure: string | null) => void;
}

export function OfflineDownloadButton({
  episodeId,
  novelId,
  episodeNumber,
  titleJa,
  titleKo,
  hasTranslation,
  latestTranslationId,
  size = 'md',
  presentation = 'toolbar',
  onRowFailureChange,
}: Props) {
  const { t, locale } = useTranslation();
  const reader = useOptionalReaderMode();
  const selectedTranslationId = reader?.translation?.id;
  const {
    isDownloaded,
    downloadedAt,
    translationId,
    hasTranslation: savedHasTranslation,
  } = useOfflineEpisodeStatus(episodeId);
  const [manage, setManage] = useState(false);
  const reduceMotion = useReducedMotion();
  const [busyAction, setBusyAction] = useState<'download' | 'remove' | null>(null);
  const busy = busyAction !== null;
  const [error, setError] = useState<'download' | 'quota' | 'profile' | 'remove' | null>(null);

  const requestedTranslationId = selectedTranslationId ?? latestTranslationId ?? undefined;
  const isSelectedDifferent = Boolean(
    selectedTranslationId && selectedTranslationId !== translationId
  );
  const isOutdated =
    isDownloaded &&
    (Boolean(requestedTranslationId && translationId !== requestedTranslationId) ||
      (hasTranslation && !savedHasTranslation));

  const handleDownload = useCallback(async () => {
    setBusyAction('download');
    setError(null);
    try {
      const result = await downloadEpisode(
        episodeId,
        novelId,
        episodeNumber,
        titleJa,
        titleKo,
        hasTranslation,
        requestedTranslationId
      );
      if (!result.success) {
        const cause = result.error ?? '';
        setError(
          /storage nearly full|quota/i.test(cause)
            ? 'quota'
            : /profile/i.test(cause)
              ? 'profile'
              : 'download'
        );
      } else {
        setManage(false);
      }
    } catch {
      setError('download');
    } finally {
      setBusyAction(null);
    }
  }, [episodeId, novelId, episodeNumber, titleJa, titleKo, hasTranslation, requestedTranslationId]);

  const handleRemove = useCallback(async () => {
    setBusyAction('remove');
    setError(null);
    try {
      await removeOfflineEpisode(episodeId);
      setManage(false);
    } catch {
      setError('remove');
    } finally {
      setBusyAction(null);
    }
  }, [episodeId]);

  const isLarge = size === 'lg';
  const removeLabel = t(isLarge ? 'episodeList.offlineRemove' : 'offline.removeDownload');
  const downloadLabel = t('episodeList.offlineDownload');
  const manageLabel = t('offline.manageEpisode');
  const actionLabel = isDownloaded ? manageLabel : downloadLabel;
  const refreshLabel = isSelectedDifferent
    ? t('offline.saveSelected')
    : isOutdated
      ? t('offline.updateSaved')
      : t('offline.refreshSaved');
  const activate = () => {
    if (isDownloaded) {
      setError(null);
      setManage(true);
    } else void handleDownload();
  };
  const failure = error
    ? t(
        (
          {
            download: 'offline.downloadFailed',
            quota: 'offline.quotaFailed',
            profile: 'offline.profileChanged',
            remove: 'offline.removeFailed',
          } as const
        )[error]
      )
    : null;
  useEffect(() => {
    onRowFailureChange?.(manage ? null : failure);
  }, [failure, manage, onRowFailureChange]);

  const detail =
    failure ??
    (busy
      ? t(busyAction === 'remove' ? 'offline.removing' : 'offline.downloading')
      : isOutdated
        ? t('offline.updateAvailable')
        : isDownloaded && downloadedAt
          ? t('offline.savedSince', { age: formatAge(downloadedAt, locale) })
          : actionLabel);
  const transition = reduceMotionTransition(Boolean(reduceMotion));

  const management = isDownloaded && (
    <Dialog open={manage} onOpenChange={setManage}>
      <DialogContent>
        <DialogTitle>{manageLabel}</DialogTitle>
        <DialogDescription>
          {t('offline.savedEpisodeDescription', { number: episodeNumber })}
        </DialogDescription>
        <div className="mt-5 flex flex-col gap-2">
          <a
            href={'/offline/reader/' + episodeId}
            className="rounded-lg bg-accent px-4 py-3 text-center text-sm font-medium text-accent-contrast"
          >
            {t('offline.openSaved')}
          </a>
          <button
            type="button"
            disabled={busy}
            onClick={() => void handleDownload()}
            className={cn(
              'rounded-lg border px-4 py-3 text-sm transition-colors disabled:opacity-50',
              isOutdated
                ? 'border-warning/50 bg-warning/10 font-medium text-foreground hover:bg-warning/15'
                : 'border-border hover:bg-surface-strong'
            )}
          >
            {busyAction === 'download' ? detail : refreshLabel}
          </button>
          <button
            type="button"
            disabled={busy}
            onClick={() => void handleRemove()}
            className="rounded-lg border border-border px-4 py-3 text-sm text-error"
          >
            {busyAction === 'remove' ? detail : removeLabel}
          </button>
          <button
            type="button"
            onClick={() => setManage(false)}
            className="min-h-11 text-sm text-muted"
          >
            {t('common.cancel')}
          </button>
          {failure && (
            <span role="alert" className="text-sm text-error">
              {failure}
            </span>
          )}
        </div>
      </DialogContent>
    </Dialog>
  );

  if (presentation === 'menuItem') {
    return (
      <>
        <DropdownMenuItem
          onSelect={(event) => {
            event.preventDefault();
            activate();
          }}
          disabled={busy}
          aria-busy={busy}
          aria-label={busy ? detail : actionLabel}
          className="flex-col items-start"
        >
          <AnimatePresence initial={false} mode="wait">
            <motion.span
              key={isDownloaded ? (isOutdated ? 'outdated' : 'remove') : 'download'}
              initial={reduceMotion ? false : { opacity: 0, y: -2 }}
              animate={{ opacity: 1, y: 0 }}
              exit={reduceMotion ? { opacity: 0 } : { opacity: 0, y: 2 }}
              transition={transition}
              className="inline-flex items-center"
            >
              {isDownloaded ? (
                isOutdated ? (
                  <RefreshCw aria-hidden="true" className="mr-2 size-4 text-warning" />
                ) : (
                  <Check aria-hidden="true" className="mr-2 size-4" />
                )
              ) : (
                <Download aria-hidden="true" className="mr-2 size-4" />
              )}
              {busy ? detail : actionLabel}
            </motion.span>
          </AnimatePresence>
          {isOutdated && !busy && (
            <span className="pl-6 text-[11px] text-warning">{t('offline.updateAvailable')}</span>
          )}
          {failure && (
            <span role="alert" className="text-xs text-error">
              {failure}
            </span>
          )}
        </DropdownMenuItem>
        {management}
      </>
    );
  }

  if (size !== 'sm') {
    const buttonIcon = isDownloaded ? (isOutdated ? RefreshCw : Check) : Download;
    return (
      <>
        <TooltipProvider>
          <Tooltip>
            <TooltipTrigger asChild>
              <MotionIconButton
                key={isDownloaded ? (isOutdated ? 'outdated' : 'downloaded') : 'idle'}
                icon={buttonIcon}
                label={busy ? detail : actionLabel}
                onClick={activate}
                disabled={busy}
                aria-busy={busy}
                data-offline-outdated={isOutdated ? 'true' : undefined}
                initial={reduceMotion ? false : { opacity: 0, scale: 0.94 }}
                animate={{ opacity: 1, scale: 1 }}
                transition={transition}
                className={cn(
                  isLarge ? 'size-11' : 'size-8',
                  isDownloaded
                    ? isOutdated
                      ? 'rounded-full border-warning/40 bg-warning/10 text-warning hover:border-warning hover:bg-warning/15'
                      : 'rounded-full border-success/30 bg-success/5 text-success hover:border-border-strong hover:bg-surface-strong hover:text-foreground'
                    : 'rounded-full border-border bg-surface text-muted hover:bg-surface-strong hover:text-foreground'
                )}
              />
            </TooltipTrigger>
            <TooltipContent>{detail}</TooltipContent>
          </Tooltip>
        </TooltipProvider>
        {management}
        {failure && !manage && !onRowFailureChange && (
          <span role="alert" className="text-xs text-error">
            {failure}
          </span>
        )}
      </>
    );
  }

  if (isDownloaded) {
    return (
      <>
        <button
          type="button"
          onClick={activate}
          disabled={busy}
          aria-label={manageLabel}
          aria-busy={busy}
          data-offline-outdated={isOutdated ? 'true' : undefined}
          title={detail}
          className={cn(
            'inline-flex items-center gap-1 rounded-full border px-1.5 py-0.5 text-[10px] font-medium transition-colors disabled:opacity-50',
            isOutdated
              ? 'border-warning/40 bg-warning/10 text-warning hover:border-warning hover:bg-warning/15'
              : 'border-success/30 bg-success/5 text-success hover:border-border-strong hover:bg-surface-strong hover:text-foreground'
          )}
        >
          <AnimatePresence initial={false} mode="wait">
            <motion.span
              key={busy ? 'busy' : isOutdated ? 'outdated' : 'downloaded'}
              initial={reduceMotion ? false : { opacity: 0, scale: 0.94 }}
              animate={{ opacity: 1, scale: 1 }}
              exit={{ opacity: 0 }}
              transition={transition}
            >
              {busy ? '…' : isOutdated ? '↻' : '✓✓'}
            </motion.span>
          </AnimatePresence>
        </button>
        {management}
      </>
    );
  }

  return (
    <>
      <button
        type="button"
        onClick={handleDownload}
        disabled={busy}
        aria-label={busy ? detail : downloadLabel}
        aria-busy={busy}
        title={detail}
        className="inline-flex items-center gap-1 rounded-full border border-border bg-surface px-1.5 py-0.5 text-[10px] text-muted transition-colors hover:bg-surface-strong hover:text-foreground disabled:opacity-50"
      >
        <AnimatePresence initial={false} mode="wait">
          <motion.span
            key={busy ? 'busy' : 'idle'}
            initial={reduceMotion ? false : { opacity: 0, scale: 0.94 }}
            animate={{ opacity: 1, scale: 1 }}
            exit={{ opacity: 0 }}
            transition={transition}
            className={busy ? 'inline-block h-2 w-2 animate-pulse rounded-full bg-accent' : ''}
          >
            {busy ? null : '↓'}
          </motion.span>
        </AnimatePresence>
      </button>
      {failure && (
        <span role="alert" className="text-xs text-error">
          {failure}
        </span>
      )}
    </>
  );
}

function formatAge(timestampMs: number, locale: 'ko' | 'en'): string {
  const format = new Intl.RelativeTimeFormat(locale === 'ko' ? 'ko-KR' : 'en-US', {
    style: 'short',
  });
  const minutes = Math.max(0, Math.floor((Date.now() - timestampMs) / 60_000));
  if (minutes < 60) return format.format(-minutes, 'minute');
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return format.format(-hours, 'hour');
  return format.format(-Math.floor(hours / 24), 'day');
}
