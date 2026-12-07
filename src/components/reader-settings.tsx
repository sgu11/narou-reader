'use client';

import { useState, useEffect, useRef, useSyncExternalStore } from 'react';
import { Type } from 'lucide-react';
import { IconButton } from '@/components/ui/icon-button';
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from '@/components/ui/tooltip';
import { useTranslation, type TranslationKey } from '@/lib/i18n/client';
import { readDataAttribute, subscribeDataAttribute } from '@/lib/ui/data-attribute';
import {
  applyReaderPrefs,
  CONTENT_WIDTH_OPTIONS,
  DEFAULT_READER_PREFS,
  FONT_SIZE_OPTIONS,
  FONT_STACKS,
  FONT_WEIGHT_OPTIONS,
  LINE_HEIGHT_OPTIONS,
  PARAGRAPH_SPACING_OPTIONS,
  READER_PREFS_CHANGED_EVENT,
  readReaderPrefsCookie,
  normalizeReaderPrefs,
  writeReaderPrefsCookie,
  type ReaderPrefs,
} from '@/lib/reader-prefs';

type Theme = 'paper' | 'sepia' | 'night' | 'system';

const THEME_VALUES = ['paper', 'sepia', 'night', 'system'] as const;

const FONT_WEIGHT_LABEL_KEYS: Record<string, TranslationKey> = {
  normal: 'settings.fontWeightNormal',
  bold: 'settings.fontWeightBold',
  extrabold: 'settings.fontWeightExtraBold',
};

const THEME_SWATCHES: ReadonlyArray<{
  value: Theme;
  labelKey:
    'settings.themePaper' | 'settings.themeSepia' | 'settings.themeNight' | 'settings.themeSystem';
  bg: string;
}> = [
  { value: 'paper', labelKey: 'settings.themePaper', bg: '#faf6ef' },
  { value: 'sepia', labelKey: 'settings.themeSepia', bg: '#f1e2c7' },
  { value: 'night', labelKey: 'settings.themeNight', bg: '#14110d' },
  {
    value: 'system',
    labelKey: 'settings.themeSystem',
    bg: 'linear-gradient(135deg, #faf6ef 50%, #14110d 50%)',
  },
];

function getThemeSnapshot(): Theme {
  return readDataAttribute('data-theme', THEME_VALUES, 'sepia') as Theme;
}

function getThemeServerSnapshot(): Theme {
  return 'sepia';
}

function subscribeToTheme(callback: () => void) {
  return subscribeDataAttribute('data-theme', callback);
}

function applyTheme(theme: Theme) {
  document.cookie = `theme=${theme};path=/;max-age=${365 * 24 * 60 * 60};SameSite=Lax`;
  document.documentElement.setAttribute('data-theme', theme);
}

const OPTION_ACTIVE =
  'border border-accent/60 bg-surface-strong font-medium text-foreground shadow-xs';
const OPTION_IDLE =
  'border border-transparent text-muted hover:border-border hover:bg-surface-strong/50 hover:text-foreground';

