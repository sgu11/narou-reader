'use client';

import { useTranslation } from '@/lib/i18n/client';
import { useEffect, useState } from 'react';
import { ensureOfflineBroadcastBridge } from '@/lib/offline/broadcast';
import { openOfflineDB, getAllOfflineNovels } from '@/lib/offline/db';
import {
  captureOfflineProfileSnapshot,
  isOfflineProfileSnapshotCurrent,
  OFFLINE_PROFILE_READY_EVENT,
} from '@/lib/offline/profile';
import type { OfflineNovel } from '@/lib/offline/types';

export function DownloadedLibrarySection() {
  const { t, locale } = useTranslation();
  const [novels, setNovels] = useState<OfflineNovel[]>([]);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    ensureOfflineBroadcastBridge();
    let active = true;
    const load = async () => {
      const profileSnapshot = captureOfflineProfileSnapshot();
      if (!profileSnapshot) return;
      if (active && isOfflineProfileSnapshotCurrent(profileSnapshot)) {
        setLoading(true);
      }

      let db: IDBDatabase | null = null;
      try {
        if (!isOfflineProfileSnapshotCurrent(profileSnapshot)) return;
        db = await openOfflineDB();
        if (!active || !isOfflineProfileSnapshotCurrent(profileSnapshot)) return;

        const rows = await getAllOfflineNovels(db, profileSnapshot.profileKey);
        if (active && isOfflineProfileSnapshotCurrent(profileSnapshot)) {
          setNovels(rows);
          setLoading(false);
        }
      } catch {
        if (active && isOfflineProfileSnapshotCurrent(profileSnapshot)) {
          setNovels([]);
          setLoading(false);
        }
      } finally {
        db?.close();
      }
    };

    void load();
    const onChanged = () => {
      void load();
    };
    const onProfileChanged = () => {
      if (!active) return;
      setNovels([]);
      setLoading(true);
    };
    window.addEventListener('offline-downloads-changed', onChanged);
    window.addEventListener('profile-changed', onProfileChanged);
    window.addEventListener(OFFLINE_PROFILE_READY_EVENT, onChanged);
    return () => {
      active = false;
      window.removeEventListener('offline-downloads-changed', onChanged);
      window.removeEventListener('profile-changed', onProfileChanged);
      window.removeEventListener(OFFLINE_PROFILE_READY_EVENT, onChanged);
    };
  }, []);

  if (loading || novels.length === 0) return null;

  function formatBytes(bytes: number): string {
    if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(0)} KB`;
    return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  }

  return (
    <section className="mt-10 border-t border-border pt-8">
      <h2 className="font-serif text-2xl text-foreground mb-1">{t('offline.downloaded')}</h2>
      <p className="text-sm text-muted mb-4">{t('offline.novelCount', { count: novels.length })}</p>
      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4">
        {novels.map((novel) => (
          <a
            key={novel.novelId}
            href={`/offline/novels/${novel.novelId}`}
            className="surface-card block rounded-lg border border-border p-4 transition-colors hover:bg-surface-strong"
          >
            <h3 className="line-clamp-2 text-[13px] font-medium text-foreground">
              {locale === 'ko' && novel.titleKo ? novel.titleKo : novel.titleJa}
            </h3>
            {locale === 'ko' && novel.titleKo ? (
              <p className="mt-0.5 line-clamp-1 font-jp text-[10.5px] text-muted">
                {novel.titleJa}
              </p>
            ) : null}
            <div className="mt-2 flex items-center gap-3 font-mono text-[10.5px] text-muted">
              <span>{t('offline.episodeCount', { count: novel.episodeCount })}</span>
              <span>{formatBytes(novel.totalSizeBytes)}</span>
            </div>
          </a>
        ))}
      </div>
    </section>
  );
}
