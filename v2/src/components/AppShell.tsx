import { Link, Outlet, useRouterState } from '@tanstack/react-router';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useEffectEvent, useId, useLayoutEffect, useRef, useState } from 'react';
import { BookOpen, ChevronDown, CircleUserRound, Moon, Search, Sun } from 'lucide-react';
import { RegisterNovelDialog } from '@v2/components/RegisterNovelDialog';
import { CommandPalette, type ProfileCommands } from '@v2/components/CommandPalette';
import { ContextInspector } from '@v2/components/ContextInspector';
import { useInspectorActions } from '@v2/lib/inspector-store';
import {
  bootstrapKey,
  cancelProfileQueries,
  invalidateProfileQueries,
  libraryIndexOptions,
  offlineProfileStorageKey,
  refreshServerProfile,
  syncPendingProgress,
  useOfflineProfile,
  useOnline,
} from '@v2/lib/offline-db';
import { apiFetch, v2Api } from '@v2/lib/api';
import { themes, usePrefs } from '@v2/lib/prefs';
import { useV2Events } from '@v2/lib/use-v2-events';

export const mainNavigation = [
  { to: '/', label: '서재' },
  { to: '/reader', label: '리더' },
  { to: '/workbench', label: '번역실' },
  { to: '/ranking', label: '랭킹' },
  { to: '/settings', label: '설정' },
] as const;

