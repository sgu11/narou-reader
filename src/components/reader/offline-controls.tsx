'use client';

import {
  createContext,
  useContext,
  useEffect,
  useState,
  useSyncExternalStore,
  type ReactNode,
} from 'react';
import { ArrowLeft, ChevronLeft, ChevronRight, Globe } from 'lucide-react';
import { ReaderSettings } from '@/components/reader-settings';
import { useTranslation } from '@/lib/i18n/client';
import { ensureOfflineBroadcastBridge } from '@/lib/offline/broadcast';
import { getOfflineEpisodesByNovel, openOfflineDB } from '@/lib/offline/db';
import {
  captureOfflineProfileSnapshot,
  isOfflineProfileSnapshotCurrent,
} from '@/lib/offline/profile';
import { isSavedReaderDocument } from '@/lib/offline/reading-session';
import type { OfflineEpisode } from '@/lib/offline/types';
import { useReaderMode } from './reader-mode';

function subscribeConnectivity(notify: () => void) {
  window.addEventListener('online', notify);
  window.addEventListener('offline', notify);
  return () => {
    window.removeEventListener('online', notify);
    window.removeEventListener('offline', notify);
  };
}

export function useSavedReader() {
  return useSyncExternalStore(subscribeConnectivity, isSavedReaderDocument, () => false);
}

function getOnlineSnapshot() {
  return typeof navigator === 'undefined' ? false : navigator.onLine;
}

function useIsOnline() {
  return useSyncExternalStore(subscribeConnectivity, getOnlineSnapshot, () => false);
}

function resolveEpisodeId(explicitId?: string): string | null {
  if (explicitId) return explicitId;
  if (typeof document === 'undefined') return null;
  const fromDom = document
    .querySelector('[data-reader-episode-id]')
    ?.getAttribute('data-reader-episode-id');
  if (fromDom) return fromDom;
  const match = /^\/(?:offline\/)?reader\/([a-zA-Z0-9_-]+)$/.exec(location.pathname);
  return match?.[1] ?? null;
}

const SavedNavigation = createContext<{
  local: boolean;
  episodeId: string | null;
  prev?: OfflineEpisode;
  next?: OfflineEpisode;
  prevGap: boolean;
  nextGap: boolean;
}>({ local: false, episodeId: null, prevGap: false, nextGap: false });

export function SavedReaderNavigation({
  episodeId,
  novelId,
  episodeNumber,
  previousId,
  nextId,
  children,
}: {
  episodeId?: string;
  novelId: string;
  episodeNumber: number;
  previousId: string | null;
  nextId: string | null;
  children: ReactNode;
}) {
  const local = useSavedReader();
  const [episodes, setEpisodes] = useState<OfflineEpisode[]>([]);
  useEffect(() => {
    if (!local) return;
    ensureOfflineBroadcastBridge();
    let active = true;

    const load = async () => {
      const profile = captureOfflineProfileSnapshot();
      if (!profile) return;
      const db = await openOfflineDB();
      try {
        const rows = await getOfflineEpisodesByNovel(db, profile.profileKey, novelId);
        if (active && isOfflineProfileSnapshotCurrent(profile))
          setEpisodes(rows.sort((a, b) => a.episodeNumber - b.episodeNumber));
      } finally {
        db.close();
      }
    };
    const refresh = () => {
      void load().catch(() => {});
    };
    refresh();
    window.addEventListener('offline-profile-ready', refresh);
    window.addEventListener('pageshow', refresh);
    window.addEventListener('offline-downloads-changed', refresh);
    return () => {
      active = false;
      window.removeEventListener('offline-profile-ready', refresh);
      window.removeEventListener('pageshow', refresh);
      window.removeEventListener('offline-downloads-changed', refresh);
    };
  }, [local, novelId]);
  const prev = episodes.findLast((row) => row.episodeNumber < episodeNumber);
  const next = episodes.find((row) => row.episodeNumber > episodeNumber);
  return (
    <SavedNavigation.Provider
      value={{
        local,
        episodeId: resolveEpisodeId(episodeId),
        prev,
        next,
        prevGap: !!prev && prev.episodeId !== previousId,
        nextGap: !!next && next.episodeId !== nextId,
      }}
    >
      {children}
    </SavedNavigation.Provider>
  );
}

function missingRange(current: number, target: number) {
  const first = Math.min(current, target) + 1;
  const last = Math.max(current, target) - 1;
  if (last < first) return null;
  return first === last ? String(first) : first + '–' + last;
}

