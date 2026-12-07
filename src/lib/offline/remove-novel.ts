import { broadcastOfflineChange } from './broadcast';
import {
  openOfflineDB,
  getAllOfflineEpisodes,
  getOfflineEpisodesByNovel,
  reconcileOfflineMetadata,
} from './db';
import {
  captureOfflineProfileSnapshot,
  createOfflineProfileAbortScope,
  isOfflineProfileSnapshotCurrent,
} from './profile';
import { withOfflineDownloadLock } from './download-lock';
import { sendServiceWorkerMessage } from './sw-client';
import type { RemoveEpisodesMessage, RemoveEpisodesReply } from './types';

export function removeOfflineNovel(novelId: string): Promise<boolean> {
  return removeOfflineDownloads(novelId);
}

export function removeAllOfflineNovels(): Promise<boolean> {
  return removeOfflineDownloads();
}

async function removeOfflineDownloads(novelId?: string): Promise<boolean> {
  const profileSnapshot = captureOfflineProfileSnapshot();
  if (!profileSnapshot) return false;
  const profileAbort = createOfflineProfileAbortScope(profileSnapshot);
  const profileIsCurrent = () =>
    !profileAbort.signal.aborted && isOfflineProfileSnapshotCurrent(profileSnapshot);
  const profileKey = profileSnapshot.profileKey;
  let completed = false;
  let changed = false;

  try {
    await withOfflineDownloadLock(profileKey, async () => {
      if (!profileIsCurrent()) return;
      const db = await openOfflineDB();
      try {
        if (!profileIsCurrent()) return;
        const episodes = novelId
          ? await getOfflineEpisodesByNovel(db, profileKey, novelId)
          : await getAllOfflineEpisodes(db, profileKey);
        if (!profileIsCurrent()) return;
        if (episodes.length > 0) {
          const message: RemoveEpisodesMessage = {
            type: 'REMOVE_EPISODES',
            profileKey,
            coordinated: typeof navigator !== 'undefined' && Boolean(navigator.locks),
            episodes: episodes.map(({ apiUrl, readerUrl }) => ({ apiUrl, readerUrl })),
          };
          const reply = await sendServiceWorkerMessage<RemoveEpisodesReply>(message, {
            timeoutMs: novelId ? 15_000 : 20_000,
            signal: profileAbort.signal,
          });
          if (!reply.success || !profileIsCurrent()) return;
        }

        changed = await reconcileOfflineMetadata(
          db,
          profileKey,
          new Set(episodes.map(({ episodeId }) => episodeId))
        );
        completed = true;
      } finally {
        db.close();
      }
    });
  } catch {
    return false;
  } finally {
    profileAbort.dispose();
  }

  if (changed) broadcastOfflineChange();
  return completed;
}
