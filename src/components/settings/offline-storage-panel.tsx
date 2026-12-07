'use client';

import { useCallback, useEffect, useState } from 'react';
import Link from 'next/link';
import { HardDrive, RefreshCw, ShieldCheck, Trash2 } from 'lucide-react';
import { ConfirmDialog } from '@/components/ui/confirm-dialog';
import { useTranslation } from '@/lib/i18n/client';
import { ensureOfflineBroadcastBridge } from '@/lib/offline/broadcast';
import { getAllOfflineNovels, openOfflineDB } from '@/lib/offline/db';
import {
  captureOfflineProfileSnapshot,
  isOfflineProfileSnapshotCurrent,
  OFFLINE_PROFILE_READY_EVENT,
} from '@/lib/offline/profile';
import { flushPendingProgress } from '@/lib/offline/progress-queue';
import { removeAllOfflineNovels, removeOfflineNovel } from '@/lib/offline/remove-novel';
import type { OfflineNovel } from '@/lib/offline/types';
import { useOfflineSummary } from '@/lib/offline/use-offline-status';

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

export function OfflineStoragePanel() {
  const { t, locale } = useTranslation();
  const summary = useOfflineSummary();
  const [novels, setNovels] = useState<OfflineNovel[]>([]);
  const [loading, setLoading] = useState(true);
  const [quota, setQuota] = useState<{ usage: number; quota: number } | null>(null);
  const [persisted, setPersisted] = useState<boolean | null>(null);
  const [busyNovelId, setBusyNovelId] = useState<string | null>(null);
  const [clearingAll, setClearingAll] = useState(false);
  const [syncing, setSyncing] = useState(false);
  const [removeTarget, setRemoveTarget] = useState<OfflineNovel | null>(null);
  const [confirmClearAll, setConfirmClearAll] = useState(false);
  const [removeFailed, setRemoveFailed] = useState(false);

  const loadNovels = useCallback(async () => {
    const snapshot = captureOfflineProfileSnapshot();
    if (!snapshot) return;
    let db: IDBDatabase | null = null;
    try {
      db = await openOfflineDB();
      if (!isOfflineProfileSnapshotCurrent(snapshot)) return;
      const rows = await getAllOfflineNovels(db, snapshot.profileKey);
      if (isOfflineProfileSnapshotCurrent(snapshot)) {
        rows.sort((a, b) => b.lastDownloadedAt - a.lastDownloadedAt);
        setNovels(rows);
        setLoading(false);
      }
    } catch {
      if (isOfflineProfileSnapshotCurrent(snapshot)) {
        setNovels([]);
        setLoading(false);
      }
    } finally {
      db?.close();
    }
  }, []);

  const refreshStorageEstimate = useCallback(() => {
    if (typeof navigator === 'undefined') return;
    if (navigator.storage?.estimate) {
      void navigator.storage
        .estimate()
        .then((est) => {
          if (typeof est.usage === 'number' && typeof est.quota === 'number' && est.quota > 0) {
            setQuota({ usage: est.usage, quota: est.quota });
          }
        })
        .catch(() => {});
    }
    if (navigator.storage?.persisted) {
      void navigator.storage
        .persisted()
        .then((value) => setPersisted(value))
        .catch(() => {});
    }
  }, []);

  useEffect(() => {
    ensureOfflineBroadcastBridge();
    void loadNovels();
    refreshStorageEstimate();

    const onChanged = () => {
      void loadNovels();
      refreshStorageEstimate();
    };
    const onProfileChanged = () => {
      setNovels([]);
      setLoading(true);
      setRemoveTarget(null);
      setConfirmClearAll(false);
      setRemoveFailed(false);
    };
    window.addEventListener('offline-downloads-changed', onChanged);
    window.addEventListener('profile-changed', onProfileChanged);
    window.addEventListener(OFFLINE_PROFILE_READY_EVENT, onChanged);
    return () => {
      window.removeEventListener('offline-downloads-changed', onChanged);
      window.removeEventListener('profile-changed', onProfileChanged);
      window.removeEventListener(OFFLINE_PROFILE_READY_EVENT, onChanged);
    };
  }, [loadNovels, refreshStorageEstimate]);

  async function handleRemove(novelId?: string) {
    const snapshot = captureOfflineProfileSnapshot();
    if (!snapshot) return;
    setBusyNovelId(novelId ?? null);
    setClearingAll(novelId === undefined);
    setRemoveFailed(false);
    try {
      const completed =
        novelId === undefined ? await removeAllOfflineNovels() : await removeOfflineNovel(novelId);
      if (!isOfflineProfileSnapshotCurrent(snapshot)) return;
      setRemoveFailed(!completed);
      await loadNovels();
      refreshStorageEstimate();
    } finally {
      setBusyNovelId(null);
      setClearingAll(false);
    }
  }

  async function handleSyncNow() {
    setSyncing(true);
    try {
      await flushPendingProgress();
    } finally {
      setSyncing(false);
    }
  }

  const novelDisplayTitle = (novel: OfflineNovel) =>
    locale === 'ko' && novel.titleKo ? novel.titleKo : novel.titleJa || novel.novelId;

  return (
    <div className="space-y-8">
      <section className="space-y-4">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="space-y-1">
            <h2 className="text-base font-semibold text-foreground">{t('offline.storageTitle')}</h2>
            <p className="text-xs leading-relaxed text-muted">{t('offline.storageDesc')}</p>
          </div>
          {novels.length > 0 ? (
            <button
              type="button"
              disabled={clearingAll || busyNovelId !== null}
              onClick={() => setConfirmClearAll(true)}
              className="inline-flex items-center gap-1.5 rounded-full border border-error/30 px-3 py-1.5 text-xs text-error transition-colors hover:bg-error/10 disabled:opacity-50"
            >
              <Trash2 aria-hidden="true" className="size-3.5" />
              <span>{t('offline.clearAll')}</span>
            </button>
          ) : null}
        </div>

        {removeFailed ? (
          <p role="alert" className="text-sm text-error">
            {t('offline.removeFailed')}
          </p>
        ) : null}

        <div className="surface-card rounded-xl p-4 space-y-2">
          <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-secondary">
            <span className="inline-flex items-center gap-1.5 font-medium text-foreground">
              <HardDrive aria-hidden="true" className="size-3.5 text-muted" />
              {t('offline.episodeCount', { count: summary.episodeCount })} ·{' '}
              {t('offline.novelCount', { count: summary.novelCount })}
            </span>
            <span className="font-mono text-muted">{formatBytes(summary.totalSizeBytes)}</span>
          </div>
          {quota ? (
            <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] text-muted">
              <p>
                {t('offline.storageQuota', {
                  used: formatBytes(quota.usage),
                  quota: formatBytes(quota.quota),
                })}
              </p>
              {persisted ? (
                <span className="inline-flex items-center gap-1 text-success">
                  <ShieldCheck aria-hidden="true" className="size-3" />
                  <span>{t('offline.storagePersistent')}</span>
                </span>
              ) : null}
            </div>
          ) : null}
        </div>

        {loading ? (
          <p className="text-xs text-muted">{t('glossary.loading')}</p>
        ) : novels.length === 0 ? (
          <p className="rounded-lg border border-border bg-surface/50 p-4 text-xs text-muted">
            {t('offline.storageEmpty')}
          </p>
        ) : (
          <div className="space-y-2">
            {novels.map((novel) => {
              const title = novelDisplayTitle(novel);
              const isBusy = busyNovelId !== null || clearingAll;
              return (
                <div
                  key={novel.novelId}
                  className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-border bg-surface px-4 py-3"
                >
                  <div className="min-w-0 flex-1">
                    <Link
                      href={`/novels/${novel.novelId}`}
                      className="block truncate text-sm font-medium text-foreground hover:text-accent"
                    >
                      {title}
                    </Link>
                    <p className="mt-0.5 font-mono text-[11px] text-muted">
                      {t('offline.episodeCount', { count: novel.episodeCount })} ·{' '}
                      {formatBytes(novel.totalSizeBytes)}
                    </p>
                  </div>
                  <div className="flex shrink-0 items-center gap-2">
                    <a
                      href={`/offline/novels/${novel.novelId}`}
                      className="inline-flex items-center rounded-full border border-border px-3 py-1 text-xs text-secondary transition-colors hover:bg-surface-strong hover:text-foreground"
                    >
                      {t('offline.openSaved')}
                    </a>
                    <button
                      type="button"
                      disabled={isBusy}
                      onClick={() => setRemoveTarget(novel)}
                      className="inline-flex shrink-0 items-center gap-1.5 rounded-full border border-error/30 px-3 py-1 text-xs text-error transition-colors hover:bg-error/10 disabled:opacity-50"
                    >
                      <Trash2 aria-hidden="true" className="size-3" />
                      <span>{t('offline.removeNovel')}</span>
                    </button>
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </section>

      <section className="space-y-3 border-t border-border pt-6">
        <div className="space-y-1">
          <h2 className="text-base font-semibold text-foreground">
            {t('offline.progressSyncTitle')}
          </h2>
          <p className="text-xs leading-relaxed text-muted">{t('offline.progressSyncDesc')}</p>
        </div>

        <div className="surface-card flex flex-wrap items-center justify-between gap-3 rounded-xl p-4">
          <span className="text-xs text-secondary">
            {summary.pendingProgressCount > 0
              ? t('offline.waitingForSync', { count: summary.pendingProgressCount })
              : t('offline.progressAllSynced')}
          </span>
          {summary.pendingProgressCount > 0 ? (
            <button
              type="button"
              disabled={syncing}
              onClick={() => void handleSyncNow()}
              className="btn-pill btn-secondary inline-flex items-center gap-1.5 text-xs disabled:opacity-50"
            >
              <RefreshCw
                aria-hidden="true"
                className={`size-3.5 ${syncing ? 'animate-spin' : ''}`}
              />
              <span>{t(syncing ? 'offline.syncing' : 'offline.syncNow')}</span>
            </button>
          ) : null}
        </div>
      </section>

      <ConfirmDialog
        open={removeTarget !== null}
        onOpenChange={(open) => {
          if (!open) setRemoveTarget(null);
        }}
        title={
          removeTarget
            ? t('offline.removeNovelTitle', { title: novelDisplayTitle(removeTarget) })
            : ''
        }
        description={t('offline.removeNovelDesc')}
        confirmLabel={t('offline.removeNovel')}
        tone="danger"
        busy={removeTarget !== null && busyNovelId === removeTarget.novelId}
        onConfirm={async () => {
          if (removeTarget) await handleRemove(removeTarget.novelId);
        }}
      />

      <ConfirmDialog
        open={confirmClearAll}
        onOpenChange={setConfirmClearAll}
        title={t('offline.clearAllTitle')}
        description={t('offline.clearAllDesc')}
        confirmLabel={t('offline.clearAll')}
        tone="danger"
        busy={clearingAll}
        onConfirm={() => handleRemove()}
      />
    </div>
  );
}
