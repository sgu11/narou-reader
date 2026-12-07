'use client';

import { useEffect, useState } from 'react';
import { ensureOfflineBroadcastBridge } from './broadcast';
import {
  openOfflineDB,
  getOfflineEpisode,
  getOfflineEpisodesByNovel,
  getOfflineNovel,
  getOfflineSummary,
  getPendingProgressCount,
} from './db';
import {
  captureOfflineProfileSnapshot,
  isOfflineProfileSnapshotCurrent,
  OFFLINE_PROFILE_READY_EVENT,
} from './profile';
import type {
  OfflineEpisode,
  OfflineEpisodeStatus,
  OfflineNovelStatus,
  OfflineSummary,
} from './types';

let changeListeners: Array<() => void> = [];

function notifyChange() {
  for (const fn of changeListeners) fn();
}

function subscribeToChanges() {
  if (typeof window === 'undefined') return;
  window.addEventListener('offline-downloads-changed', notifyChange);
  window.addEventListener('profile-changed', notifyChange);
  window.addEventListener(OFFLINE_PROFILE_READY_EVENT, notifyChange);
  ensureOfflineBroadcastBridge();
}

if (typeof window !== 'undefined') {
  subscribeToChanges();
}

function useChangeSignal(): number {
  const [tick, setTick] = useState(0);
  useEffect(() => {
    const handler = () => setTick((t) => t + 1);
    changeListeners.push(handler);
    return () => {
      changeListeners = changeListeners.filter((h) => h !== handler);
    };
  }, []);
  return tick;
}

const EMPTY_EPISODE_STATUS: OfflineEpisodeStatus = {
  isDownloaded: false,
  hasTranslation: false,
  downloadedAt: null,
  totalSizeBytes: null,
};

const EMPTY_NOVEL_STATUS: OfflineNovelStatus = {
  downloadedEpisodes: 0,
  totalSizeBytes: 0,
};

const EMPTY_SUMMARY: OfflineSummary & { pendingProgressCount: number } = {
  episodeCount: 0,
  novelCount: 0,
  totalSizeBytes: 0,
  pendingProgressCount: 0,
};

async function loadEpisodeStatus(
  profileKey: string,
  episodeId: string
): Promise<OfflineEpisodeStatus> {
  const db = await openOfflineDB();
  try {
    const row = await getOfflineEpisode(db, profileKey, episodeId);
    if (!row) return EMPTY_EPISODE_STATUS;
    return {
      isDownloaded: true,
      translationId: row.translationId,
      hasTranslation: row.hasTranslation,
      downloadedAt: row.downloadedAt,
      totalSizeBytes: row.totalSizeBytes,
    };
  } finally {
    db.close();
  }
}

async function loadNovelStatus(profileKey: string, novelId: string): Promise<OfflineNovelStatus> {
  const db = await openOfflineDB();
  try {
    const row = await getOfflineNovel(db, profileKey, novelId);
    if (!row) return EMPTY_NOVEL_STATUS;
    return { downloadedEpisodes: row.episodeCount, totalSizeBytes: row.totalSizeBytes };
  } finally {
    db.close();
  }
}

async function loadSummary(
  profileKey: string
): Promise<OfflineSummary & { pendingProgressCount: number }> {
  const db = await openOfflineDB();
  try {
    const s = await getOfflineSummary(db, profileKey);
    const pending = await getPendingProgressCount(db, profileKey);
    return { ...s, pendingProgressCount: pending };
  } finally {
    db.close();
  }
}