export function AppShell() {
  const readerEpisodeId = useRouterState({
    select: (state) =>
      state.matches.find((match) => match.routeId === '/reader/$episodeId')?.params.episodeId,
  });
  const inReader = readerEpisodeId !== undefined;
  const headerRef = useRef<HTMLDivElement>(null);
  const [headerHidden, setHeaderHidden] = useState(false);
  const { theme, setTheme } = usePrefs();
  const { openCommandPalette } = useInspectorActions();
  const currentTheme = themes.find((option) => option.id === theme) ?? themes[0];
  const nextTheme =
    themes[(themes.findIndex((option) => option.id === theme) + 1) % themes.length] ?? themes[0];
  const ThemeIcon = theme === 'ink' ? Moon : theme === 'bunko' ? BookOpen : Sun;
  const profileId = useOfflineProfile();
  const online = useOnline();
  const client = useQueryClient();
  const bootstrap = useQuery({
    queryKey: bootstrapKey,
    queryFn: v2Api.getBootstrap,
    staleTime: 60_000,
  });
  const queueCounts = bootstrap.data?.counts;
  const queueActive =
    queueCounts &&
    queueCounts.queueRunning + queueCounts.queueQueued + queueCounts.queueStalled > 0;
  const refresh = useRef<Promise<void> | null>(null);
  const previousProfile = useRef(profileId);

  function refreshProfile() {
    refresh.current ??= refreshServerProfile(client).finally(() => {
      refresh.current = null;
    });
    return refresh.current;
  }

  const profileSwitch = useMutation({
    networkMode: 'always',
    mutationFn: async (id: string | null) => {
      await refresh.current?.catch(() => undefined);
      await cancelProfileQueries(client);
      if (id === null) await apiFetch('/api/profiles/active', { method: 'DELETE' });
      else await v2Api.switchProfile(id);
      await refreshProfile();
    },
  });

  const onReturn = useEffectEvent(() => {
    if (navigator.onLine && !profileSwitch.isPending) void refreshProfile().catch(() => undefined);
  });

  useEffect(() => {
    let timer: number | undefined;
    const schedule = () => {
      window.clearTimeout(timer);
      timer = window.setTimeout(() => onReturn(), 75);
    };
    const onVisible = () => {
      if (document.visibilityState === 'visible') schedule();
    };
    const onStorage = (event: StorageEvent) => {
      if (event.key === offlineProfileStorageKey) schedule();
    };
    window.addEventListener('focus', schedule);
    window.addEventListener('pageshow', schedule);
    window.addEventListener('online', schedule);
    window.addEventListener('profile-changed', schedule);
    window.addEventListener('storage', onStorage);
    document.addEventListener('visibilitychange', onVisible);
    return () => {
      window.clearTimeout(timer);
      window.removeEventListener('focus', schedule);
      window.removeEventListener('pageshow', schedule);
      window.removeEventListener('online', schedule);
      window.removeEventListener('profile-changed', schedule);
      window.removeEventListener('storage', onStorage);
      document.removeEventListener('visibilitychange', onVisible);
    };
  }, []);

  useV2Events();

  useLayoutEffect(() => {
    document.body.classList.toggle('in-reader', inReader);
    return () => document.body.classList.remove('in-reader');
  }, [inReader]);

  useEffect(() => {
    if (!readerEpisodeId) return;
    setHeaderHidden(false);
    let lastY = window.scrollY;

    function onScroll() {
      const y = window.scrollY;
      const delta = y - lastY;
      if (y > 80 && Math.abs(delta) < 10) return;
      lastY = y;
      const shouldHide = y > 80 && delta > 0;
      const interacting =
        shouldHide && headerRef.current?.querySelector(':focus-visible, [aria-expanded="true"]');
      setHeaderHidden(shouldHide && !interacting);
    }

    window.addEventListener('scroll', onScroll, { passive: true });
    return () => window.removeEventListener('scroll', onScroll);
  }, [readerEpisodeId]);

  useEffect(() => {
    if (!profileId) return;
    const changed = previousProfile.current !== null && previousProfile.current !== profileId;
    previousProfile.current = profileId;
    if (!refresh.current) {
      if (changed) void invalidateProfileQueries(client, profileId);
      void client.prefetchQuery(libraryIndexOptions(profileId));
    }
    if (!online) return;
    void syncPendingProgress(profileId)
      .then((sent) => {
        if (sent) void client.invalidateQueries({ queryKey: ['v2', 'library-index'] });
      })
      .catch(() => undefined);
  }, [client, online, profileId]);

  const profileCommands: ProfileCommands = {
    activeProfile: bootstrap.data?.activeProfile,
    profiles: bootstrap.data?.profiles ?? [],
    canSwitch: online && Boolean(bootstrap.data) && !profileSwitch.isPending,
    switching: profileSwitch.isPending,
    select: (id) => {
      if (!profileCommands.canSwitch || id === (profileCommands.activeProfile?.id ?? null)) return;
      profileSwitch.mutate(id);
    },
  };

  return (
    <>
      <div className="ambient-veil" aria-hidden="true">
        <div className="aura-glow glow-left" />
        <div className="aura-glow glow-right" />
      </div>
      <div
        ref={headerRef}
        className="header-wrap"
        data-scroll-hidden={inReader && headerHidden ? 'true' : undefined}
        onFocusCapture={() => setHeaderHidden(false)}
      >
        <header className="glass-nav v2-glass">
          <div className="brand-left">
            <a href="/" className="back-chip" aria-label="v1으로 돌아가기" title="v1으로 돌아가기">
              ←<span className="back-chip-txt"> v1</span>
            </a>
            <span className="nav-sep" aria-hidden="true" />
            <Link to="/" className="brand-btn">
              <span className="brand-seal" aria-hidden="true">
                栞
              </span>
              <span className="brand-text">
                나로우<span className="brand-text-sub"> 리더</span>
              </span>
            </Link>
          </div>
          <nav className="nav-center" aria-label="주 탐색">
            {mainNavigation.map(({ to, label }) => (
              <Link key={to} to={to} className="nav-item" activeOptions={{ exact: to === '/' }}>
                {label}
                {to === '/workbench' && queueActive ? (
                  <span className="nav-dot" aria-label="번역 작업 있음" />
                ) : null}
              </Link>
            ))}
          </nav>
          <div className="nav-right">
            <button
              type="button"
              className="cmd-btn"
              onClick={openCommandPalette}
              aria-label="빠른 이동 (명령 팔레트 열기)"
              aria-keyshortcuts="Meta+K Control+K /"
              title="빠른 이동 (⌘K)"
            >
              <Search size={14} strokeWidth={2} aria-hidden="true" />
              <kbd className="kbd">⌘K</kbd>
            </button>
            <button
              type="button"
              className="cmd-btn theme-cycle-btn"
              onClick={() => setTheme(nextTheme.id)}
              aria-label={`지면 테마: ${currentTheme.label} (${nextTheme.label} 테마로 전환)`}
              title={`테마 전환: ${currentTheme.label} → ${nextTheme.label}`}
            >
              <ThemeIcon size={15} strokeWidth={1.9} aria-hidden="true" />
              <span className="theme-cycle-label">{currentTheme.label}</span>
            </button>
            <ProfileSwitcher {...profileCommands} />
          </div>
        </header>
      </div>
      <main className="workspace" id="workspace">
        {profileSwitch.error ? (
          <p className="v2-error profile-feedback" role="alert">
            {profileSwitch.error.message}
          </p>
        ) : null}
        <Outlet />
      </main>
      <nav className="mobile-dock" aria-label="모바일 탐색">
        {mainNavigation.map(({ to, label }) => (
          <Link key={to} to={to} className="md-btn" activeOptions={{ exact: to === '/' }}>
            {label}
          </Link>
        ))}
      </nav>
      <ContextInspector />
      <CommandPalette profileCommands={profileCommands} />
      <RegisterNovelDialog />
    </>
  );
}

