import { getOfflineEpisodesByNovel, openOfflineDB } from './db';
import { downloadEpisode } from './download-episode';
import { captureOfflineProfileSnapshot, isOfflineProfileSnapshotCurrent } from './profile';
import type { OfflineEpisode } from './types';

export interface BatchDownloadEpisode {
  id: string;
  episodeNumber: number;
  titleJa: string | null;
  titleKo: string | null;
  hasTranslation: boolean;
  latestTranslationId?: string | null;
}

export type BatchDownloadMode = 'all' | 'skip-saved' | 'unsaved' | 'outdated-or-unsaved';

export interface BatchDownloadProgress {
  current: number;
  total: number;
  downloaded: number;
  skipped: number;
  failed: number;
  cancelled: boolean;
  done: boolean;
  quotaExceeded: boolean;
  failedEpisodeNumbers: number[];
}

export interface BatchDownloadOptions {
  novelId: string;
  episodes: BatchDownloadEpisode[];
  mode?: BatchDownloadMode;
  language?: 'ko' | 'ja';
  signal?: AbortSignal;
  delayMs?: number;
  onProgress?: (progress: BatchDownloadProgress) => void;
}

export function isOfflineEpisodeOutdated(
  saved: Pick<OfflineEpisode, 'hasTranslation' | 'translationId'>,
  episode: Pick<BatchDownloadEpisode, 'hasTranslation' | 'latestTranslationId'>
): boolean {
  if (episode.latestTranslationId) {
    return saved.translationId !== episode.latestTranslationId;
  }
  return episode.hasTranslation && !saved.hasTranslation;
}

function abortableDelay(ms: number, signal?: AbortSignal): Promise<void> {
  if (ms <= 0) return Promise.resolve();
  if (signal?.aborted) return Promise.resolve();
  return new Promise((resolve) => {
    const onAbort = () => {
      clearTimeout(timer);
      resolve();
    };
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

async function loadSavedEpisodeMap(
  profileKey: string,
  novelId: string
): Promise<Map<string, OfflineEpisode>> {
  const db = await openOfflineDB();
  try {
    const rows = await getOfflineEpisodesByNovel(db, profileKey, novelId);
    return new Map(rows.map((row) => [row.episodeId, row]));
  } finally {
    db.close();
  }
}

export async function downloadEpisodeBatch(
  options: BatchDownloadOptions
): Promise<BatchDownloadProgress> {
  const {
    novelId,
    episodes,
    mode = 'outdated-or-unsaved',
    language,
    signal,
    delayMs = 200,
    onProgress,
  } = options;

  const progress: BatchDownloadProgress = {
    current: 0,
    total: 0,
    downloaded: 0,
    skipped: 0,
    failed: 0,
    cancelled: false,
    done: false,
    quotaExceeded: false,
    failedEpisodeNumbers: [],
  };

  if (episodes.length === 0) {
    progress.done = true;
    onProgress?.({ ...progress });
    return progress;
  }

  const profile = captureOfflineProfileSnapshot();
  if (!profile) {
    progress.cancelled = true;
    progress.done = true;
    onProgress?.({ ...progress });
    return progress;
  }

  const savedMap =
    mode === 'all'
      ? new Map<string, OfflineEpisode>()
      : await loadSavedEpisodeMap(profile.profileKey, novelId);

  if (signal?.aborted || !isOfflineProfileSnapshotCurrent(profile)) {
    progress.cancelled = true;
    progress.done = true;
    onProgress?.({ ...progress });
    return progress;
  }

  const queue: BatchDownloadEpisode[] = [];
  for (const ep of episodes) {
    const saved = savedMap.get(ep.id);
    if (
      mode === 'skip-saved' &&
      saved &&
      (saved.hasTranslation || saved.translationId || !ep.hasTranslation)
    ) {
      progress.skipped += 1;
      continue;
    }
    const unchanged =
      language === 'ja' ? !saved?.hasTranslation : !saved || !isOfflineEpisodeOutdated(saved, ep);
    if (saved && (mode === 'unsaved' || (mode === 'outdated-or-unsaved' && unchanged))) {
      progress.skipped += 1;
      continue;
    }
    queue.push(ep);
  }

  progress.total = queue.length;
  onProgress?.({ ...progress, failedEpisodeNumbers: [...progress.failedEpisodeNumbers] });

  for (const [index, ep] of queue.entries()) {
    if (signal?.aborted || !isOfflineProfileSnapshotCurrent(profile)) {
      progress.cancelled = true;
      break;
    }

    if (index > 0 && delayMs > 0) {
      await abortableDelay(delayMs, signal);
      if (signal?.aborted || !isOfflineProfileSnapshotCurrent(profile)) {
        progress.cancelled = true;
        break;
      }
    }

    try {
      const result = await downloadEpisode(
        ep.id,
        novelId,
        ep.episodeNumber,
        ep.titleJa,
        ep.titleKo,
        language === 'ja' ? false : ep.hasTranslation,
        language === 'ja' ? undefined : ep.latestTranslationId,
        ...(language === 'ja' ? ([true] as const) : ([] as const))
      );
      if (result.success) {
        progress.downloaded += 1;
      } else {
        progress.failed += 1;
        progress.failedEpisodeNumbers.push(ep.episodeNumber);
        if (/storage nearly full|quota/i.test(result.error ?? '')) {
          progress.quotaExceeded = true;
          progress.current = index + 1;
          break;
        }
      }
    } catch {
      progress.failed += 1;
      progress.failedEpisodeNumbers.push(ep.episodeNumber);
    }

    progress.current = index + 1;
    onProgress?.({ ...progress, failedEpisodeNumbers: [...progress.failedEpisodeNumbers] });
  }

  progress.cancelled ||= Boolean(signal?.aborted) || !isOfflineProfileSnapshotCurrent(profile);
  progress.done = true;
  const finalSnapshot = { ...progress, failedEpisodeNumbers: [...progress.failedEpisodeNumbers] };
  onProgress?.(finalSnapshot);
  return finalSnapshot;
}
