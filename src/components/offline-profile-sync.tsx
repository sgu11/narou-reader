'use client';

import { useEffect } from 'react';
import {
  clearServiceWorkerOfflineProfile,
  setServiceWorkerOfflineProfile,
} from '@/lib/offline/sw-client';
import {
  beginOfflineProfileTransition,
  captureOfflineProfileSnapshot,
  markOfflineProfileReady,
  normalizeOfflineProfileKey,
  OFFLINE_PROFILE_READY_EVENT,
} from '@/lib/offline/profile';

import { reconcileOfflineDownloads } from '@/lib/offline/reconcile-downloads';

interface Props {
  profileKey: string;
  locale: string;
}

// The active-profile cookie is HttpOnly, so send the worker the offline partition key.
export function OfflineProfileSync({ profileKey, locale }: Props) {
  useEffect(() => {
    if (document.documentElement.dataset.offlineReader) return;
    try {
      localStorage.setItem(
        'shosetu:offline-locale:' + normalizeOfflineProfileKey(profileKey),
        locale
      );
    } catch {}
  }, [profileKey, locale]);

  useEffect(() => {
    const normalizedProfileKey = normalizeOfflineProfileKey(profileKey);
    markOfflineProfileReady();
    window.dispatchEvent(
      new CustomEvent(OFFLINE_PROFILE_READY_EVENT, {
        detail: { profileKey: normalizedProfileKey },
      })
    );

    const sync = () => {
      const snapshot = captureOfflineProfileSnapshot();
      if (!snapshot || snapshot.profileKey !== normalizedProfileKey) return;
      void setServiceWorkerOfflineProfile(normalizedProfileKey)
        .then(() => {
          if (process.env.NODE_ENV === 'production') return reconcileOfflineDownloads(snapshot);
        })
        .catch(() => {});
    };
    sync();
    navigator.serviceWorker?.addEventListener('controllerchange', sync);
    return () => navigator.serviceWorker?.removeEventListener('controllerchange', sync);
  }, [profileKey]);

  useEffect(() => {
    const clearDuringProfileSwitch = () => {
      beginOfflineProfileTransition();
      void clearServiceWorkerOfflineProfile();
    };
    window.addEventListener('profile-changed', clearDuringProfileSwitch);
    return () => {
      window.removeEventListener('profile-changed', clearDuringProfileSwitch);
    };
  }, []);

  return null;
}
