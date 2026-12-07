'use client';

import { useTranslation } from '@/lib/i18n/client';
import { useOfflineSummary } from '@/lib/offline/use-offline-status';

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

export function OfflineStorageBar() {
  const { t } = useTranslation();
  const summary = useOfflineSummary();

  if (summary.episodeCount === 0) return null;

  const usageText = formatBytes(summary.totalSizeBytes);
  const pendingText =
    summary.pendingProgressCount > 0
      ? ` · ${t('offline.pendingSync', { count: summary.pendingProgressCount })}`
      : '';

  return (
    <div className="rounded-lg border border-border bg-surface px-3 py-2 text-[10px] text-muted">
      <div className="flex items-center justify-between gap-2">
        <span>
          {t('offline.episodeCount', { count: summary.episodeCount })} · {usageText}
          {pendingText}
        </span>
        <span className="shrink-0">{t('offline.novelCount', { count: summary.novelCount })}</span>
      </div>
    </div>
  );
}
