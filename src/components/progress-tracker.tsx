'use client';

import { useEffect, useState } from 'react';
import { getVisibleReaderParagraphs } from '@/components/reader/reader-paragraphs';
import type { ReaderMode } from '@/components/reader/reader-mode';
import {
  createReadingSyncToken,
  isSavedReaderDocument,
  markReadingSessionSynced,
  readSessionForRestore,
  writeReadingSession,
  type ReadingSession,
} from '@/lib/offline/reading-session';
import {
  isConfirmedProgressAck,
  queueProgressUpdate,
  type ProgressPayload,
} from '@/lib/offline/progress-queue';
import {
  captureOfflineProfileSnapshot,
  isOfflineProfileSnapshotCurrent,
  OFFLINE_PROFILE_HEADER,
  OFFLINE_PROFILE_READY_EVENT,
} from '@/lib/offline/profile';

interface Props {
  episodeId: string;
  initialLanguage: 'ja' | 'ko';
  lastReadAt?: string | null;
  initialTranslationId?: string | null;
  initialScrollAnchor?: string | null;
  initialProgressPercent?: number | null;
}

const FONT_READY_WAIT_MS = 150;

export function ProgressTracker({
  episodeId,
  initialLanguage,
  initialTranslationId = null,
  lastReadAt,
  initialScrollAnchor,
  initialProgressPercent,
}: Props) {
  const [profileVersion, setProfileVersion] = useState(0);
  useEffect(() => {
    const ready = () => setProfileVersion((version) => version + 1);
    window.addEventListener(OFFLINE_PROFILE_READY_EVENT, ready);
    return () => window.removeEventListener(OFFLINE_PROFILE_READY_EVENT, ready);
  }, []);
  useEffect(() => {
    const profileSnapshot = captureOfflineProfileSnapshot();
    const cachedDocument = isSavedReaderDocument();
    const saved = profileSnapshot
      ? readSessionForRestore(profileSnapshot.profileKey, episodeId, lastReadAt)
      : null;
    const compatible = saved?.translationId === initialTranslationId ? saved : null;
    let mode: ReaderMode = compatible?.mode ?? initialLanguage;
    let translationId = initialTranslationId;
    let language: 'ja' | 'ko' = mode === 'ja' ? 'ja' : 'ko';
    let pendingSession: ReadingSession | undefined;
    let restoreScrollY: number | undefined;
    let restored = false;
    let disposed = false;
    let restoreTimer: ReturnType<typeof setTimeout>;
    let fontWaitTimer: ReturnType<typeof setTimeout> | undefined;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let pending: ProgressPayload | undefined;

    function captureProgress(): ProgressPayload | undefined {
      const paragraphs = getVisibleReaderParagraphs(episodeId);
      if (!paragraphs.length) return;
      const scrollTop = window.scrollY;
      const docHeight = document.documentElement.scrollHeight - window.innerHeight;
      const progressPercent =
        docHeight > 0 ? Math.max(0, Math.min(100, (scrollTop / docHeight) * 100)) : 0;

      const paragraph =
        paragraphs.find((entry) => entry.getBoundingClientRect().bottom > 0) ?? paragraphs.at(-1);
      const anchor = paragraph?.dataset.readerParagraph ?? null;
      const updatedAt = Date.now();
      pendingSession = {
        updatedAt,
        progressPercent,
        scrollAnchor: anchor,
        offset: paragraph?.getBoundingClientRect().top ?? 0,
        mode,
        translationId,
      };

      return {
        episodeId,
        language,
        scrollAnchor: anchor,
        progressPercent: Math.round(progressPercent),
        clientUpdatedAt: new Date(updatedAt).toISOString(),
      };
    }

    function saveProgress(payload: ProgressPayload | undefined) {
      if (
        !payload ||
        disposed ||
        !profileSnapshot ||
        !isOfflineProfileSnapshotCurrent(profileSnapshot)
      )
        return;

      const effectiveUpdatedAt = payload.clientUpdatedAt
        ? Date.parse(payload.clientUpdatedAt)
        : Date.now();
      let syncToken: string | undefined;

      if (pendingSession) {
        syncToken = createReadingSyncToken();
        // Persist before awaiting IndexedDB because navigation can interrupt the async write.
        writeReadingSession(profileSnapshot.profileKey, episodeId, {
          ...pendingSession,
          needsSync: true,
          syncToken,
        });
        pendingSession = undefined;
      }

      const queueForRetry = () => {
        if (!isOfflineProfileSnapshotCurrent(profileSnapshot)) return;
        const queuedPayload: ProgressPayload = syncToken ? { ...payload, syncToken } : payload;
        void queueProgressUpdate(queuedPayload).catch(() => {});
      };

      if (!navigator.onLine) {
        queueForRetry();
        return;
      }
      void fetch('/api/progress', {
        method: 'PUT',
        headers: {
          'Content-Type': 'application/json',
          [OFFLINE_PROFILE_HEADER]: profileSnapshot.profileKey,
        },
        body: JSON.stringify(payload),
        keepalive: true,
      })
        .then(async (response) => {
          const status = response?.status;
          const contentType = (response?.headers?.get?.('content-type') || '').toLowerCase();
          if (
            status >= 500 ||
            status === 408 ||
            status === 409 ||
            status === 429 ||
            (status >= 400 &&
              status < 500 &&
              (response.redirected || contentType.includes('text/html')))
          ) {
            queueForRetry();
            return;
          }
          if (status >= 200 && status < 300) {
            const confirmed =
              typeof response.ok === 'boolean' ? await isConfirmedProgressAck(response) : true;
            if (!confirmed) {
              queueForRetry();
              return;
            }
          }
          if (
            isOfflineProfileSnapshotCurrent(profileSnapshot) &&
            Number.isFinite(effectiveUpdatedAt)
          ) {
            markReadingSessionSynced(
              profileSnapshot.profileKey,
              episodeId,
              effectiveUpdatedAt,
              syncToken
            );
          }
        })
        .catch(() => queueForRetry());
    }

    function finishRestoration() {
      restored = true;
      restoreScrollY = window.scrollY;
      if (!cachedDocument) {
        restoreTimer = setTimeout(() => saveProgress(captureProgress()), 50);
      } else if (profileSnapshot && isOfflineProfileSnapshotCurrent(profileSnapshot)) {
        const fitsInViewport =
          document.documentElement.scrollHeight > 0 &&
          document.documentElement.scrollHeight <= window.innerHeight;
        const firstUnreadOpen = !saved && !lastReadAt;

        if (firstUnreadOpen || (!saved && fitsInViewport)) {
          const snapshot = captureProgress();
          if (snapshot) {
            saveProgress(snapshot);
            return;
          }
        }

        let bookmark = saved;
        if (!bookmark) {
          captureProgress();
          if (pendingSession) {
            bookmark = { ...pendingSession, updatedAt: lastReadAt ? Date.parse(lastReadAt) : 0 };
          }
          pendingSession = undefined;
        }
        if (bookmark)
          writeReadingSession(profileSnapshot.profileKey, episodeId, {
            ...bookmark,
            lastOpenedAt: Date.now(),
          });
      }
    }

    function restorePosition(attempt: number = 0) {
      if (disposed || restored) {
        return;
      }

      const anchorId = compatible ? compatible.scrollAnchor : saved ? null : initialScrollAnchor;
      const percent = saved?.progressPercent ?? initialProgressPercent;
      const anchor = anchorId
        ? getVisibleReaderParagraphs(episodeId).find(
            (paragraph) => paragraph.dataset.readerParagraph === anchorId
          )
        : null;

      if (anchor) {
        if (compatible) {
          window.scrollBy({
            top: anchor.getBoundingClientRect().top - compatible.offset,
            behavior: 'instant',
          });
        } else {
          anchor.scrollIntoView({ block: 'start' });
        }
        finishRestoration();
        return;
      }

      if (anchorId && attempt < 8) {
        restoreTimer = setTimeout(() => restorePosition(attempt + 1), 150);
        return;
      }

      if (percent && percent > 0) {
        const docHeight = document.documentElement.scrollHeight - window.innerHeight;
        window.scrollTo({
          top: (docHeight * percent) / 100,
          behavior: 'auto',
        });
      }

      finishRestoration();
    }

    function startRestoration() {
      const fonts = document.fonts;
      if (fonts && 'ready' in fonts && fonts.status !== 'loaded') {
        let started = false;
        const run = () => {
          if (started || disposed) return;
          started = true;
          clearTimeout(fontWaitTimer);
          restorePosition();
        };
        fontWaitTimer = setTimeout(run, FONT_READY_WAIT_MS);
        void fonts.ready.then(run, run);
        return;
      }
      restorePosition();
    }

    function onLanguageChange(event: Event) {
      const detail = (
        event as CustomEvent<{
          episodeId: string;
          mode?: ReaderMode;
          translationId?: string | null;
          language: 'ja' | 'ko';
        }>
      ).detail;
      if (detail?.episodeId === episodeId) {
        language = detail.language;
        mode = detail.mode ?? detail.language;
        if (detail.translationId !== undefined) translationId = detail.translationId;
        if (restored) {
          pending = captureProgress();
          flushPending();
        }
      }
    }

    function onScroll() {
      if (!restored) {
        return;
      }

      if (cachedDocument && restoreScrollY === window.scrollY) return;
      restoreScrollY = undefined;
      const snapshot = captureProgress();
      if (!snapshot) return;
      pending = snapshot;
      clearTimeout(timer);
      timer = setTimeout(flushPending, 1500);
    }

    function flushPending() {
      clearTimeout(timer);
      timer = undefined;
      const snapshot = pending;
      pending = undefined;
      saveProgress(snapshot);
    }
    function onVisibilityChange() {
      if (document.hidden) flushPending();
    }
    function onDocumentClick(event: MouseEvent) {
      if (!pending) return;
      const target = event.target as Element | null;
      if (target?.closest?.('a[href]')) {
        flushPending();
      }
    }

    restoreTimer = setTimeout(startRestoration, 50);
    window.addEventListener('pagehide', flushPending);
    document.addEventListener('visibilitychange', onVisibilityChange);
    document.addEventListener('click', onDocumentClick, true);
    window.addEventListener('reader-language-change', onLanguageChange as EventListener);
    window.addEventListener('scroll', onScroll, { passive: true });
    return () => {
      flushPending();
      disposed = true;
      clearTimeout(restoreTimer);
      clearTimeout(fontWaitTimer);
      window.removeEventListener('pagehide', flushPending);
      document.removeEventListener('visibilitychange', onVisibilityChange);
      document.removeEventListener('click', onDocumentClick, true);
      window.removeEventListener('reader-language-change', onLanguageChange as EventListener);
      window.removeEventListener('scroll', onScroll);
    };
  }, [
    episodeId,
    initialLanguage,
    initialTranslationId,
    lastReadAt,
    initialProgressPercent,
    initialScrollAnchor,
    profileVersion,
  ]);

  return null;
}
