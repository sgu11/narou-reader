'use client';

import { useTranslation } from '@/lib/i18n/client';
import { useOfflineNovelStatus } from '@/lib/offline/use-offline-status';

interface Props {
  novelId: string;
}

export function ShelfOfflineIndicator({ novelId }: Props) {
  const { t } = useTranslation();
  const { downloadedEpisodes } = useOfflineNovelStatus(novelId);

  if (downloadedEpisodes === 0) return null;

  return (
    <span
      title={t('offline.episodeCount', { count: downloadedEpisodes })}
      className="inline-flex items-center gap-1 rounded-full bg-success/10 px-2 py-0.5 font-mono text-[9.5px] text-success"
    >
      ↓ {downloadedEpisodes}
    </span>
  );
}