export function ReaderToolbarContent({
  children,
  novelId,
  novelTitle,
  episodeNumber,
}: {
  children: ReactNode;
  novelId: string;
  novelTitle: string;
  episodeNumber: number;
}) {
  const { local, episodeId, prev, next, prevGap, nextGap } = useContext(SavedNavigation);
  const online = useIsOnline();
  const { t } = useTranslation();
  const { mode, translation, update } = useReaderMode();
  if (!local) return children;
  const gap = next && nextGap ? missingRange(episodeNumber, next.episodeNumber) : null;
  return (
    <div className="mx-auto flex max-w-3xl flex-wrap items-center gap-x-2 px-3 py-1 text-sm">
      <a
        href={'/offline/novels/' + novelId}
        className="flex min-h-11 min-w-0 flex-1 items-center gap-2 text-foreground"
      >
        <ArrowLeft className="size-4 shrink-0" aria-hidden="true" />
        <span className="min-w-0">
          <span className="block truncate text-sm font-medium">{novelTitle}</span>
          <span className="block text-xs text-muted">
            {t('offline.savedCopy')} · #{episodeNumber}
          </span>
        </span>
      </a>
      <div className="flex gap-1">
        {[prev, next].map((row, index) => {
          if (!row) return null;
          const label =
            index === 0
              ? prevGap
                ? 'offline.previousSaved'
                : 'reader.previousEpisode'
              : nextGap
                ? 'offline.nextSaved'
                : 'reader.nextEpisode';
          const Icon = index === 0 ? ChevronLeft : ChevronRight;
          return (
            <a
              key={row.episodeId}
              href={'/offline/reader/' + row.episodeId}
              aria-label={t(label) + ' · #' + row.episodeNumber}
              className="inline-flex min-h-11 min-w-11 items-center justify-center gap-1 rounded-lg border border-border px-2 text-xs"
            >
              <Icon className="size-4" aria-hidden="true" />#{row.episodeNumber}
            </a>
          );
        })}
      </div>
      <div className="flex w-full items-center justify-end gap-2 border-t border-border/50 py-0.5 min-[640px]:w-auto min-[640px]:border-0">
        {gap && (
          <span className="mr-auto text-xs text-muted">
            {t('offline.missingRange', { range: gap })}
          </span>
        )}
        {online && episodeId && (
          <a
            href={'/reader/' + episodeId}
            className="inline-flex min-h-10 items-center gap-1.5 rounded-full border border-border px-2.5 text-xs text-secondary transition-colors hover:bg-surface-strong hover:text-foreground"
          >
            <Globe className="size-3.5 shrink-0" aria-hidden="true" />
            <span>{t('offline.openLive')}</span>
          </a>
        )}
        {translation?.translatedText && (
          <div
            className="flex items-center rounded-full border border-border p-0.5"
            role="group"
            aria-label={t('translation.bilingual')}
          >
            {(['ja', 'ko', 'both'] as const).map((value) => (
              <button
                key={value}
                type="button"
                aria-pressed={mode === value}
                onClick={() => update(value, translation)}
                className="min-h-10 min-w-10 rounded-full px-2 text-xs text-secondary aria-pressed:bg-surface-strong aria-pressed:text-foreground"
              >
                {value === 'both' ? 'JA·KO' : value.toUpperCase()}
              </button>
            ))}
          </div>
        )}
        <ReaderSettings />
      </div>
    </div>
  );
}

export function ReaderFooterContent({
  children,
  novelId,
  episodeNumber,
}: {
  children: ReactNode;
  novelId: string;
  episodeNumber: number;
}) {
  const { local, episodeId, prev, next, prevGap, nextGap } = useContext(SavedNavigation);
  const online = useIsOnline();
  const { t } = useTranslation();
  if (!local) return children;
  return (
    <footer className="mt-10 border-t border-border py-6 text-center">
      {!next && <p className="mb-4 text-sm text-muted">{t('offline.endOfDownloads')}</p>}
      {[prev, next].map((row, index) => {
        if (!row || !(index === 0 ? prevGap : nextGap)) return null;
        const range = missingRange(episodeNumber, row.episodeNumber);
        if (!range) return null;
        return (
          <p key={row.episodeId} className="mb-3 text-sm text-muted">
            {t('offline.missingRange', { range })}
          </p>
        );
      })}
      <div className="flex flex-wrap justify-center gap-2">
        {[prev, next].map((row, index) => {
          if (!row) return null;
          const adjacent = !(index === 0 ? prevGap : nextGap);
          const label =
            index === 0
              ? adjacent
                ? 'reader.previousEpisode'
                : 'offline.previousSaved'
              : adjacent
                ? 'reader.nextEpisode'
                : 'offline.nextSaved';
          return (
            <a
              key={row.episodeId}
              href={'/offline/reader/' + row.episodeId}
              className="inline-flex min-h-11 items-center gap-2 rounded-lg border border-border px-3 text-sm"
            >
              {index === 0 && <ChevronLeft className="size-4" aria-hidden="true" />}
              {t(label)} · #{row.episodeNumber}
              {index === 1 && <ChevronRight className="size-4" aria-hidden="true" />}
            </a>
          );
        })}
      </div>
      <div className="mt-2 flex flex-wrap items-center justify-center gap-2">
        <a
          href={'/offline/novels/' + novelId}
          className="inline-flex min-h-11 items-center gap-2 rounded-lg px-3 text-sm text-secondary"
        >
          <ArrowLeft className="size-4" aria-hidden="true" />
          {t('offline.backToEpisodes')}
        </a>
        {online && episodeId && (
          <a
            href={'/reader/' + episodeId}
            className="inline-flex min-h-11 items-center gap-1.5 rounded-lg px-3 text-sm text-secondary hover:text-foreground"
          >
            <Globe className="size-4" aria-hidden="true" />
            {t('offline.openLive')}
          </a>
        )}
      </div>
    </footer>
  );
}
