import { broadcastOfflineChange } from './broadcast';
import {
  getOfflineEpisode,
  openOfflineDB,
  isOfflineStorageSupported,
  storeOfflineEpisode,
} from './db';
import {
  captureOfflineProfileSnapshot,
  createOfflineProfileAbortScope,
  isOfflineProfileSnapshotCurrent,
} from './profile';
import { withOfflineDownloadLock } from './download-lock';
import { sendServiceWorkerMessage, isServiceWorkerSupported } from './sw-client';
import type {
  DownloadEpisodeMessage,
  DownloadEpisodeReply,
  DownloadEpisodeResult,
  RemoveEpisodesMessage,
} from './types';

const MIN_REMAINING_BYTES = 10 * 1024 * 1024;

let persistenceRequested = false;

function requestPersistentStorage(): void {
  if (persistenceRequested) return;
  persistenceRequested = true;
  try {
    if (
      typeof navigator !== 'undefined' &&
      navigator.storage &&
      typeof navigator.storage.persist === 'function'
    ) {
      const check =
        typeof navigator.storage.persisted === 'function'
          ? navigator.storage.persisted()
          : Promise.resolve(false);
      void check
        .then((already) => {
          if (!already) return navigator.storage.persist();
          return true;
        })
        .catch(() => {});
    }
  } catch {}
}

function failedDownload(
  error: string,
  input: Pick<
    DownloadEpisodeResult,
    'episodeId' | 'novelId' | 'episodeNumber' | 'titleJa' | 'titleKo' | 'hasTranslation'
  >,
  sizes?: Pick<DownloadEpisodeResult, 'apiSizeBytes' | 'pageSizeBytes' | 'totalSizeBytes'>
): DownloadEpisodeResult {
  return {
    success: false,
    error,
    ...input,
    apiSizeBytes: sizes?.apiSizeBytes ?? 0,
    pageSizeBytes: sizes?.pageSizeBytes ?? 0,
    totalSizeBytes: sizes?.totalSizeBytes ?? 0,
  };
}

async function removePartialDownload(
  profileKey: string,
  apiUrl: string,
  readerUrl: string,
  signal: AbortSignal
): Promise<void> {
  if (!isServiceWorkerSupported()) return;
  const message: RemoveEpisodesMessage = {
    type: 'REMOVE_EPISODES',
    profileKey,
    episodes: [{ apiUrl, readerUrl }],
  };
  try {
    await sendServiceWorkerMessage(message, {
      timeoutMs: 10_000,
      signal,
    });
  } catch {}
}