export function ReaderSettings() {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  const [prefs, setPrefs] = useState<ReaderPrefs>(DEFAULT_READER_PREFS);
  const theme = useSyncExternalStore(subscribeToTheme, getThemeSnapshot, getThemeServerSnapshot);
  const panelRef = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    const syncFromCookie = () => {
      const loaded = readReaderPrefsCookie();
      applyReaderPrefs(loaded);
      setPrefs(loaded);
    };
    const loaded = readReaderPrefsCookie();
    applyReaderPrefs(loaded);
    const frame = requestAnimationFrame(() => {
      setPrefs(loaded);
    });
    window.addEventListener(READER_PREFS_CHANGED_EVENT, syncFromCookie);
    return () => {
      cancelAnimationFrame(frame);
      window.removeEventListener(READER_PREFS_CHANGED_EVENT, syncFromCookie);
    };
  }, []);

  useEffect(() => {
    function handleClick(e: MouseEvent) {
      if (panelRef.current && !panelRef.current.contains(e.target as Node)) {
        setOpen(false);
      }
    }
    if (open) document.addEventListener('mousedown', handleClick);
    return () => document.removeEventListener('mousedown', handleClick);
  }, [open]);

  function save(patch: Partial<ReaderPrefs>) {
    const updated = normalizeReaderPrefs({ ...readReaderPrefsCookie(), ...patch });
    setPrefs(updated);
    applyReaderPrefs(updated);
    writeReaderPrefsCookie(updated);
  }

  return (
    <div
      className="shrink-0 sm:relative"
      ref={panelRef}
      onBlur={(event) => {
        if (event.relatedTarget && !event.currentTarget.contains(event.relatedTarget)) {
          setOpen(false);
        }
      }}
      onKeyDown={(event) => {
        if (event.key !== 'Escape' || !open) return;
        event.preventDefault();
        setOpen(false);
        triggerRef.current?.focus();
      }}
    >
      <TooltipProvider>
        <Tooltip>
          <TooltipTrigger asChild>
            <IconButton
              ref={triggerRef}
              icon={Type}
              label={t('settings.readerSettings')}
              onClick={() => {
                if (!open) {
                  const fresh = readReaderPrefsCookie();
                  applyReaderPrefs(fresh);
                  setPrefs(fresh);
                }
                setOpen(!open);
              }}
              aria-expanded={open}
              className="size-9 rounded-full border-border bg-transparent text-muted hover:border-border-strong hover:bg-surface-strong/60 hover:text-foreground min-[360px]:size-10 sm:size-8"
            />
          </TooltipTrigger>
          <TooltipContent>{t('settings.readerSettings')}</TooltipContent>
        </Tooltip>
      </TooltipProvider>

      {open && (
        <div className="absolute inset-x-3 top-full z-30 mt-2 max-h-[calc(100dvh-7rem)] space-y-3 overflow-y-auto overscroll-contain rounded-xl border border-border bg-surface p-3.5 shadow-pop sm:inset-x-auto sm:right-0 sm:max-h-[min(42rem,calc(100dvh-5rem))] sm:w-72">
          <div className="space-y-1.5">
            <label className="text-xs font-medium text-muted">{t('reader.theme')}</label>
            <div className="grid grid-cols-4 gap-1.5">
              {THEME_SWATCHES.map((swatch) => {
                const active = theme === swatch.value;
                return (
                  <button
                    key={swatch.value}
                    type="button"
                    aria-pressed={active}
                    onClick={() => applyTheme(swatch.value)}
                    className={`flex min-h-11 flex-col items-center justify-center gap-1 rounded-lg border px-1.5 py-1.5 text-[11px] transition-colors ${
                      active
                        ? 'border-accent bg-surface-strong font-medium text-foreground'
                        : 'border-border text-muted hover:border-border-strong hover:text-foreground'
                    }`}
                  >
                    <span
                      aria-hidden="true"
                      className="size-4 rounded-full border border-border-strong"
                      style={{ background: swatch.bg }}
                    />
                    <span className="truncate">{t(swatch.labelKey)}</span>
                  </button>
                );
              })}
            </div>
          </div>

          <div className="space-y-1.5">
            <label className="text-xs font-medium text-muted">{t('settings.fontFamily')}</label>
            <div className="flex flex-col gap-1">
              {FONT_STACKS.map((ff) => {
                const active = prefs.fontFamily === ff.value;
                return (
                  <button
                    key={ff.value}
                    type="button"
                    aria-pressed={active}
                    onClick={() => save({ fontFamily: ff.value })}
                    className={`min-h-9 rounded-lg px-3 py-1.5 text-left text-xs transition-colors ${
                      active ? OPTION_ACTIVE : OPTION_IDLE
                    }`}
                    style={{ fontFamily: ff.fontFamily }}
                  >
                    {ff.name}
                  </button>
                );
              })}
            </div>
          </div>

          <div className="space-y-1.5">
            <label className="text-xs font-medium text-muted">{t('settings.fontWeight')}</label>
            <div className="flex gap-1">
              {FONT_WEIGHT_OPTIONS.filter(
                (fw) => prefs.fontFamily !== 'maruburi' || fw.value !== 'extrabold'
              ).map((fw) => {
                const active = prefs.fontWeight === fw.value;
                const labelKey = FONT_WEIGHT_LABEL_KEYS[fw.value];
                return (
                  <button
                    key={fw.value}
                    type="button"
                    aria-pressed={active}
                    onClick={() => save({ fontWeight: fw.value })}
                    className={`min-h-9 flex-1 rounded-lg px-2 py-1.5 text-xs transition-colors ${
                      active ? OPTION_ACTIVE : OPTION_IDLE
                    }`}
                  >
                    {labelKey ? t(labelKey) : fw.label}
                  </button>
                );
              })}
            </div>
          </div>

          <div role="group" aria-label={t('settings.fontSize')} className="space-y-1.5">
            <span className="text-xs font-medium text-muted">{t('settings.fontSize')}</span>
            <div className="grid grid-cols-4 gap-1">
              {FONT_SIZE_OPTIONS.map((size) => {
                const active = prefs.fontSize === size.value;
                return (
                  <button
                    key={size.value}
                    type="button"
                    aria-pressed={active}
                    onClick={() => save({ fontSize: size.value })}
                    className={`min-h-9 rounded-lg px-2 py-1.5 text-xs transition-colors ${
                      active ? OPTION_ACTIVE : OPTION_IDLE
                    }`}
                  >
                    {size.label}
                  </button>
                );
              })}
            </div>
          </div>

          <div className="space-y-1.5">
            <label className="text-xs font-medium text-muted">{t('settings.lineHeight')}</label>
            <div className="flex gap-1">
              {LINE_HEIGHT_OPTIONS.map((lh) => {
                const active = prefs.lineHeight === lh.value;
                return (
                  <button
                    key={lh.value}
                    type="button"
                    aria-pressed={active}
                    onClick={() => save({ lineHeight: lh.value })}
                    className={`min-h-9 flex-1 rounded-lg px-2 py-1.5 text-xs transition-colors ${
                      active ? OPTION_ACTIVE : OPTION_IDLE
                    }`}
                  >
                    {lh.label}
                  </button>
                );
              })}
            </div>
          </div>

          <div className="space-y-1.5">
            <label className="text-xs font-medium text-muted">
              {t('settings.paragraphSpacing')}
            </label>
            <div className="flex gap-1">
              {PARAGRAPH_SPACING_OPTIONS.map((ps) => {
                const active = prefs.paragraphSpacing === ps.value;
                return (
                  <button
                    key={ps.value}
                    type="button"
                    aria-pressed={active}
                    onClick={() => save({ paragraphSpacing: ps.value })}
                    className={`min-h-9 flex-1 rounded-lg px-1.5 py-1.5 text-xs transition-colors ${
                      active ? OPTION_ACTIVE : OPTION_IDLE
                    }`}
                  >
                    {ps.label}
                  </button>
                );
              })}
            </div>
          </div>

          <div className="hidden space-y-1.5 sm:block">
            <label className="text-xs font-medium text-muted">{t('settings.contentWidth')}</label>
            <div className="flex gap-1">
              {CONTENT_WIDTH_OPTIONS.map((cw) => {
                const active = prefs.contentWidth === cw.value;
                return (
                  <button
                    key={cw.value}
                    type="button"
                    aria-pressed={active}
                    onClick={() => save({ contentWidth: cw.value })}
                    className={`min-h-9 flex-1 rounded-lg px-2 py-1.5 text-xs transition-colors ${
                      active ? OPTION_ACTIVE : OPTION_IDLE
                    }`}
                  >
                    {cw.label}
                  </button>
                );
              })}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
