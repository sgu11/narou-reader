'use client';

import { useState, useTransition } from 'react';
import { useRouter } from 'next/navigation';
import { X } from 'lucide-react';
import { useTranslation } from '@/lib/i18n/client';
import {
  captureOfflineProfileSnapshot,
  isOfflineProfileSnapshotCurrent,
  OFFLINE_PROFILE_HEADER,
} from '@/lib/offline/profile';

export function RemoveContinueReadingButton({
  novelId,
  title,
}: {
  novelId: string;
  title: string;
}) {
  const { t } = useTranslation();
  const router = useRouter();
  const [saving, setSaving] = useState(false);
  const [refreshing, startTransition] = useTransition();
  const [error, setError] = useState(false);

  async function remove() {
    const profile = captureOfflineProfileSnapshot();
    if (!profile) return;
    setSaving(true);
    setError(false);
    try {
      const response = await fetch(`/api/library/continue-reading/${novelId}`, {
        method: 'DELETE',
        headers: { [OFFLINE_PROFILE_HEADER]: profile.profileKey },
      });
      if (!response.ok) throw new Error('Could not remove item');
      if (isOfflineProfileSnapshotCurrent(profile)) startTransition(() => router.refresh());
    } catch {
      if (isOfflineProfileSnapshotCurrent(profile)) setError(true);
    } finally {
      setSaving(false);
    }
  }

  return (
    <>
      <button
        type="button"
        aria-label={t('home.removeContinueReading', { title })}
        title={t('home.removeContinueReading', { title })}
        disabled={saving || refreshing}
        onClick={() => void remove()}
        className="absolute top-1 right-1 inline-flex size-10 items-center justify-center rounded-md text-muted transition-colors hover:bg-surface-strong hover:text-foreground focus-visible:outline-2 focus-visible:outline-accent disabled:opacity-50"
      >
        <X className="size-4" aria-hidden="true" />
      </button>
      {error && (
        <p role="alert" className="px-3 pb-2 text-xs text-error">
          {t('home.removeContinueReadingError')}
        </p>
      )}
    </>
  );
}
