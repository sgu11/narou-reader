'use client';

import { useCallback, useSyncExternalStore } from 'react';
import { useTranslation } from '@/lib/i18n/client';
import { readDataAttribute, subscribeDataAttribute } from '@/lib/ui/data-attribute';

type Theme = 'paper' | 'sepia' | 'night' | 'system';

const CYCLE: Record<Theme, Theme> = {
  paper: 'sepia',
  sepia: 'night',
  night: 'system',
  system: 'paper',
};

const THEME_ATTRIBUTE_VALUES = ['paper', 'sepia', 'night', 'system'] as const;

function getThemeSnapshot(): Theme {
  return readDataAttribute('data-theme', THEME_ATTRIBUTE_VALUES, 'sepia') as Theme;
}

function getServerSnapshot(): Theme {
  return 'sepia';
}

function subscribeToTheme(callback: () => void) {
  return subscribeDataAttribute('data-theme', callback);
}

function applyTheme(theme: Theme) {
  document.cookie = `theme=${theme};path=/;max-age=${365 * 24 * 60 * 60};SameSite=Lax`;
  document.documentElement.setAttribute('data-theme', theme);
}

const ICONS: Record<Theme, string> = {
  paper: '☀',
  sepia: '◑',
  night: '☽',
  system: '◐',
};

const LABELS: Record<
  Theme,
  'settings.themePaper' | 'settings.themeSepia' | 'settings.themeNight' | 'settings.themeSystem'
> = {
  paper: 'settings.themePaper',
  sepia: 'settings.themeSepia',
  night: 'settings.themeNight',
  system: 'settings.themeSystem',
};

export function ThemeToggle() {
  const { t } = useTranslation();
  const theme = useSyncExternalStore(subscribeToTheme, getThemeSnapshot, getServerSnapshot);

  const toggle = useCallback(() => {
    applyTheme(CYCLE[theme]);
  }, [theme]);

  return (
    <button
      type="button"
      onClick={toggle}
      className="flex size-8 shrink-0 items-center justify-center whitespace-nowrap rounded-full border border-border text-xs text-muted transition-colors hover:border-border-strong hover:text-foreground min-[400px]:h-auto min-[400px]:w-auto min-[400px]:gap-2 min-[400px]:px-3 min-[400px]:py-1.5"
      aria-label={t('settings.toggleTheme')}
      title={t(LABELS[theme])}
    >
      <span aria-hidden>{ICONS[theme]}</span>
      <span className="hidden min-[400px]:inline">{t(LABELS[theme])}</span>
    </button>
  );
}