export function useOfflineEpisodeStatus(episodeId: string): OfflineEpisodeStatus {
  const [status, setStatus] = useState<OfflineEpisodeStatus>(EMPTY_EPISODE_STATUS);
  const tick = useChangeSignal();

  useEffect(() => {
    let active = true;
    const profileSnapshot = captureOfflineProfileSnapshot();
    if (!profileSnapshot) {
      queueMicrotask(() => {
        if (active) setStatus(EMPTY_EPISODE_STATUS);
      });
      return () => {
        active = false;
      };
    }
    loadEpisodeStatus(profileSnapshot.profileKey, episodeId)
      .then((next) => {
        if (active && isOfflineProfileSnapshotCurrent(profileSnapshot)) {
          setStatus(next);
        }
      })
      .catch(() => {
        if (active && isOfflineProfileSnapshotCurrent(profileSnapshot)) {
          setStatus(EMPTY_EPISODE_STATUS);
        }
      });
    return () => {
      active = false;
    };
  }, [episodeId, tick]);

  return status;
}

export function useOfflineNovelStatus(novelId: string): OfflineNovelStatus {
  const [status, setStatus] = useState<OfflineNovelStatus>(EMPTY_NOVEL_STATUS);
  const tick = useChangeSignal();

  useEffect(() => {
    let active = true;
    const profileSnapshot = captureOfflineProfileSnapshot();
    if (!profileSnapshot) {
      queueMicrotask(() => {
        if (active) setStatus(EMPTY_NOVEL_STATUS);
      });
      return () => {
        active = false;
      };
    }
    loadNovelStatus(profileSnapshot.profileKey, novelId)
      .then((next) => {
        if (active && isOfflineProfileSnapshotCurrent(profileSnapshot)) {
          setStatus(next);
        }
      })
      .catch(() => {
        if (active && isOfflineProfileSnapshotCurrent(profileSnapshot)) {
          setStatus(EMPTY_NOVEL_STATUS);
        }
      });
    return () => {
      active = false;
    };
  }, [novelId, tick]);

  return status;
}

export function useOfflineSummary(): OfflineSummary & { pendingProgressCount: number } {
  const [summary, setSummary] = useState(EMPTY_SUMMARY);
  const tick = useChangeSignal();

  useEffect(() => {
    let active = true;
    const profileSnapshot = captureOfflineProfileSnapshot();
    if (!profileSnapshot) {
      queueMicrotask(() => {
        if (active) setSummary(EMPTY_SUMMARY);
      });
      return () => {
        active = false;
      };
    }
    loadSummary(profileSnapshot.profileKey)
      .then((next) => {
        if (active && isOfflineProfileSnapshotCurrent(profileSnapshot)) {
          setSummary(next);
        }
      })
      .catch(() => {
        if (active && isOfflineProfileSnapshotCurrent(profileSnapshot)) {
          setSummary(EMPTY_SUMMARY);
        }
      });
    return () => {
      active = false;
    };
  }, [tick]);

  return summary;
}

export function useNovelOfflineEpisodes(novelId: string, enabled: boolean) {
  const [inventory, setInventory] = useState<{
    novelId: string;
    profile: NonNullable<ReturnType<typeof captureOfflineProfileSnapshot>>;
    rows: ReadonlyMap<string, OfflineEpisode>;
  } | null>(null);
  const tick = useChangeSignal();

  useEffect(() => {
    if (!enabled) return;
    const profile = captureOfflineProfileSnapshot();
    if (!profile) return;
    let active = true;
    async function load(key: string) {
      const db = await openOfflineDB();
      try {
        return await getOfflineEpisodesByNovel(db, key, novelId);
      } finally {
        db.close();
      }
    }
    void load(profile.profileKey)
      .then((rows) => {
        if (active && isOfflineProfileSnapshotCurrent(profile)) {
          setInventory({
            novelId,
            profile,
            rows: new Map(rows.map((row) => [row.episodeId, row])),
          });
        }
      })
      .catch(() => {
        if (active) setInventory(null);
      });
    return () => {
      active = false;
    };
  }, [enabled, novelId, tick]);

  return enabled &&
    inventory?.novelId === novelId &&
    isOfflineProfileSnapshotCurrent(inventory.profile)
    ? inventory.rows
    : null;
}