export async function downloadEpisode(
  episodeId: string,
  novelId: string,
  episodeNumber: number,
  titleJa: string | null,
  titleKo: string | null,
  hasTranslation: boolean,
  primaryTranslationId?: string | null,
  originalOnly = false
): Promise<DownloadEpisodeResult> {
  const resultIdentity = {
    episodeId,
    novelId,
    episodeNumber,
    titleJa,
    titleKo,
    hasTranslation,
  };

  if (!isOfflineStorageSupported()) {
    return failedDownload('Offline storage not available (private browsing?)', resultIdentity);
  }
  if (!isServiceWorkerSupported()) {
    return failedDownload('Service worker not supported', resultIdentity);
  }

  const profileSnapshot = captureOfflineProfileSnapshot();
  if (!profileSnapshot) {
    return failedDownload(
      'Profile is switching; retry the download after it completes',
      resultIdentity
    );
  }
  const profileAbort = createOfflineProfileAbortScope(profileSnapshot);
  const profileIsCurrent = () =>
    !profileAbort.signal.aborted && isOfflineProfileSnapshotCurrent(profileSnapshot);
  const profileChangedResult = (
    sizes?: Pick<DownloadEpisodeResult, 'apiSizeBytes' | 'pageSizeBytes' | 'totalSizeBytes'>
  ) =>
    failedDownload(
      'Profile changed during offline download; retry from the active profile',
      resultIdentity,
      sizes
    );

  try {
    return await withOfflineDownloadLock(profileSnapshot.profileKey, async () => {
      try {
        if ('storage' in navigator && 'estimate' in navigator.storage) {
          const estimate = await navigator.storage.estimate();
          const used = estimate.usage ?? 0;
          const quota = estimate.quota ?? 0;
          if (quota > 0 && quota - used < MIN_REMAINING_BYTES) {
            return failedDownload(
              'Storage nearly full — remove some downloads first',
              resultIdentity
            );
          }
        }
      } catch {}
      if (!profileIsCurrent()) return profileChangedResult();

      let db: IDBDatabase;
      try {
        db = await openOfflineDB();
      } catch {
        return failedDownload('Could not open offline database', resultIdentity);
      }
      try {
        const prior = await getOfflineEpisode(db, profileSnapshot.profileKey, episodeId);
        if (!profileIsCurrent()) return profileChangedResult();
        const apiUrl = `/api/reader/episodes/${episodeId}`;
        const readerUrl = `/reader/${episodeId}`;
        const profileKey = profileSnapshot.profileKey;

        const message: DownloadEpisodeMessage = {
          type: 'DOWNLOAD_READER_SNAPSHOT',
          primaryTranslationId,
          ...(originalOnly ? { originalOnly: true } : {}),
          previousToken: prior?.replacementToken,
          profileKey,
          episodeId,
          coordinated: Boolean(navigator.locks),
          apiUrl,
          readerUrl,
        };

        let reply: DownloadEpisodeReply;
        try {
          reply = await sendServiceWorkerMessage<DownloadEpisodeReply>(message, {
            timeoutMs: 50_000,
            signal: profileAbort.signal,
          });
        } catch (err) {
          if (!profileIsCurrent()) return profileChangedResult();
          return failedDownload(
            `SW download failed: ${err instanceof Error ? err.message : String(err)}`,
            resultIdentity
          );
        }

        if (!profileIsCurrent()) return profileChangedResult();
        const apiSizeBytes = reply.apiSizeBytes ?? 0;
        const pageSizeBytes = reply.pageSizeBytes ?? 0;
        const sizeResult = {
          apiSizeBytes,
          pageSizeBytes,
          totalSizeBytes: apiSizeBytes + pageSizeBytes,
        };
        if (!reply.success) {
          return failedDownload(reply.error ?? 'Download failed', resultIdentity, sizeResult);
        }

        const settle = (committed: boolean) =>
          sendServiceWorkerMessage(
            {
              type: 'SETTLE_REPLACEMENT',
              profileKey,
              episodeId,
              token: reply.replacementToken!,
              committed,
            },
            { signal: profileAbort.signal }
          ).catch(() => {});
        if (originalOnly && reply.translationId) {
          if (reply.replacementToken) await settle(false);
          return failedDownload('Original-only snapshot unavailable', resultIdentity, sizeResult);
        }
        const now = Date.now();
        try {
          if (!profileIsCurrent()) return profileChangedResult(sizeResult);
          await storeOfflineEpisode(db, profileKey, {
            episodeId,
            novelId,
            episodeNumber,
            titleJa,
            titleKo,
            hasTranslation: Boolean(reply.translationId),
            translationId: reply.translationId ?? null,
            replacementToken: reply.replacementToken ?? null,
            novelTitleJa: reply.novelTitleJa,
            novelTitleKo: reply.novelTitleKo,
            apiUrl,
            readerUrl,
            apiSizeBytes: reply.apiSizeBytes,
            pageSizeBytes: reply.pageSizeBytes,
            totalSizeBytes: sizeResult.totalSizeBytes,
            downloadedAt: now,
            updatedAt: now,
          });
        } catch {
          if (reply.replacementToken) await settle(false);
          else await removePartialDownload(profileKey, apiUrl, readerUrl, profileAbort.signal);
          return failedDownload('Failed to store offline metadata', resultIdentity, sizeResult);
        }
        if (reply.replacementToken) await settle(true);

        if (!profileIsCurrent()) return profileChangedResult(sizeResult);

        requestPersistentStorage();
        broadcastOfflineChange();

        return {
          success: true,
          ...resultIdentity,
          hasTranslation: Boolean(reply.translationId),
          ...sizeResult,
        };
      } catch (err) {
        return failedDownload(
          err instanceof Error ? err.message : 'Failed to access offline storage',
          resultIdentity
        );
      } finally {
        db.close();
      }
    });
  } finally {
    profileAbort.dispose();
  }
}