function ProfileSwitcher({
  activeProfile,
  profiles,
  canSwitch,
  switching,
  select,
}: ProfileCommands) {
  const id = useId();
  const [open, setOpen] = useState(false);
  const container = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const activeName = switching
    ? '전환 중…'
    : (activeProfile?.name ?? (activeProfile === null ? '게스트' : '프로필'));
  useEffect(() => {
    if (!open) return;
    const onPointerDown = (event: PointerEvent) => {
      if (event.target instanceof Node && !container.current?.contains(event.target))
        setOpen(false);
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || event.defaultPrevented) return;
      event.preventDefault();
      setOpen(false);
      trigger.current?.focus();
    };
    document.addEventListener('pointerdown', onPointerDown);
    document.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('pointerdown', onPointerDown);
      document.removeEventListener('keydown', onKeyDown);
    };
  }, [open]);

  return (
    <div
      className="profile-switcher"
      ref={container}
      onBlur={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget)) setOpen(false);
      }}
    >
      <button
        ref={trigger}
        type="button"
        className="cmd-btn profile-trigger"
        aria-label={`서버 프로필: ${activeName}`}
        aria-expanded={open}
        aria-controls={open ? id : undefined}
        aria-busy={switching}
        title={activeName}
        onClick={() => setOpen(!open)}
      >
        <CircleUserRound size={17} aria-hidden />
        <span className="profile-label">{activeName}</span>
        <ChevronDown className="profile-chevron" size={13} aria-hidden />
      </button>
      {open ? (
        <section className="profile-popover v2-glass-strong" id={id} aria-label="서버 프로필 선택">
          <h2>서버 프로필</h2>
          <div className="profile-options">
            {activeProfile !== undefined ? (
              [{ id: null, name: '게스트' }, ...profiles].map((profile) => {
                const selected = profile.id === (activeProfile?.id ?? null);
                return (
                  <button
                    className="profile-option"
                    type="button"
                    key={profile.id ?? 'guest'}
                    aria-pressed={selected}
                    title={profile.name}
                    disabled={!canSwitch && !selected}
                    onClick={() => {
                      trigger.current?.focus();
                      setOpen(false);
                      select(profile.id);
                    }}
                  >
                    <span>{profile.name}</span>
                    {selected ? <span className="profile-current">사용 중</span> : null}
                  </button>
                );
              })
            ) : (
              <p className="profile-empty">프로필을 불러오지 못했습니다.</p>
            )}
          </div>
          <Link
            className="profile-settings"
            to="/settings"
            hash="settings-profile"
            onClick={() => setOpen(false)}
          >
            프로필 설정 →
          </Link>
        </section>
      ) : null}
    </div>
  );
}
