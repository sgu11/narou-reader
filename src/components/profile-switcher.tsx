'use client';

import { useCallback, useEffect, useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { Check, ChevronDown, Settings2, User } from 'lucide-react';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { useTranslation } from '@/lib/i18n/client';

interface ProfileEntry {
  id: string;
  displayName: string;
  isActive: boolean;
}

interface ProfilesListPayload {
  activeProfileId: string | null;
  profiles: ProfileEntry[];
}

const AVATAR_SWATCHES = [
  'bg-[#b55239] text-[#fff8f0]',
  'bg-[#3e6b54] text-[#f5fbf7]',
  'bg-[#48638c] text-[#f5f8fc]',
  'bg-[#8f5d38] text-[#fdf7f0]',
  'bg-[#7a4f7b] text-[#fcf6fc]',
  'bg-[#2e6f73] text-[#f3fbfb]',
] as const;

export function profileAvatarSwatch(seed: string): string {
  let hash = 0;
  for (let i = 0; i < seed.length; i++) {
    hash = (hash * 31 + seed.charCodeAt(i)) >>> 0;
  }
  return AVATAR_SWATCHES[hash % AVATAR_SWATCHES.length]!;
}

export function profileInitial(name: string): string {
  const trimmed = name.trim();
  return trimmed ? Array.from(trimmed)[0]!.toUpperCase() : '?';
}

export function ProfileSwitcher() {
  const router = useRouter();
  const { t } = useTranslation();
  const [state, setState] = useState<ProfilesListPayload>({
    activeProfileId: null,
    profiles: [],
  });
  const [loading, setLoading] = useState(true);
  const [switching, setSwitching] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const loadProfiles = useCallback(async () => {
    try {
      const res = await fetch('/api/profiles');
      if (!res.ok) return;
      const data = await res.json();
      if (Array.isArray(data?.profiles)) {
        setState({
          activeProfileId: data.activeProfileId ?? null,
          profiles: data.profiles,
        });
      } else if (data && 'activeProfileId' in data) {
        const active = data.profile
          ? [{ id: data.profile.id, displayName: data.profile.displayName, isActive: true }]
          : [];
        setState({
          activeProfileId: data.activeProfileId ?? null,
          profiles: active,
        });
      }
    } catch {
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadProfiles();

    function handleProfileChanged() {
      void loadProfiles();
    }

    window.addEventListener('profile-changed', handleProfileChanged);
    window.addEventListener('profiles-updated', handleProfileChanged);
    return () => {
      window.removeEventListener('profile-changed', handleProfileChanged);
      window.removeEventListener('profiles-updated', handleProfileChanged);
    };
  }, [loadProfiles]);

  const activeProfile =
    state.profiles.find((p) => p.id === state.activeProfileId || p.isActive) ?? null;

  async function switchToProfile(profileId: string) {
    if (switching || profileId === activeProfile?.id) return;
    setSwitching(true);
    setError(null);
    try {
      const res = await fetch('/api/profiles/active', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ profileId }),
      });
      if (!res.ok) throw new Error('Profile switch failed');
      setState((prev) => ({
        activeProfileId: profileId,
        profiles: prev.profiles.map((p) => ({ ...p, isActive: p.id === profileId })),
      }));
      window.dispatchEvent(new Event('profile-changed'));
      router.refresh();
    } catch {
      setError(t('profile.selectFailed'));
    } finally {
      setSwitching(false);
    }
  }

  async function switchToGuest() {
    if (switching || !activeProfile) return;
    setSwitching(true);
    setError(null);
    try {
      const res = await fetch('/api/profiles/active', { method: 'DELETE' });
      if (!res.ok) throw new Error('Guest switch failed');
      setState((prev) => ({
        activeProfileId: null,
        profiles: prev.profiles.map((p) => ({ ...p, isActive: false })),
      }));
      window.dispatchEvent(new Event('profile-changed'));
      router.refresh();
    } catch {
      setError(t('profile.useGuestFailed'));
    } finally {
      setSwitching(false);
    }
  }

  if (loading) {
    return (
      <div className="flex items-center">
        <span className="h-7 w-20 rounded-full border border-border bg-surface/60" />
      </div>
    );
  }

  return (
    <div className="relative flex min-w-0 items-center">
      {error ? (
        <span
          role="alert"
          className="absolute right-0 top-full z-30 mt-2 w-56 rounded-lg border border-error bg-surface p-3 text-xs text-error shadow-pop"
        >
          {error}
        </span>
      ) : null}

      <DropdownMenu
        onOpenChange={(open) => {
          if (open) {
            setError(null);
            void loadProfiles();
          }
        }}
      >
        <DropdownMenuTrigger asChild>
          <button
            type="button"
            disabled={switching}
            aria-label={t('profile.switchMenu')}
            title={activeProfile?.displayName ?? t('profile.guest')}
            className="inline-flex h-8 min-w-0 max-w-28 items-center gap-1.5 rounded-full border border-border bg-surface px-2.5 text-xs text-foreground transition-colors hover:border-border-strong hover:bg-surface-strong disabled:opacity-50 min-[360px]:max-w-36"
          >
            {activeProfile ? (
              <span
                aria-hidden="true"
                className={`grid size-4 shrink-0 place-items-center rounded-full text-[10px] font-semibold leading-none ${profileAvatarSwatch(activeProfile.id)}`}
              >
                {profileInitial(activeProfile.displayName)}
              </span>
            ) : (
              <User aria-hidden="true" className="size-3.5 shrink-0 text-muted" />
            )}
            <span className="truncate">
              {activeProfile ? activeProfile.displayName : t('profile.guest')}
            </span>
            <ChevronDown aria-hidden="true" className="size-3 shrink-0 text-muted" />
          </button>
        </DropdownMenuTrigger>

        <DropdownMenuContent align="end" className="w-56">
          <DropdownMenuLabel>{t('profile.switchMenu')}</DropdownMenuLabel>

          {state.profiles.map((profile) => {
            const isCurrent = profile.id === activeProfile?.id;
            return (
              <DropdownMenuItem
                key={profile.id}
                disabled={switching}
                onSelect={() => void switchToProfile(profile.id)}
                className="flex items-center justify-between gap-2"
              >
                <span className="flex min-w-0 items-center gap-2">
                  <span
                    aria-hidden="true"
                    className={`grid size-5 shrink-0 place-items-center rounded-full text-[10px] font-semibold leading-none ${profileAvatarSwatch(profile.id)}`}
                  >
                    {profileInitial(profile.displayName)}
                  </span>
                  <span className="truncate text-xs font-medium">{profile.displayName}</span>
                </span>
                {isCurrent ? (
                  <Check aria-hidden="true" className="size-3.5 shrink-0 text-accent" />
                ) : null}
              </DropdownMenuItem>
            );
          })}

          {state.profiles.length > 0 ? <DropdownMenuSeparator /> : null}

          <DropdownMenuItem
            disabled={switching}
            onSelect={() => void switchToGuest()}
            className="flex items-center justify-between gap-2"
          >
            <span className="flex min-w-0 items-center gap-2">
              <span className="grid size-5 shrink-0 place-items-center rounded-full bg-surface-strong text-muted">
                <User aria-hidden="true" className="size-3" />
              </span>
              <span className="truncate text-xs">{t('profile.useGuest')}</span>
            </span>
            {!activeProfile ? (
              <Check aria-hidden="true" className="size-3.5 shrink-0 text-accent" />
            ) : null}
          </DropdownMenuItem>

          <DropdownMenuSeparator />

          <DropdownMenuItem asChild>
            <Link href="/profiles" className="flex items-center gap-2 text-xs text-secondary">
              <Settings2 aria-hidden="true" className="size-3.5 text-muted" />
              <span>{t('profile.manageProfiles')}</span>
            </Link>
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
    </div>
  );
}
