import { broadcastOfflineChange } from './broadcast';
import {
  openOfflineDB,
  getOfflineEpisode,
  removeOfflineEpisode as removeFromDB,
  rebuildOfflineNovel,
} from './db';
import {
  captureOfflineProfileSnapshot,
  createOfflineProfileAbortScope,
  isOfflineProfileSnapshotCurrent,
} from './profile';
import { withOfflineDownloadLock } from './download-lock';
import { sendServiceWorkerMessage } from './sw-client';
import type { RemoveEpisodesMessage, RemoveEpisodesReply } from './types';

export async function removeOfflineEpisode(episodeId: string): Promise<void> {
  const profileSnapshot = captureOfflineProfileSnapshot();
  if (!profileSnapshot) return;
  const profileAbort = createOfflineProfileAbortScope(profileSnapshot);
  const profileIsCurrent = () =>
    !profileAbort.signal.aborted && isOfflineProfileSnapshotCurrent(profileSnapshot);
  const profileKey = profileSnapshot.profileKey;
  let removed = false;

  try {
    await withOfflineDownloadLock(profileKey, async () => {
      if (!profileIsCurrent()) return;
      const db = await openOfflineDB();
      try {
        if (!profileIsCurrent()) return;

        const episode = await getOfflineEpisode(db, profileKey, episodeId);
        if (!profileIsCurrent()) return;
        if (!episode) {
          return;
        }

        const novelId = episode.novelId;

        const message: RemoveEpisodesMessage = {
          type: 'REMOVE_EPISODES',
          profileKey,
          coordinated: typeof navigator !== 'undefined' && Boolean(navigator.locks),
          episodes: [{ apiUrl: episode.apiUrl, readerUrl: episode.readerUrl }],
        };

        try {
          if (!profileIsCurrent()) return;
          const reply = await sendServiceWorkerMessage<RemoveEpisodesReply>(message, {
            timeoutMs: 10_000,
            signal: profileAbort.signal,
          });
          if (!reply.success) return;
        } catch {
          return;
        }

        if (!profileIsCurrent()) return;
        await removeFromDB(db, profileKey, episodeId);
        if (!profileIsCurrent()) return;

        if (!profileIsCurrent()) return;
        await rebuildOfflineNovel(db, profileKey, novelId);
        if (!profileIsCurrent()) return;
        removed = true;
      } finally {
        db.close();
      }
    });
  } finally {
    profileAbort.dispose();
  }

  if (removed) broadcastOfflineChange();
}
