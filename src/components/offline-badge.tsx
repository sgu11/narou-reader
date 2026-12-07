'use client';

import { useEffect, useState } from 'react';
import { RefreshCw, WifiOff } from 'lucide-react';
import { useTranslation } from '@/lib/i18n/client';
import { flushPendingProgress } from '@/lib/offline/progress-queue';
import { useOfflineSummary } from '@/lib/offline/use-offline-status';

export function OfflineBadge({ savedReader = false }: { savedReader?: boolean } = {}) {
  const [offline, setOffline] = useState(false);
  const [expanded, setExpanded] = useState(false);
  const [syncing, setSyncing] = useState(false);
  const { t } = useTranslation();
  const summary = useOfflineSummary();

  useEffect(() => {
    if (typeof navigator === 'undefined') return;
    const up = () => setOffline(false);
    const down = () => setOffline(true);
    const check = () => (navigator.onLine ? up() : down());
    const id = window.setTimeout(check, 0);
    window.addEventListener('online', up);
    window.addEventListener('offline', down);
    return () => {
      window.clearTimeout(id);
      window.removeEventListener('online', up);
      window.removeEventListener('offline', down);
    };
  }, []);

  const online = !offline;

  if (online && summary.pendingProgressCount === 0) return null;

  return (
    <div
      className={`${savedReader ? 'saved-reader-offline-badge' : 'offline-status-badge'} fixed bottom-3 left-3 z-40 flex flex-col items-start text-xs font-medium`}
    >
      {expanded ? (
        <div className="absolute bottom-full mb-2 w-64 rounded-xl border border-border bg-surface px-4 py-3 text-foreground shadow-pop">
          <div className="space-y-2">
            {!online && summary.episodeCount > 0 ? (
              <p className="text-xs text-muted">
                {t('offline.savedSummary', {
                  episodes: summary.episodeCount,
                  novels: summary.novelCount,
                })}
              </p>
            ) : null}
            {!online ? (
              <p className="text-[11px] text-secondary">{t('offline.offlineSavedOnlyHint')}</p>
            ) : null}
            {summary.pendingProgressCount > 0 ? (
              <p className="text-xs text-muted">
                {t('offline.waitingForSync', { count: summary.pendingProgressCount })}
              </p>
            ) : null}
            {summary.pendingProgressCount > 0 && online ? (
              <button
                type="button"
                disabled={syncing}
                onClick={async () => {
                  setSyncing(true);
                  await flushPendingProgress();
                  setSyncing(false);
                }}
                className="inline-flex items-center gap-1.5 rounded-full bg-accent px-3 py-1 text-[11px] text-accent-contrast hover:bg-accent-hover disabled:opacity-50"
              >
                <RefreshCw
                  aria-hidden="true"
                  className={`size-3 ${syncing ? 'animate-spin' : ''}`}
                />
                <span>{t(syncing ? 'offline.syncing' : 'offline.syncNow')}</span>
              </button>
            ) : null}
          </div>
        </div>
      ) : null}

      <button
        type="button"
        onClick={() => setExpanded((prev) => !prev)}
        aria-expanded={expanded}
        className="inline-flex items-center gap-1.5 rounded-full border border-border bg-surface/95 px-3 py-1.5 text-xs text-foreground shadow-pop backdrop-blur-xs transition-colors hover:bg-surface-strong"
      >
        {!online ? (
          <WifiOff aria-hidden="true" className="size-3.5 text-warning" />
        ) : (
          <RefreshCw aria-hidden="true" className="size-3.5 text-accent" />
        )}
        <span>
          {online
            ? t('offline.pendingSync', { count: summary.pendingProgressCount })
            : t('offline.readingFromCache')}
          {summary.episodeCount > 0
            ? ` (${t('offline.savedCount', { count: summary.episodeCount })})`
            : ''}
        </span>
      </button>
    </div>
  );
}
