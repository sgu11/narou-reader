import {
  createContext,
  createElement,
  useContext,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from 'react';
import {
  CONTENT_WIDTH_OPTIONS,
  FONT_SIZE_OPTIONS,
  LINE_HEIGHT_OPTIONS,
  READER_PREFS_CHANGED_EVENT,
  READER_PREFS_COOKIE,
  READER_PREFS_COOKIE_MAX_AGE,
  normalizeReaderPrefs,
  parseReaderPrefsCookie,
  writeReaderPrefsCookie,
  type ReaderPrefs,
} from '../../../src/lib/reader-prefs';
import type {
  V2FontWeight,
  V2GlossaryHighlight,
  V2ReaderFont,
  V2ReaderMode,
  V2Theme,
} from '@v2/types/api';

export type {
  V2FontWeight,
  V2GlossaryHighlight,
  V2ReaderFont,
  V2ReaderMode,
  V2Theme,
} from '@v2/types/api';

export const themes = [
  { id: 'paper', label: '화지', color: '#faf8f3' },
  { id: 'bunko', label: '문고', color: '#f2e9d7' },
  { id: 'ink', label: '묵색', color: '#11100f' },
] as const;

export const readerFonts = [
  { id: 'maruburi', label: '마루부리', family: 'var(--font-serif)' },
  { id: 'pretendard', label: '프리텐다드', family: 'var(--font-ui)' },
  { id: 'nanum', label: '나눔바른', family: "'NanumBarunGothic', sans-serif" },
] as const;

export const fontWeights = [
  { id: 'normal', label: '보통', css: '400' },
  { id: 'bold', label: '굵게', css: '700' },
  { id: 'extrabold', label: '아주 굵게', css: '800' },
] as const;

export const glossaryHighlightOptions = [
  { id: 'off', label: '꺼짐' },
  { id: 'suggested', label: '미확정' },
  { id: 'all', label: '전체' },
] as const;

export interface V2Prefs {
  theme: V2Theme;
  readerFont: V2ReaderFont;
  fontWeight: V2FontWeight;
  fontSize: number;
  lineHeight: number;
  proseWidth: number;
  readerMode: V2ReaderMode;
  glossaryHighlight: V2GlossaryHighlight;
  showGlossaryMarks: boolean;
}

const storageKey = 'narou-v2-prefs';
const colorPreference = '(prefers-color-scheme: dark)';
const themeCookieValues = { paper: 'paper', bunko: 'sepia', ink: 'night' } as const;
const fontCookieValues = {
  maruburi: 'maruburi',
  pretendard: 'pretendard-jp',
  nanum: 'nanum-barun',
} as const;
const defaults: V2Prefs = {
  theme: 'paper',
  readerFont: 'maruburi',
  fontWeight: 'normal',
  fontSize: 18,
  lineHeight: 1.94,
  proseWidth: 700,
  readerMode: 'margin',
  glossaryHighlight: 'off',
  showGlossaryMarks: false,
};

interface SavedPrefs {
  prefs: V2Prefs;
  sharedReader: ReaderPrefs | null;
}

export function clamp(value: number, min: number, max: number) {
  return Math.min(max, Math.max(min, value));
}

function normalize(prefs: Partial<V2Prefs>): V2Prefs {
  const glossaryHighlight: V2GlossaryHighlight =
    prefs.glossaryHighlight === 'off' ||
    prefs.glossaryHighlight === 'suggested' ||
    prefs.glossaryHighlight === 'all'
      ? prefs.glossaryHighlight
      : typeof prefs.showGlossaryMarks === 'boolean'
        ? prefs.showGlossaryMarks
          ? 'all'
          : 'off'
        : defaults.glossaryHighlight;
  return {
    theme: themes.find(({ id }) => id === prefs.theme)?.id ?? defaults.theme,
    readerFont: readerFonts.find(({ id }) => id === prefs.readerFont)?.id ?? defaults.readerFont,
    fontWeight: fontWeights.find(({ id }) => id === prefs.fontWeight)?.id ?? defaults.fontWeight,
    fontSize: Number.isFinite(prefs.fontSize) ? clamp(prefs.fontSize!, 15, 23) : defaults.fontSize,
    lineHeight: Number.isFinite(prefs.lineHeight)
      ? clamp(prefs.lineHeight!, 1.55, 2.25)
      : defaults.lineHeight,
    proseWidth: Number.isFinite(prefs.proseWidth)
      ? clamp(prefs.proseWidth!, 560, 820)
      : defaults.proseWidth,
    readerMode:
      prefs.readerMode === 'ko' || prefs.readerMode === 'ja' || prefs.readerMode === 'margin'
        ? prefs.readerMode
        : defaults.readerMode,
    glossaryHighlight,
    showGlossaryMarks: glossaryHighlight !== 'off',
  };
}

function readCookie(name: string) {
  const prefix = name + '=';
  return document.cookie
    .split(/;\s*/)
    .find((entry) => entry.startsWith(prefix))
    ?.slice(prefix.length);
}

function readSharedTheme(): V2Theme | undefined {
  switch (readCookie('theme')) {
    case 'paper':
      return 'paper';
    case 'sepia':
      return 'bunko';
    case 'night':
      return 'ink';
    case 'system':
      return window.matchMedia(colorPreference).matches ? 'ink' : 'paper';
    default:
      return undefined;
  }
}

function readSharedPrefs({ prefs, sharedReader: previous }: SavedPrefs): SavedPrefs {
  const theme = readSharedTheme() ?? prefs.theme;
  const raw = readCookie(READER_PREFS_COOKIE);
  if (!raw) return { prefs: { ...prefs, theme }, sharedReader: null };

  // Keep precise v2 values while the corresponding v1 preset has not changed.
  const sharedReader = parseReaderPrefsCookie(raw);
  const { fontFamily, fontWeight, fontSize, lineHeight, contentWidth } = sharedReader;
  return {
    prefs: normalize({
      ...prefs,
      theme,
      readerFont:
        fontFamily === previous?.fontFamily
          ? prefs.readerFont
          : readerFonts.find(({ id }) => fontCookieValues[id] === fontFamily)?.id,
      fontWeight:
        fontWeight === previous?.fontWeight ? prefs.fontWeight : (fontWeight as V2FontWeight),
      fontSize: fontSize === previous?.fontSize ? prefs.fontSize : Number(fontSize),
      lineHeight: lineHeight === previous?.lineHeight ? prefs.lineHeight : Number(lineHeight),
      proseWidth: contentWidth === previous?.contentWidth ? prefs.proseWidth : Number(contentWidth),
    }),
    sharedReader,
  };
}

function readPrefs(): SavedPrefs {
  let saved: Partial<V2Prefs> & { sharedReader?: ReaderPrefs | null } = {};
  try {
    saved = JSON.parse(localStorage.getItem(storageKey) ?? '{}') ?? {};
  } catch {
    // Shared cookies still supply reading preferences when local storage is unavailable.
  }
  return readSharedPrefs({ prefs: normalize(saved), sharedReader: saved.sharedReader ?? null });
}

function closestPreset(value: number, options: ReadonlyArray<{ value: string }>) {
  return options.reduce((closest, option) =>
    Math.abs(Number(option.value) - value) < Math.abs(Number(closest.value) - value)
      ? option
      : closest
  ).value;
}

function writeSharedPrefs(state: SavedPrefs, patch: Partial<V2Prefs>): SavedPrefs {
  const { prefs: current, sharedReader } = state;
  const prefs = normalize({ ...current, ...patch });
  if (patch.theme) {
    const theme = themeCookieValues[prefs.theme];
    if (readCookie('theme') !== theme) {
      document.cookie = `theme=${theme};path=/;max-age=${READER_PREFS_COOKIE_MAX_AGE};SameSite=Lax`;
    }
  }

  if (
    patch.readerFont !== undefined ||
    patch.fontWeight !== undefined ||
    patch.fontSize !== undefined ||
    patch.lineHeight !== undefined ||
    patch.proseWidth !== undefined
  ) {
    const next = normalizeReaderPrefs({
      ...sharedReader,
      fontFamily: fontCookieValues[prefs.readerFont],
      fontWeight: prefs.fontWeight,
      fontSize: closestPreset(prefs.fontSize, FONT_SIZE_OPTIONS),
      lineHeight: closestPreset(prefs.lineHeight, LINE_HEIGHT_OPTIONS),
      contentWidth: closestPreset(prefs.proseWidth, CONTENT_WIDTH_OPTIONS),
    });
    if (JSON.stringify(next) !== JSON.stringify(sharedReader)) writeReaderPrefsCookie(next);
    return { prefs, sharedReader: next };
  }

  return { prefs, sharedReader };
}

type Setter<K extends keyof V2Prefs> = (value: V2Prefs[K]) => void;

interface PrefsContextValue extends V2Prefs {
  prefs: V2Prefs;
  setPrefs: (patch: Partial<V2Prefs>) => void;
  setTheme: Setter<'theme'>;
  setReaderFont: Setter<'readerFont'>;
  setFontWeight: Setter<'fontWeight'>;
  setFontSize: Setter<'fontSize'>;
  setLineHeight: Setter<'lineHeight'>;
  setProseWidth: Setter<'proseWidth'>;
  setReaderMode: Setter<'readerMode'>;
  setGlossaryHighlight: Setter<'glossaryHighlight'>;
  setShowGlossaryMarks: Setter<'showGlossaryMarks'>;
}

const PrefsContext = createContext<PrefsContextValue | null>(null);

export function PrefsProvider({ children }: { children: ReactNode }) {
  const [state, setState] = useState(readPrefs);
  const latest = useRef(state);
  const actions = useMemo(() => {
    const setPrefs = (patch: Partial<V2Prefs>) => {
      const next = writeSharedPrefs(readSharedPrefs(latest.current), patch);
      latest.current = next;
      setState(next);
    };
    return {
      setPrefs,
      setTheme: (theme: V2Theme) => setPrefs({ theme }),
      setReaderFont: (readerFont: V2ReaderFont) => setPrefs({ readerFont }),
      setFontWeight: (fontWeight: V2FontWeight) => setPrefs({ fontWeight }),
      setFontSize: (fontSize: number) => setPrefs({ fontSize }),
      setLineHeight: (lineHeight: number) => setPrefs({ lineHeight }),
      setProseWidth: (proseWidth: number) => setPrefs({ proseWidth }),
      setReaderMode: (readerMode: V2ReaderMode) => setPrefs({ readerMode }),
      setGlossaryHighlight: (glossaryHighlight: V2GlossaryHighlight) =>
        setPrefs({ glossaryHighlight, showGlossaryMarks: glossaryHighlight !== 'off' }),
      setShowGlossaryMarks: (showGlossaryMarks: boolean) =>
        setPrefs({
          glossaryHighlight: showGlossaryMarks ? 'all' : 'off',
          showGlossaryMarks,
        }),
    };
  }, []);

  useLayoutEffect(() => {
    function restore(next = readSharedPrefs(latest.current)) {
      if (JSON.stringify(next) === JSON.stringify(latest.current)) return;
      latest.current = next;
      setState(next);
    }
    const sync = () => restore();
    const onReaderPrefs = () => queueMicrotask(sync);
    const onVisible = () => {
      if (document.visibilityState === 'visible') sync();
    };
    const onStorage = (event: StorageEvent) => {
      if (event.key === storageKey) restore(readPrefs());
    };
    const preference = window.matchMedia(colorPreference);
    window.addEventListener('focus', sync);
    window.addEventListener('pageshow', sync);
    window.addEventListener('storage', onStorage);
    window.addEventListener(READER_PREFS_CHANGED_EVENT, onReaderPrefs);
    document.addEventListener('visibilitychange', onVisible);
    preference.addEventListener('change', sync);
    return () => {
      window.removeEventListener('focus', sync);
      window.removeEventListener('pageshow', sync);
      window.removeEventListener('storage', onStorage);
      window.removeEventListener(READER_PREFS_CHANGED_EVENT, onReaderPrefs);
      document.removeEventListener('visibilitychange', onVisible);
      preference.removeEventListener('change', sync);
    };
  }, []);

  const { prefs } = state;
  useLayoutEffect(() => {
    const root = document.documentElement;
    const weight =
      prefs.readerFont === 'maruburi' && prefs.fontWeight === 'extrabold'
        ? 'bold'
        : prefs.fontWeight;
    root.dataset.theme = prefs.theme;
    root.style.setProperty(
      '--reader-font',
      readerFonts.find((font) => font.id === prefs.readerFont)!.family
    );
    root.style.setProperty(
      '--reader-weight',
      fontWeights.find((option) => option.id === weight)!.css
    );
    root.style.setProperty('--reader-size', `${prefs.fontSize}px`);
    root.style.setProperty('--reader-lh', String(prefs.lineHeight));
    root.style.setProperty('--reader-w', `${prefs.proseWidth}px`);
    document
      .querySelector('meta[name="theme-color"]')
      ?.setAttribute('content', themes.find((theme) => theme.id === prefs.theme)!.color);
    try {
      localStorage.setItem(
        storageKey,
        JSON.stringify({ ...prefs, sharedReader: state.sharedReader })
      );
    } catch {
      // Shared cookies and in-memory preferences remain usable.
    }
  }, [prefs, state.sharedReader]);

  return createElement(PrefsContext.Provider, { value: { ...prefs, prefs, ...actions } }, children);
}

export function usePrefs() {
  const value = useContext(PrefsContext);
  if (!value) throw new Error('usePrefs requires PrefsProvider');
  return value;
}
