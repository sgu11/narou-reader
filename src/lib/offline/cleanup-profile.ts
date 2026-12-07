import { broadcastOfflineChange } from './broadcast';
import { deleteProfileOfflineData, isOfflineStorageSupported, openOfflineDB } from './db';
import { withOfflineDownloadLock } from './download-lock';
import { GUEST_OFFLINE_PROFILE_KEY, normalizeOfflineProfileKey } from './profile';
import { clearProfileReadingSessions } from './reading-session';
import { isServiceWorkerSupported, sendServiceWorkerMessage } from './sw-client';
import type { ClearProfileCacheReply } from './types';

export async function purgeProfileOfflineData(profileId: string): Promise<void> {
  const profileKey = normalizeOfflineProfileKey(profileId);
  if (profileKey === GUEST_OFFLINE_PROFILE_KEY) return;

  await withOfflineDownloadLock(profileKey, async () => {
    clearProfileReadingSessions(profileKey);

    if (isOfflineStorageSupported()) {
      let db: IDBDatabase | null = null;
      try {
        db = await openOfflineDB();
        await deleteProfileOfflineData(db, profileKey);
      } catch {
      } finally {
        db?.close();
      }
    }

    let swCleared = false;
    if (isServiceWorkerSupported()) {
      try {
        const reply = await sendServiceWorkerMessage<ClearProfileCacheReply>(
          { type: 'CLEAR_PROFILE_CACHE', profileKey },
          { timeoutMs: 10_000 }
        );
        swCleared = reply?.success === true;
      } catch {}
    }

    if (!swCleared && typeof caches !== 'undefined') {
      await Promise.allSettled([
        caches.delete(`reader-page-download:${profileKey}`),
        caches.delete(`reader-api-download:${profileKey}`),
        caches.delete(`reader-download-intents:${profileKey}`),
      ]);
    }
  });

  broadcastOfflineChange();
}
