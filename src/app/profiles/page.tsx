'use client';

import { useCallback, useEffect, useState } from 'react';
import { useRouter } from 'next/navigation';
import { zodResolver } from '@hookform/resolvers/zod';
import { Check, Loader2, Pencil, Trash2, X } from 'lucide-react';
import { useForm } from 'react-hook-form';
import { z } from 'zod';
import { PageHeader } from '@/components/page-header';
import { profileAvatarSwatch, profileInitial } from '@/components/profile-switcher';
import { ConfirmDialog } from '@/components/ui/confirm-dialog';
import { purgeProfileOfflineData } from '@/lib/offline/cleanup-profile';
import { useTranslation } from '@/lib/i18n/client';

interface ProfileSummary {
  id: string;
  displayName: string;
  createdAt: string;
  isActive: boolean;
}

interface ProfilesResponse {
  activeProfileId: string | null;
  profiles: ProfileSummary[];
}

const createProfileSchema = z.object({
  displayName: z.string().trim().min(1).max(120),
  importGuestData: z.boolean(),
});

type CreateProfileValues = z.infer<typeof createProfileSchema>;

export default function ProfilesPage() {
  const router = useRouter();
  const { t } = useTranslation();
  const [profiles, setProfiles] = useState<ProfilesResponse>({
    activeProfileId: null,
    profiles: [],
  });
  const [loading, setLoading] = useState(true);
  const [busyProfileId, setBusyProfileId] = useState<string | null>(null);
  const [creating, setCreating] = useState(false);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editingName, setEditingName] = useState('');
  const [deleteTarget, setDeleteTarget] = useState<ProfileSummary | null>(null);
  const [feedback, setFeedback] = useState<{ tone: 'success' | 'error'; message: string } | null>(
    null
  );
  const {
    formState: { errors },
    handleSubmit,
    register,
    reset,
  } = useForm<CreateProfileValues>({
    resolver: zodResolver(createProfileSchema),
    defaultValues: {
      displayName: '',
      importGuestData: true,
    },
  });
  const displayNameError = errors.displayName ? t('profile.nameRequired') : null;

  function notifyProfileChanged() {
    window.dispatchEvent(new Event('profile-changed'));
  }

  const loadProfiles = useCallback(
    async (options?: { showError?: boolean }) => {
      try {
        const res = await fetch('/api/profiles');
        if (!res.ok) {
          if (options?.showError !== false) {
            setFeedback({ tone: 'error', message: t('profile.loadFailed') });
          }
          return;
        }
        const data = await res.json();
        setProfiles(data);
      } catch {
        if (options?.showError !== false) {
          setFeedback({ tone: 'error', message: t('profile.loadFailed') });
        }
      } finally {
        setLoading(false);
      }
    },
    [t]
  );

  useEffect(() => {
    void loadProfiles({ showError: true });
    const handleSync = () => {
      void loadProfiles({ showError: false });
    };
    window.addEventListener('profile-changed', handleSync);
    window.addEventListener('profiles-updated', handleSync);
    return () => {
      window.removeEventListener('profile-changed', handleSync);
      window.removeEventListener('profiles-updated', handleSync);
    };
  }, [loadProfiles]);

  const handleCreate = handleSubmit(async ({ displayName, importGuestData }) => {
    setFeedback(null);
    setCreating(true);
    try {
      const res = await fetch('/api/profiles', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          displayName,
          importGuestData,
        }),
      });
      if (res.ok) {
        notifyProfileChanged();
        reset({ displayName: '', importGuestData });
        await loadProfiles({ showError: false });
        setFeedback({ tone: 'success', message: t('profile.createSuccess') });
        router.refresh();
        return;
      }
      setFeedback({
        tone: 'error',
        message: await readErrorMessage(res, t('profile.createFailed')),
      });
    } catch {
      setFeedback({ tone: 'error', message: t('profile.createFailed') });
    } finally {
      setCreating(false);
    }
  });

  async function selectProfile(profileId: string) {
    setFeedback(null);
    setBusyProfileId(profileId);
    try {
      const res = await fetch('/api/profiles/active', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ profileId }),
      });
      if (res.ok) {
        notifyProfileChanged();
        await loadProfiles({ showError: false });
        setFeedback({ tone: 'success', message: t('profile.switchSuccess') });
        router.refresh();
        return;
      }
      setFeedback({
        tone: 'error',
        message: await readErrorMessage(res, t('profile.selectFailed')),
      });
    } catch {
      setFeedback({ tone: 'error', message: t('profile.selectFailed') });
    } finally {
      setBusyProfileId(null);
    }
  }

  async function useGuest() {
    setFeedback(null);
    setBusyProfileId('guest');
    try {
      const res = await fetch('/api/profiles/active', { method: 'DELETE' });
      if (!res.ok) {
        setFeedback({
          tone: 'error',
          message: await readErrorMessage(res, t('profile.useGuestFailed')),
        });
        return;
      }
      notifyProfileChanged();
      await loadProfiles({ showError: false });
      setFeedback({ tone: 'success', message: t('profile.guestSuccess') });
      router.refresh();
    } catch {
      setFeedback({ tone: 'error', message: t('profile.useGuestFailed') });
    } finally {
      setBusyProfileId(null);
    }
  }

  function startEditing(profile: ProfileSummary) {
    setFeedback(null);
    setEditingId(profile.id);
    setEditingName(profile.displayName);
  }

  function cancelEditing() {
    setEditingId(null);
    setEditingName('');
  }

  async function saveRename(profileId: string) {
    const trimmed = editingName.trim();
    if (!trimmed) {
      setFeedback({ tone: 'error', message: t('profile.nameRequired') });
      return;
    }
    setFeedback(null);
    setBusyProfileId(profileId);
    try {
      const res = await fetch(`/api/profiles/${profileId}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ displayName: trimmed }),
      });
      if (res.ok) {
        setEditingId(null);
        setEditingName('');
        await loadProfiles({ showError: false });
        window.dispatchEvent(new Event('profiles-updated'));
        setFeedback({ tone: 'success', message: t('profile.renameSuccess') });
        router.refresh();
        return;
      }
      setFeedback({
        tone: 'error',
        message: await readErrorMessage(res, t('profile.renameFailed')),
      });
    } catch {
      setFeedback({ tone: 'error', message: t('profile.renameFailed') });
    } finally {
      setBusyProfileId(null);
    }
  }

  async function confirmDelete(profile: ProfileSummary) {
    setFeedback(null);
    setBusyProfileId(profile.id);
    try {
      const res = await fetch(`/api/profiles/${profile.id}`, {
        method: 'DELETE',
      });
      if (res.ok) {
        const { clearedActive } = (await res.json()) as { clearedActive: boolean };
        void purgeProfileOfflineData(profile.id);
        if (clearedActive) notifyProfileChanged();
        else window.dispatchEvent(new Event('profiles-updated'));
        if (editingId === profile.id) cancelEditing();
        await loadProfiles({ showError: false });
        setFeedback({ tone: 'success', message: t('profile.deleteSuccess') });
        router.refresh();
        return;
      }
      setFeedback({
        tone: 'error',
        message: await readErrorMessage(res, t('profile.deleteFailed')),
      });
    } catch {
      setFeedback({ tone: 'error', message: t('profile.deleteFailed') });
    } finally {
      setBusyProfileId(null);
    }
  }

  return (
    <main className="frame-paper paper-grain flex flex-1 flex-col">
      <div className="mx-auto flex w-full max-w-3xl flex-1 flex-col gap-6 px-4 py-6 sm:px-8 md:py-10">
        <PageHeader title={t('profile.title')} subtitle={t('profile.subtitle')} />

        <div
          aria-live="polite"
          className={`overflow-hidden transition-all duration-200 ${
            feedback ? 'max-h-24 opacity-100' : 'max-h-0 opacity-0'
          }`}
        >
          <p
            className={`rounded-lg border px-4 py-3 text-sm ${
              feedback?.tone === 'error'
                ? 'border-error/30 bg-error/5 text-error'
                : 'border-success/30 bg-success/5 text-success'
            }`}
          >
            {feedback?.message ?? '\u00A0'}
          </p>
        </div>

        <section className="surface-card space-y-5 rounded-xl p-5 sm:p-6">
          <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
            <h2 className="text-base font-semibold text-foreground">{t('profile.listTitle')}</h2>
            {!loading && profiles.activeProfileId === null ? (
              <span className="inline-flex items-center gap-1.5 self-start rounded-full bg-success/10 px-3 py-1 text-xs font-medium text-success sm:self-auto">
                <span aria-hidden="true" className="size-1.5 rounded-full bg-success" />
                {t('profile.guest')} · {t('profile.current')}
              </span>
            ) : (
              <button
                type="button"
                onClick={useGuest}
                disabled={creating || busyProfileId !== null || profiles.activeProfileId === null}
                className="min-h-11 self-start rounded-full border border-border px-3 py-1.5 text-xs text-muted transition-colors hover:bg-surface-strong hover:text-foreground disabled:opacity-50 sm:self-auto"
              >
                {t('profile.useGuest')}
              </button>
            )}
          </div>

          {loading ? (
            <p className="text-sm text-muted">{t('profile.loading')}</p>
          ) : profiles.profiles.length === 0 ? (
            <p className="text-sm text-muted">{t('profile.empty')}</p>
          ) : (
            <div className="space-y-2.5">
              {profiles.profiles.map((profile) => {
                const isEditing = editingId === profile.id;
                const isBusy = busyProfileId === profile.id;
                const anyBusy = creating || busyProfileId !== null;
                return (
                  <div
                    key={profile.id}
                    className="flex flex-col gap-3 rounded-lg border border-border bg-background/40 px-4 py-3 sm:flex-row sm:items-center sm:justify-between"
                  >
                    <div className="flex min-w-0 flex-1 items-center gap-3">
                      <span
                        aria-hidden="true"
                        className={`grid size-8 shrink-0 place-items-center rounded-full text-xs font-semibold ${profileAvatarSwatch(profile.id)}`}
                      >
                        {profileInitial(profile.displayName)}
                      </span>

                      {isEditing ? (
                        <form
                          className="flex min-w-0 flex-1 items-center gap-1.5"
                          onSubmit={(event) => {
                            event.preventDefault();
                            void saveRename(profile.id);
                          }}
                        >
                          <input
                            type="text"
                            value={editingName}
                            onChange={(e) => setEditingName(e.target.value)}
                            onKeyDown={(e) => {
                              if (e.key === 'Escape') cancelEditing();
                            }}
                            aria-label={t('profile.renamePlaceholder')}
                            placeholder={t('profile.renamePlaceholder')}
                            maxLength={120}
                            disabled={isBusy}
                            autoFocus
                            className="min-w-0 flex-1 rounded-md border border-border-strong bg-surface px-2.5 py-1.5 text-sm text-foreground focus:outline-none"
                          />
                          <button
                            type="submit"
                            disabled={isBusy}
                            aria-label={t('common.save')}
                            className="inline-flex size-11 shrink-0 items-center justify-center rounded-full bg-accent text-accent-contrast transition-opacity hover:opacity-90 disabled:opacity-50"
                          >
                            {isBusy ? (
                              <Loader2 aria-hidden="true" className="size-3.5 animate-spin" />
                            ) : (
                              <Check aria-hidden="true" className="size-3.5" />
                            )}
                          </button>
                          <button
                            type="button"
                            disabled={isBusy}
                            onClick={cancelEditing}
                            aria-label={t('common.cancel')}
                            className="inline-flex size-11 shrink-0 items-center justify-center rounded-full border border-border text-muted transition-colors hover:bg-surface-strong hover:text-foreground disabled:opacity-50"
                          >
                            <X aria-hidden="true" className="size-3.5" />
                          </button>
                        </form>
                      ) : (
                        <div className="min-w-0">
                          <p className="break-all text-sm font-medium text-foreground">
                            {profile.displayName}
                          </p>
                        </div>
                      )}
                    </div>

                    {!isEditing ? (
                      <div className="flex shrink-0 flex-wrap items-center gap-1.5">
                        {profile.isActive ? (
                          <span className="rounded-full bg-success/10 px-3 py-1 text-xs font-medium text-success">
                            {t('profile.current')}
                          </span>
                        ) : (
                          <button
                            type="button"
                            onClick={() => selectProfile(profile.id)}
                            disabled={anyBusy}
                            aria-label={t('profile.select')}
                            className="btn-pill btn-secondary min-h-11 min-w-[4.5rem] text-xs"
                          >
                            {isBusy ? (
                              <Loader2
                                aria-hidden="true"
                                className="mx-auto size-3.5 animate-spin"
                              />
                            ) : (
                              t('profile.select')
                            )}
                          </button>
                        )}
                        <button
                          type="button"
                          onClick={() => startEditing(profile)}
                          disabled={anyBusy}
                          aria-label={t('profile.rename')}
                          title={t('profile.rename')}
                          className="inline-flex size-11 items-center justify-center rounded-full border border-border text-muted transition-colors hover:bg-surface-strong hover:text-foreground disabled:opacity-50"
                        >
                          <Pencil aria-hidden="true" className="size-3.5" />
                        </button>
                        <button
                          type="button"
                          onClick={() => setDeleteTarget(profile)}
                          disabled={anyBusy}
                          aria-label={t('profile.delete')}
                          title={t('profile.delete')}
                          className="inline-flex size-11 items-center justify-center rounded-full border border-error/30 text-error transition-colors hover:bg-error/10 disabled:opacity-50"
                        >
                          <Trash2 aria-hidden="true" className="size-3.5" />
                        </button>
                      </div>
                    ) : null}
                  </div>
                );
              })}
            </div>
          )}
        </section>

        <section className="surface-card space-y-5 rounded-xl p-5 sm:p-6">
          <h2 className="text-base font-semibold text-foreground">{t('profile.create')}</h2>

          <form className="space-y-4" onSubmit={handleCreate} noValidate>
            <input
              id="profile-display-name"
              type="text"
              {...register('displayName')}
              aria-invalid={displayNameError ? 'true' : 'false'}
              aria-describedby={displayNameError ? 'profile-display-name-error' : undefined}
              aria-label={t('profile.namePlaceholder')}
              placeholder={t('profile.namePlaceholder')}
              maxLength={120}
              className="w-full rounded-md border border-border bg-background/60 px-4 py-2.5 text-sm text-foreground placeholder:text-muted/60 focus:border-border-strong focus:outline-none"
            />
            {displayNameError ? (
              <p id="profile-display-name-error" className="text-xs text-error">
                {displayNameError}
              </p>
            ) : null}

            <label className="inline-flex cursor-pointer items-center gap-2.5 text-sm text-secondary">
              <input
                type="checkbox"
                {...register('importGuestData')}
                className="size-4 rounded border-border accent-accent"
              />
              <span>{t('profile.importGuestData')}</span>
            </label>

            <div>
              <button
                type="submit"
                disabled={creating || busyProfileId !== null}
                aria-label={t('profile.create')}
                className="btn-pill btn-accent min-w-[7rem]"
              >
                {creating ? (
                  <Loader2 aria-hidden="true" className="mx-auto size-4 animate-spin" />
                ) : (
                  t('profile.create')
                )}
              </button>
            </div>
          </form>
        </section>
      </div>

      <ConfirmDialog
        open={deleteTarget !== null}
        onOpenChange={(open) => {
          if (!open) setDeleteTarget(null);
        }}
        title={deleteTarget ? t('profile.deleteTitle', { name: deleteTarget.displayName }) : ''}
        description={t('profile.deleteDescription')}
        confirmLabel={t('profile.delete')}
        tone="danger"
        busy={deleteTarget !== null && busyProfileId === deleteTarget.id}
        onConfirm={async () => {
          if (deleteTarget) {
            await confirmDelete(deleteTarget);
          }
        }}
      />
    </main>
  );
}

async function readErrorMessage(response: Response, fallback: string) {
  try {
    const data = await response.json();
    if (
      typeof data.error === 'string' &&
      data.error.length > 0 &&
      data.error !== 'Validation failed' &&
      data.error !== 'Invalid JSON body'
    ) {
      return data.error;
    }
  } catch {}

  return fallback;
}
