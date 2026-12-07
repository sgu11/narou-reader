'use client';

import { useEffect, useState } from 'react';
import {
  translationAttemptSchema,
  type TranslationAttempt,
} from '@/modules/translation/api/schemas';

const pollInterval = 2_500;

export function translationStatusUrl(episodeId: string, translationId: string) {
  return `/api/translations/episodes/${episodeId}/status?translationId=${encodeURIComponent(translationId)}`;
}

export function useTranslationAttempt(
  episodeId: string,
  initialAttempt: TranslationAttempt | null,
  onReady: (attempt: TranslationAttempt) => void
) {
  const [attempt, setAttempt] = useState(initialAttempt);
  const [watchedId, setWatchedId] = useState(
    initialAttempt?.status === 'queued' || initialAttempt?.status === 'processing'
      ? initialAttempt.id
      : null
  );
  const [reconnecting, setReconnecting] = useState(false);

  useEffect(() => {
    if (watchedId === null) return;
    const id = watchedId;
    const abort = new AbortController();
    let timer: ReturnType<typeof setTimeout> | undefined;
    let inFlight = false;
    let errors = 0;

    async function refresh() {
      clearTimeout(timer);
      if (abort.signal.aborted || document.visibilityState === 'hidden' || inFlight) return;
      inFlight = true;
      const deadline = new AbortController();
      const timeout = setTimeout(() => deadline.abort(), 10_000);
      try {
        const response = await fetch(translationStatusUrl(episodeId, id), {
          cache: 'no-store',
          signal: AbortSignal.any([abort.signal, deadline.signal]),
        });
        if (abort.signal.aborted) return;
        if (response.status === 404) {
          setAttempt((current) =>
            current?.id === id ? { ...current, status: 'failed', failure: 'missing' } : current
          );
          setReconnecting(false);
          setWatchedId(null);
          return;
        }
        if (!response.ok) throw new Error('Translation status unavailable');
        const next = translationAttemptSchema.parse(await response.json());
        if (abort.signal.aborted) return;
        if (next.id !== id) throw new Error('Translation status ID mismatch');
        setAttempt(next);
        setReconnecting(false);
        errors = 0;
        if (next.status === 'available' || next.status === 'failed') {
          if (next.status === 'available') onReady(next);
          setWatchedId(null);
          return;
        }
      } catch {
        if (abort.signal.aborted) return;
        errors += 1;
        setReconnecting(true);
      } finally {
        clearTimeout(timeout);
        inFlight = false;
      }
      timer = setTimeout(refresh, Math.min(15_000, pollInterval * 2 ** Math.min(errors, 3)));
    }

    void refresh();
    document.addEventListener('visibilitychange', refresh);
    window.addEventListener('online', refresh);
    return () => {
      abort.abort();
      clearTimeout(timer);
      document.removeEventListener('visibilitychange', refresh);
      window.removeEventListener('online', refresh);
    };
  }, [episodeId, onReady, watchedId]);

  function track(next: TranslationAttempt) {
    setAttempt(next);
    setReconnecting(false);
    setWatchedId(next.id);
  }

  function dismiss(id: string) {
    setAttempt((current) => (current?.id === id ? null : current));
    setWatchedId((current) => (current === id ? null : current));
  }

  return { attempt, watching: watchedId !== null, reconnecting, track, dismiss };
}
