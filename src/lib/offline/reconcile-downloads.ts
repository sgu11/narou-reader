import { getAllOfflineEpisodes, openOfflineDB, reconcileOfflineMetadata } from './db';
import { withOfflineDownloadLock } from './download-lock';
import { isOfflineProfileSnapshotCurrent, type OfflineProfileSnapshot } from './profile';
import { sendServiceWorkerMessage } from './sw-client';
import type { ReconcileDownloadsReply } from './types';

export async function reconcileOfflineDownloads(snapshot: OfflineProfileSnapshot): Promise<void> {
  // Reconciliation needs Web Locks to keep other tabs from changing metadata during the scan.
  if (!navigator.locks) return;

  await withOfflineDownloadLock(snapshot.profileKey, async () => {
    if (!isOfflineProfileSnapshotCurrent(snapshot)) return;
    const db = await openOfflineDB();
    try {
      const { profileKey } = snapshot;
      const episodes = await getAllOfflineEpisodes(db, profileKey);
      if (!isOfflineProfileSnapshotCurrent(snapshot)) return;
      const reply = await sendServiceWorkerMessage<ReconcileDownloadsReply>({
        type: 'RECONCILE_DOWNLOADS',
        profileKey,
        replacementTokens: Object.fromEntries(
          episodes.flatMap((ep) =>
            ep.replacementToken ? [[ep.episodeId, ep.replacementToken]] : []
          )
        ),
        episodeIds: episodes.map(({ episodeId }) => episodeId),
      });
      if (!reply.success || !reply.missingEpisodeIds || !isOfflineProfileSnapshotCurrent(snapshot))
        return;
      const changed = await reconcileOfflineMetadata(
        db,
        profileKey,
        new Set(reply.missingEpisodeIds)
      );
      if (changed) window.dispatchEvent(new Event('offline-downloads-changed'));
    } finally {
      db.close();
    }
  });
}
