'use client';

import { useRef, useState } from 'react';
import { useTranslation } from '@/lib/i18n/client';
import type { EpisodeListItem } from '@/modules/catalog/api/schemas';

export function EpisodeWorkAction({
  episode,
  novelId,
  onChanged,
}: {
  episode: EpisodeListItem;
  novelId: string;
  onChanged?: () => Promise<void>;
}) {
  const { t } = useTranslation();
  const busyRef = useRef(false);
  const [busy, setBusy] = useState(false);
  const [feedback, setFeedback] = useState('');
  const collect = episode.fetchStatus !== 'fetched';
  const status = episode.translationWorkStatus ?? episode.translationStatus;
  if (!collect && (episode.hasTranslation || status === 'queued' || status === 'processing'))
    return null;
  if (collect && episode.fetchStatus === 'fetching') return null;
  async function request() {
    if (busyRef.current) return;
    busyRef.current = true;
    setBusy(true);
    setFeedback('');
    try {
      const response = await fetch(
        collect
          ? `/api/novels/${novelId}/episodes/${episode.id}/collect`
          : `/api/translations/episodes/${episode.id}/request`,
        collect
          ? {
              method: 'POST',
            }
          : {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({ onlyIfMissing: true }),
            }
      );
      const result = await response.json();
      if (!response.ok) {
        if (result.code === 'already_scheduled') {
          setFeedback(t('work.alreadyScheduled'));
          await onChanged?.();
          return;
        }
        throw new Error();
      }
      if (!collect) window.dispatchEvent(new Event('translation-queue-changed'));
      await onChanged?.();
    } catch {
      setFeedback(t(collect ? 'work.collectFailed' : 'translation.requestFailed'));
    } finally {
      busyRef.current = false;
      setBusy(false);
    }
  }
  return (
    <div className="flex max-w-40 flex-col items-end">
      <button
        type="button"
        onClick={() => void request()}
        disabled={busy}
        aria-busy={busy}
        aria-label={t(collect ? 'work.collectEpisode' : 'work.translateEpisode', {
          number: episode.episodeNumber,
        })}
        className="min-h-11 rounded-lg border border-accent/30 bg-accent/10 px-2.5 text-xs font-medium text-accent hover:bg-accent/20 disabled:opacity-60"
      >
        {busy ? '…' : t(collect ? 'work.collect' : 'translation.translate')}
      </button>
      {feedback && (
        <span role="alert" className="text-xs text-error">
          {feedback}
        </span>
      )}
    </div>
  );
}
